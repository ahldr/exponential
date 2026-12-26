use std::{
    ffi::OsString,
    fs,
    io::Write,
    path::{Path, PathBuf},
};

use exponential_core::{
    Change, Command, DomainNode, DomainState, EntityKind, EntityType, LifecycleError, NodeId,
    Workflow as CoreWorkflow, WorkflowDeclaration, WorkflowState, apply,
};
use exponential_index::IndexedNode;
use exponential_org::{
    Edit, EditTarget, FileRevision, Headline, PlanningKind, Workflow as OrgWorkflow,
    WriteCoordinator, WriteError, edit, parse,
};
use serde::Serialize;

use crate::{
    exit::CliError,
    files::FilesRequest,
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
}

struct WorkflowModel {
    workflow: CoreWorkflow,
    active: Vec<String>,
    terminal: Vec<String>,
}

struct PlannedStateChange {
    previous_state: String,
    next_state: String,
}

pub fn run(kind: MutationKind, args: &[OsString]) -> Result<MutationReport, CliError> {
    let vault = Path::new(&args[0]);
    let lock_dir = Path::new(&args[1]);
    let (canonical_vault, canonical_locks, loaded) = open_for_write(vault, lock_dir)?;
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
            let planned = plan_state_transition(transition, source, &node, target, optional_value)?;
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
    let revision = WriteCoordinator::new(canonical_locks)
        .write_checked_with_metadata_guard(
            &canonical_vault.join(&node.path),
            revision,
            updated.as_bytes(),
        )
        .map_err(|error| match error {
            WriteError::StaleRevision { .. } | WriteError::PendingMove { .. } => {
                CliError::conflict(error.to_string())
            }
            WriteError::Io { .. } => CliError::uncertain(error.to_string()),
            _ => CliError::io(error.to_string()),
        })?;
    Ok(MutationReport {
        path: node.path,
        id,
        previous_state,
        state,
        revision: revision.to_string(),
    })
}

fn open_for_write(
    vault: &Path,
    lock_dir: &Path,
) -> Result<(PathBuf, PathBuf, LoadedVault), CliError> {
    let canonical_vault = fs::canonicalize(vault).map_err(|error| {
        CliError::io(format!("cannot resolve vault {}: {error}", vault.display()))
    })?;
    let canonical_locks = fs::canonicalize(lock_dir).map_err(|error| {
        CliError::io(format!(
            "cannot resolve lock directory {}: {error}",
            lock_dir.display()
        ))
    })?;
    if !canonical_locks.is_dir() || canonical_locks.starts_with(&canonical_vault) {
        return Err(CliError::validation(
            "lock directory must exist outside the vault",
        ));
    }
    let request = FilesRequest {
        vault: canonical_vault.clone(),
        excludes: Vec::new(),
    };
    let loaded = LoadedVault::open_for_mutation(&request)?;
    Ok((canonical_vault, canonical_locks, loaded))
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
    target: NodeId,
    requested: Option<&str>,
) -> Result<PlannedStateChange, CliError> {
    let doc = parse(source);
    let model = build_workflow_model(&doc.workflow)?;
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
    let kind = resolve_entity_kind(headline)?;
    let current_state = match headline.keyword {
        Some(keyword) => model.workflow.recognize(keyword.as_str()).ok_or_else(|| {
            CliError::validation(format!(
                "unrecognized current workflow state {:?}",
                keyword.as_str()
            ))
        })?,
        None => {
            return Err(CliError::validation(
                "target has no recognized workflow state",
            ));
        }
    };
    if requested.is_none() {
        match transition {
            TransitionKind::Complete if current_state.is_terminal() => {
                return Err(CliError::validation(format!(
                    "cannot complete task already in terminal state {:?}",
                    current_state.keyword()
                )));
            }
            TransitionKind::Reopen if !current_state.is_terminal() => {
                return Err(CliError::validation(format!(
                    "cannot reopen task already in active state {:?}",
                    current_state.keyword()
                )));
            }
            _ => {}
        }
    }
    let target_state = resolve_target_state(transition, &model, requested)?;
    if matches!(transition, TransitionKind::Reopen) && !current_state.is_terminal() {
        return Err(CliError::validation(format!(
            "cannot reopen task already in active state {:?}",
            current_state.keyword()
        )));
    }
    let entity_type = EntityType::new(kind, Some(current_state.clone()))
        .map_err(|error| CliError::validation(format!("invalid node entity type: {error:?}")))?;
    let mut domain_state = DomainState::new([DomainNode {
        id: target.clone().into(),
        title: headline.title.as_str().to_owned(),
        entity_type,
        parent: None,
        archived: node.tags.iter().any(|tag| tag == "ARCHIVE"),
        rank: None,
    }])
    .map_err(|error| CliError::validation(format!("invalid domain state: {error:?}")))?;
    let result = apply(
        &mut domain_state,
        &model.workflow,
        Command::SetWorkflowState {
            target: target.into(),
            state: target_state,
        },
    )
    .map_err(|error| match error {
        LifecycleError::MissingWorkflowState => {
            CliError::validation("target has no recognized workflow state")
        }
        LifecycleError::InvalidWorkflowTransition => CliError::validation(format!(
            "cannot complete task already in terminal state {:?}",
            current_state.keyword()
        )),
        other => CliError::validation(format!("invalid workflow transition: {other:?}")),
    })?;
    let next_state = match result.changes.as_slice() {
        [Change::WorkflowStateChanged { state, .. }] => state.keyword().to_owned(),
        _ => {
            return Err(CliError::io(
                "unexpected domain result for workflow state transition",
            ));
        }
    };
    if matches!(transition, TransitionKind::Complete) {
        check_supported_for_complete(headline)?;
    }
    Ok(PlannedStateChange {
        previous_state: current_state.keyword().to_owned(),
        next_state,
    })
}

fn build_workflow_model(workflow: &OrgWorkflow<'_>) -> Result<WorkflowModel, CliError> {
    let (active, terminal) = match workflow {
        OrgWorkflow::Default => (vec!["TODO".to_owned()], vec!["DONE".to_owned()]),
        OrgWorkflow::Declared(keywords) => {
            let mut active = Vec::new();
            let mut terminal = Vec::new();
            for keyword in keywords {
                if keyword.terminal {
                    terminal.push(keyword.name.as_str().to_owned());
                } else {
                    active.push(keyword.name.as_str().to_owned());
                }
            }
            (active, terminal)
        }
        OrgWorkflow::Unsupported => {
            return Err(CliError::validation(
                "file has an unsupported or ambiguous workflow declaration",
            ));
        }
    };
    let core_workflow = CoreWorkflow::new(WorkflowDeclaration {
        active: active.clone(),
        terminal: terminal.clone(),
    })
    .map_err(|error| CliError::validation(format!("invalid workflow declaration: {error:?}")))?;
    Ok(WorkflowModel {
        workflow: core_workflow,
        active,
        terminal,
    })
}

fn resolve_target_state(
    transition: TransitionKind,
    model: &WorkflowModel,
    requested: Option<&str>,
) -> Result<WorkflowState, CliError> {
    let (candidates, role_singular, role_plural, verb, action_label) = match transition {
        TransitionKind::Complete => (
            &model.terminal,
            "terminal",
            "terminal states",
            "complete",
            "completion",
        ),
        TransitionKind::Reopen => (&model.active, "active", "active states", "reopen", "reopen"),
    };
    if let Some(name) = requested {
        let state = model.workflow.recognize(name).ok_or_else(|| {
            CliError::validation(format!(
                "unknown workflow state {name:?}; declared {role_plural}: {}",
                format_state_list(candidates)
            ))
        })?;
        let valid_polarity = match transition {
            TransitionKind::Complete => state.is_terminal(),
            TransitionKind::Reopen => !state.is_terminal(),
        };
        if !valid_polarity {
            let wrong = if state.is_terminal() {
                "terminal"
            } else {
                "active"
            };
            return Err(CliError::validation(format!(
                "cannot {verb} with {wrong} state {name:?}; declared {role_plural}: {}",
                format_state_list(candidates)
            )));
        }
        return Ok(state);
    }
    match candidates.as_slice() {
        [only] => model
            .workflow
            .recognize(only)
            .ok_or_else(|| CliError::validation(format!("unknown workflow state {only:?}"))),
        [] => Err(CliError::validation(format!(
            "workflow declares no {role_singular} state"
        ))),
        many => Err(CliError::validation(format!(
            "ambiguous {action_label} state: workflow declares multiple {role_plural} ({}); specify one explicitly",
            many.join(", ")
        ))),
    }
}

fn format_state_list(states: &[String]) -> String {
    if states.is_empty() {
        "(none)".to_owned()
    } else {
        states.join(", ")
    }
}

fn resolve_entity_kind(headline: &Headline<'_>) -> Result<EntityKind, CliError> {
    let mut explicit = None;
    if let Some(drawer) = &headline.section.properties {
        for field in &drawer.entries {
            let base = field.name.as_str().trim_end_matches('+');
            if base.eq_ignore_ascii_case("EXP_TYPE") {
                if !field.name.as_str().eq_ignore_ascii_case("EXP_TYPE") || explicit.is_some() {
                    return Err(CliError::validation(
                        "ambiguous duplicate or additive EXP_TYPE property",
                    ));
                }
                explicit = Some(field.value.as_str());
            }
        }
    }
    match explicit {
        Some(raw) => EntityKind::parse(raw)
            .ok_or_else(|| CliError::validation(format!("unsupported EXP_TYPE: {raw:?}"))),
        None => Ok(if headline.keyword.is_some() {
            EntityKind::Task
        } else {
            EntityKind::Note
        }),
    }
}

fn check_supported_for_complete(headline: &Headline<'_>) -> Result<(), CliError> {
    if let Some(drawer) = &headline.section.properties {
        for field in &drawer.entries {
            let base = field.name.as_str().trim_end_matches('+');
            if base.eq_ignore_ascii_case("STYLE")
                && field
                    .value
                    .as_str()
                    .split_whitespace()
                    .any(|word| word.eq_ignore_ascii_case("habit"))
            {
                return Err(CliError::validation(
                    "habit tasks are not supported by complete",
                ));
            }
        }
    }
    for item in &headline.section.planning {
        if matches!(item.kind, PlanningKind::Scheduled | PlanningKind::Deadline)
            && timestamp_has_repeater(item.timestamp.as_str())
        {
            return Err(CliError::validation(
                "repeating tasks are not supported by complete",
            ));
        }
    }
    Ok(())
}

fn timestamp_has_repeater(raw: &str) -> bool {
    raw.split("--").any(|part| {
        let Some(inner) = part
            .trim()
            .strip_prefix('<')
            .and_then(|rest| rest.strip_suffix('>'))
        else {
            return false;
        };
        let Some(tail) = inner.get(10..) else {
            return false;
        };
        tail.split_whitespace()
            .any(|token| token.starts_with('+') || token.starts_with(".+"))
    })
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

    use super::{MutationReport, OutputFormat, timestamp_has_repeater, write_result};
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
