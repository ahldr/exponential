use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use exponential_core::LocalDate;
use exponential_index::views::{
    EvaluatedView, LoadedSource, Node, ViewDefinition, built_in_views, evaluate_view,
    parse_org_files,
};
use exponential_index::{Index, IndexedNode, SyncError, VaultConfig, discover_org_files};
use exponential_org::FileRevision;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::protocol::{RpcError, SERVICE_UNAVAILABLE};
use crate::{MethodRegistry, RegistryError};

mod capabilities;
mod diagnostics_list;
mod model;
mod node_detail;
mod search_query;
mod search_snippets;
mod view_query;

const SNAPSHOT_METHOD: &str = "vault.snapshot";
const CAPABILITIES_METHOD: &str = "system.capabilities";
const VIEW_QUERY_METHOD: &str = "view.query";
const NODE_DETAIL_METHOD: &str = "node.detail";
const SEARCH_QUERY_METHOD: &str = "search.query";
const DIAGNOSTICS_LIST_METHOD: &str = "diagnostics.list";
const SNAPSHOT_REVISION_DOMAIN: &[u8] = b"exponential.vault-snapshot.v1";

pub struct VaultViews {
    vault: VaultConfig,
    name: String,
    editing: bool,
    views: Vec<ViewDefinition>,
    coordination_dir: Option<PathBuf>,
    method_names: Option<std::sync::Arc<std::sync::Mutex<std::collections::BTreeSet<String>>>>,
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
        })
    }

    pub fn with_coordination_dir(mut self, directory: impl Into<PathBuf>) -> Self {
        self.coordination_dir = Some(directory.into());
        self
    }

    pub fn register(self, registry: &mut MethodRegistry) -> Result<(), RegistryError> {
        registry.ensure_available(&[
            SNAPSHOT_METHOD,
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

    fn snapshot(&self, params: Option<Value>) -> Result<Value, RpcError> {
        let params = parse_params(params)?;
        let today = match params.today.as_deref() {
            Some(raw) => parse_iso_date(raw).ok_or_else(|| {
                RpcError::invalid_params("today must be a valid YYYY-MM-DD calendar date")
            })?,
            None => today_utc()?,
        };
        let (source, file_records) = self.load_source()?;
        let snapshot_revision = snapshot_revision(&source.files, today);
        if params.known_revision.as_deref() == Some(snapshot_revision.as_str()) {
            return Ok(json!({
                "unchanged": true,
                "snapshot_revision": snapshot_revision,
                "today": format_iso_date(today),
            }));
        }

        let index = Index::from_files(
            source
                .files
                .iter()
                .map(|(path, contents)| (path.as_str(), contents.as_str())),
        )
        .map_err(|error| unavailable(error.to_string()))?;
        let indexed = index
            .all_nodes()
            .map_err(|error| unavailable(error.to_string()))?;
        if indexed.len() != source.nodes.len() {
            return Err(unavailable("indexed nodes do not match parsed outline"));
        }
        let indexed_by_location: HashMap<(&str, usize), &IndexedNode> = indexed
            .iter()
            .map(|node| ((node.path.as_str(), node.byte_start), node))
            .collect();
        let contents: HashMap<&str, &str> = source
            .files
            .iter()
            .map(|(path, contents)| (path.as_str(), contents.as_str()))
            .collect();
        let mut nodes = Vec::with_capacity(source.nodes.len());
        for node in &source.nodes {
            let indexed_node = indexed_by_location
                .get(&(node.path.as_str(), node.byte_start))
                .ok_or_else(|| unavailable("indexed node is missing from parsed outline"))?;
            let line = contents
                .get(node.path.as_str())
                .map_or(1, |contents| line_number(contents, node.byte_start));
            nodes.push(node_record(node, indexed_node, line));
        }
        let views = self.evaluate_views(&source, &index, today)?;
        serde_json::to_value(SnapshotReport {
            vault: self.name.clone(),
            snapshot_revision,
            today: format_iso_date(today),
            editing: self.editing,
            files: file_records,
            nodes,
            views,
        })
        .map_err(|error| unavailable(error.to_string()))
    }

    fn load_source(&self) -> Result<(LoadedSource, Vec<FileRecord>), RpcError> {
        let paths =
            discover_org_files(&self.vault).map_err(|error| unavailable(error.to_string()))?;
        let mut files = Vec::with_capacity(paths.len());
        let mut records = Vec::with_capacity(paths.len());
        for relative in paths {
            let path = self.vault.root().join(&relative);
            let bytes = fs::read(&path)
                .map_err(|error| unavailable(format!("cannot read {}: {error}", path.display())))?;
            let revision = FileRevision::from_bytes(&bytes).to_string();
            let source = String::from_utf8(bytes)
                .map_err(|_| unavailable(format!("{relative} is not valid UTF-8")))?;
            records.push(FileRecord {
                path: relative.clone(),
                revision,
            });
            files.push((relative, source));
        }
        let nodes = parse_org_files(
            files
                .iter()
                .map(|(path, source)| (path.as_str(), source.as_str())),
        );
        let file_count = files.len();
        let source = LoadedSource {
            title: self.name.clone(),
            badge: "VAULT",
            file_count,
            files,
            nodes,
        };
        Ok((source, records))
    }

    fn evaluate_views(
        &self,
        source: &LoadedSource,
        index: &Index,
        today: LocalDate,
    ) -> Result<Vec<ViewRecord>, RpcError> {
        let mut records = Vec::with_capacity(self.views.len());
        for definition in &self.views {
            let results = index
                .query(&definition.query, today)
                .map_err(|error| unavailable(error.to_string()))?;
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
    }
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
}
