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
    let workflow = build_workflow(&before.workflow)?;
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

    let updated = append_task(source, before.headlines.len(), state_name, title, &id)?;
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
            WriteError::Io { .. } => CliError::uncertain(error.to_string()),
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

fn append_task(
    source: &str,
    before_headlines: usize,
    state: &str,
    title: &str,
    id: &str,
) -> Result<String, CliError> {
    if source.starts_with('\u{feff}') {
        return Err(CliError::validation(
            "cannot create a task in a file with a UTF-8 BOM",
        ));
    }
    if has_lone_cr(source) {
        return Err(CliError::validation(
            "cannot create a task in a file with lone CR line endings",
        ));
    }
    if source.lines().any(is_local_variables_line) {
        return Err(CliError::validation(
            "cannot create a task in a file with a # Local Variables: footer",
        ));
    }
    if title.trim().is_empty()
        || title.trim() != title
        || title.contains(['\r', '\n', '\0'])
        || title.starts_with("* ")
        || title.split([' ', '\t']).next() == Some("COMMENT")
        || title.starts_with("[#")
    {
        return Err(CliError::validation("invalid task title"));
    }
    let eol = eol_at_eof(source);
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
    if document.headlines.len() != before_headlines + 1 {
        return Err(CliError::validation(
            "created task was not parsed as a new headline",
        ));
    }
    let Some(created) = document.headlines.last() else {
        return Err(CliError::io("created task missing from parsed source"));
    };
    let has_expected_properties = created.section.properties.as_ref().is_some_and(|drawer| {
        matches!(
            drawer.entries.as_slice(),
            [first, second]
                if first.name.as_str() == "ID"
                    && first.value.as_str() == id
                    && second.name.as_str() == "EXP_TYPE"
                    && second.value.as_str() == "task"
        )
    });
    if created.level != 1
        || created.keyword.map(|value| value.as_str()) != Some(state)
        || created.title.as_str() != title
        || created.priority.is_some()
        || !created.tags.is_empty()
        || !has_expected_properties
    {
        return Err(CliError::validation(
            "title would be interpreted as another Org headline field",
        ));
    }
    Ok(output)
}

fn has_lone_cr(source: &str) -> bool {
    let bytes = source.as_bytes();
    bytes
        .iter()
        .enumerate()
        .any(|(index, &byte)| byte == b'\r' && bytes.get(index + 1) != Some(&b'\n'))
}

fn is_local_variables_line(line: &str) -> bool {
    let line = line.trim_start_matches([' ', '\t']);
    let line = line.strip_prefix('#').map_or(line, str::trim_start);
    line.trim_end().eq_ignore_ascii_case("Local Variables:")
}

fn eol_at_eof(source: &str) -> &'static str {
    match source.rfind('\n') {
        Some(pos) if pos > 0 && source.as_bytes()[pos - 1] == b'\r' => "\r\n",
        _ => "\n",
    }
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
