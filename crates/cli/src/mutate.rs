use std::{
    ffi::OsString,
    io::Write,
    path::{Path, PathBuf},
};

use exponential_core::{
    Command, ExpTypeProperty, LifecycleSupport, NodeId, TransitionSubject,
    Workflow as CoreWorkflow, WorkflowDeclaration, WorkflowTransitionKind,
    plan_workflow_transition,
};
use exponential_index::IndexedNode;
use exponential_org::{
    Edit, EditTarget, FileRevision, Workflow as OrgWorkflow, WriteCoordinator, edit, parse,
};
use serde::Serialize;

use crate::{
    exit::CliError,
    files::FilesRequest,
    history::{History, RecordedFile},
    output::{self, OutputFormat},
    vault::LoadedVault,
};

pub(crate) mod cross_file;
mod refile;

#[derive(Clone, Copy)]
pub enum MutationKind {
    EditTitle,
    SetRank,
    Complete,
    Reopen,
    Refile,
}

#[derive(Clone, Copy)]
enum TransitionKind {
    Complete,
    Reopen,
}

#[derive(Serialize)]
pub struct MutationReport {
    path: String,
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    previous_state: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    state: Option<String>,
    revision: String,
    actor: &'static str,
    actor_label: Option<&'static str>,
}

struct PlannedStateChange {
    previous_state: String,
    next_state: String,
}

pub fn run(
    kind: MutationKind,
    args: &[OsString],
    excludes: &[PathBuf],
) -> Result<MutationReport, CliError> {
    let vault = Path::new(&args[0]);
    let lock_dir = Path::new(&args[1]);
    let (canonical_vault, canonical_locks) = crate::coord::resolve_write_dirs(vault, lock_dir)?;
    let coordinator = WriteCoordinator::new(&canonical_locks).with_vault_root(&canonical_vault);
    let writer = crate::coord::lock_writer(&coordinator, &canonical_vault, &canonical_locks)?;
    let loaded = LoadedVault::open_for_mutation(&FilesRequest {
        vault: canonical_vault.clone(),
        excludes: excludes.to_vec(),
    })?;
    let selector = text_arg(args, 2)?;
    let expected = text_arg(args, 3)?;
    let optional_value = if args.len() > 4 {
        Some(text_arg(args, 4)?)
    } else {
        None
    };
    let node = loaded.resolve_node(selector)?;
    let id = node
        .id
        .clone()
        .ok_or_else(|| CliError::validation("target must have an ID"))?;
    let matches = loaded
        .index()
        .nodes_by_id(&id)
        .map_err(|error| loaded.map_index_error(error))?;
    if matches.len() != 1 {
        return Err(CliError::validation(format!(
            "ambiguous duplicate node ID: {id}"
        )));
    }
    let target = NodeId::parse(&id)
        .map_err(|error| CliError::validation(format!("invalid ID: {error:?}")))?;
    let source = loaded
        .source(&node.path)
        .ok_or_else(|| CliError::io("target source missing from vault snapshot"))?;
    let revision = FileRevision::from_bytes(source.as_bytes());
    let (updated, previous_state, state) = match kind {
        MutationKind::EditTitle => {
            let value = optional_value.unwrap_or_default();
            let domain = Command::EditTitle {
                target: target.into(),
                title: value.into(),
            };
            domain
                .validate()
                .map_err(|error| CliError::validation(format!("invalid command: {error:?}")))?;
            check_revision(&node.path, revision, expected)?;
            let updated = edit(source, source, EditTarget::Id(&id), Edit::Title(value))
                .map_err(|error| CliError::validation(error.to_string()))?;
            (updated, None, None)
        }
        MutationKind::SetRank => {
            let value = optional_value.unwrap_or_default();
            let domain = Command::SetRank {
                target: target.into(),
                rank: Some(value.into()),
            };
            domain
                .validate()
                .map_err(|error| CliError::validation(format!("invalid command: {error:?}")))?;
            check_revision(&node.path, revision, expected)?;
            let updated = edit(
                source,
                source,
                EditTarget::Id(&id),
                Edit::Property {
                    name: "EXP_RANK",
                    value,
                },
            )
            .map_err(|error| CliError::validation(error.to_string()))?;
            (updated, None, None)
        }
        MutationKind::Refile => {
            check_revision(&node.path, revision, expected)?;
            let parent = loaded.resolve_node(optional_value.unwrap_or_default())?;
            (refile::plan(&loaded, source, &node, &parent)?, None, None)
        }
        MutationKind::Complete | MutationKind::Reopen => {
            if let Some(requested) = optional_value
                && requested.is_empty()
            {
                return Err(CliError::validation(
                    "target workflow state must not be empty",
                ));
            }
            check_revision(&node.path, revision, expected)?;
            let transition = match kind {
                MutationKind::Complete => TransitionKind::Complete,
                MutationKind::Reopen => TransitionKind::Reopen,
                _ => unreachable!(),
            };
            let planned = plan_state_transition(transition, source, &node, optional_value)?;
            let updated = edit(
                source,
                source,
                EditTarget::Id(&id),
                Edit::Keyword(&planned.next_state),
            )
            .map_err(|error| CliError::validation(error.to_string()))?;
            (
                updated,
                Some(planned.previous_state),
                Some(planned.next_state),
            )
        }
    };
    let before_revision = revision;
    let changed = updated != source;
    let mut history = if changed {
        Some(History::open(&canonical_locks, &canonical_vault)?)
    } else {
        None
    };
    let new_revision = if changed {
        coordinator
            .write_durable_with_metadata_guard_locked(
                &writer,
                &canonical_vault.join(&node.path),
                before_revision,
                updated.as_bytes(),
            )
            .map_err(crate::coord::write_error)?
    } else {
        before_revision
    };
    if changed
        && let Some(history) = history.as_mut()
        && let Err(error) = history.record(
            vec![RecordedFile::new(
                node.path.clone(),
                source.to_owned(),
                updated,
                before_revision,
                new_revision,
            )],
            None,
        )
    {
        return Err(CliError::uncertain(format!(
            "mutation committed but history could not be saved: {}; inspect before retrying",
            error.message()
        )));
    }
    Ok(MutationReport {
        path: node.path,
        id,
        previous_state,
        state,
        revision: new_revision.to_string(),
        actor: "exp-cli",
        actor_label: None,
    })
}

fn text_arg(args: &[OsString], index: usize) -> Result<&str, CliError> {
    args[index]
        .to_str()
        .ok_or_else(|| CliError::validation("expected UTF-8 argument"))
}

fn check_revision(path: &str, revision: FileRevision, expected: &str) -> Result<(), CliError> {
    if revision.to_string() != expected {
        return Err(CliError::conflict(format!(
            "{path} changed; inspect the source again"
        )));
    }
    Ok(())
}

fn plan_state_transition(
    transition: TransitionKind,
    source: &str,
    node: &IndexedNode,
    requested: Option<&str>,
) -> Result<PlannedStateChange, CliError> {
    let doc = parse(source);
    let workflow = build_workflow(&doc.workflow)?;
    if node.level == 0 {
        return Err(CliError::validation(
            "target must be a headline with a workflow state",
        ));
    }
    let headline = doc
        .headlines
        .iter()
        .find(|headline| headline.source.span().start == node.byte_start)
        .ok_or_else(|| CliError::io("target headline missing from parsed source"))?;
    let exp_type = match headline.exp_type() {
        Ok(None) => ExpTypeProperty::Missing,
        Ok(Some(value)) => ExpTypeProperty::Value(value),
        Err(_) => ExpTypeProperty::Ambiguous,
    };
    let subject = TransitionSubject {
        current_keyword: headline.keyword.map(|keyword| keyword.as_str()),
        exp_type,
        support: LifecycleSupport {
            habit: headline.has_habit_style(),
            repeating: headline.has_repeating_planning(),
        },
    };
    let kind = match transition {
        TransitionKind::Complete => WorkflowTransitionKind::Complete,
        TransitionKind::Reopen => WorkflowTransitionKind::Reopen,
    };
    let planned = plan_workflow_transition(&workflow, subject, kind, requested)
        .map_err(|error| CliError::validation(error.to_string()))?;
    Ok(PlannedStateChange {
        previous_state: planned.previous.keyword().to_owned(),
        next_state: planned.next.keyword().to_owned(),
    })
}

pub(crate) fn build_workflow(workflow: &OrgWorkflow<'_>) -> Result<CoreWorkflow, CliError> {
    let (active, terminal) = workflow
        .active_and_terminal()
        .map_err(|error| CliError::validation(error.to_string()))?;
    CoreWorkflow::new(WorkflowDeclaration { active, terminal })
        .map_err(|error| CliError::validation(format!("invalid workflow declaration: {error:?}")))
}

pub fn write_result(
    writer: &mut impl Write,
    format: OutputFormat,
    command: &'static str,
    vault: &std::ffi::OsStr,
    report: &MutationReport,
) -> Result<(), CliError> {
    let result = match format {
        OutputFormat::Human => match (&report.previous_state, &report.state) {
            (Some(previous), Some(current)) => writeln!(
                writer,
                "{}: {} ({previous} -> {current}, revision: {})",
                report.path, report.id, report.revision
            ),
            _ => writeln!(
                writer,
                "{}: {} (revision: {})",
                report.path, report.id, report.revision
            ),
        }
        .map_err(|error| CliError::io(format!("cannot report mutation: {error}"))),
        OutputFormat::Json => output::write_success(writer, command, report),
    };
    result
        .and_then(|()| writer.flush().map_err(|error| CliError::io(error.to_string())))
        .map_err(|error| {
            CliError::committed_output(format!(
                "mutation committed to {:?}; revision: {}; output failed: {}; inspect before retrying",
                Path::new(vault).join(&report.path),
                report.revision,
                error.message()
            ))
        })
}

#[cfg(test)]
mod tests {
    use std::{
        ffi::OsStr,
        io::{self, Write},
    };

    use exponential_org::timestamp_has_repeater;

    use super::{MutationReport, OutputFormat, write_result};
    use crate::exit::ExitStatus;

    struct FailingWriter {
        fail_flush: bool,
    }

    impl Write for FailingWriter {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            if self.fail_flush {
                Ok(bytes.len())
            } else {
                Err(io::Error::other("write failed"))
            }
        }
        fn flush(&mut self) -> io::Result<()> {
            Err(io::Error::other("flush failed"))
        }
    }

    #[test]
    fn output_failure_reports_committed_path_and_revision() {
        let report = MutationReport {
            path: "tasks.org".into(),
            id: "task".into(),
            previous_state: None,
            state: None,
            revision: "revision-token".into(),
            actor: "exp-cli",
            actor_label: None,
        };
        for format in [OutputFormat::Human, OutputFormat::Json] {
            for fail_flush in [false, true] {
                let error = write_result(
                    &mut FailingWriter { fail_flush },
                    format,
                    "edit-title",
                    OsStr::new("/vault"),
                    &report,
                )
                .unwrap_err();
                assert_eq!(error.status(), ExitStatus::Io);
                assert!(error.stderr_only());
                assert!(error.message().contains("mutation committed"));
                assert!(error.message().contains("/vault/tasks.org"));
                assert!(error.message().contains("revision-token"));
                assert!(error.message().contains("inspect before retrying"));
            }
        }
    }

    #[test]
    fn repeater_detection_handles_single_and_range_timestamps() {
        assert!(!timestamp_has_repeater("<2026-12-24 Thu>"));
        assert!(!timestamp_has_repeater("<2026-12-24 Thu 09:30-10:45 -2d>"));
        assert!(timestamp_has_repeater("<2026-12-24 Thu +1w>"));
        assert!(timestamp_has_repeater("<2026-12-24 Thu ++2d>"));
        assert!(timestamp_has_repeater("<2026-12-24 Thu .+2d/4d>"));
        assert!(timestamp_has_repeater(
            "<2026-12-24 Thu 09:30>--<2026-12-24 Thu 10:30 +1w>"
        ));
    }
}
