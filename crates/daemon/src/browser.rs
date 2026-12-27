use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use exponential_core::LocalDate;
use exponential_index::views::{
    EvaluatedView, LoadedSource, Node, ViewDefinition, built_in_views, evaluate_view,
    parse_org_files,
};
use exponential_index::{IndexedNode, SyncError, VaultConfig, discover_org_files};
use exponential_org::FileRevision;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::protocol::{RpcError, SERVICE_UNAVAILABLE};
use crate::{MethodRegistry, RegistryError};

use model::ReadVault;

mod capabilities;
mod diagnostics_list;
mod model;
mod node_detail;
mod search_query;
mod search_snippets;
mod view_query;

const SNAPSHOT_METHOD: &str = "vault.snapshot";
const VAULT_FILES_METHOD: &str = "vault.files";
const CAPABILITIES_METHOD: &str = "system.capabilities";
const VIEW_QUERY_METHOD: &str = "view.query";
const NODE_DETAIL_METHOD: &str = "node.detail";
const SEARCH_QUERY_METHOD: &str = "search.query";
const DIAGNOSTICS_LIST_METHOD: &str = "diagnostics.list";
const SNAPSHOT_REVISION_DOMAIN: &[u8] = b"exponential.vault-snapshot.v1";
const READ_CACHE_MAX_FILES: usize = 4096;
const READ_CACHE_MAX_SOURCE_BYTES: usize = 32 * 1024 * 1024;
const READ_CACHE_MAX_DAYS: usize = 8;
const VAULT_FILES_MAX_COUNT: usize = 4096;
const VAULT_FILES_MAX_BYTES: usize = 512 * 1024;

pub struct VaultViews {
    vault: VaultConfig,
    name: String,
    editing: bool,
    views: Vec<ViewDefinition>,
    coordination_dir: Option<PathBuf>,
    method_names: Option<Arc<Mutex<std::collections::BTreeSet<String>>>>,
    read_cache: Mutex<Option<CachedRead>>,
    read_cache_max_bytes: usize,
}

struct CachedRead {
    root: PathBuf,
    files: Vec<FileRecord>,
    vault: Arc<ReadVault>,
    source_bytes: usize,
    revisions: Vec<(i32, String)>,
}

struct DiskFile {
    path: String,
    revision: String,
    source: String,
}

impl CachedRead {
    fn revision_for(&mut self, today: LocalDate) -> String {
        let day = today.day_number();
        if let Some((_, revision)) = self
            .revisions
            .iter()
            .find(|(cached_day, _)| *cached_day == day)
        {
            return revision.clone();
        }
        let revision = snapshot_revision(&self.vault.source.files, today);
        if self.revisions.len() >= READ_CACHE_MAX_DAYS {
            self.revisions.remove(0);
        }
        self.revisions.push((day, revision.clone()));
        revision
    }
}

#[derive(Serialize)]
struct SnapshotReport {
    vault: String,
    snapshot_revision: String,
    today: String,
    editing: bool,
    files: Vec<FileRecord>,
    nodes: Vec<NodeRecord>,
    views: Vec<ViewRecord>,
}

#[derive(Clone, Debug, Serialize)]
struct FileRecord {
    path: String,
    revision: String,
    capture_state: Option<&'static str>,
    active_states: Vec<String>,
    terminal_states: Vec<String>,
    workflow_supported: bool,
}

#[derive(Serialize)]
struct NodeRecord {
    path: String,
    line: usize,
    byte_start: usize,
    byte_end: usize,
    level: usize,
    id: Option<String>,
    parent_id: Option<String>,
    parent_is_external: bool,
    title: String,
    kind: String,
    keyword: Option<String>,
    is_terminal: Option<bool>,
    priority: Option<char>,
    exp_key: Option<String>,
    rank: Option<String>,
    energy: Option<String>,
    scheduled: Option<String>,
    deadline: Option<String>,
    closed: Option<String>,
    tags: Vec<String>,
    archived: bool,
    epic: String,
}

#[derive(Serialize)]
struct ViewRecord {
    id: String,
    label: String,
    query: String,
    layout: String,
    sections: Vec<ViewSection>,
}

#[derive(Serialize)]
struct ViewSection {
    label: Option<String>,
    items: Vec<usize>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SnapshotParams {
    #[serde(default)]
    today: Option<String>,
    #[serde(default)]
    known_revision: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct FilesParams {
    #[serde(default)]
    today: Option<String>,
}

impl VaultViews {
    pub fn open(vault: &Path, editing: bool) -> Result<Self, SyncError> {
        let root = fs::canonicalize(vault).map_err(|source| SyncError::Io {
            path: vault.to_path_buf(),
            source,
        })?;
        let vault = VaultConfig::new(root);
        let metadata = fs::symlink_metadata(vault.root()).map_err(|source| SyncError::Io {
            path: vault.root().to_path_buf(),
            source,
        })?;
        if !metadata.is_dir() {
            return Err(SyncError::InvalidVault {
                path: vault.root().to_path_buf(),
            });
        }
        let name = vault
            .root()
            .file_name()
            .and_then(|name| name.to_str())
            .filter(|name| !name.is_empty())
            .unwrap_or("Vault")
            .to_owned();
        Ok(Self {
            vault,
            name,
            editing,
            views: built_in_views(),
            coordination_dir: None,
            method_names: None,
            read_cache: Mutex::new(None),
            read_cache_max_bytes: READ_CACHE_MAX_SOURCE_BYTES,
        })
    }

    #[cfg(test)]
    fn with_read_cache_max_bytes(mut self, max_bytes: usize) -> Self {
        self.read_cache_max_bytes = max_bytes;
        self
    }

    fn lock_read_cache(&self) -> std::sync::MutexGuard<'_, Option<CachedRead>> {
        match self.read_cache.lock() {
            Ok(guard) => guard,
            Err(poisoned) => {
                let mut guard = poisoned.into_inner();
                *guard = None;
                self.read_cache.clear_poison();
                guard
            }
        }
    }

    /// Drops the cached read snapshot so the next read revalidates and rebuilds it.
    pub fn invalidate_read_cache(&self) {
        *self.lock_read_cache() = None;
    }

    pub fn with_coordination_dir(mut self, directory: impl Into<PathBuf>) -> Self {
        self.coordination_dir = Some(directory.into());
        self
    }

    pub fn register(self, registry: &mut MethodRegistry) -> Result<(), RegistryError> {
        registry.ensure_available(&[
            SNAPSHOT_METHOD,
            VAULT_FILES_METHOD,
            CAPABILITIES_METHOD,
            VIEW_QUERY_METHOD,
            NODE_DETAIL_METHOD,
            SEARCH_QUERY_METHOD,
            DIAGNOSTICS_LIST_METHOD,
        ])?;
        let mut self_view = self;
        self_view.method_names = Some(registry.method_names());
        let views = Arc::new(self_view);
        registry.register(SNAPSHOT_METHOD, {
            let views = Arc::clone(&views);
            move |params| views.snapshot(params)
        })?;
        registry.register(VAULT_FILES_METHOD, {
            let views = Arc::clone(&views);
            move |params| views.files(params)
        })?;
        registry.register(CAPABILITIES_METHOD, {
            let views = Arc::clone(&views);
            move |params| capabilities::capabilities(&views, params)
        })?;
        registry.register(VIEW_QUERY_METHOD, {
            let views = Arc::clone(&views);
            move |params| view_query::view_query(&views, params)
        })?;
        registry.register(NODE_DETAIL_METHOD, {
            let views = Arc::clone(&views);
            move |params| node_detail::node_detail(&views, params)
        })?;
        registry.register(SEARCH_QUERY_METHOD, {
            let views = Arc::clone(&views);
            move |params| search_query::search_query(&views, params)
        })?;
        registry.register(DIAGNOSTICS_LIST_METHOD, {
            let views = Arc::clone(&views);
            move |params| diagnostics_list::diagnostics_list(&views, params)
        })
    }

    fn files(&self, params: Option<Value>) -> Result<Value, RpcError> {
        let params = match params {
            None => FilesParams { today: None },
            Some(Value::Object(map)) if map.is_empty() => FilesParams { today: None },
            Some(Value::Array(items)) if items.is_empty() => FilesParams { today: None },
            Some(value) => serde_json::from_value(value)
                .map_err(|_| RpcError::invalid_params("expected only today"))?,
        };
        let today = match params.today.as_deref() {
            Some(raw) => parse_iso_date(raw).ok_or_else(|| {
                RpcError::invalid_params("today must be a valid YYYY-MM-DD calendar date")
            })?,
            None => today_utc()?,
        };
        let (vault, snapshot_revision) = self.read_vault_at(today)?;
        let mut files = vault.files.clone();
        files.sort_by(|left, right| left.path.cmp(&right.path));
        if files.len() > VAULT_FILES_MAX_COUNT {
            return Err(RpcError::new(
                crate::protocol::RESPONSE_TOO_LARGE,
                "vault file metadata exceeds the bounded file count limit",
            ));
        }
        let result = json!({
            "vault": self.name,
            "snapshot_revision": snapshot_revision,
            "today": format_iso_date(today),
            "files": files,
        });
        let encoded =
            serde_json::to_vec(&result).map_err(|error| unavailable(error.to_string()))?;
        if encoded.len() > VAULT_FILES_MAX_BYTES {
            return Err(RpcError::new(
                crate::protocol::RESPONSE_TOO_LARGE,
                "vault file metadata exceeds the bounded response limit",
            ));
        }
        Ok(result)
    }

    fn snapshot(&self, params: Option<Value>) -> Result<Value, RpcError> {
        let params = parse_params(params)?;
        let today = match params.today.as_deref() {
            Some(raw) => parse_iso_date(raw).ok_or_else(|| {
                RpcError::invalid_params("today must be a valid YYYY-MM-DD calendar date")
            })?,
            None => today_utc()?,
        };
        let (vault, snapshot_revision) = self.read_vault_at(today)?;
        if params.known_revision.as_deref() == Some(snapshot_revision.as_str()) {
            return Ok(json!({
                "unchanged": true,
                "snapshot_revision": snapshot_revision,
                "today": format_iso_date(today),
            }));
        }
        let mut nodes = Vec::with_capacity(vault.source.nodes.len());
        for index in 0..vault.source.nodes.len() {
            nodes.push(vault.summary_for_parsed_index(index)?);
        }
        let views = self.evaluate_views(&vault, today)?;
        serde_json::to_value(SnapshotReport {
            vault: self.name.clone(),
            snapshot_revision,
            today: format_iso_date(today),
            editing: self.editing,
            files: vault.files.clone(),
            nodes,
            views,
        })
        .map_err(|error| unavailable(error.to_string()))
    }

    fn read_vault_at(&self, today: LocalDate) -> Result<(Arc<ReadVault>, String), RpcError> {
        let (vault, revision) = self.read_vault(Some(today))?;
        let revision = revision.ok_or_else(|| unavailable("snapshot revision is unavailable"))?;
        Ok((vault, revision))
    }

    fn open_read_vault(&self) -> Result<Arc<ReadVault>, RpcError> {
        self.read_vault(None).map(|(vault, _)| vault)
    }

    fn read_vault(
        &self,
        today: Option<LocalDate>,
    ) -> Result<(Arc<ReadVault>, Option<String>), RpcError> {
        let (disk, source_bytes) = self.load_disk_files()?;
        let root = self.vault.root().to_path_buf();
        let (previous, cached_records) = {
            let mut cache = self.lock_read_cache();
            if let Some(cached) = cache.as_mut()
                && cached.root == root
                && cached.source_bytes == source_bytes
                && same_disk_files(&cached.files, &disk)
            {
                let revision = today.map(|today| cached.revision_for(today));
                return Ok((Arc::clone(&cached.vault), revision));
            }
            let previous = cache.as_ref().map(|cached| {
                (
                    cached.root.clone(),
                    cached.source_bytes,
                    cached.files.clone(),
                )
            });
            let cached_records = cache.as_ref().map(|cached| cached.files.clone());
            (previous, cached_records)
        };
        let records: Vec<FileRecord> = disk
            .iter()
            .map(|file| {
                if let Some(record) = cached_records.as_ref().and_then(|records| {
                    records
                        .iter()
                        .find(|record| record.path == file.path && record.revision == file.revision)
                }) {
                    return record.clone();
                }
                let (capture_state, active_states, terminal_states, workflow_supported) =
                    capture_metadata(&file.source);
                FileRecord {
                    path: file.path.clone(),
                    revision: file.revision.clone(),
                    capture_state,
                    active_states,
                    terminal_states,
                    workflow_supported,
                }
            })
            .collect();
        let files: Vec<(String, String)> = disk
            .into_iter()
            .map(|file| (file.path, file.source))
            .collect();
        let file_count = files.len();
        let nodes = parse_org_files(
            files
                .iter()
                .map(|(path, source)| (path.as_str(), source.as_str())),
        );
        let source = LoadedSource {
            title: self.name.clone(),
            badge: "VAULT",
            file_count,
            files,
            nodes,
        };
        let vault = Arc::new(ReadVault::from_parts(source, records.clone())?);
        let revision = today.map(|today| snapshot_revision(&vault.source.files, today));
        if cacheable_read_with_limit(records.len(), source_bytes, self.read_cache_max_bytes) {
            let revisions = today
                .zip(revision.clone())
                .map(|(today, revision)| vec![(today.day_number(), revision)])
                .unwrap_or_default();
            let mut cache = self.lock_read_cache();
            let should_store = match cache.as_ref() {
                None => true,
                Some(current) => {
                    (current.root == root
                        && current.source_bytes == source_bytes
                        && same_files(&current.files, &records))
                        || previous.as_ref().is_some_and(
                            |(previous_root, previous_bytes, previous_files)| {
                                current.root == root
                                    && current.root == *previous_root
                                    && current.source_bytes == *previous_bytes
                                    && same_files(&current.files, previous_files)
                            },
                        )
                }
            };
            if should_store {
                *cache = Some(CachedRead {
                    root,
                    files: records,
                    vault: Arc::clone(&vault),
                    source_bytes,
                    revisions,
                });
            }
        } else {
            *self.lock_read_cache() = None;
        }
        Ok((vault, revision))
    }

    fn load_disk_files(&self) -> Result<(Vec<DiskFile>, usize), RpcError> {
        let paths =
            discover_org_files(&self.vault).map_err(|error| unavailable(error.to_string()))?;
        let mut files = Vec::with_capacity(paths.len());
        let mut source_bytes = 0usize;
        for relative in paths {
            let path = self.vault.root().join(&relative);
            let bytes = fs::read(&path)
                .map_err(|error| unavailable(format!("cannot read {}: {error}", path.display())))?;
            let revision = FileRevision::from_bytes(&bytes).to_string();
            let size = bytes.len();
            let source = String::from_utf8(bytes)
                .map_err(|_| unavailable(format!("{relative} is not valid UTF-8")))?;
            source_bytes = source_bytes.saturating_add(size);
            files.push(DiskFile {
                path: relative,
                revision,
                source,
            });
        }
        Ok((files, source_bytes))
    }

    fn evaluate_views(
        &self,
        vault: &ReadVault,
        today: LocalDate,
    ) -> Result<Vec<ViewRecord>, RpcError> {
        let source = &vault.source;
        vault.with_index(|index| {
            let mut records = Vec::with_capacity(self.views.len());
            for definition in &self.views {
                let results = index.query(&definition.query, today)?;
                let evaluated = evaluate_view(source, definition, &results);
                records.push(ViewRecord {
                    id: definition.id.clone(),
                    label: definition.label.clone(),
                    query: definition.query_source.clone(),
                    layout: definition.layout.as_str().to_owned(),
                    sections: view_sections(evaluated),
                });
            }
            Ok(records)
        })
    }
}

pub(super) fn capture_metadata(
    source: &str,
) -> (Option<&'static str>, Vec<String>, Vec<String>, bool) {
    use exponential_org::Workflow;
    let document = exponential_org::parse(source);
    let state = match &document.workflow {
        Workflow::Default => Some("TODO"),
        Workflow::Declared(_) if document.workflow.terminal("INBOX") == Some(false) => {
            Some("INBOX")
        }
        Workflow::Declared(_) if document.workflow.terminal("TODO") == Some(false) => Some("TODO"),
        _ => None,
    };
    let (active, terminal, supported) = match &document.workflow {
        Workflow::Default => (vec!["TODO".to_owned()], vec!["DONE".to_owned()], true),
        Workflow::Declared(_) => document
            .workflow
            .active_and_terminal()
            .map(|(active, terminal)| (active, terminal, true))
            .unwrap_or_default(),
        Workflow::Unsupported => (Vec::new(), Vec::new(), false),
    };
    (state, active, terminal, supported)
}

fn same_files(left: &[FileRecord], right: &[FileRecord]) -> bool {
    left.len() == right.len()
        && left
            .iter()
            .zip(right)
            .all(|(left, right)| left.path == right.path && left.revision == right.revision)
}

fn same_disk_files(records: &[FileRecord], disk: &[DiskFile]) -> bool {
    records.len() == disk.len()
        && records
            .iter()
            .zip(disk)
            .all(|(record, file)| record.path == file.path && record.revision == file.revision)
}

fn cacheable_read_with_limit(
    file_count: usize,
    source_bytes: usize,
    max_source_bytes: usize,
) -> bool {
    file_count <= READ_CACHE_MAX_FILES && source_bytes <= max_source_bytes
}

fn view_sections(evaluated: EvaluatedView) -> Vec<ViewSection> {
    match evaluated {
        EvaluatedView::Flat(items) if items.is_empty() => Vec::new(),
        EvaluatedView::Flat(items) => vec![ViewSection { label: None, items }],
        EvaluatedView::Grouped(sections) => sections
            .into_iter()
            .map(|section| ViewSection {
                label: Some(section.label),
                items: section.items,
            })
            .collect(),
        EvaluatedView::Board(columns) => columns
            .into_iter()
            .map(|column| ViewSection {
                label: Some(column.label),
                items: column.items,
            })
            .collect(),
    }
}

fn node_record(node: &Node, indexed: &IndexedNode, line: usize) -> NodeRecord {
    let kind = node
        .kind
        .map(|kind| kind.as_str().to_owned())
        .unwrap_or_else(|| indexed.kind.clone());
    NodeRecord {
        path: node.path.clone(),
        line,
        byte_start: node.byte_start,
        byte_end: indexed.byte_end,
        level: node.level,
        id: indexed.id.clone(),
        parent_id: indexed.parent_id.clone(),
        parent_is_external: indexed.parent_is_external,
        title: node.title.clone(),
        kind,
        keyword: node.status.clone(),
        is_terminal: node.is_terminal,
        priority: node.priority,
        exp_key: (!node.key.is_empty()).then(|| node.key.clone()),
        rank: node.rank.clone(),
        energy: indexed.energy.clone(),
        scheduled: indexed.scheduled.clone(),
        deadline: indexed.deadline.clone(),
        closed: indexed.closed.clone(),
        tags: node.tags.clone(),
        archived: node.archived,
        epic: node.epic.clone(),
    }
}

fn parse_params(params: Option<Value>) -> Result<SnapshotParams, RpcError> {
    match params {
        None => Ok(SnapshotParams {
            today: None,
            known_revision: None,
        }),
        Some(Value::Object(map)) if map.is_empty() => Ok(SnapshotParams {
            today: None,
            known_revision: None,
        }),
        Some(Value::Array(items)) if items.is_empty() => Ok(SnapshotParams {
            today: None,
            known_revision: None,
        }),
        Some(value) => serde_json::from_value(value)
            .map_err(|_| RpcError::invalid_params("expected only today and known_revision")),
    }
}

fn line_number(source: &str, byte_start: usize) -> usize {
    let end = byte_start.min(source.len());
    source.as_bytes()[..end]
        .iter()
        .filter(|&&byte| byte == b'\n')
        .count()
        + 1
}

fn snapshot_revision(files: &[(String, String)], today: LocalDate) -> String {
    let mut bytes = Vec::new();
    bytes.extend_from_slice(SNAPSHOT_REVISION_DOMAIN);
    push_length_prefixed(&mut bytes, &(files.len() as u64).to_be_bytes());
    for (path, source) in files {
        push_length_prefixed(&mut bytes, path.as_bytes());
        push_length_prefixed(&mut bytes, source.as_bytes());
    }
    push_length_prefixed(&mut bytes, format_iso_date(today).as_bytes());
    FileRevision::from_bytes(&bytes).to_string()
}

fn push_length_prefixed(buffer: &mut Vec<u8>, data: &[u8]) {
    let length = u64::try_from(data.len()).expect("field length fits in u64");
    buffer.extend_from_slice(&length.to_be_bytes());
    buffer.extend_from_slice(data);
}

fn parse_iso_date(raw: &str) -> Option<LocalDate> {
    let bytes = raw.as_bytes();
    if bytes.len() != 10
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || !bytes[0..4].iter().all(u8::is_ascii_digit)
        || !bytes[5..7].iter().all(u8::is_ascii_digit)
        || !bytes[8..10].iter().all(u8::is_ascii_digit)
    {
        return None;
    }
    let year = raw[0..4].parse().ok()?;
    let month = raw[5..7].parse().ok()?;
    let day = raw[8..10].parse().ok()?;
    LocalDate::from_ymd(year, month, day)
}

fn format_iso_date(date: LocalDate) -> String {
    let (year, month, day) = date.to_ymd();
    format!("{year:04}-{month:02}-{day:02}")
}

fn today_utc() -> Result<LocalDate, RpcError> {
    let duration = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| unavailable("system clock precedes 1970-01-01"))?;
    let days = i32::try_from(duration.as_secs() / 86_400)
        .map_err(|_| unavailable("system clock date out of range"))?;
    Ok(LocalDate::from_day_number(days))
}

fn unavailable(message: impl Into<String>) -> RpcError {
    RpcError::new(SERVICE_UNAVAILABLE, message)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn files(entries: &[(&str, &str)]) -> Vec<(String, String)> {
        entries
            .iter()
            .map(|(path, source)| ((*path).to_owned(), (*source).to_owned()))
            .collect()
    }

    #[test]
    fn capture_metadata_reports_capture_keyword_and_active_states() {
        assert_eq!(
            capture_metadata("#+TODO: INBOX TODO NEXT | DONE CANCELLED\n* INBOX One\n"),
            (
                Some("INBOX"),
                vec!["INBOX".to_owned(), "TODO".to_owned(), "NEXT".to_owned()],
                vec!["DONE".to_owned(), "CANCELLED".to_owned()],
                true
            )
        );
        assert_eq!(
            capture_metadata("#+TODO: TODO NEXT | DONE\n* TODO One\n"),
            (
                Some("TODO"),
                vec!["TODO".to_owned(), "NEXT".to_owned()],
                vec!["DONE".to_owned()],
                true
            )
        );
        assert_eq!(
            capture_metadata("* TODO Default workflow\n"),
            (
                Some("TODO"),
                vec!["TODO".to_owned()],
                vec!["DONE".to_owned()],
                true
            )
        );
        assert_eq!(
            capture_metadata("#+TODO: OPEN REVIEW | DONE\n"),
            (
                None,
                vec!["OPEN".to_owned(), "REVIEW".to_owned()],
                vec!["DONE".to_owned()],
                true
            )
        );
        assert_eq!(
            capture_metadata("#+SEQ_TODO: TODO | DONE\n"),
            (None, Vec::new(), Vec::new(), false)
        );
    }

    #[test]
    fn cacheable_read_enforces_entry_bounds() {
        assert!(cacheable_read_with_limit(0, 0, READ_CACHE_MAX_SOURCE_BYTES));
        assert!(cacheable_read_with_limit(
            READ_CACHE_MAX_FILES,
            READ_CACHE_MAX_SOURCE_BYTES,
            READ_CACHE_MAX_SOURCE_BYTES
        ));
        assert!(!cacheable_read_with_limit(
            READ_CACHE_MAX_FILES + 1,
            1,
            READ_CACHE_MAX_SOURCE_BYTES
        ));
        assert!(!cacheable_read_with_limit(
            1,
            READ_CACHE_MAX_SOURCE_BYTES + 1,
            READ_CACHE_MAX_SOURCE_BYTES
        ));
    }

    #[test]
    fn read_cache_replaces_and_reuses_entries_across_edits_adds_renames_deletes_and_invalidation() {
        let id = std::process::id();
        let root = std::env::temp_dir().join(format!("exp-web-cache-unit-{id}"));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(&root).unwrap();
        let path = root.join("a.org");
        let second_path = root.join("b.org");
        let renamed_path = root.join("c.org");
        fs::write(&path, "* TODO Alpha\n:PROPERTIES:\n:ID: alpha\n:END:\n").unwrap();
        let views = VaultViews::open(&root, false).unwrap();
        let day = LocalDate::from_ymd(2026, 12, 23).unwrap();
        let cached_read = || {
            let (first, first_revision) = views.read_vault_at(day).unwrap();
            let (second, second_revision) = views.read_vault_at(day).unwrap();
            assert!(Arc::ptr_eq(&first, &second));
            assert_eq!(first_revision, second_revision);
            (first, first_revision)
        };
        let (initial, initial_revision) = cached_read();
        assert_eq!(initial.source.nodes[0].title, "Alpha");
        let cached = Arc::clone(&views.read_cache.lock().unwrap().as_ref().unwrap().vault);
        assert!(Arc::ptr_eq(&cached, &initial));

        fs::write(&path, "* TODO Bravo\n:PROPERTIES:\n:ID: alpha\n:END:\n").unwrap();
        let (edited, edited_revision) = cached_read();
        assert!(!Arc::ptr_eq(&initial, &edited));
        assert_ne!(initial_revision, edited_revision);
        assert_eq!(edited.source.nodes[0].title, "Bravo");
        assert!(Arc::ptr_eq(
            &views.read_cache.lock().unwrap().as_ref().unwrap().vault,
            &edited
        ));

        fs::write(
            &second_path,
            "* TODO Beta\n:PROPERTIES:\n:ID: beta\n:END:\n",
        )
        .unwrap();
        let (added, added_revision) = cached_read();
        assert!(!Arc::ptr_eq(&edited, &added));
        assert_ne!(edited_revision, added_revision);
        assert_eq!(added.source.nodes.len(), 2);
        assert_eq!(added.source.nodes[1].title, "Beta");
        assert!(Arc::ptr_eq(
            &views.read_cache.lock().unwrap().as_ref().unwrap().vault,
            &added
        ));

        fs::rename(&second_path, &renamed_path).unwrap();
        let (renamed, renamed_revision) = cached_read();
        assert!(!Arc::ptr_eq(&added, &renamed));
        assert_ne!(added_revision, renamed_revision);
        assert!(renamed.source.files.iter().any(|(path, _)| path == "c.org"));
        assert!(Arc::ptr_eq(
            &views.read_cache.lock().unwrap().as_ref().unwrap().vault,
            &renamed
        ));

        fs::remove_file(&renamed_path).unwrap();
        let (removed, removed_revision) = cached_read();
        assert!(!Arc::ptr_eq(&renamed, &removed));
        assert_ne!(renamed_revision, removed_revision);
        assert_eq!(removed.source.nodes.len(), 1);
        assert!(Arc::ptr_eq(
            &views.read_cache.lock().unwrap().as_ref().unwrap().vault,
            &removed
        ));

        views.invalidate_read_cache();
        assert!(views.read_cache.lock().unwrap().is_none());
        let (after_invalidate, revision) = cached_read();
        assert!(!Arc::ptr_eq(&removed, &after_invalidate));
        assert_eq!(revision, removed_revision);
        assert_eq!(after_invalidate.source.nodes[0].title, "Bravo");
        assert!(Arc::ptr_eq(
            &views.read_cache.lock().unwrap().as_ref().unwrap().vault,
            &after_invalidate
        ));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn snapshot_revision_frames_fields_without_ambiguity() {
        let day = LocalDate::from_ymd(2026, 12, 23).unwrap();
        let null_in_source = snapshot_revision(&files(&[("a", "b\0c")]), day);
        let null_in_path = snapshot_revision(&files(&[("a\0b", "c")]), day);
        assert_ne!(null_in_source, null_in_path);

        let embedded_boundary = snapshot_revision(&files(&[("a", "b\0c\0d")]), day);
        let file_boundary = snapshot_revision(&files(&[("a", "b"), ("c", "d")]), day);
        assert_ne!(embedded_boundary, file_boundary);

        let next_day = snapshot_revision(
            &files(&[("a", "b\0c")]),
            LocalDate::from_ymd(2026, 12, 24).unwrap(),
        );
        assert_ne!(null_in_source, next_day);
    }

    #[test]
    fn read_cache_clears_on_oversized_vault_and_recovers_from_poisoned_mutex() {
        let root = std::env::temp_dir().join(format!(
            "exp-browser-cache-hardening-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("a.org");
        fs::write(&path, "* TODO Alpha\n:PROPERTIES:\n:ID: alpha\n:END:\n").unwrap();

        let views = Arc::new(
            VaultViews::open(&root, false)
                .unwrap()
                .with_read_cache_max_bytes(128),
        );
        let day = LocalDate::from_ymd(2026, 12, 23).unwrap();
        let _ = views.read_vault_at(day).unwrap();
        assert!(views.lock_read_cache().is_some());

        // Poison the read_cache mutex and ensure read_vault recovers and re-populates cleanly.
        let poisoned_views = Arc::clone(&views);
        let _ = std::thread::spawn(move || {
            let _guard = poisoned_views.read_cache.lock().unwrap();
            panic!("intentional poison");
        })
        .join();
        assert!(views.read_cache.is_poisoned());
        let (recovered, _) = views.read_vault_at(day).unwrap();
        assert_eq!(recovered.source.nodes[0].title, "Alpha");
        assert!(views.lock_read_cache().is_some());

        // Exceeding read_cache_max_bytes must clear the stale cached entry rather than retaining it.
        let oversized = format!(
            "* TODO Big\n:PROPERTIES:\n:ID: big\n:END:\n{}\n",
            "x".repeat(200)
        );
        fs::write(&path, oversized).unwrap();
        let (big, _) = views.read_vault_at(day).unwrap();
        assert_eq!(big.source.nodes[0].title, "Big");
        assert!(views.lock_read_cache().is_none());

        let _ = fs::remove_dir_all(&root);
    }
}
