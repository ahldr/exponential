use std::{ffi::OsString, fs, io::Write, path::Path};

use exponential_core::{
    Command, DomainState, EntityKind, EntityType, NodeId, Workflow as CoreWorkflow,
    WorkflowDeclaration, apply,
};
use exponential_org::{
    FileRevision, Workflow as OrgWorkflow, WriteCoordinator, WriteError, diagnose, parse,
};
use serde::Serialize;
use uuid::Uuid;

use crate::{
    exit::CliError,
    files::FilesRequest,
    output::{self, OutputFormat},
    vault::LoadedVault,
};

#[derive(Serialize)]
pub struct CreateTaskReport {
    path: String,
    id: String,
    state: String,
    revision: String,
}

pub fn run(args: &[OsString]) -> Result<CreateTaskReport, CliError> {
    let text = |index: usize| {
        args[index]
            .to_str()
            .ok_or_else(|| CliError::validation("expected UTF-8 argument"))
    };
    let vault = Path::new(text(0)?);
    let lock_dir = Path::new(text(1)?);
    let requested_path = text(2)?;
    let expected_token = text(3)?;
    let state_name = text(4)?;
    let title = text(5)?;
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
    let path = relative_path.to_string_lossy().into_owned();
    let loaded = LoadedVault::open(&FilesRequest {
        vault: canonical_vault.clone(),
        excludes: Vec::new(),
    })?;
    let source = loaded
        .source(&path)
        .ok_or_else(|| CliError::validation(format!("Org file not found in vault: {path}")))?;
    if let Some(diagnostic) = diagnose(&[(&path, source)]).first() {
        return Err(CliError::validation(format!(
            "cannot create a task in {path}: {}",
            diagnostic.message
        )));
    }
    let revision = FileRevision::from_bytes(source.as_bytes());
    if revision.to_string() != expected_token {
        return Err(CliError::conflict(format!(
            "{path} changed; inspect the source again"
        )));
    }

    let workflow = build_workflow(&parse(source).workflow)?;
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

    let updated = append_task(source, state_name, title, &id)?;
    let revision = WriteCoordinator::new(canonical_locks)
        .write_checked_with_metadata_guard(
            &canonical_vault.join(relative_path),
            revision,
            updated.as_bytes(),
        )
        .map_err(|error| match error {
            WriteError::StaleRevision { .. } | WriteError::PendingMove { .. } => {
                CliError::conflict(error.to_string())
            }
            _ => CliError::io(error.to_string()),
        })?;
    Ok(CreateTaskReport {
        path,
        id,
        state: state_name.to_owned(),
        revision: revision.to_string(),
    })
}

fn build_workflow(workflow: &OrgWorkflow<'_>) -> Result<CoreWorkflow, CliError> {
    let (active, terminal) = match workflow {
        OrgWorkflow::Default => (vec!["TODO".to_owned()], vec!["DONE".to_owned()]),
        OrgWorkflow::Declared(keywords) => {
            let (mut active, mut terminal) = (Vec::new(), Vec::new());
            for keyword in keywords {
                let values = if keyword.terminal {
                    &mut terminal
                } else {
                    &mut active
                };
                values.push(keyword.name.as_str().to_owned());
            }
            (active, terminal)
        }
        OrgWorkflow::Unsupported => {
            return Err(CliError::validation(
                "file has an unsupported or ambiguous workflow declaration",
            ));
        }
    };
    CoreWorkflow::new(WorkflowDeclaration { active, terminal })
        .map_err(|error| CliError::validation(format!("invalid workflow declaration: {error:?}")))
}

fn append_task(source: &str, state: &str, title: &str, id: &str) -> Result<String, CliError> {
    if title.trim().is_empty()
        || title.trim() != title
        || title.contains(['\r', '\n', '\0'])
        || title.starts_with("* ")
        || title.starts_with("COMMENT ")
        || (title.starts_with("[#")
            && title
                .as_bytes()
                .get(2)
                .is_some_and(|byte| matches!(byte, b'A' | b'B' | b'C'))
            && title.as_bytes().get(3) == Some(&b']'))
    {
        return Err(CliError::validation("invalid task title"));
    }
    let eol = if source.contains("\r\n") {
        if source.replace("\r\n", "").contains('\n') {
            return Err(CliError::validation(
                "cannot create a task in a file with mixed line endings",
            ));
        }
        "\r\n"
    } else {
        "\n"
    };
    let mut output = source.to_owned();
    if !output.is_empty() && !output.ends_with(eol) {
        output.push_str(eol);
    }
    output.push_str("* ");
    output.push_str(state);
    output.push(' ');
    output.push_str(title);
    output.push_str(eol);
    output.push_str(":PROPERTIES:");
    output.push_str(eol);
    output.push_str(":ID: ");
    output.push_str(id);
    output.push_str(eol);
    output.push_str(":EXP_TYPE: task");
    output.push_str(eol);
    output.push_str(":END:");
    output.push_str(eol);
    let document = parse(&output);
    let Some(created) = document.headlines.last() else {
        return Err(CliError::io("created task missing from parsed source"));
    };
    if created.keyword.map(|value| value.as_str()) != Some(state)
        || created.title.as_str() != title
        || created.priority.is_some()
        || !created.tags.is_empty()
    {
        return Err(CliError::validation(
            "title would be interpreted as another Org headline field",
        ));
    }
    Ok(output)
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
