use std::collections::HashMap;
use std::fs;
use std::path::Path;

use exponential_org::{diagnose, is_syncthing_conflict_copy};
use serde::Serialize;
use serde_json::{Value, json};

use crate::RpcError;
use crate::VaultViews;

use super::model::bounded_text;

const GUIDANCE_CONFLICT_MARKER: &str = "Resolve Git conflict markers in an editor; this service is read-only and never rewrites conflicted files.";
const GUIDANCE_SYNCTHING_COPY: &str = "Compare the Syncthing conflict copy with the current file and resolve outside this read-only service.";
const GUIDANCE_DUPLICATE_ID: &str = "Every duplicate location is listed; commands refuse ambiguous node IDs until the source is resolved.";
const GUIDANCE_DUPLICATE_KEY: &str = "Every duplicate EXP_KEY location is listed; commands refuse ambiguous keys until the source is resolved.";
const GUIDANCE_SCHEMA: &str = "This file declares an unsupported schema version; treat it as read-only until migrated explicitly.";
const GUIDANCE_WORKFLOW: &str = "Declared workflow keywords are unsupported or ambiguous; state edits remain disabled for this file.";
const GUIDANCE_MALFORMED: &str = "Inspect the source location in an editor; other reads continue and this service never rewrites files.";
const GUIDANCE_INVALID_UTF8: &str =
    "Inspect and repair the file encoding in an editor; the service only parses UTF-8 Org files.";
const GUIDANCE_UNREADABLE: &str =
    "Check file permissions and the vault path; this service never modifies the file.";
const GUIDANCE_DIRECTORY: &str = "Check directory permissions and the vault path; this service only reads the vault and never alters files or directories.";
const GUIDANCE_ENTRY: &str = "Check directory entry permissions and the vault path; this service only reads the vault and never alters files or directories.";
const GUIDANCE_PATH: &str =
    "Rename the path to valid UTF-8 outside this read-only service; the invalid path was skipped.";
const GUIDANCE_MOVE_JOURNAL: &str = "Stop writing and inspect the retained move journal with the local CLI move-inspect command; recover or acknowledge it explicitly before further edits. Do not delete or retry over it.";

#[derive(Clone, Debug, Serialize)]
pub(super) struct DiagnosticRecord {
    pub(super) kind: &'static str,
    pub(super) scope: &'static str,
    pub(super) path: String,
    pub(super) line: Option<usize>,
    pub(super) byte_start: usize,
    pub(super) byte_end: usize,
    pub(super) message: String,
    pub(super) guidance: &'static str,
}

pub(super) fn diagnostics_list(
    views: &VaultViews,
    params: Option<Value>,
) -> Result<Value, RpcError> {
    crate::server::expect_no_params(params)?;
    let root = views.vault.root();
    let (paths, mut diagnostics) = discover_diagnostic_paths(root)?;
    let mut documents: Vec<(String, String)> = Vec::new();

    for relative in paths {
        let full_path = root.join(&relative);
        let conflict_copy = is_syncthing_conflict_copy(&relative);
        let is_org = Path::new(&relative)
            .extension()
            .is_some_and(|ext| ext == "org");
        if !is_org {
            if conflict_copy {
                diagnostics.push(conflict_copy_record(&relative));
            }
            continue;
        }
        let bytes = match fs::read(&full_path) {
            Ok(bytes) => bytes,
            Err(error) => {
                if conflict_copy {
                    diagnostics.push(conflict_copy_record(&relative));
                }
                diagnostics.push(DiagnosticRecord {
                    kind: "unreadable",
                    scope: "vault",
                    path: relative,
                    line: None,
                    byte_start: 0,
                    byte_end: 0,
                    message: format!("cannot read file: {error}"),
                    guidance: GUIDANCE_UNREADABLE,
                });
                continue;
            }
        };
        match String::from_utf8(bytes) {
            Ok(source) => documents.push((relative, source)),
            Err(_) => {
                if conflict_copy {
                    diagnostics.push(conflict_copy_record(&relative));
                }
                diagnostics.push(DiagnosticRecord {
                    kind: "invalid_utf8",
                    scope: "vault",
                    path: relative,
                    line: None,
                    byte_start: 0,
                    byte_end: 0,
                    message: "file is not valid UTF-8".to_owned(),
                    guidance: GUIDANCE_INVALID_UTF8,
                });
            }
        }
    }

    diagnostics.extend(diagnose_sources(&documents));
    diagnostics.extend(journal_diagnostics(views));
    diagnostics.sort_by(|left, right| {
        let rank = |scope: &str| usize::from(scope == "coordination");
        (
            rank(left.scope),
            left.path.as_str(),
            left.byte_start,
            left.byte_end,
            left.kind,
            left.message.as_str(),
        )
            .cmp(&(
                rank(right.scope),
                right.path.as_str(),
                right.byte_start,
                right.byte_end,
                right.kind,
                right.message.as_str(),
            ))
    });
    Ok(json!({
        "vault": views.name,
        "coordination_checked": views.coordination_dir.is_some(),
        "count": diagnostics.len(),
        "diagnostics": diagnostics,
    }))
}

pub(super) fn diagnose_sources(documents: &[(String, String)]) -> Vec<DiagnosticRecord> {
    let inputs: Vec<(&str, &str)> = documents
        .iter()
        .map(|(path, source)| (path.as_str(), source.as_str()))
        .collect();
    let sources: HashMap<&str, &str> = inputs.iter().copied().collect();
    let mut records = Vec::new();
    for diagnostic in diagnose(&inputs) {
        let line = if diagnostic.message == "Syncthing conflict copy" {
            None
        } else {
            sources
                .get(diagnostic.path.as_str())
                .map(|source| super::line_number(source, diagnostic.source.start))
        };
        let (kind, guidance) = classify(&diagnostic.message);
        let (message, _) = bounded_text(&diagnostic.message, 1024);
        records.push(DiagnosticRecord {
            kind,
            scope: "vault",
            path: diagnostic.path,
            line,
            byte_start: diagnostic.source.start,
            byte_end: diagnostic.source.end,
            message,
            guidance,
        });
    }
    records
}

pub(super) fn conflict_copy_record(path: &str) -> DiagnosticRecord {
    DiagnosticRecord {
        kind: "syncthing_conflict_copy",
        scope: "vault",
        path: path.to_owned(),
        line: None,
        byte_start: 0,
        byte_end: 0,
        message: "Syncthing conflict copy".to_owned(),
        guidance: GUIDANCE_SYNCTHING_COPY,
    }
}

fn classify(message: &str) -> (&'static str, &'static str) {
    if message == "Syncthing conflict copy" {
        ("syncthing_conflict_copy", GUIDANCE_SYNCTHING_COPY)
    } else if message == "Git conflict marker" {
        ("git_conflict_marker", GUIDANCE_CONFLICT_MARKER)
    } else if message.starts_with("duplicate ID") {
        ("duplicate_id", GUIDANCE_DUPLICATE_ID)
    } else if message.starts_with("duplicate key") {
        ("duplicate_key", GUIDANCE_DUPLICATE_KEY)
    } else if message == "unsupported schema version" {
        ("unsupported_schema", GUIDANCE_SCHEMA)
    } else if message == "unsupported or ambiguous workflow declaration" {
        ("unsupported_workflow", GUIDANCE_WORKFLOW)
    } else {
        ("malformed_org", GUIDANCE_MALFORMED)
    }
}

fn journal_diagnostics(views: &VaultViews) -> Vec<DiagnosticRecord> {
    let Some(directory) = views.coordination_dir.as_deref() else {
        return Vec::new();
    };
    let mut records = Vec::new();
    for name in ["move.journal", "move.journal.staging"] {
        let path = directory.join(name);
        match fs::symlink_metadata(&path) {
            Ok(metadata) if metadata.file_type().is_file() => {
                records.push(DiagnosticRecord {
                    kind: "pending_move_journal",
                    scope: "coordination",
                    path: name.to_owned(),
                    line: None,
                    byte_start: 0,
                    byte_end: 0,
                    message: format!("retained move journal present: {name}"),
                    guidance: GUIDANCE_MOVE_JOURNAL,
                });
            }
            Ok(_) => {
                records.push(DiagnosticRecord {
                    kind: "malformed_coordination",
                    scope: "coordination",
                    path: name.to_owned(),
                    line: None,
                    byte_start: 0,
                    byte_end: 0,
                    message: format!("coordination path is not a regular file: {name}"),
                    guidance: GUIDANCE_MOVE_JOURNAL,
                });
            }
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => {}
            Err(error) => {
                records.push(DiagnosticRecord {
                    kind: "unreadable_coordination",
                    scope: "coordination",
                    path: name.to_owned(),
                    line: None,
                    byte_start: 0,
                    byte_end: 0,
                    message: format!("cannot inspect coordination path: {error}"),
                    guidance: GUIDANCE_MOVE_JOURNAL,
                });
            }
        }
    }
    records
}

fn discover_diagnostic_paths(
    root: &Path,
) -> Result<(Vec<String>, Vec<DiagnosticRecord>), RpcError> {
    let metadata = fs::symlink_metadata(root).map_err(|error| {
        RpcError::new(
            crate::SERVICE_UNAVAILABLE,
            format!("cannot inspect vault: {error}"),
        )
    })?;
    if !metadata.is_dir() {
        return Err(RpcError::new(
            crate::SERVICE_UNAVAILABLE,
            "vault is not a directory",
        ));
    }
    let mut pending = vec![String::new()];
    let mut paths = Vec::new();
    let mut diagnostics = Vec::new();
    while let Some(parent) = pending.pop() {
        let directory = if parent.is_empty() {
            root.to_path_buf()
        } else {
            root.join(&parent)
        };
        let entries = match fs::read_dir(&directory) {
            Ok(entries) => entries,
            Err(error) => {
                diagnostics.push(scan_diagnostic(
                    "unreadable_directory",
                    display_directory(&parent),
                    format!("cannot read directory: {error}"),
                    GUIDANCE_DIRECTORY,
                ));
                continue;
            }
        };
        for entry in entries {
            let entry = match entry {
                Ok(entry) => entry,
                Err(error) => {
                    diagnostics.push(scan_diagnostic(
                        "unreadable_entry",
                        display_directory(&parent),
                        format!("cannot read directory entry: {error}"),
                        GUIDANCE_ENTRY,
                    ));
                    continue;
                }
            };
            let name = entry.file_name();
            if name == ".git" {
                continue;
            }
            let Some(name_text) = name.to_str() else {
                let relative = if parent.is_empty() {
                    name.to_string_lossy().into_owned()
                } else {
                    format!("{parent}/{}", name.to_string_lossy())
                };
                diagnostics.push(scan_diagnostic(
                    "invalid_utf8_path",
                    &relative,
                    "vault path is not valid UTF-8".to_owned(),
                    GUIDANCE_PATH,
                ));
                continue;
            };
            let relative = if parent.is_empty() {
                name_text.to_owned()
            } else {
                format!("{parent}/{name_text}")
            };
            let kind = match entry.file_type() {
                Ok(kind) => kind,
                Err(error) => {
                    diagnostics.push(scan_diagnostic(
                        "unreadable_entry",
                        &relative,
                        format!("cannot inspect directory entry: {error}"),
                        GUIDANCE_ENTRY,
                    ));
                    continue;
                }
            };
            if kind.is_symlink() {
                continue;
            }
            if kind.is_dir() {
                pending.push(relative);
            } else if kind.is_file()
                && (Path::new(&relative)
                    .extension()
                    .is_some_and(|ext| ext == "org")
                    || is_syncthing_conflict_copy(&relative))
            {
                paths.push(relative);
            }
        }
    }
    paths.sort();
    Ok((paths, diagnostics))
}

fn display_directory(parent: &str) -> &str {
    if parent.is_empty() { "." } else { parent }
}

fn scan_diagnostic(
    kind: &'static str,
    path: &str,
    message: String,
    guidance: &'static str,
) -> DiagnosticRecord {
    DiagnosticRecord {
        kind,
        scope: "vault",
        path: path.to_owned(),
        line: None,
        byte_start: 0,
        byte_end: 0,
        message,
        guidance,
    }
}
