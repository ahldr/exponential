use std::borrow::Cow;
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use exponential_org::{
    BatchWrite, FileRevision, RecordedMove, WriteCoordinator, WriterGuard, read_revision,
};
use serde_json::{Map, Value, json};

use crate::{
    ApplyError, CommandError, FilePlan, Plan, Snapshot, Spec, is_command_method,
    is_cross_file_move, move_error, parse_spec, plan_in_snapshot, precheck_spec, response_files,
    translate_offsets, write_error,
};

pub struct HistoryReplayFile<'a> {
    pub path: &'a str,
    pub before_bytes: &'a [u8],
    pub after_bytes: &'a [u8],
    pub before_revision: Cow<'a, str>,
    pub after_revision: Cow<'a, str>,
}

pub fn apply_report(
    plan: &Plan,
    actor: &str,
    actor_label: Option<&str>,
    undo_token: Option<String>,
) -> Value {
    let mut report = Map::new();
    report.insert("changed".into(), json!(plan.changed()));
    report.insert("files".into(), response_files(plan));
    if plan.files.len() == 1 {
        report.insert(
            "revision".into(),
            json!(plan.files[0].after_revision.to_string()),
        );
    }
    report.insert("actor".into(), json!(actor));
    report.insert("actor_label".into(), json!(actor_label));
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

pub fn parse_batch_specs<'a>(
    items: impl IntoIterator<Item = (&'a str, Value)>,
) -> Result<Vec<Spec>, CommandError> {
    let mut specs = Vec::new();
    for (method, params) in items {
        if !is_command_method(method) {
            return Err(CommandError::invalid_params(format!(
                "unregistered command method: {method}"
            )));
        }
        specs.push(parse_spec(method, Some(params))?);
    }
    Ok(specs)
}

pub fn ensure_batch_no_mixed_cross_file_move(
    snapshot: &Snapshot,
    specs: &[Spec],
    label: &str,
) -> Result<(), CommandError> {
    if specs.len() > 1 && specs.iter().any(|spec| is_cross_file_move(snapshot, spec)) {
        return Err(CommandError::invalid_params(format!(
            "{label} cannot combine a potentially cross-file move with other items"
        )));
    }
    Ok(())
}

pub fn prepare_batch_item(
    snapshot: &Snapshot,
    base_revisions: &BTreeMap<String, FileRevision>,
    offset_transforms: &BTreeMap<String, Vec<(String, String)>>,
    spec: &Spec,
    multi_item: bool,
    label: &str,
) -> Result<Plan, CommandError> {
    let mut translated = spec.clone();
    precheck_spec(snapshot, base_revisions, &translated)?;
    translate_offsets(snapshot, base_revisions, &mut translated, offset_transforms)?;
    let plan = plan_in_snapshot(snapshot, &translated, base_revisions)?;
    if multi_item && plan.move_pair().is_some() {
        return Err(CommandError::invalid_params(format!(
            "{label} cannot combine a cross-file move with other items"
        )));
    }
    Ok(plan)
}

pub fn record_offset_transforms(
    offset_transforms: &mut BTreeMap<String, Vec<(String, String)>>,
    plan: &Plan,
) {
    for file in plan.files.iter().filter(|file| file.changed()) {
        offset_transforms
            .entry(file.path.clone())
            .or_default()
            .push((file.before.clone(), file.after.clone()));
    }
}

pub fn merge_plan_history(entries: &mut Vec<FilePlan>, plan: &Plan) {
    for file in plan.files.iter().filter(|file| file.changed()) {
        if let Some(pos) = entries
            .iter()
            .position(|existing| existing.path == file.path)
        {
            if entries[pos].before == file.after
                && entries[pos].before_revision == file.after_revision
            {
                entries.remove(pos);
            } else {
                entries[pos].after = file.after.clone();
                entries[pos].after_revision = file.after_revision;
            }
        } else {
            entries.push(FilePlan {
                path: file.path.clone(),
                before: file.before.clone(),
                after: file.after.clone(),
                before_revision: file.before_revision,
                after_revision: file.after_revision,
            });
        }
    }
}

pub fn replay_history_files(
    files: &[HistoryReplayFile<'_>],
    move_operation: Option<(&str, &str)>,
    undo: bool,
    history_label: &str,
    vault_root: &Path,
    coordinator: &WriteCoordinator,
    guard: &WriterGuard<'_>,
) -> Result<bool, ApplyError> {
    let mut changed_paths = Vec::new();
    for file in files {
        let path = vault_root.join(file.path);
        let snapshot = read_revision(&path).map_err(|error| {
            CommandError::conflict(format!("{} changed or unavailable: {error}", file.path))
        })?;
        let (expected_revision, expected_bytes) = if undo {
            (file.after_revision.as_ref(), file.after_bytes)
        } else {
            (file.before_revision.as_ref(), file.before_bytes)
        };
        if snapshot.revision.to_string() != expected_revision || snapshot.bytes != expected_bytes {
            changed_paths.push(file.path);
        }
    }
    if !changed_paths.is_empty() {
        return Err(CommandError::conflict(format!(
            "cannot {}; files changed externally: {}",
            if undo { "undo" } else { "redo" },
            changed_paths.join(", ")
        ))
        .into());
    }
    if let Some((source_rel, destination_rel)) = move_operation {
        if files.len() != 2 {
            return Err(CommandError::conflict(format!(
                "cannot replay {history_label} mixing a cross-file move with other files"
            ))
            .into());
        }
        let source = files
            .iter()
            .find(|file| file.path == source_rel)
            .ok_or_else(|| CommandError::conflict("cross-file move source missing from history"))?;
        let destination = files
            .iter()
            .find(|file| file.path == destination_rel)
            .ok_or_else(|| {
                CommandError::conflict("cross-file move destination missing from history")
            })?;
        let source_path = vault_root.join(source_rel);
        let destination_path = vault_root.join(destination_rel);
        let (request_source, request_destination) = if undo {
            (&destination_path, &source_path)
        } else {
            (&source_path, &destination_path)
        };
        let (source_before, source_after, destination_before, destination_after) = if undo {
            (
                destination.after_bytes,
                destination.before_bytes,
                source.after_bytes,
                source.before_bytes,
            )
        } else {
            (
                source.before_bytes,
                source.after_bytes,
                destination.before_bytes,
                destination.after_bytes,
            )
        };
        coordinator
            .replay_recorded_move_locked(
                guard,
                RecordedMove {
                    source: request_source,
                    destination: request_destination,
                    source_before,
                    source_after,
                    destination_before,
                    destination_after,
                },
            )
            .map_err(move_error)?;
        return Ok(true);
    }

    let paths: Vec<PathBuf> = files
        .iter()
        .map(|file| vault_root.join(file.path))
        .collect();
    let writes: Vec<BatchWrite<'_>> = files
        .iter()
        .zip(&paths)
        .map(|(file, path)| {
            let (expected_bytes, contents) = if undo {
                (file.after_bytes, file.before_bytes)
            } else {
                (file.before_bytes, file.after_bytes)
            };
            BatchWrite {
                path,
                expected: FileRevision::from_bytes(expected_bytes),
                contents,
            }
        })
        .collect();
    coordinator
        .write_batch_durable_with_metadata_guard_locked(guard, &writes)
        .map_err(write_error)?;
    Ok(false)
}

pub fn history_report(
    files: &[HistoryReplayFile<'_>],
    undo: bool,
    actor: &str,
    actor_label: Option<&str>,
    journal_retained: bool,
) -> Value {
    let entries: Vec<Value> = files
        .iter()
        .map(|file| {
            let (before, after) = if undo {
                (file.after_revision.as_ref(), file.before_revision.as_ref())
            } else {
                (file.before_revision.as_ref(), file.after_revision.as_ref())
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
    report.insert("files".into(), Value::Array(entries));
    report.insert("actor".into(), json!(actor));
    report.insert("actor_label".into(), json!(actor_label));
    if journal_retained {
        report.insert("journal_retained".into(), json!(true));
    }
    Value::Object(report)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::plan::PlanAction;

    fn plan_for(files: Vec<(&str, &str, &str)>) -> Plan {
        Plan {
            method: "node.edit_title",
            files: files
                .into_iter()
                .map(|(path, before, after)| FilePlan {
                    path: path.to_owned(),
                    before: before.to_owned(),
                    after: after.to_owned(),
                    before_revision: FileRevision::from_bytes(before.as_bytes()),
                    after_revision: FileRevision::from_bytes(after.as_bytes()),
                })
                .collect(),
            extras: Map::new(),
            action: PlanAction::Write,
            journal_retained: false,
        }
    }

    #[test]
    fn merge_plan_history_drops_entries_reverted_back_to_before_bytes() {
        let mut history = Vec::new();
        merge_plan_history(
            &mut history,
            &plan_for(vec![("a.org", "before-a", "mid-a"), ("b.org", "b1", "b2")]),
        );
        assert_eq!(history.len(), 2);

        merge_plan_history(
            &mut history,
            &plan_for(vec![("a.org", "mid-a", "before-a"), ("b.org", "b2", "b3")]),
        );
        assert_eq!(history.len(), 1);
        assert_eq!(history[0].path, "b.org");
        assert_eq!(history[0].before, "b1");
        assert_eq!(history[0].after, "b3");

        merge_plan_history(&mut history, &plan_for(vec![("b.org", "b3", "b1")]));
        assert!(history.is_empty());
    }
}
