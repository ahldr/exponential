use std::{
    ffi::OsString,
    io::Write,
    path::{Path, PathBuf},
};

use exponential_core::{Command, DomainState, EntityKind, EntityType, NodeId, apply};
use exponential_org::{FileRevision, WriteCoordinator, diagnose, parse};
use serde::Serialize;
use uuid::Uuid;

use crate::{
    exit::CliError,
    files::FilesRequest,
    history::{History, RecordedFile},
    output::{self, OutputFormat},
    vault::LoadedVault,
};

#[derive(Serialize)]
pub struct CreateTaskReport {
    path: String,
    id: String,
    state: String,
    revision: String,
    actor: &'static str,
    actor_label: Option<&'static str>,
}

pub fn run(args: &[OsString], excludes: &[PathBuf]) -> Result<CreateTaskReport, CliError> {
    let vault = Path::new(&args[0]);
    let lock_dir = Path::new(&args[1]);
    let text = |index: usize| {
        args[index]
            .to_str()
            .ok_or_else(|| CliError::validation("expected UTF-8 argument"))
    };
    let requested_path = text(2)?;
    let expected_token = text(3)?;
    let state_name = text(4)?;
    let title = text(5)?;
    let (canonical_vault, canonical_locks) = crate::coord::resolve_write_dirs(vault, lock_dir)?;

    let relative_path = Path::new(requested_path);
    if relative_path.is_absolute()
        || relative_path
            .components()
            .any(|component| !matches!(component, std::path::Component::Normal(_)))
        || relative_path
            .extension()
            .is_none_or(|extension| extension != "org")
    {
        return Err(CliError::validation(
            "FILE must be a discovered vault-relative .org path",
        ));
    }
    crate::files::ensure_not_excluded(relative_path, excludes)?;
    let path = relative_path.to_string_lossy().into_owned();
    let coordinator = WriteCoordinator::new(&canonical_locks).with_vault_root(&canonical_vault);
    let writer = crate::coord::lock_writer(&coordinator, &canonical_vault, &canonical_locks)?;
    let loaded = LoadedVault::open(&FilesRequest {
        vault: canonical_vault.clone(),
        excludes: excludes.to_vec(),
    })?;
    let source = loaded
        .source(&path)
        .ok_or_else(|| CliError::validation(format!("Org file not found in vault: {path}")))?;
    let revision = FileRevision::from_bytes(source.as_bytes());
    if revision.to_string() != expected_token {
        return Err(CliError::conflict(format!(
            "{path} changed; inspect the source again"
        )));
    }
    if let Some(diagnostic) = diagnose(&[(&path, source)]).first() {
        return Err(CliError::validation(format!(
            "cannot create a task in {path}: {}",
            diagnostic.message
        )));
    }

    let before = parse(source);
    let workflow = crate::mutate::build_workflow(&before.workflow)?;
    let state = workflow
        .recognize(state_name)
        .filter(|state| !state.is_terminal())
        .ok_or_else(|| {
            CliError::validation(format!(
                "state {state_name:?} is not a declared active workflow state"
            ))
        })?;
    let id = Uuid::now_v7().to_string();
    let target = NodeId::parse(id.clone())
        .map_err(|error| CliError::validation(format!("invalid generated ID: {error:?}")))?;
    if !loaded
        .index()
        .nodes_by_id(&id)
        .map_err(|error| loaded.map_index_error(error))?
        .is_empty()
    {
        return Err(CliError::conflict(
            "generated task ID already exists; retry the command",
        ));
    }
    let command = Command::CreateNode {
        id: target.into(),
        title: title.to_owned(),
        entity_type: EntityType::new(EntityKind::Task, Some(state.clone()))
            .map_err(|error| CliError::validation(format!("invalid task type: {error:?}")))?,
        parent: None,
    };
    command
        .validate()
        .map_err(|error| CliError::validation(format!("invalid command: {error:?}")))?;
    let mut domain = DomainState::default();
    let result = apply(&mut domain, &workflow, command)
        .map_err(|error| CliError::validation(format!("cannot create task: {error:?}")))?;
    if result.changes.len() != 1 {
        return Err(CliError::io("unexpected domain result for task creation"));
    }

    let updated = exponential_org::append_task(source, state_name, title, &id)
        .map_err(|error| CliError::validation(error.to_string()))?;
    let mut history = History::open(&canonical_locks, &canonical_vault)?;
    let new_revision = coordinator
        .write_durable_with_metadata_guard_locked(
            &writer,
            &canonical_vault.join(relative_path),
            revision,
            updated.as_bytes(),
        )
        .map_err(crate::coord::write_error)?;
    if let Err(error) = history.record(
        vec![RecordedFile::new(
            path.clone(),
            source.to_owned(),
            updated,
            revision,
            new_revision,
        )],
        None,
    ) {
        return Err(CliError::uncertain(format!(
            "task creation committed but history could not be saved: {}; inspect before retrying",
            error.message()
        )));
    }
    Ok(CreateTaskReport {
        path,
        id,
        state: state_name.to_owned(),
        revision: new_revision.to_string(),
        actor: "exp-cli",
        actor_label: None,
    })
}

pub fn write_result(
    writer: &mut impl Write,
    format: OutputFormat,
    vault: &std::ffi::OsStr,
    report: &CreateTaskReport,
) -> Result<(), CliError> {
    let result = match format {
        OutputFormat::Human => writeln!(
            writer,
            "{}: {} ({}, revision: {})",
            report.path, report.id, report.state, report.revision
        )
        .map_err(|error| CliError::io(format!("cannot report task creation: {error}"))),
        OutputFormat::Json => output::write_success(writer, "create-task", report),
    };
    result
        .and_then(|()| {
            writer
                .flush()
                .map_err(|error| CliError::io(error.to_string()))
        })
        .map_err(|error| {
            CliError::committed_output(format!(
                "task committed to {:?}; revision: {}; output failed: {}; inspect before retrying",
                Path::new(vault).join(&report.path),
                report.revision,
                error.message()
            ))
        })
}
