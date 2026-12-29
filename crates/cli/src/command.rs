use std::{
    borrow::Cow,
    collections::BTreeMap,
    ffi::OsString,
    fs,
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

use exponential_commands::{
    ApplyError, CommandError, FilePlan, HistoryReplayFile, MAX_BATCH_ITEMS, Plan, Snapshot,
    apply_report as shared_apply_report, ensure_batch_no_mixed_cross_file_move, execute,
    history_report, merge_plan_history, parse_batch_specs, parse_spec, prepare_batch_item,
    preview as preview_command, record_offset_transforms, replay_history_files,
};
use exponential_index::VaultConfig;
use exponential_org::{WriteCoordinator, WriterGuard};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::{
    exit::{CliError, ExitStatus},
    history::{History, RecordedFile, RecordedMove},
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
    let guard = crate::coord::lock_writer(&coordinator, &vault_root, &lock_dir)?;
    let mut plan = exponential_commands::plan(&config, &spec).map_err(map_command_error)?;
    let changed = plan.changed();
    let mut history = changed
        .then(|| History::open(&lock_dir, &vault_root))
        .transpose()?;
    let execute_result = execute(&mut plan, &coordinator, &config, &guard);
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
    let report = shared_apply_report(&plan, "exp-cli", None, undo_token);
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
    let specs = parse_batch_specs(
        items
            .iter()
            .map(|item| (item.method.as_str(), item.params.clone())),
    )
    .map_err(map_command_error)?;
    let (vault_root, lock_dir, config, coordinator) = open_write_context(vault_path, lock_path)?;
    let guard = crate::coord::lock_writer(&coordinator, &vault_root, &lock_dir)?;
    let mut snapshot = Snapshot::load(&config).map_err(map_command_error)?;
    let base_revisions = snapshot.base_revisions();
    ensure_batch_no_mixed_cross_file_move(&snapshot, &specs, "batch").map_err(map_command_error)?;
    let mut history = History::open(&lock_dir, &vault_root)?;
    let mut state = BatchState::default();
    let mut results = Vec::with_capacity(specs.len());
    let mut stopped = false;
    let mut highest_rejection: Option<ExitStatus> = None;
    let multi_item = specs.len() > 1;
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
        let mut plan = match prepare_batch_item(
            &snapshot,
            &base_revisions,
            &state.offset_transforms,
            spec,
            multi_item,
            "batch",
        ) {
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
        match execute_batch_item(
            &mut plan,
            &coordinator,
            &config,
            &guard,
            &mut history,
            &state,
            index,
            execute,
        ) {
            Ok(Ok(())) => {}
            Ok(Err(error)) => {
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
            Err(error) => return Err(error),
        }
        commit_batch_item(
            &mut snapshot,
            &plan,
            &mut state,
            &mut history,
            index,
            exponential_commands::apply_plan_in_memory,
        )?;
        let item_result = shared_apply_report(&plan, "exp-cli", None, None);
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
            .record(
                recorded_files(&state.history_files),
                state.move_operation,
            )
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
    history_files: Vec<FilePlan>,
    move_operation: Option<RecordedMove>,
    changed: bool,
}

#[allow(clippy::too_many_arguments)]
fn execute_batch_item<F>(
    plan: &mut Plan,
    coordinator: &WriteCoordinator,
    config: &VaultConfig,
    guard: &WriterGuard<'_>,
    history: &mut History,
    state: &BatchState,
    index: usize,
    execute_plan: F,
) -> Result<Result<(), CommandError>, CliError>
where
    F: FnOnce(
        &mut Plan,
        &WriteCoordinator,
        &VaultConfig,
        &WriterGuard<'_>,
    ) -> Result<(), ApplyError>,
{
    match execute_plan(plan, coordinator, config, guard) {
        Ok(()) => Ok(Ok(())),
        Err(ApplyError::Rejected(error)) => Ok(Err(error)),
        Err(ApplyError::Uncertain) => {
            let affected_paths = plan_paths(plan);
            Err(uncertain_batch_after_commit(
                history,
                &state.history_files,
                state.move_operation.clone(),
                index,
                &affected_paths,
                "item write outcome is uncertain",
            ))
        }
    }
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
    let affected_paths = plan_paths(plan);
    refresh(snapshot, plan).map_err(|error| {
        uncertain_batch_after_commit(
            history,
            &state.history_files,
            state.move_operation.clone(),
            index,
            &affected_paths,
            &format!("snapshot refresh failed after committed bytes: {error}"),
        )
    })
}

fn plan_paths(plan: &Plan) -> Vec<String> {
    plan.files.iter().map(|file| file.path.clone()).collect()
}

fn record_committed_plan(
    offset_transforms: &mut BTreeMap<String, Vec<(String, String)>>,
    move_operation: &mut Option<RecordedMove>,
    changed: &mut bool,
    history_files: &mut Vec<FilePlan>,
    plan: &Plan,
) {
    record_offset_transforms(offset_transforms, plan);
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
    history_files: &[FilePlan],
    move_operation: Option<RecordedMove>,
    index: usize,
    affected_paths: &[String],
    detail: &str,
) -> CliError {
    let prefix_text = display_paths(history_files.iter().map(|file| file.path.as_str()));
    let affected_text = display_paths(affected_paths.iter().map(String::as_str));
    if let Err(error) = history.record(recorded_files(history_files), move_operation) {
        return CliError::uncertain(format!(
            "batch outcome is uncertain after item {index}: {detail}; committed prefix: {prefix_text}; affected item paths: {affected_text}; history could not be saved: {}; inspect the vault before retrying",
            error.message()
        ));
    }
    CliError::uncertain(format!(
        "batch outcome is uncertain after item {index}: {detail}; committed prefix: {prefix_text}; affected item paths: {affected_text}; inspect the vault before retrying"
    ))
}

fn display_paths<'a>(paths: impl Iterator<Item = &'a str>) -> String {
    let paths: Vec<&str> = paths.collect();
    if paths.is_empty() {
        "(none)".to_owned()
    } else {
        paths.join(", ")
    }
}

pub fn history_step(
    args: &[OsString],
    undo: bool,
    writer: &mut impl Write,
    format: OutputFormat,
) -> Result<(), CliError> {
    let (vault_root, lock_dir, _config, coordinator) =
        open_write_context(Path::new(&args[0]), Path::new(&args[1]))?;
    let guard = crate::coord::lock_writer(&coordinator, &vault_root, &lock_dir)?;
    let mut history = History::open(&lock_dir, &vault_root)?;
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
    let replay_files: Vec<HistoryReplayFile<'_>> = entry
        .files
        .iter()
        .map(|file| HistoryReplayFile {
            path: &file.path,
            before_bytes: file.before_bytes.as_bytes(),
            after_bytes: file.after_bytes.as_bytes(),
            before_revision: Cow::Borrowed(&file.before_revision),
            after_revision: Cow::Borrowed(&file.after_revision),
        })
        .collect();
    let move_pair = entry
        .move_operation
        .as_ref()
        .map(|op| (op.source.as_str(), op.destination.as_str()));
    let journal_retained = replay_history_files(
        &replay_files,
        move_pair,
        undo,
        "history",
        &vault_root,
        &coordinator,
        &guard,
    )
    .map_err(map_apply_error)?;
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
    let report = history_report(&replay_files, undo, "exp-cli", None, journal_retained);
    let command = if undo { "undo" } else { "redo" };
    write_history_result(writer, format, command, undo, &report)
}

fn open_write_context(
    vault: &Path,
    lock_dir: &Path,
) -> Result<(PathBuf, PathBuf, VaultConfig, WriteCoordinator), CliError> {
    let (canonical_vault, canonical_lock) = crate::coord::resolve_write_dirs(vault, lock_dir)?;
    if !canonical_vault.is_dir() {
        return Err(CliError::io(format!(
            "vault {} is not a directory",
            vault.display()
        )));
    }
    let supplied_sync = std::path::absolute(lock_dir).map_err(|error| {
        CliError::io(format!(
            "cannot resolve lock directory {}: {error}",
            lock_dir.display()
        ))
    })?;
    let coordinator = WriteCoordinator::new(canonical_lock.clone())
        .with_move_sync_dir(supplied_sync)
        .with_vault_root(&canonical_vault);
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
        return read_regular_batch_file(path);
    }
    if raw.len() > MAX_BATCH_INPUT_BYTES {
        return Err(CliError::validation(format!(
            "batch input exceeds {MAX_BATCH_INPUT_BYTES} bytes"
        )));
    }
    Ok(raw.to_owned())
}

fn read_regular_batch_file(path: &str) -> Result<String, CliError> {
    let lstat = fs::symlink_metadata(path)
        .map_err(|error| CliError::io(format!("cannot inspect batch input {path}: {error}")))?;
    if !lstat.file_type().is_file() {
        return Err(CliError::validation(format!(
            "batch input must be a regular file: {path}"
        )));
    }
    let file = open_regular_batch_file(path)?;
    let fstat = file
        .metadata()
        .map_err(|error| CliError::io(format!("cannot inspect batch input {path}: {error}")))?;
    if !fstat.file_type().is_file() {
        return Err(CliError::validation(format!(
            "batch input must be a regular file: {path}"
        )));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        if lstat.dev() != fstat.dev() || lstat.ino() != fstat.ino() {
            return Err(CliError::validation(format!(
                "batch input changed while opening: {path}"
            )));
        }
    }
    if fstat.len() > MAX_BATCH_INPUT_BYTES as u64 {
        return Err(CliError::validation(format!(
            "batch input exceeds {MAX_BATCH_INPUT_BYTES} bytes"
        )));
    }
    let mut bytes = Vec::with_capacity((fstat.len() as usize).min(MAX_BATCH_INPUT_BYTES));
    file.take((MAX_BATCH_INPUT_BYTES + 1) as u64)
        .read_to_end(&mut bytes)
        .map_err(|error| CliError::io(format!("cannot read batch input {path}: {error}")))?;
    if bytes.len() > MAX_BATCH_INPUT_BYTES {
        return Err(CliError::validation(format!(
            "batch input exceeds {MAX_BATCH_INPUT_BYTES} bytes"
        )));
    }
    String::from_utf8(bytes).map_err(|_| CliError::validation("batch input must be UTF-8 JSON"))
}

// On macOS and Linux (x86_64/aarch64), open with O_NOFOLLOW | O_NONBLOCK so a swapped symlink
// fails with ELOOP and a swapped FIFO cannot block before fstat. Other platforms fall back to
// std-only lstat + open + fstat (plus Unix dev/ino identity verification when available).
fn open_regular_batch_file(path: &str) -> Result<fs::File, CliError> {
    let mut options = fs::OpenOptions::new();
    options.read(true);
    #[cfg(target_os = "macos")]
    let eloop = {
        use std::os::unix::fs::OpenOptionsExt;
        const O_NONBLOCK: i32 = 0x0000_0004;
        const O_NOFOLLOW: i32 = 0x0000_0100;
        options.custom_flags(O_NOFOLLOW | O_NONBLOCK);
        Some(62)
    };
    #[cfg(all(target_os = "linux", target_arch = "x86_64"))]
    let eloop = {
        use std::os::unix::fs::OpenOptionsExt;
        const O_NONBLOCK: i32 = 0x0000_0800;
        const O_NOFOLLOW: i32 = 0x0002_0000;
        options.custom_flags(O_NOFOLLOW | O_NONBLOCK);
        Some(40)
    };
    #[cfg(all(target_os = "linux", target_arch = "aarch64"))]
    let eloop = {
        use std::os::unix::fs::OpenOptionsExt;
        const O_NONBLOCK: i32 = 0x0000_0800;
        const O_NOFOLLOW: i32 = 0x0000_8000;
        options.custom_flags(O_NOFOLLOW | O_NONBLOCK);
        Some(40)
    };
    #[cfg(not(any(
        target_os = "macos",
        all(target_os = "linux", target_arch = "x86_64"),
        all(target_os = "linux", target_arch = "aarch64"),
    )))]
    let eloop: Option<i32> = None;

    options.open(path).map_err(|error| {
        if eloop.is_some() && error.raw_os_error() == eloop {
            CliError::validation(format!("batch input must be a regular file: {path}"))
        } else {
            CliError::io(format!("cannot read batch input {path}: {error}"))
        }
    })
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

fn recorded_files(files: &[FilePlan]) -> Vec<RecordedFile> {
    files
        .iter()
        .map(|file| {
            RecordedFile::new(
                file.path.clone(),
                file.before.clone(),
                file.after.clone(),
                file.before_revision,
                file.after_revision,
            )
        })
        .collect()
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
    fn invalid_journal_maps_to_deterministic_io_error_not_uncertain() {
        let error = map_apply_error(exponential_commands::write_error(
            exponential_org::WriteError::InvalidJournal {
                path: PathBuf::from("vault.org"),
                reason: "entry count must be between 1 and 1024",
            },
        ));
        assert_eq!(error.status(), ExitStatus::Io);
        assert!(!error.outcome_uncertain());
        assert!(error.message().contains("invalid write journal"));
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
        assert!(error.message().contains("committed prefix: tasks.org"));
        assert!(error.message().contains("affected item paths: tasks.org"));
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

    #[test]
    fn batch_first_item_uncertain_reports_affected_paths_without_recording_prefix() {
        let root = temp_root("batch-uncertain-first");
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
        let mut plan = plan_in_snapshot(&snapshot, &spec, &base).unwrap();
        let coordinator =
            WriteCoordinator::new(locks.clone()).with_vault_root(canonical_vault.clone());
        let guard = coordinator.lock_writer().unwrap();
        let mut history = History::open(&locks, &canonical_vault).unwrap();
        let state = BatchState::default();
        let error = execute_batch_item(
            &mut plan,
            &coordinator,
            &config,
            &guard,
            &mut history,
            &state,
            0,
            |_, _, _, _| Err(ApplyError::Uncertain),
        )
        .unwrap_err();
        assert_eq!(error.status(), ExitStatus::Io);
        assert!(error.outcome_uncertain());
        let message = error.message();
        assert!(message.contains("committed prefix: (none)"), "{message}");
        assert!(
            message.contains("affected item paths: tasks.org"),
            "{message}"
        );
        assert!(history.last_undo().is_none());
        drop(history);
        assert!(!locks.join("cli-history.json").exists());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn read_batch_input_at_path_validates_regular_files_bounds_and_utf8() {
        let root = temp_root("batch-at-path");
        let valid = root.join("items.json");
        fs::write(&valid, "[{\"method\":\"inbox.capture\",\"params\":{}}]").unwrap();
        let loaded = read_batch_input(&format!("@{}", valid.display())).unwrap();
        assert_eq!(loaded, "[{\"method\":\"inbox.capture\",\"params\":{}}]");

        let dir_err = read_batch_input(&format!("@{}", root.display())).unwrap_err();
        assert_eq!(dir_err.status(), ExitStatus::Validation);
        assert!(dir_err.message().contains("regular file"));

        #[cfg(unix)]
        {
            let link = root.join("link.json");
            std::os::unix::fs::symlink(&valid, &link).unwrap();
            let sym_err = read_batch_input(&format!("@{}", link.display())).unwrap_err();
            assert_eq!(sym_err.status(), ExitStatus::Validation);
            assert!(sym_err.message().contains("regular file"));

            let fifo = root.join("pipe.json");
            if std::process::Command::new("mkfifo")
                .arg(&fifo)
                .status()
                .is_ok_and(|status| status.success())
            {
                let fifo_err = read_batch_input(&format!("@{}", fifo.display())).unwrap_err();
                assert_eq!(fifo_err.status(), ExitStatus::Validation);
                assert!(fifo_err.message().contains("regular file"));
            }
        }

        let oversized = root.join("huge.json");
        fs::write(&oversized, vec![b'a'; MAX_BATCH_INPUT_BYTES + 1]).unwrap();
        let size_err = read_batch_input(&format!("@{}", oversized.display())).unwrap_err();
        assert_eq!(size_err.status(), ExitStatus::Validation);
        assert!(size_err.message().contains("exceeds"));

        let non_utf8 = root.join("bad.json");
        fs::write(&non_utf8, [0xff, 0xfe]).unwrap();
        let utf8_err = read_batch_input(&format!("@{}", non_utf8.display())).unwrap_err();
        assert_eq!(utf8_err.status(), ExitStatus::Validation);
        assert!(utf8_err.message().contains("UTF-8"));

        let _ = fs::remove_dir_all(root);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn cli_net_revert_batch_records_no_history_entry_and_preserves_prior_redo() {
        use std::os::unix::fs::DirBuilderExt;

        let root = temp_root("batch-net-revert");
        let vault = root.join("vault");
        let locks = root.join("locks");
        fs::create_dir(&vault).unwrap();
        fs::DirBuilder::new().mode(0o700).create(&locks).unwrap();
        const INITIAL: &str = "* TODO [#B] Task\n:PROPERTIES:\n:ID: task\n:END:\n";
        fs::write(vault.join("tasks.org"), INITIAL).unwrap();

        let rev0 = exponential_org::FileRevision::from_bytes(INITIAL.as_bytes()).to_string();
        let mut out = Vec::new();
        apply(
            &[
                vault.clone().into_os_string(),
                locks.clone().into_os_string(),
                "node.set_priority".into(),
                json!({
                    "id": "task",
                    "priority": "high",
                    "expected_revisions": { "tasks.org": rev0 },
                })
                .to_string()
                .into(),
            ],
            &mut out,
            OutputFormat::Json,
        )
        .unwrap();

        out.clear();
        history_step(
            &[
                vault.clone().into_os_string(),
                locks.clone().into_os_string(),
            ],
            true,
            &mut out,
            OutputFormat::Json,
        )
        .unwrap();
        assert_eq!(
            fs::read_to_string(vault.join("tasks.org")).unwrap(),
            INITIAL
        );

        out.clear();
        let status = batch(
            &[
                vault.clone().into_os_string(),
                locks.clone().into_os_string(),
                json!([
                    {
                        "method": "node.set_priority",
                        "params": {
                            "id": "task",
                            "priority": "high",
                            "expected_revisions": { "tasks.org": rev0 },
                        }
                    },
                    {
                        "method": "node.set_priority",
                        "params": {
                            "id": "task",
                            "priority": "medium",
                            "expected_revisions": { "tasks.org": rev0 },
                        }
                    }
                ])
                .to_string()
                .into(),
            ],
            &mut out,
            OutputFormat::Json,
        )
        .unwrap();
        assert_eq!(status, ExitStatus::Ok);
        let batch_report: Value = serde_json::from_slice(&out).unwrap();
        assert_eq!(batch_report["data"]["undo_token"], Value::Null);
        assert_eq!(
            fs::read_to_string(vault.join("tasks.org")).unwrap(),
            INITIAL
        );

        let canonical_vault = fs::canonicalize(&vault).unwrap();
        let history = History::open(&locks, &canonical_vault).unwrap();
        assert!(history.last_undo().is_none());
        assert!(history.last_redo().is_some());
        drop(history);

        out.clear();
        history_step(
            &[
                vault.clone().into_os_string(),
                locks.clone().into_os_string(),
            ],
            false,
            &mut out,
            OutputFormat::Json,
        )
        .unwrap();
        assert!(
            fs::read_to_string(vault.join("tasks.org"))
                .unwrap()
                .contains("[#A]")
        );

        let _ = fs::remove_dir_all(root);
    }
}
