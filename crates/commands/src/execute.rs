use exponential_index::VaultConfig;
use exponential_org::{
    BatchWrite, EditTarget, MoveEndpoint, MoveError, WriteCoordinator, WriterGuard,
};
use serde_json::{Value, json};

use crate::{ApplyError, CommandError, edit_error, write_error};

use super::plan::{Plan, PlanAction};

pub fn execute(
    plan: &mut Plan,
    coordinator: &WriteCoordinator,
    vault: &VaultConfig,
    writer: &WriterGuard<'_>,
) -> Result<(), ApplyError> {
    match &plan.action {
        PlanAction::None => Ok(()),
        PlanAction::Write => {
            let changed: Vec<usize> = plan
                .files
                .iter()
                .enumerate()
                .filter(|(_, file)| file.changed())
                .map(|(index, _)| index)
                .collect();
            let paths: Vec<_> = changed
                .iter()
                .map(|index| vault.root().join(&plan.files[*index].path))
                .collect();
            let writes: Vec<BatchWrite<'_>> = changed
                .iter()
                .zip(&paths)
                .map(|(index, path)| BatchWrite {
                    path,
                    expected: plan.files[*index].before_revision,
                    contents: plan.files[*index].after.as_bytes(),
                })
                .collect();
            let revisions = coordinator
                .write_batch_durable_with_metadata_guard_locked(writer, &writes)
                .map_err(write_error)?;
            for (index, revision) in changed.into_iter().zip(revisions) {
                plan.files[index].after_revision = revision;
            }
            Ok(())
        }
        PlanAction::Move {
            source,
            destination,
            source_target,
            destination_target,
        } => {
            let source_plan = plan
                .files
                .iter()
                .find(|file| file.path == *source)
                .ok_or_else(|| {
                    ApplyError::Rejected(CommandError::invalid_params(
                        "move source missing from plan",
                    ))
                })?;
            let destination_plan = plan
                .files
                .iter()
                .find(|file| file.path == *destination)
                .ok_or_else(|| {
                    ApplyError::Rejected(CommandError::invalid_params(
                        "move destination missing from plan",
                    ))
                })?;
            let revisions = coordinator
                .move_subtree_checked_with_metadata_guard_locked(
                    writer,
                    MoveEndpoint {
                        path: &vault.root().join(source),
                        revision: source_plan.before_revision,
                        target: EditTarget::HeadlineAt(*source_target),
                    },
                    MoveEndpoint {
                        path: &vault.root().join(destination),
                        revision: destination_plan.before_revision,
                        target: EditTarget::HeadlineAt(*destination_target),
                    },
                )
                .map_err(move_error)?;
            for file in plan.files.iter_mut() {
                if file.path == *source {
                    file.after_revision = revisions.source;
                } else if file.path == *destination {
                    file.after_revision = revisions.destination;
                }
            }
            Ok(())
        }
    }
}

pub fn move_error(error: MoveError) -> ApplyError {
    if error.outcome_uncertain() {
        return ApplyError::Uncertain;
    }
    match error {
        MoveError::Write(error) => write_error(error),
        MoveError::Edit(error) => edit_error(error).into(),
        MoveError::Conflict { .. } | MoveError::InvalidInput(_) | MoveError::InvalidJournal => {
            CommandError::conflict(error.to_string()).into()
        }
        MoveError::Io { .. } | MoveError::Uncertain(_) => ApplyError::Uncertain,
    }
}

pub fn response_files(plan: &Plan) -> Value {
    Value::Array(
        plan.files
            .iter()
            .map(|file| {
                json!({
                    "path": file.path,
                    "before_revision": file.before_revision.to_string(),
                    "after_revision": file.after_revision.to_string(),
                    "changed": file.changed(),
                })
            })
            .collect(),
    )
}
