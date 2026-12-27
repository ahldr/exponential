use std::{
    collections::BTreeMap,
    ffi::OsString,
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

use exponential_commands::{
    ApplyError, CommandError, MAX_BATCH_ITEMS, Plan, Snapshot, execute, is_command_method,
    is_cross_file_move, parse_spec, plan_in_snapshot, precheck_spec, preview as preview_command,
    response_files, translate_offsets,
};
use exponential_index::VaultConfig;
use exponential_org::{
    RecordedMove as OrgRecordedMove, WriteCoordinator, WriteError, read_revision,
};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use crate::{
    exit::{CliError, ExitStatus},
    history::{History, HistoryEntry, RecordedFile, RecordedMove},
    output::{self, OutputFormat},
};

const MAX_BATCH_INPUT_BYTES: usize = 1024 * 1024;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PreviewRequest {
    pub vault: PathBuf,
    pub method: String,
    pub params: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BatchItemInput {
    method: String,
    params: Value,
}

pub fn preview(request: &PreviewRequest) -> Result<Value, CliError> {
    let vault = fs::canonicalize(&request.vault).map_err(|error| {
        CliError::io(format!(
            "cannot resolve vault {}: {error}",
            request.vault.display()
        ))
    })?;
    let params = parse_params(request.params.as_deref())?;
    let spec = parse_spec(&request.method, Some(params)).map_err(map_command_error)?;
    preview_command(&VaultConfig::new(vault), &spec).map_err(map_command_error)
}

pub fn write_preview(
    writer: &mut impl Write,
    format: OutputFormat,
    report: &Value,
) -> Result<(), CliError> {
    let result = match format {
        OutputFormat::Human => write_preview_human(writer, report),
        OutputFormat::Json => output::write_success(writer, "preview", report),
    };
    result.and_then(|()| {
        writer
            .flush()
            .map_err(|error| CliError::io(format!("cannot write preview: {error}")))
    })
}

pub fn apply(
    args: &[OsString],
    writer: &mut impl Write,
    format: OutputFormat,
) -> Result<(), CliError> {
    let vault_path = Path::new(&args[0]);
    let lock_path = Path::new(&args[1]);
    let method = text_arg(args, 2)?;
    let params = parse_params(Some(text_arg(args, 3)?))?;
    let spec = parse_spec(method, Some(params)).map_err(map_command_error)?;
    let (vault_root, lock_dir, config, coordinator) = open_write_context(vault_path, lock_path)?;
    coordinator
        .recover_pending_batch_write()
        .map_err(map_write_error)?;
    let mut plan = exponential_commands::plan(&config, &spec).map_err(map_command_error)?;
    let changed = plan.changed();
    let mut history = changed
        .then(|| History::open(&lock_dir, &vault_root))
        .transpose()?;
    let execute_result = execute(&mut plan, &coordinator, &config);
    execute_result.map_err(map_apply_error)?;
    let undo_token = match history.as_mut() {
        Some(history) if changed => {
            let (files, move_operation) = plan_history(&plan);
            history.record(files, move_operation).map_err(|error| {
                CliError::uncertain(format!(
                    "mutation committed but history could not be saved: {}; inspect the vault before retrying",
                    error.message()
                ))
            })?
        }
        _ => None,
    };
    let report = apply_report(&plan, undo_token);
    write_apply_result(
        writer,
        format,
        "apply",
        &report,
        changed,
        &plan
            .files
            .iter()
            .map(|file| file.path.clone())
            .collect::<Vec<_>>(),
    )
}

pub fn batch(
    args: &[OsString],
    writer: &mut impl Write,
    format: OutputFormat,
) -> Result<ExitStatus, CliError> {
    let vault_path = Path::new(&args[0]);
    let lock_path = Path::new(&args[1]);
    let raw_items = read_batch_input(text_arg(args, 2)?)?;
    let items = parse_batch_items(&raw_items)?;
    let mut specs = Vec::with_capacity(items.len());
    for item in &items {
        if !is_command_method(&item.method) {
            return Err(CliError::validation(format!(
                "unregistered command method: {}",
                item.method
            )));
        }
        specs.push(parse_spec(&item.method, Some(item.params.clone())).map_err(map_command_error)?);
    }
    let (vault_root, lock_dir, config, coordinator) = open_write_context(vault_path, lock_path)?;
    coordinator
        .recover_pending_batch_write()
        .map_err(map_write_error)?;
    let mut snapshot = Snapshot::load(&config).map_err(map_command_error)?;
    let base_revisions = snapshot.base_revisions();
    if specs.len() > 1 && specs.iter().any(|spec| is_cross_file_move(&snapshot, spec)) {
        return Err(CliError::validation(
            "batch cannot combine a potentially cross-file move with other items",
        ));
    }
    let mut history = History::open(&lock_dir, &vault_root)?;
    let mut state = BatchState::default();
    let mut results = Vec::with_capacity(specs.len());
    let mut stopped = false;
    let mut highest_rejection: Option<ExitStatus> = None;
    for (index, spec) in specs.iter().enumerate() {
        let method = spec.method();
        if stopped {
            results.push(json!({
                "index": index,
                "method": method,
                "status": "skipped",
                "reason": "stopped after revision conflict",
            }));
            continue;
        }
        let mut translated = spec.clone();
        if let Err(error) = precheck_spec(&snapshot, &base_revisions, &translated) {
            record_batch_error(
                &mut results,
                &mut stopped,
                &mut highest_rejection,
                index,
                method,
                error,
            );
            continue;
        }
        if let Err(error) = translate_offsets(
            &snapshot,
            &base_revisions,
            &mut translated,
            &state.offset_transforms,
        ) {
            record_batch_error(
                &mut results,
                &mut stopped,
                &mut highest_rejection,
                index,
                method,
                error,
            );
            continue;
        }
        let mut plan = match plan_in_snapshot(&snapshot, &translated, &base_revisions) {
            Ok(plan) => plan,
            Err(error) => {
                record_batch_error(
                    &mut results,
                    &mut stopped,
                    &mut highest_rejection,
                    index,
                    method,
                    error,
                );
                continue;
            }
        };
        if specs.len() > 1 && plan.move_pair().is_some() {
            record_batch_error(
                &mut results,
                &mut stopped,
                &mut highest_rejection,
                index,
                method,
                CommandError::invalid_params(
                    "batch cannot combine a cross-file move with other items",
                ),
            );
            continue;
        }
        if let Err(error) = execute(&mut plan, &coordinator, &config) {
            match error {
                ApplyError::Rejected(error) => {
                    let exit = error_status(&error);
                    if error_status(&error) == ExitStatus::Conflict {
                        stopped = true;
                    }
                    highest_rejection = Some(higher_status(highest_rejection, exit));
                    results.push(json!({
                        "index": index,
                        "method": method,
                        "status": "rejected",
                        "error": error_value(&error),
                    }));
                    continue;
                }
                ApplyError::Uncertain => {
                    return Err(uncertain_batch_after_commit(
                        &mut history,
                        &state.history_files,
                        state.move_operation.clone(),
                        index,
                        "item write outcome is uncertain",
                    ));
                }
            }
        }
        commit_batch_item(
            &mut snapshot,
            &plan,
            &mut state,
            &mut history,
            index,
            exponential_commands::apply_plan_in_memory,
        )?;
        let item_result = apply_report(&plan, None);
        results.push(json!({
            "index": index,
            "method": method,
            "status": "applied",
            "changed": plan.changed(),
            "result": item_result,
        }));
    }
    let undo_token = if state.changed {
        history
            .record(state.history_files, state.move_operation)
            .map_err(|error| {
                CliError::uncertain(format!(
                    "batch committed but history could not be saved: {}; inspect the vault before retrying",
                    error.message()
                ))
            })?
    } else {
        None
    };
    let report = json!({
        "changed": state.changed,
        "stopped": stopped,
        "results": results,
        "actor": "exp-cli",
        "actor_label": Value::Null,
        "undo_token": undo_token,
    });
    let status = highest_rejection.unwrap_or(ExitStatus::Ok);
    write_batch_result(writer, format, &report, state.changed)?;
    Ok(status)
}

#[derive(Default)]
struct BatchState {
    offset_transforms: BTreeMap<String, Vec<(String, String)>>,
    history_files: Vec<RecordedFile>,
    move_operation: Option<RecordedMove>,
    changed: bool,
}

fn commit_batch_item<F>(
    snapshot: &mut Snapshot,
    plan: &Plan,
    state: &mut BatchState,
    history: &mut History,
    index: usize,
    refresh: F,
) -> Result<(), CliError>
where
    F: FnOnce(&mut Snapshot, &Plan) -> Result<(), CommandError>,
{
    record_committed_plan(
        &mut state.offset_transforms,
        &mut state.move_operation,
        &mut state.changed,
        &mut state.history_files,
        plan,
    );
    refresh(snapshot, plan).map_err(|error| {
        uncertain_batch_after_commit(
            history,
            &state.history_files,
            state.move_operation.clone(),
            index,
            &format!("snapshot refresh failed after committed bytes: {error}"),
        )
    })
}

fn record_committed_plan(
    offset_transforms: &mut BTreeMap<String, Vec<(String, String)>>,
    move_operation: &mut Option<RecordedMove>,
    changed: &mut bool,
    history_files: &mut Vec<RecordedFile>,
    plan: &Plan,
) {
    for file in plan.files.iter().filter(|file| file.changed()) {
        offset_transforms
            .entry(file.path.clone())
            .or_default()
            .push((file.before.clone(), file.after.clone()));
    }
    if let Some((source, destination)) = plan.move_pair() {
        *move_operation = Some(RecordedMove {
            source,
            destination,
        });
    }
    if plan.changed() {
        *changed = true;
    }
    merge_plan_history(history_files, plan);
}

fn uncertain_batch_after_commit(
    history: &mut History,
    history_files: &[RecordedFile],
    move_operation: Option<RecordedMove>,
    index: usize,
    detail: &str,
) -> CliError {
    let paths: Vec<&str> = history_files
        .iter()
        .map(|file| file.path.as_str())
        .collect();
    let paths_text = if paths.is_empty() {
        "(none)".to_owned()
    } else {
        paths.join(", ")
    };
    if let Err(error) = history.record(history_files.to_vec(), move_operation) {
        return CliError::uncertain(format!(
            "batch outcome is uncertain after item {index}: {detail}; committed paths: {paths_text}; history could not be saved: {}; inspect the vault before retrying",
            error.message()
        ));
    }
    CliError::uncertain(format!(
        "batch outcome is uncertain after item {index}: {detail}; committed paths: {paths_text}; inspect the vault before retrying"
    ))
}

pub fn history_step(
    args: &[OsString],
    undo: bool,
    writer: &mut impl Write,
    format: OutputFormat,
) -> Result<(), CliError> {
    let (vault_root, lock_dir, _config, coordinator) =
        open_write_context(Path::new(&args[0]), Path::new(&args[1]))?;
    let had_pending_write_journal = fs::symlink_metadata(lock_dir.join("write.journal")).is_ok();
    coordinator
        .recover_pending_batch_write()
        .map_err(map_write_error)?;
    let mut history = History::open(&lock_dir, &vault_root)?;
    if had_pending_write_journal {
        history.reconcile_recovered_step(&vault_root)?;
    }
    let entry = if undo {
        history.last_undo().cloned()
    } else {
        history.last_redo().cloned()
    }
    .ok_or_else(|| {
        CliError::validation(if undo {
            "nothing to undo"
        } else {
            "nothing to redo"
        })
    })?;
    let mut changed_paths = Vec::new();
    for file in &entry.files {
        let path = vault_root.join(&file.path);
        let snapshot = read_revision(&path).map_err(|error| {
            CliError::conflict(format!("{} changed or unavailable: {error}", file.path))
        })?;
        let (expected_revision, expected_bytes) = if undo {
            (&file.after_revision, file.after_bytes.as_bytes())
        } else {
            (&file.before_revision, file.before_bytes.as_bytes())
        };
        if snapshot.revision.to_string() != *expected_revision || snapshot.bytes != expected_bytes {
            changed_paths.push(file.path.clone());
        }
    }
    if !changed_paths.is_empty() {
        return Err(CliError::conflict(format!(
            "cannot {}; files changed externally: {}",
            if undo { "undo" } else { "redo" },
            changed_paths.join(", ")
        )));
    }
    let journal_retained = if let Some(move_operation) = &entry.move_operation {
        replay_move_history(&entry, move_operation, undo, &vault_root, &coordinator)?
    } else {
        apply_history_writes(&entry, undo, &vault_root, &coordinator)?;
        false
    };
    if undo {
        history.finish_undo().map_err(|error| {
            CliError::uncertain(format!(
                "undo committed but history could not be saved: {}; inspect the vault before retrying",
                error.message()
            ))
        })?;
    } else {
        history.finish_redo().map_err(|error| {
            CliError::uncertain(format!(
                "redo committed but history could not be saved: {}; inspect the vault before retrying",
                error.message()
            ))
        })?;
    }
    let files: Vec<Value> = entry
        .files
        .iter()
        .map(|file| {
            let (before, after) = if undo {
                (&file.after_revision, &file.before_revision)
            } else {
                (&file.before_revision, &file.after_revision)
            };
            json!({
                "path": file.path,
                "before_revision": before,
                "after_revision": after,
                "changed": true,
            })
        })
        .collect();
    let mut report = Map::new();
    report.insert("changed".into(), json!(true));
    report.insert("files".into(), Value::Array(files));
    report.insert("actor".into(), json!("exp-cli"));
    report.insert("actor_label".into(), Value::Null);
    if journal_retained {
        report.insert("journal_retained".into(), json!(true));
    }
    let report = Value::Object(report);
    let command = if undo { "undo" } else { "redo" };
    write_history_result(writer, format, command, undo, &report)
}

fn apply_history_writes(
    entry: &HistoryEntry,
    undo: bool,
    vault_root: &Path,
    coordinator: &WriteCoordinator,
) -> Result<(), CliError> {
    let paths: Vec<PathBuf> = entry
        .files
        .iter()
        .map(|file| vault_root.join(&file.path))
        .collect();
    let writes: Vec<exponential_org::BatchWrite<'_>> = entry
        .files
        .iter()
        .zip(&paths)
        .map(|(file, path)| {
            let (expected_bytes, contents) = if undo {
                (file.after_bytes.as_str(), file.before_bytes.as_bytes())
            } else {
                (file.before_bytes.as_str(), file.after_bytes.as_bytes())
            };
            exponential_org::BatchWrite {
                path,
                expected: exponential_org::FileRevision::from_bytes(expected_bytes.as_bytes()),
                contents,
            }
        })
        .collect();
    coordinator
        .write_batch_durable_with_metadata_guard(&writes)
        .map_err(map_write_error)?;
    Ok(())
}

fn replay_move_history(
    entry: &HistoryEntry,
    move_operation: &RecordedMove,
    undo: bool,
    vault_root: &Path,
    coordinator: &WriteCoordinator,
) -> Result<bool, CliError> {
    if entry.files.len() != 2 {
        return Err(CliError::conflict(
            "cannot replay history mixing a cross-file move with other files",
        ));
    }
    let source = entry
        .files
        .iter()
        .find(|file| file.path == move_operation.source)
        .ok_or_else(|| CliError::conflict("cross-file move source missing from history"))?;
    let destination = entry
        .files
        .iter()
        .find(|file| file.path == move_operation.destination)
        .ok_or_else(|| CliError::conflict("cross-file move destination missing from history"))?;
    let source_path = vault_root.join(&move_operation.source);
    let destination_path = vault_root.join(&move_operation.destination);
    let (request_source, request_destination) = if undo {
        (&destination_path, &source_path)
    } else {
        (&source_path, &destination_path)
    };
    let (source_before, source_after, destination_before, destination_after) = if undo {
        (
            destination.after_bytes.as_bytes(),
            destination.before_bytes.as_bytes(),
            source.after_bytes.as_bytes(),
            source.before_bytes.as_bytes(),
        )
    } else {
        (
            source.before_bytes.as_bytes(),
            source.after_bytes.as_bytes(),
            destination.before_bytes.as_bytes(),
            destination.after_bytes.as_bytes(),
        )
    };
    coordinator
        .replay_recorded_move(OrgRecordedMove {
            source: request_source,
            destination: request_destination,
            source_before,
            source_after,
            destination_before,
            destination_after,
        })
        .map_err(|error| map_apply_error(exponential_commands::move_error(error)))?;
    Ok(true)
}

fn open_write_context(
    vault: &Path,
    lock_dir: &Path,
) -> Result<(PathBuf, PathBuf, VaultConfig, WriteCoordinator), CliError> {
    let canonical_vault = fs::canonicalize(vault).map_err(|error| {
        CliError::io(format!("cannot resolve vault {}: {error}", vault.display()))
    })?;
    if !canonical_vault.is_dir() {
        return Err(CliError::io(format!(
            "vault {} is not a directory",
            vault.display()
        )));
    }
    let canonical_lock = fs::canonicalize(lock_dir).map_err(|error| {
        CliError::io(format!(
            "cannot resolve lock directory {}: {error}",
            lock_dir.display()
        ))
    })?;
    if !canonical_lock.is_dir() || canonical_lock.starts_with(&canonical_vault) {
        return Err(CliError::validation(
            "lock directory must exist outside the vault",
        ));
    }
    let coordinator =
        WriteCoordinator::new(canonical_lock.clone()).with_vault_root(&canonical_vault);
    Ok((
        canonical_vault.clone(),
        canonical_lock,
        VaultConfig::new(canonical_vault),
        coordinator,
    ))
}

fn parse_params(raw: Option<&str>) -> Result<Value, CliError> {
    let Some(raw) = raw else {
        return Ok(json!({}));
    };
    serde_json::from_str::<Value>(raw)
        .map_err(|error| CliError::validation(format!("invalid JSON parameters: {error}")))
}

fn read_batch_input(raw: &str) -> Result<String, CliError> {
    if raw == "-" {
        let mut bytes = Vec::new();
        io::stdin()
            .take((MAX_BATCH_INPUT_BYTES + 1) as u64)
            .read_to_end(&mut bytes)
            .map_err(|error| CliError::io(format!("cannot read batch input: {error}")))?;
        if bytes.len() > MAX_BATCH_INPUT_BYTES {
            return Err(CliError::validation(format!(
                "batch input exceeds {MAX_BATCH_INPUT_BYTES} bytes"
            )));
        }
        return String::from_utf8(bytes)
            .map_err(|_| CliError::validation("batch input must be UTF-8 JSON"));
    }
    if let Some(path) = raw.strip_prefix('@') {
        if path.is_empty() {
            return Err(CliError::validation("@ batch input requires a file path"));
        }
        let metadata = fs::symlink_metadata(path)
            .map_err(|error| CliError::io(format!("cannot inspect batch input {path}: {error}")))?;
        if !metadata.file_type().is_file() {
            return Err(CliError::validation(format!(
                "batch input must be a regular file: {path}"
            )));
        }
        if metadata.len() > MAX_BATCH_INPUT_BYTES as u64 {
            return Err(CliError::validation(format!(
                "batch input exceeds {MAX_BATCH_INPUT_BYTES} bytes"
            )));
        }
        return fs::read_to_string(path)
            .map_err(|error| CliError::io(format!("cannot read batch input {path}: {error}")));
    }
    if raw.len() > MAX_BATCH_INPUT_BYTES {
        return Err(CliError::validation(format!(
            "batch input exceeds {MAX_BATCH_INPUT_BYTES} bytes"
        )));
    }
    Ok(raw.to_owned())
}

fn parse_batch_items(raw: &str) -> Result<Vec<BatchItemInput>, CliError> {
    let value: Value = serde_json::from_str(raw)
        .map_err(|error| CliError::validation(format!("invalid batch JSON: {error}")))?;
    let items = match value {
        Value::Array(items) => items,
        Value::Object(mut map) if map.len() == 1 && map.contains_key("items") => {
            map.remove("items").and_then(|items| match items {
                Value::Array(items) => Some(items),
                _ => None,
            })
        }
        .ok_or_else(|| {
            CliError::validation("batch input object must contain only an items array")
        })?,
        _ => {
            return Err(CliError::validation(
                "batch input must be a JSON array or an object with an items array",
            ));
        }
    };
    if items.is_empty() || items.len() > MAX_BATCH_ITEMS {
        return Err(CliError::validation(format!(
            "batch requires 1 to {MAX_BATCH_ITEMS} items"
        )));
    }
    items
        .into_iter()
        .enumerate()
        .map(|(index, item)| {
            serde_json::from_value(item)
                .map_err(|error| CliError::validation(format!("batch item {index}: {error}")))
        })
        .collect()
}

fn plan_history(plan: &Plan) -> (Vec<RecordedFile>, Option<RecordedMove>) {
    let files = plan
        .files
        .iter()
        .filter(|file| file.changed())
        .map(|file| {
            RecordedFile::new(
                file.path.clone(),
                file.before.clone(),
                file.after.clone(),
                file.before_revision,
                file.after_revision,
            )
        })
        .collect();
    let move_operation = plan.move_pair().map(|(source, destination)| RecordedMove {
        source,
        destination,
    });
    (files, move_operation)
}

fn merge_plan_history(history_files: &mut Vec<RecordedFile>, plan: &Plan) {
    for file in plan.files.iter().filter(|file| file.changed()) {
        if let Some(existing) = history_files
            .iter_mut()
            .find(|existing| existing.path == file.path)
        {
            existing.after_bytes = file.after.clone();
            existing.after_revision = file.after_revision.to_string();
        } else {
            history_files.push(RecordedFile::new(
                file.path.clone(),
                file.before.clone(),
                file.after.clone(),
                file.before_revision,
                file.after_revision,
            ));
        }
    }
}

fn apply_report(plan: &Plan, undo_token: Option<String>) -> Value {
    let mut report = Map::new();
    report.insert("changed".into(), json!(plan.changed()));
    report.insert("files".into(), response_files(plan));
    if plan.files.len() == 1 {
        report.insert(
            "revision".into(),
            json!(plan.files[0].after_revision.to_string()),
        );
    }
    report.insert("actor".into(), json!("exp-cli"));
    report.insert("actor_label".into(), Value::Null);
    if let Some(token) = undo_token {
        report.insert("undo_token".into(), json!(token));
    }
    if plan.journal_retained {
        report.insert("journal_retained".into(), json!(true));
    }
    for (key, value) in &plan.extras {
        report.insert(key.clone(), value.clone());
    }
    Value::Object(report)
}

fn record_batch_error(
    results: &mut Vec<Value>,
    stopped: &mut bool,
    highest_rejection: &mut Option<ExitStatus>,
    index: usize,
    method: &str,
    error: CommandError,
) {
    let status = error_status(&error);
    if status == ExitStatus::Conflict {
        *stopped = true;
    }
    *highest_rejection = Some(higher_status(*highest_rejection, status));
    results.push(json!({
        "index": index,
        "method": method,
        "status": "rejected",
        "error": error_value(&error),
    }));
}

fn higher_status(current: Option<ExitStatus>, next: ExitStatus) -> ExitStatus {
    let rank = |status: ExitStatus| match status {
        ExitStatus::Conflict => 3,
        ExitStatus::Io => 2,
        ExitStatus::Validation => 1,
        ExitStatus::Usage => 4,
        ExitStatus::Ok => 0,
    };
    match current {
        Some(current) if rank(current) >= rank(next) => current,
        _ => next,
    }
}

fn error_status(error: &CommandError) -> ExitStatus {
    match error {
        CommandError::InvalidParams(_) => ExitStatus::Validation,
        CommandError::Conflict(_) => ExitStatus::Conflict,
        CommandError::Unavailable(_) | CommandError::Io(_) => ExitStatus::Io,
    }
}

fn error_value(error: &CommandError) -> Value {
    let status = error_status(error);
    json!({
        "code": status.name(),
        "exit_code": status.code(),
        "message": error.message(),
    })
}

fn map_command_error(error: CommandError) -> CliError {
    match error {
        CommandError::InvalidParams(message) => CliError::validation(message),
        CommandError::Conflict(message) => CliError::conflict(message),
        CommandError::Unavailable(message) | CommandError::Io(message) => CliError::io(message),
    }
}

fn map_apply_error(error: ApplyError) -> CliError {
    match error {
        ApplyError::Rejected(error) => map_command_error(error),
        ApplyError::Uncertain => {
            CliError::uncertain("mutation outcome is uncertain; inspect the vault before retrying")
        }
    }
}

fn map_write_error(error: WriteError) -> CliError {
    map_apply_error(exponential_commands::write_error(error))
}

fn text_arg(args: &[OsString], index: usize) -> Result<&str, CliError> {
    args.get(index)
        .and_then(|value| value.to_str())
        .ok_or_else(|| CliError::validation("expected UTF-8 argument"))
}

fn write_apply_result(
    writer: &mut impl Write,
    format: OutputFormat,
    command: &'static str,
    report: &Value,
    changed: bool,
    paths: &[String],
) -> Result<(), CliError> {
    let result = match format {
        OutputFormat::Human => write_apply_human(writer, report),
        OutputFormat::Json => output::write_success(writer, command, report),
    };
    result
        .and_then(|()| {
            writer
                .flush()
                .map_err(|error| CliError::io(error.to_string()))
        })
        .map_err(|error| {
            if changed {
                CliError::committed_output(format!(
                    "{command} committed to {:?}; output failed: {}; inspect before retrying",
                    paths,
                    error.message()
                ))
            } else {
                CliError::io(format!("cannot report {command}: {}", error.message()))
            }
        })
}

fn write_batch_result(
    writer: &mut impl Write,
    format: OutputFormat,
    report: &Value,
    changed: bool,
) -> Result<(), CliError> {
    let result = match format {
        OutputFormat::Human => write_batch_human(writer, report),
        OutputFormat::Json => output::write_success(writer, "batch", report),
    };
    result
        .and_then(|()| {
            writer
                .flush()
                .map_err(|error| CliError::io(error.to_string()))
        })
        .map_err(|error| {
            if changed {
                CliError::committed_output(format!(
                    "batch committed changes; output failed: {}; inspect before retrying",
                    error.message()
                ))
            } else {
                CliError::io(format!("cannot report batch: {}", error.message()))
            }
        })
}

fn write_history_result(
    writer: &mut impl Write,
    format: OutputFormat,
    command: &'static str,
    undo: bool,
    report: &Value,
) -> Result<(), CliError> {
    let result = match format {
        OutputFormat::Human => write_history_human(writer, undo, report),
        OutputFormat::Json => output::write_success(writer, command, report),
    };
    result
        .and_then(|()| {
            writer
                .flush()
                .map_err(|error| CliError::io(error.to_string()))
        })
        .map_err(|error| {
            CliError::committed_output(format!(
                "{command} committed; output failed: {}; inspect before retrying",
                error.message()
            ))
        })
}

fn write_preview_human(writer: &mut impl Write, report: &Value) -> Result<(), CliError> {
    let write_err = |error| CliError::io(format!("cannot write preview: {error}"));
    let command = report["command"].as_str().unwrap_or("command");
    let changed = report["changed"].as_bool().unwrap_or(false);
    writeln!(
        writer,
        "{command}: {}",
        if changed { "changed" } else { "unchanged" }
    )
    .map_err(write_err)?;
    if let Some(files) = report["files"].as_array() {
        for file in files {
            let path = file["path"].as_str().unwrap_or_default();
            let revision = file["revision"].as_str().unwrap_or_default();
            let after = file["after_revision"].as_str().unwrap_or_default();
            let hunks = file["hunks"].as_array().map(Vec::len).unwrap_or(0);
            writeln!(writer, "{path}: {revision} -> {after} ({hunks} hunk(s))")
                .map_err(write_err)?;
            if let Some(hunks) = file["hunks"].as_array() {
                for hunk in hunks {
                    let before_start = hunk["before_start"].as_u64().unwrap_or(0);
                    let before_end = hunk["before_end"].as_u64().unwrap_or(0);
                    let after_start = hunk["after_start"].as_u64().unwrap_or(0);
                    let after_end = hunk["after_end"].as_u64().unwrap_or(0);
                    writeln!(
                        writer,
                        "  @@ before[{before_start}..{before_end}] after[{after_start}..{after_end}] @@"
                    )
                    .map_err(write_err)?;
                    let before = hunk["before"].as_str().unwrap_or_default();
                    let after = hunk["after"].as_str().unwrap_or_default();
                    write_prefixed_block(writer, "-", before).map_err(write_err)?;
                    write_prefixed_block(writer, "+", after).map_err(write_err)?;
                }
            }
        }
    }
    if let Some(extras) = report.as_object() {
        for (key, value) in extras {
            if matches!(key.as_str(), "command" | "changed" | "files") {
                continue;
            }
            writeln!(writer, "{key}: {}", compact_human(value)).map_err(write_err)?;
        }
    }
    Ok(())
}

fn write_prefixed_block(writer: &mut impl Write, prefix: &str, text: &str) -> io::Result<()> {
    if text.is_empty() {
        return Ok(());
    }
    for line in text.split_inclusive('\n') {
        let (line, ending) = line
            .strip_suffix('\n')
            .map_or((line, ""), |line| (line, "\n"));
        write!(writer, "{prefix}{line}{ending}")?;
    }
    if !text.ends_with('\n') {
        writeln!(writer)?;
    }
    Ok(())
}

fn write_apply_human(writer: &mut impl Write, report: &Value) -> Result<(), CliError> {
    let write_err = |error| CliError::io(format!("cannot report mutation: {error}"));
    let changed = report["changed"].as_bool().unwrap_or(false);
    let files = report["files"].as_array().cloned().unwrap_or_default();
    let paths: Vec<&str> = files
        .iter()
        .filter_map(|file| file["path"].as_str())
        .collect();
    let revision = report["revision"].as_str();
    match revision {
        Some(revision) => writeln!(
            writer,
            "{}: {} (revision: {revision})",
            paths.join(", "),
            if changed { "changed" } else { "unchanged" }
        ),
        None => writeln!(
            writer,
            "{}: {}",
            paths.join(", "),
            if changed { "changed" } else { "unchanged" }
        ),
    }
    .map_err(write_err)?;
    if report.get("journal_retained").and_then(Value::as_bool) == Some(true) {
        writeln!(
            writer,
            "move journal retained; inspect and acknowledge it before further writes"
        )
        .map_err(write_err)?;
    }
    if let Some(token) = report["undo_token"].as_str() {
        writeln!(writer, "undo: {token}").map_err(write_err)?;
    }
    Ok(())
}

fn write_batch_human(writer: &mut impl Write, report: &Value) -> Result<(), CliError> {
    let write_err = |error| CliError::io(format!("cannot report batch: {error}"));
    if let Some(results) = report["results"].as_array() {
        for result in results {
            let index = result["index"].as_u64().unwrap_or(0);
            let method = result["method"].as_str().unwrap_or_default();
            match result["status"].as_str().unwrap_or_default() {
                "applied" => {
                    writeln!(
                        writer,
                        "{index} applied {method} ({})",
                        if result["changed"].as_bool().unwrap_or(false) {
                            "changed"
                        } else {
                            "unchanged"
                        }
                    )
                    .map_err(write_err)?;
                }
                "rejected" => {
                    writeln!(
                        writer,
                        "{index} rejected {method}: {}: {}",
                        result["error"]["code"].as_str().unwrap_or_default(),
                        result["error"]["message"].as_str().unwrap_or_default()
                    )
                    .map_err(write_err)?;
                }
                "skipped" => {
                    writeln!(
                        writer,
                        "{index} skipped {method}: {}",
                        result["reason"].as_str().unwrap_or_default()
                    )
                    .map_err(write_err)?;
                }
                _ => {}
            }
        }
    }
    writeln!(
        writer,
        "changed: {}; stopped: {}",
        report["changed"].as_bool().unwrap_or(false),
        report["stopped"].as_bool().unwrap_or(false)
    )
    .map_err(write_err)?;
    if let Some(token) = report["undo_token"].as_str() {
        writeln!(writer, "undo: {token}").map_err(write_err)?;
    }
    Ok(())
}

fn write_history_human(
    writer: &mut impl Write,
    undo: bool,
    report: &Value,
) -> Result<(), CliError> {
    let write_err = |error| CliError::io(format!("cannot report history: {error}"));
    let verb = if undo { "Undid" } else { "Redid" };
    let files = report["files"].as_array().cloned().unwrap_or_default();
    for file in &files {
        writeln!(
            writer,
            "{verb} {}: {} -> {}",
            file["path"].as_str().unwrap_or_default(),
            file["before_revision"].as_str().unwrap_or_default(),
            file["after_revision"].as_str().unwrap_or_default()
        )
        .map_err(write_err)?;
    }
    if report.get("journal_retained").and_then(Value::as_bool) == Some(true) {
        writeln!(
            writer,
            "move journal retained; inspect and acknowledge it before further writes"
        )
        .map_err(write_err)?;
    }
    Ok(())
}

fn compact_human(value: &Value) -> String {
    match value {
        Value::String(text) => text.clone(),
        other => serde_json::to_string(other).unwrap_or_else(|_| "null".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use exponential_commands::{parse_spec, plan_in_snapshot};
    use exponential_index::VaultConfig;
    use std::sync::atomic::{AtomicU64, Ordering};

    static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

    fn temp_root(label: &str) -> PathBuf {
        let sequence = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "exp-command-{label}-{}-{sequence}",
            std::process::id()
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn batch_snapshot_refresh_failure_records_committed_prefix_and_is_uncertain() {
        let root = temp_root("batch-refresh");
        let vault = root.join("vault");
        let locks = root.join("locks");
        fs::create_dir(&vault).unwrap();
        fs::create_dir(&locks).unwrap();
        const BEFORE: &str = "* TODO [#B] Task\n:PROPERTIES:\n:ID: task\n:END:\n";
        fs::write(vault.join("tasks.org"), BEFORE).unwrap();
        let canonical_vault = fs::canonicalize(&vault).unwrap();
        let config = VaultConfig::new(canonical_vault.clone());
        let snapshot = Snapshot::load(&config).unwrap();
        let base = snapshot.base_revisions();
        let spec = parse_spec(
            "node.set_priority",
            Some(json!({
                "id": "task",
                "priority": "high",
                "expected_revisions": {"tasks.org": base["tasks.org"].to_string()},
            })),
        )
        .unwrap();
        let plan = plan_in_snapshot(&snapshot, &spec, &base).unwrap();
        let mut snapshot = snapshot;
        let mut history = History::open(&locks, &canonical_vault).unwrap();
        let mut state = BatchState::default();
        let error = commit_batch_item(&mut snapshot, &plan, &mut state, &mut history, 0, |_, _| {
            Err(CommandError::unavailable("forced refresh failure"))
        })
        .unwrap_err();
        assert_eq!(error.status(), ExitStatus::Io);
        assert!(error.outcome_uncertain());
        assert!(error.message().contains("snapshot refresh failed"));
        assert!(error.message().contains("tasks.org"));
        assert!(state.changed);
        let entry = history.last_undo().unwrap();
        assert_eq!(entry.files.len(), 1);
        assert_eq!(entry.files[0].path, "tasks.org");
        assert_eq!(entry.files[0].before_bytes, BEFORE);
        assert!(entry.files[0].after_bytes.contains("[#A]"));
        drop(history);
        assert!(locks.join("cli-history.json").exists());
        let _ = fs::remove_dir_all(root);
    }
}
