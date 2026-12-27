use std::{
    collections::HashSet,
    ffi::OsString,
    fs,
    io::Write,
    path::{Component, Path, PathBuf},
};

use exponential_index::{IndexError, IndexedNode};
use exponential_org::{
    FileRevision, TEMPLATE_FILE, TemplateDefinition, TemplateError, TemplateKind, Workflow,
    WriteCoordinator, diagnose, instance_template, parse, parse_template_file,
};
use serde::Serialize;
use uuid::Uuid;

use crate::{
    exit::CliError,
    files::FilesRequest,
    history::{History, RecordedFile},
    output::{self, OutputFormat},
    vault::LoadedVault,
};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TemplateValidateRequest {
    pub files: FilesRequest,
    pub selector: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TemplatePreviewRequest {
    pub files: FilesRequest,
    pub template: String,
    pub file: String,
    pub title: String,
    pub state: Option<String>,
}

#[derive(Serialize)]
pub struct TemplateValidateReport {
    path: String,
    templates: Vec<TemplateSummary>,
}

#[derive(Clone, Serialize)]
struct TemplateSummary {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    key: Option<String>,
    kind: &'static str,
    title: String,
    line: usize,
    node_count: usize,
    link_count: usize,
    payload_bytes: usize,
}

#[derive(Serialize)]
pub struct TemplatePlanReport {
    template_path: String,
    template: TemplateSummary,
    destination: String,
    title: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    state: Option<String>,
    created: Vec<CreatedNode>,
    rewritten_links: Vec<RewrittenLink>,
    edit: EditRecord,
    before_revision: String,
    after_revision: String,
    before_bytes: usize,
    after_bytes: usize,
}

#[derive(Serialize)]
struct CreatedNode {
    id: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    old_id: Option<String>,
    title: String,
    kind: String,
    line: usize,
}

#[derive(Serialize)]
struct RewrittenLink {
    from: String,
    to: String,
    line: usize,
}

#[derive(Serialize)]
struct EditRecord {
    path: String,
    byte_start: usize,
    byte_end: usize,
    removed: String,
    inserted: String,
    line: usize,
}

struct PreparedPlan {
    destination_path: PathBuf,
    before_revision: FileRevision,
    updated: Vec<u8>,
    report: TemplatePlanReport,
}

pub fn validate(request: &TemplateValidateRequest) -> Result<TemplateValidateReport, CliError> {
    let loaded = LoadedVault::open(&request.files)?;
    let definitions = load_templates(&loaded)?;
    let selected = match &request.selector {
        Some(selector) => vec![resolve_template(&definitions, selector)?.clone()],
        None => definitions,
    };
    Ok(TemplateValidateReport {
        path: TEMPLATE_FILE.to_owned(),
        templates: selected.iter().map(summary).collect(),
    })
}

pub fn preview(request: &TemplatePreviewRequest) -> Result<TemplatePlanReport, CliError> {
    let loaded = LoadedVault::open(&request.files)?;
    let plan = build_plan(
        &loaded,
        &request.files.excludes,
        &request.template,
        &request.file,
        &request.title,
        request.state.as_deref(),
        None,
    )?;
    Ok(plan.report)
}

pub fn instantiate(
    args: &[OsString],
    excludes: &[PathBuf],
) -> Result<TemplatePlanReport, CliError> {
    let vault = Path::new(&args[0]);
    let lock_dir = Path::new(&args[1]);
    let text = |index: usize| {
        args.get(index)
            .and_then(|value| value.to_str())
            .ok_or_else(|| CliError::validation("expected UTF-8 argument"))
    };
    let selector = text(2)?;
    let file = text(3)?;
    let expected = text(4)?;
    let title = text(5)?;
    let state = if args.len() > 6 { Some(text(6)?) } else { None };
    if state == Some("") {
        return Err(CliError::validation("state must not be empty"));
    }
    let normalized_destination = normalize_destination(file)?;
    crate::files::ensure_not_excluded(Path::new(&normalized_destination), excludes)?;
    let (canonical_vault, canonical_locks) = crate::coord::resolve_write_dirs(vault, lock_dir)?;
    let coordinator = WriteCoordinator::new(&canonical_locks).with_vault_root(&canonical_vault);
    let writer = crate::coord::lock_writer(&coordinator, &canonical_vault, &canonical_locks)?;
    let loaded = LoadedVault::open(&FilesRequest {
        vault: canonical_vault.clone(),
        excludes: excludes.to_vec(),
    })?;
    let plan = build_plan(
        &loaded,
        excludes,
        selector,
        file,
        title,
        state,
        Some(expected),
    )?;
    let before_source = fs::read_to_string(canonical_vault.join(&plan.destination_path))
        .map_err(|error| CliError::io(format!("cannot read template destination: {error}")))?;
    let after_source = std::str::from_utf8(&plan.updated)
        .map_err(|_| CliError::io("template instantiation produced non-UTF-8 bytes"))?
        .to_owned();
    let mut history = History::open(&canonical_locks, &canonical_vault)?;
    let new_revision = coordinator
        .write_durable_with_metadata_guard_locked(
            &writer,
            &canonical_vault.join(&plan.destination_path),
            plan.before_revision,
            &plan.updated,
        )
        .map_err(crate::coord::write_error)?;
    let mut report = plan.report;
    let revision = new_revision.to_string();
    if revision != report.after_revision {
        return Err(CliError::uncertain(format!(
            "template instantiation committed with unexpected revision {revision}; inspect {} before retrying",
            report.destination
        )));
    }
    report.after_revision = revision;
    if let Err(error) = history.record(
        vec![RecordedFile::new(
            report.destination.clone(),
            before_source,
            after_source,
            plan.before_revision,
            new_revision,
        )],
        None,
    ) {
        return Err(CliError::uncertain(format!(
            "template instantiation committed but history could not be saved: {}; inspect before retrying",
            error.message()
        )));
    }
    Ok(report)
}

fn build_plan(
    loaded: &LoadedVault,
    excludes: &[PathBuf],
    selector: &str,
    requested_path: &str,
    title: &str,
    state: Option<&str>,
    expected_revision: Option<&str>,
) -> Result<PreparedPlan, CliError> {
    let path = normalize_destination(requested_path)?;
    crate::files::ensure_not_excluded(Path::new(&path), excludes)?;
    let definitions = load_templates(loaded)?;
    let definition = resolve_template(&definitions, selector)?;
    if path == TEMPLATE_FILE {
        return Err(CliError::validation(format!(
            "cannot instantiate a template into {TEMPLATE_FILE}; choose another destination file"
        )));
    }
    let source = loaded
        .source(&path)
        .ok_or_else(|| CliError::validation(format!("Org file not found in vault: {path}")))?;
    let before_revision = FileRevision::from_bytes(source.as_bytes());
    if let Some(expected) = expected_revision
        && before_revision.to_string() != expected
    {
        return Err(CliError::conflict(format!(
            "{path} changed; inspect the source again"
        )));
    }
    check_destination_source(&path, source)?;
    if let Some(diagnostic) = diagnose(&[(&path, source)]).first() {
        return Err(CliError::validation(format!(
            "cannot instantiate template into {path}: {}",
            diagnostic.message
        )));
    }
    let destination_doc = parse(source);
    if matches!(destination_doc.workflow, Workflow::Unsupported) {
        return Err(CliError::validation(
            "destination file has an unsupported or ambiguous workflow declaration",
        ));
    }

    let mut forbidden: HashSet<String> = definitions
        .iter()
        .map(|template| template.id.clone())
        .collect();
    forbidden.extend(collect_forbidden_vault_ids(loaded.index().all_nodes())?);
    let mut allocate = || allocate_unique_id(&mut forbidden, || Uuid::now_v7().to_string());
    let instanced = instance_template(
        definition,
        &destination_doc.workflow,
        &path,
        title,
        state,
        &mut allocate,
    )
    .map_err(template_error)?;

    let eol = eol_at_eof(source);
    let separator = if source.is_empty() || source.ends_with('\n') {
        ""
    } else {
        eol
    };
    let insert_offset = source.len();
    let inserted = format!("{separator}{}", instanced.payload);
    let updated = format!("{source}{inserted}");
    let payload_offset = insert_offset + separator.len();
    let updated_doc = parse(&updated);
    let expected_headlines = destination_doc.headlines.len() + instanced.nodes.len();
    if updated_doc.headlines.len() != expected_headlines {
        return Err(CliError::validation(format!(
            "instantiated template would change the outline layout of {path}"
        )));
    }
    if let Some(diagnostic) = diagnose(&[(&path, &updated)]).first() {
        return Err(CliError::validation(format!(
            "instantiated template would make {path} malformed at byte {}: {}",
            diagnostic.source.start, diagnostic.message
        )));
    }
    let inserted_root = updated_doc
        .headlines
        .iter()
        .find(|headline| headline.source.span().start == payload_offset)
        .ok_or_else(|| {
            CliError::validation(format!(
                "instantiated template root was not parsed as a new headline in {path}"
            ))
        })?;
    if inserted_root.level != 1 || inserted_root.parent.is_some() {
        return Err(CliError::validation(format!(
            "instantiated template root must be a top-level headline in {path}"
        )));
    }
    match definition.kind {
        TemplateKind::Task => {
            if inserted_root.keyword.map(|keyword| keyword.as_str()) != instanced.state.as_deref()
                || property_value(&inserted_root.section, "EXP_TYPE") != Some("task")
            {
                return Err(CliError::validation(format!(
                    "instantiated task template did not produce an active task in {path}"
                )));
            }
        }
        TemplateKind::Project => {
            if property_value(&inserted_root.section, "EXP_TYPE") != Some("project") {
                return Err(CliError::validation(format!(
                    "project template did not produce a project in {path}"
                )));
            }
        }
        TemplateKind::Note => {
            if inserted_root.keyword.is_some()
                || property_value(&inserted_root.section, "EXP_TYPE")
                    .is_some_and(|kind| kind != "note")
            {
                return Err(CliError::validation(format!(
                    "note template did not produce a note in {path}"
                )));
            }
        }
    }
    let updated_ids: Vec<&str> = updated_doc
        .headlines
        .iter()
        .filter_map(|headline| {
            headline
                .section
                .properties
                .as_ref()?
                .entries
                .iter()
                .find(|entry| entry.name.as_str().eq_ignore_ascii_case("ID"))
                .map(|entry| entry.value.as_str())
        })
        .collect();
    for node in &instanced.nodes {
        if updated_ids
            .iter()
            .filter(|id| **id == node.id.as_str())
            .count()
            != 1
        {
            return Err(CliError::validation(format!(
                "instantiated node ID {} is missing or duplicated in {path}",
                node.id
            )));
        }
    }
    let after_revision = FileRevision::from_bytes(updated.as_bytes());
    let report = TemplatePlanReport {
        template_path: TEMPLATE_FILE.to_owned(),
        template: summary(definition),
        destination: path.clone(),
        title: title.to_owned(),
        state: instanced.state,
        created: instanced
            .nodes
            .iter()
            .map(|node| CreatedNode {
                id: node.id.clone(),
                old_id: node.old_id.clone(),
                title: node.title.clone(),
                kind: node.kind.clone(),
                line: node.line,
            })
            .collect(),
        rewritten_links: instanced
            .links
            .iter()
            .map(|link| RewrittenLink {
                from: link.from.clone(),
                to: link.to.clone(),
                line: link.line,
            })
            .collect(),
        edit: EditRecord {
            path: path.clone(),
            byte_start: insert_offset,
            byte_end: insert_offset,
            removed: String::new(),
            inserted,
            line: source.bytes().filter(|&byte| byte == b'\n').count() + 1,
        },
        before_revision: before_revision.to_string(),
        after_revision: after_revision.to_string(),
        before_bytes: source.len(),
        after_bytes: updated.len(),
    };
    Ok(PreparedPlan {
        destination_path: PathBuf::from(path),
        before_revision,
        updated: updated.into_bytes(),
        report,
    })
}

fn collect_forbidden_vault_ids(
    nodes: Result<Vec<IndexedNode>, IndexError>,
) -> Result<Vec<String>, CliError> {
    match nodes {
        Ok(nodes) => Ok(nodes.into_iter().filter_map(|node| node.id).collect()),
        Err(error) => Err(CliError::io(format!(
            "cannot inspect indexed vault IDs: {error}"
        ))),
    }
}

fn allocate_unique_id(
    forbidden: &mut HashSet<String>,
    mut next_id: impl FnMut() -> String,
) -> String {
    loop {
        let id = next_id();
        if forbidden.insert(id.clone()) {
            return id;
        }
    }
}

fn load_templates(loaded: &LoadedVault) -> Result<Vec<TemplateDefinition>, CliError> {
    let source = loaded.source(TEMPLATE_FILE).ok_or_else(|| {
        CliError::validation(format!("template file not found in vault: {TEMPLATE_FILE}"))
    })?;
    parse_template_file(TEMPLATE_FILE, source).map_err(template_error)
}

fn resolve_template<'a>(
    definitions: &'a [TemplateDefinition],
    selector: &str,
) -> Result<&'a TemplateDefinition, CliError> {
    if selector.is_empty() {
        return Err(CliError::validation(
            "template ID or EXP_KEY must not be empty",
        ));
    }
    let matches: Vec<&TemplateDefinition> = definitions
        .iter()
        .filter(|template| template.id == selector || template.key.as_deref() == Some(selector))
        .collect();
    match matches.len() {
        0 => Err(CliError::validation(format!(
            "template not found in {TEMPLATE_FILE}: {selector}"
        ))),
        1 => Ok(matches[0]),
        _ => {
            let locations: Vec<String> = matches
                .iter()
                .map(|template| format!("{TEMPLATE_FILE}:{} ({:?})", template.line, template.title))
                .collect();
            Err(CliError::validation(format!(
                "ambiguous template selector {selector:?}: {}",
                locations.join(", ")
            )))
        }
    }
}

fn summary(definition: &TemplateDefinition) -> TemplateSummary {
    TemplateSummary {
        id: definition.id.clone(),
        key: definition.key.clone(),
        kind: definition.kind.as_str(),
        title: definition.title.clone(),
        line: definition.line,
        node_count: definition.node_count,
        link_count: definition.link_count,
        payload_bytes: definition.payload.len(),
    }
}

fn template_error(error: TemplateError) -> CliError {
    CliError::validation(error.to_string())
}

fn normalize_destination(requested: &str) -> Result<String, CliError> {
    let relative = Path::new(requested);
    if relative.is_absolute()
        || relative
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
        || relative
            .extension()
            .is_none_or(|extension| extension != "org")
    {
        return Err(CliError::validation(
            "FILE must be a discovered vault-relative .org path",
        ));
    }
    let normalized: PathBuf = relative.components().collect();
    Ok(normalized.to_string_lossy().replace('\\', "/"))
}

fn check_destination_source(path: &str, source: &str) -> Result<(), CliError> {
    if source.starts_with('\u{feff}') {
        return Err(CliError::validation(format!(
            "cannot instantiate template into {path}: file contains a UTF-8 BOM"
        )));
    }
    if has_lone_cr(source) {
        return Err(CliError::validation(format!(
            "cannot instantiate template into {path}: file contains lone CR line endings"
        )));
    }
    if source.lines().any(|line| {
        let trimmed = line.trim_start_matches([' ', '\t']);
        let trimmed = trimmed.strip_prefix('#').map_or(trimmed, str::trim_start);
        trimmed.trim_end().eq_ignore_ascii_case("Local Variables:")
    }) {
        return Err(CliError::validation(format!(
            "cannot instantiate template into {path}: file contains a Local Variables footer"
        )));
    }
    Ok(())
}

fn has_lone_cr(source: &str) -> bool {
    let bytes = source.as_bytes();
    bytes
        .iter()
        .enumerate()
        .any(|(index, &byte)| byte == b'\r' && bytes.get(index + 1) != Some(&b'\n'))
}

fn eol_at_eof(source: &str) -> &'static str {
    match source.rfind('\n') {
        Some(pos) if pos > 0 && source.as_bytes()[pos - 1] == b'\r' => "\r\n",
        _ => "\n",
    }
}

fn property_value<'a>(section: &'a exponential_org::Section<'a>, name: &str) -> Option<&'a str> {
    section
        .properties
        .as_ref()?
        .entries
        .iter()
        .find(|entry| entry.name.as_str().eq_ignore_ascii_case(name))
        .map(|entry| entry.value.as_str())
}

pub fn write_validate_result(
    writer: &mut impl Write,
    format: OutputFormat,
    report: &TemplateValidateReport,
) -> Result<(), CliError> {
    match format {
        OutputFormat::Human => {
            for template in &report.templates {
                writeln!(
                    writer,
                    "{}:{} {} {} ({:?}) nodes={} links={} bytes={}",
                    report.path,
                    template.line,
                    template.kind,
                    template.id,
                    template.title,
                    template.node_count,
                    template.link_count,
                    template.payload_bytes
                )
                .map_err(|error| CliError::io(format!("cannot report templates: {error}")))?;
            }
            if report.templates.is_empty() {
                writeln!(writer, "{}: no templates", report.path)
                    .map_err(|error| CliError::io(format!("cannot report templates: {error}")))?;
            }
            Ok(())
        }
        OutputFormat::Json => output::write_success(writer, "template-validate", report),
    }
}

#[derive(Serialize)]
struct AttributedTemplatePlanReport<'a> {
    #[serde(flatten)]
    report: &'a TemplatePlanReport,
    actor: &'static str,
    actor_label: Option<&'static str>,
}

pub fn write_plan_result(
    writer: &mut impl Write,
    format: OutputFormat,
    command: &'static str,
    report: &TemplatePlanReport,
    committed: bool,
) -> Result<(), CliError> {
    let result = match format {
        OutputFormat::Human => {
            let mut write_human = || -> Result<(), CliError> {
                writeln!(
                    writer,
                    "{} {} template {} -> {} (revision: {})",
                    command,
                    report.template.kind,
                    report.template.id,
                    report.destination,
                    report.after_revision
                )
                .map_err(|error| CliError::io(format!("cannot report template plan: {error}")))?;
                for node in &report.created {
                    writeln!(writer, "  id {} {}", node.id, node.title).map_err(|error| {
                        CliError::io(format!("cannot report template plan: {error}"))
                    })?;
                }
                for link in &report.rewritten_links {
                    writeln!(writer, "  link {} -> {}", link.from, link.to).map_err(|error| {
                        CliError::io(format!("cannot report template plan: {error}"))
                    })?;
                }
                write!(writer, "{}", report.edit.inserted)
                    .map_err(|error| CliError::io(format!("cannot report template plan: {error}")))
            };
            write_human()
        }
        OutputFormat::Json if committed => output::write_success(
            writer,
            command,
            &AttributedTemplatePlanReport {
                report,
                actor: "exp-cli",
                actor_label: None,
            },
        ),
        OutputFormat::Json => output::write_success(writer, command, report),
    };
    result
        .and_then(|()| {
            writer
                .flush()
                .map_err(|error| CliError::io(error.to_string()))
        })
        .map_err(|error| {
            if committed {
                CliError::committed_output(format!(
                    "template instantiation committed at {:?}; revision: {}; output failed: {}; inspect before retrying",
                    PathBuf::from(&report.destination),
                    report.after_revision,
                    error.message()
                ))
            } else {
                error
            }
        })
}

#[cfg(test)]
mod tests {
    use std::{
        ffi::OsString,
        fs,
        os::unix::fs::DirBuilderExt,
        path::{Path, PathBuf},
        time::{SystemTime, UNIX_EPOCH},
    };

    use super::{collect_forbidden_vault_ids, instantiate};
    use crate::exit::ExitStatus;
    use exponential_index::IndexError;
    use exponential_org::FileRevision;

    fn encode_write_journal(entries: &[(&Path, &[u8], &[u8])]) -> Vec<u8> {
        let mut out = b"EXPWRITE1\n".to_vec();
        out.extend_from_slice(&(entries.len() as u32).to_be_bytes());
        for (path, before, after) in entries {
            let path = path.to_str().unwrap().as_bytes();
            out.extend_from_slice(&(path.len() as u32).to_be_bytes());
            out.extend_from_slice(path);
            out.extend_from_slice(&(before.len() as u32).to_be_bytes());
            out.extend_from_slice(before);
            out.extend_from_slice(&(after.len() as u32).to_be_bytes());
            out.extend_from_slice(after);
        }
        out
    }

    #[test]
    fn index_failure_propagates_as_io_error() {
        let error = collect_forbidden_vault_ids(Err(IndexError::AmbiguousId("unavailable".into())))
            .unwrap_err();
        assert_eq!(error.status(), ExitStatus::Io);
        assert!(error.message().contains("cannot inspect indexed vault IDs"));
        assert!(error.message().contains("unavailable"));
    }

    #[test]
    fn excluded_destination_rejects_before_locking_or_journal_recovery() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "exp-template-excludes-{}-{nonce}",
            std::process::id()
        ));
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(root.join("vault"))
            .unwrap();
        fs::DirBuilder::new()
            .mode(0o700)
            .create(root.join("locks"))
            .unwrap();
        let vault = fs::canonicalize(root.join("vault")).unwrap();
        let locks = fs::canonicalize(root.join("locks")).unwrap();
        let before = "* TODO Existing\n:PROPERTIES:\n:ID: task-1\n:END:\n";
        let after = "* TODO Recovered\n:PROPERTIES:\n:ID: task-1\n:END:\n";
        fs::write(vault.join("tasks.org"), before).unwrap();
        fs::create_dir(vault.join("secret")).unwrap();
        let secret = "#+TITLE: Secret\n* TODO Hidden\n";
        fs::write(vault.join("secret/a.org"), secret).unwrap();
        let templates = concat!(
            "#+TITLE: Templates\n",
            "* Task template\n",
            ":PROPERTIES:\n",
            ":ID: tpl-exclude\n",
            ":EXP_TYPE: note\n",
            ":EXP_TEMPLATE: task\n",
            ":END:\n",
            "#+BEGIN_EXAMPLE\n",
            "* TODO Template body\n",
            ":PROPERTIES:\n",
            ":ID: tpl-root\n",
            ":END:\n",
            "#+END_EXAMPLE\n",
        );
        fs::write(vault.join("templates.org"), templates).unwrap();
        let journal = locks.join("write.journal");
        let journal_bytes = encode_write_journal(&[(
            &vault.join("tasks.org"),
            before.as_bytes(),
            after.as_bytes(),
        )]);
        fs::write(&journal, &journal_bytes).unwrap();
        let secret_revision = FileRevision::from_bytes(secret.as_bytes()).to_string();
        let args = vec![
            OsString::from(vault.as_os_str()),
            OsString::from(locks.as_os_str()),
            OsString::from("tpl-exclude"),
            OsString::from("secret/a.org"),
            OsString::from(secret_revision),
            OsString::from("Blocked"),
        ];
        let error = match instantiate(&args, &[PathBuf::from("secret")]) {
            Ok(_) => panic!("excluded destination should be rejected"),
            Err(error) => error,
        };
        assert_eq!(error.status(), ExitStatus::Validation);
        assert!(error.message().contains("excluded"), "{}", error.message());
        assert_eq!(
            fs::read(vault.join("tasks.org")).unwrap(),
            before.as_bytes()
        );
        assert_eq!(fs::read(&journal).unwrap(), journal_bytes);
        let mut lock_entries: Vec<String> = fs::read_dir(&locks)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        lock_entries.sort();
        assert_eq!(lock_entries, vec!["write.journal"]);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn allocate_unique_id_records_generated_ids_in_forbidden_set() {
        let mut forbidden: super::HashSet<String> = ["existing-1".to_owned()].into_iter().collect();
        let mut candidates = ["existing-1", "dup-1", "dup-1", "fresh-2"].into_iter();
        let mut next_id = || candidates.next().unwrap().to_owned();

        let first = super::allocate_unique_id(&mut forbidden, &mut next_id);
        let second = super::allocate_unique_id(&mut forbidden, &mut next_id);
        assert_eq!(first, "dup-1");
        assert_eq!(second, "fresh-2");
        assert!(forbidden.contains("dup-1"));
        assert!(forbidden.contains("fresh-2"));
    }
}
