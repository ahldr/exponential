use exponential_index::VaultConfig;
use exponential_org::{EditTarget, MoveEndpoint, MoveError, WriteCoordinator};
use serde_json::{Value, json};

use super::conflict;
use crate::RpcError;
use crate::mutation::{ApplyError, edit_error, write_error};

use super::plan::{Plan, PlanAction};

pub(crate) fn execute(
    plan: &mut Plan,
    coordinator: &WriteCoordinator,
    vault: &VaultConfig,
) -> Result<(), ApplyError> {
    match &plan.action {
        PlanAction::None => Ok(()),
        PlanAction::Write => {
            for file in plan.files.iter_mut().filter(|file| file.changed()) {
                let revision = coordinator
                    .write_durable_with_metadata_guard(
                        &vault.root().join(&file.path),
                        file.before_revision,
                        file.after.as_bytes(),
                    )
                    .map_err(write_error)?;
                file.after_revision = revision;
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
                    ApplyError::Rejected(RpcError::invalid_params("move source missing from plan"))
                })?;
            let destination_plan = plan
                .files
                .iter()
                .find(|file| file.path == *destination)
                .ok_or_else(|| {
                    ApplyError::Rejected(RpcError::invalid_params(
                        "move destination missing from plan",
                    ))
                })?;
            let revisions = coordinator
                .move_subtree_checked_with_metadata_guard(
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

pub(crate) fn move_error(error: MoveError) -> ApplyError {
    if error.outcome_uncertain() {
        return ApplyError::Uncertain;
    }
    match error {
        MoveError::Write(error) => write_error(error),
        MoveError::Edit(error) => edit_error(error).into(),
        MoveError::Conflict { .. } | MoveError::InvalidInput(_) | MoveError::InvalidJournal => {
            conflict(error.to_string()).into()
        }
        MoveError::Io { .. } | MoveError::Uncertain(_) => ApplyError::Uncertain,
    }
}

pub(crate) fn response_files(plan: &Plan) -> Value {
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
