use std::collections::{HashMap, HashSet};
use std::sync::Mutex;

use exponential_core::{LocalDate, Query, QueryParseError, QuerySort, SortDirection, parse_query};
use exponential_index::views::{LoadedSource, Node, ViewDefinition, built_in_views};
use exponential_index::{Backlink, Index, IndexedNode, IndexedQueryResults};
use exponential_org::FileRevision;
use serde_json::{Map, Value, json};

use crate::RpcError;
use crate::protocol::{CURSOR_RESYNC, QUERY_TOO_LARGE};

use super::diagnostics_list::{DiagnosticRecord, diagnose_sources};
use super::{FileRecord, NodeRecord, line_number, node_record, unavailable};

pub(super) const VIEW_DEFAULT_LIMIT: usize = 50;
pub(super) const VIEW_MAX_LIMIT: usize = 200;
pub(super) const SEARCH_DEFAULT_LIMIT: usize = 50;
pub(super) const SEARCH_MAX_LIMIT: usize = 50;
pub(super) const SEARCH_TOTAL_LIMIT: usize = 500;
pub(super) const SEARCH_QUERY_MAX_BYTES: usize = 1024;
pub(super) const SEARCH_TERM_LIMIT: usize = 64;
pub(super) const DETAIL_LIST_LIMIT: usize = 200;
pub(super) const DETAIL_TEXT_CHARS: usize = 4096;
const DETAIL_CACHE_MAX_ENTRIES: usize = 64;
const DETAIL_CACHE_MAX_BYTES: usize = 8 * 1024 * 1024;
const DETAIL_CACHE_MAX_ENTRY_BYTES: usize = 1024 * 1024;

pub(super) struct ReadVault {
    pub(super) source: LoadedSource,
    pub(super) files: Vec<FileRecord>,
    index: Mutex<Index>,
    indexed_nodes: Vec<IndexedNode>,
    indexed_by_location: HashMap<(String, usize), usize>,
    nodes_by_id: HashMap<String, Vec<usize>>,
    nodes_by_key: HashMap<String, Vec<usize>>,
    parsed_by_location: HashMap<(String, usize), usize>,
    diagnostics: Vec<DiagnosticRecord>,
    detail_cache: Mutex<DetailCache>,
}

#[derive(Default)]
struct DetailCache {
    entries: Vec<DetailCacheEntry>,
    bytes: usize,
}

struct DetailCacheEntry {
    path: String,
    byte_start: usize,
    value: Value,
    bytes: usize,
}

impl DetailCache {
    fn get(&self, path: &str, byte_start: usize) -> Option<Value> {
        self.entries
            .iter()
            .find(|entry| entry.path == path && entry.byte_start == byte_start)
            .map(|entry| entry.value.clone())
    }

    fn insert(&mut self, path: &str, byte_start: usize, value: &Value) {
        let Ok(encoded) = serde_json::to_vec(value) else {
            return;
        };
        let bytes = encoded.len();
        if bytes > DETAIL_CACHE_MAX_ENTRY_BYTES {
            return;
        }
        if let Some(index) = self
            .entries
            .iter()
            .position(|entry| entry.path == path && entry.byte_start == byte_start)
        {
            let removed = self.entries.remove(index);
            self.bytes = self.bytes.saturating_sub(removed.bytes);
        }
        while !self.entries.is_empty()
            && (self.entries.len() >= DETAIL_CACHE_MAX_ENTRIES
                || self.bytes.saturating_add(bytes) > DETAIL_CACHE_MAX_BYTES)
        {
            let removed = self.entries.remove(0);
            self.bytes = self.bytes.saturating_sub(removed.bytes);
        }
        if self.entries.len() < DETAIL_CACHE_MAX_ENTRIES
            && self.bytes.saturating_add(bytes) <= DETAIL_CACHE_MAX_BYTES
        {
            self.entries.push(DetailCacheEntry {
                path: path.to_owned(),
                byte_start,
                value: value.clone(),
                bytes,
            });
            self.bytes += bytes;
        }
    }
}

impl ReadVault {
    pub(super) fn from_parts(
        source: LoadedSource,
        files: Vec<FileRecord>,
    ) -> Result<Self, RpcError> {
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
        let indexed_by_location = indexed
            .iter()
            .enumerate()
            .map(|(index, node)| ((node.path.clone(), node.byte_start), index))
            .collect();
        let mut nodes_by_id: HashMap<String, Vec<usize>> = HashMap::new();
        let mut nodes_by_key: HashMap<String, Vec<usize>> = HashMap::new();
        for (index, node) in indexed.iter().enumerate() {
            if let Some(id) = node.id.as_deref() {
                nodes_by_id.entry(id.to_owned()).or_default().push(index);
            }
            if let Some(key) = node.exp_key.as_deref() {
                nodes_by_key.entry(key.to_owned()).or_default().push(index);
            }
        }
        let parsed_by_location = source
            .nodes
            .iter()
            .enumerate()
            .map(|(index, node)| ((node.path.clone(), node.byte_start), index))
            .collect();
        let diagnostics = diagnose_sources(&source.files);
        Ok(Self {
            source,
            files,
            index: Mutex::new(index),
            indexed_nodes: indexed,
            indexed_by_location,
            nodes_by_id,
            nodes_by_key,
            parsed_by_location,
            diagnostics,
            detail_cache: Mutex::new(DetailCache::default()),
        })
    }

    fn lock_index(&self) -> Result<std::sync::MutexGuard<'_, Index>, RpcError> {
        self.index
            .lock()
            .map_err(|_| unavailable("read index lock is unavailable"))
    }

    pub(super) fn with_index<T>(
        &self,
        run: impl FnOnce(&Index) -> Result<T, exponential_index::IndexError>,
    ) -> Result<T, RpcError> {
        let index = self.lock_index()?;
        run(&index).map_err(index_error)
    }

    pub(super) fn query(
        &self,
        query: &Query,
        today: LocalDate,
    ) -> Result<IndexedQueryResults, RpcError> {
        self.with_index(|index| index.query(query, today))
    }

    pub(super) fn indexed_nodes(&self) -> &[IndexedNode] {
        &self.indexed_nodes
    }

    pub(super) fn find_nodes(&self, kind: &str, value: &str) -> Vec<&IndexedNode> {
        let indices = if kind == "id" {
            self.nodes_by_id.get(value)
        } else {
            self.nodes_by_key.get(value)
        };
        indices
            .map(|indices| {
                indices
                    .iter()
                    .filter_map(|index| self.indexed_nodes.get(*index))
                    .collect()
            })
            .unwrap_or_default()
    }

    pub(super) fn search_terms(&self, terms: &[String]) -> Result<Vec<IndexedNode>, RpcError> {
        self.with_index(|index| index.search_terms(terms))
    }

    pub(super) fn outgoing_links_at(
        &self,
        path: &str,
        byte_start: usize,
    ) -> Result<Vec<Backlink>, RpcError> {
        self.with_index(|index| index.outgoing_links_at(path, byte_start))
    }

    pub(super) fn nodes_by_id(&self, id: &str) -> Vec<&IndexedNode> {
        self.nodes_by_id
            .get(id)
            .map(|indices| {
                indices
                    .iter()
                    .filter_map(|index| self.indexed_nodes.get(*index))
                    .collect()
            })
            .unwrap_or_default()
    }

    pub(super) fn backlinks(&self, id: &str) -> Result<Vec<Backlink>, RpcError> {
        self.with_index(|index| index.backlinks(id))
    }

    pub(super) fn diagnostics_for_path(&self, path: &str) -> Vec<DiagnosticRecord> {
        self.diagnostics
            .iter()
            .filter(|diagnostic| diagnostic.path == path)
            .cloned()
            .collect()
    }

    pub(super) fn cached_detail(&self, path: &str, byte_start: usize) -> Option<Value> {
        match self.detail_cache.lock() {
            Ok(cache) => cache.get(path, byte_start),
            Err(poisoned) => poisoned.into_inner().get(path, byte_start),
        }
    }

    pub(super) fn cache_detail(&self, path: &str, byte_start: usize, value: &Value) {
        match self.detail_cache.lock() {
            Ok(mut cache) => cache.insert(path, byte_start, value),
            Err(poisoned) => poisoned.into_inner().insert(path, byte_start, value),
        }
    }

    pub(super) fn body_for_indexed(&self, indexed: &IndexedNode) -> Option<&str> {
        let parsed_index = *self
            .parsed_by_location
            .get(&(indexed.path.clone(), indexed.byte_start))?;
        self.source
            .nodes
            .get(parsed_index)
            .map(|node| node.body.as_str())
    }

    pub(super) fn file_revision(&self, path: &str) -> Option<&str> {
        self.files
            .iter()
            .find(|file| file.path == path)
            .map(|file| file.revision.as_str())
    }

    pub(super) fn file_record(&self, path: &str) -> Option<&FileRecord> {
        self.files.iter().find(|file| file.path == path)
    }

    pub(super) fn source_text(&self, path: &str) -> Option<&str> {
        self.source
            .files
            .iter()
            .find(|(candidate, _)| candidate == path)
            .map(|(_, contents)| contents.as_str())
    }

    pub(super) fn line_of(&self, path: &str, byte_start: usize) -> usize {
        self.source_text(path)
            .map_or(1, |source| line_number(source, byte_start))
    }

    pub(super) fn summary_for_indexed(
        &self,
        indexed: &IndexedNode,
    ) -> Result<NodeRecord, RpcError> {
        let parsed_index = self
            .parsed_by_location
            .get(&(indexed.path.clone(), indexed.byte_start))
            .copied()
            .ok_or_else(|| unavailable("parsed node is missing from outline"))?;
        let parsed = &self.source.nodes[parsed_index];
        let line = self.line_of(&indexed.path, indexed.byte_start);
        Ok(node_record(parsed, indexed, line))
    }

    pub(super) fn summary_for_parsed_index(&self, index: usize) -> Result<NodeRecord, RpcError> {
        let parsed: &Node = self
            .source
            .nodes
            .get(index)
            .ok_or_else(|| unavailable("parsed node is missing from outline"))?;
        let indexed_index = self
            .indexed_by_location
            .get(&(parsed.path.clone(), parsed.byte_start))
            .ok_or_else(|| unavailable("indexed node is missing from parsed outline"))?;
        let indexed = self
            .indexed_nodes
            .get(*indexed_index)
            .ok_or_else(|| unavailable("indexed node is missing from parsed outline"))?;
        let line = self.line_of(&parsed.path, parsed.byte_start);
        Ok(node_record(parsed, indexed, line))
    }
}

pub(super) fn revision_hex(revision: &str) -> &str {
    revision.split_once(' ').map_or(revision, |(hex, _)| hex)
}

pub(super) fn digest(label: &str, binding: &str) -> String {
    let mut bytes = Vec::with_capacity(label.len() + binding.len() + 1);
    bytes.extend_from_slice(label.as_bytes());
    bytes.push(0);
    bytes.extend_from_slice(binding.as_bytes());
    revision_hex(&FileRevision::from_bytes(&bytes).to_string()).to_owned()
}

pub(super) fn encode_cursor(label: &str, binding: &str, offset: usize) -> String {
    format!("v1:{}:{offset}", digest(label, binding))
}

pub(super) fn decode_cursor(label: &str, binding: &str, cursor: &str) -> Result<usize, RpcError> {
    let mut parts = cursor.split(':');
    let (Some("v1"), Some(token), Some(offset), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err(RpcError::invalid_params("invalid pagination cursor"));
    };
    let offset = offset
        .parse::<usize>()
        .map_err(|_| RpcError::invalid_params("invalid pagination cursor"))?;
    if token.len() != 64
        || !token
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
    {
        return Err(RpcError::invalid_params("invalid pagination cursor"));
    }
    if token != digest(label, binding) {
        return Err(RpcError::new(
            CURSOR_RESYNC,
            "pagination cursor requires resynchronization from the first page",
        ));
    }
    Ok(offset)
}

pub(super) fn parse_limit(
    limit: Option<usize>,
    default: usize,
    max: usize,
    name: &str,
) -> Result<usize, RpcError> {
    let limit = limit.unwrap_or(default);
    if limit == 0 || limit > max {
        return Err(RpcError::invalid_params(format!(
            "{name} must be between 1 and {max}"
        )));
    }
    Ok(limit)
}

pub(super) fn parse_today(raw: Option<&str>) -> Result<LocalDate, RpcError> {
    match raw {
        Some(raw) => super::parse_iso_date(raw).ok_or_else(|| {
            RpcError::invalid_params("today must be a valid YYYY-MM-DD calendar date")
        }),
        None => super::today_utc(),
    }
}

pub(super) fn parse_sort_param(raw: &str) -> Result<(QuerySort, SortDirection), RpcError> {
    let (direction, field) = if let Some(field) = raw.strip_prefix('-') {
        (SortDirection::Descending, field)
    } else if let Some(field) = raw.strip_prefix('+') {
        (SortDirection::Ascending, field)
    } else {
        (SortDirection::Ascending, raw)
    };
    let sort = match field {
        "title" => QuerySort::Title,
        "state" => QuerySort::State,
        "priority" => QuerySort::Priority,
        "deadline" => QuerySort::Deadline,
        _ => {
            return Err(RpcError::invalid_params(
                "sort must be title, state, priority or deadline with an optional +/- prefix",
            ));
        }
    };
    Ok((sort, direction))
}

pub(super) fn parse_direction(raw: &str) -> Result<SortDirection, RpcError> {
    match raw {
        "asc" | "ascending" => Ok(SortDirection::Ascending),
        "desc" | "descending" => Ok(SortDirection::Descending),
        _ => Err(RpcError::invalid_params("direction must be asc or desc")),
    }
}

pub(super) fn query_parse_error(error: QueryParseError) -> RpcError {
    let message = format!("invalid query: {error}");
    if matches!(
        error.kind,
        exponential_core::QueryParseErrorKind::QueryTooLong { .. }
    ) {
        return RpcError::new(QUERY_TOO_LARGE, message).with_data(json!({
            "start": error.span.start,
            "end": error.span.end,
        }));
    }
    RpcError::invalid_params(message).with_data(json!({
        "start": error.span.start,
        "end": error.span.end,
    }))
}

pub(super) fn parse_query_param(raw: &str) -> Result<exponential_core::Query, RpcError> {
    parse_query(raw).map_err(query_parse_error)
}

pub(super) fn bounded_text(value: &str, max_chars: usize) -> (String, bool) {
    match value.char_indices().nth(max_chars) {
        Some((index, _)) => (value[..index].to_owned(), true),
        None => (value.to_owned(), false),
    }
}

pub(super) fn touched_files<'a>(
    vault: &ReadVault,
    paths: impl IntoIterator<Item = &'a str>,
) -> Result<Vec<FileRecord>, RpcError> {
    let mut paths: Vec<&str> = paths
        .into_iter()
        .collect::<HashSet<_>>()
        .into_iter()
        .collect();
    paths.sort_unstable();
    paths
        .into_iter()
        .map(|path| {
            vault
                .file_revision(path)
                .map(|revision| {
                    let (capture_state, active_states, terminal_states, workflow_supported) =
                        super::capture_metadata(vault.source_text(path).unwrap_or(""));
                    FileRecord {
                        path: path.to_owned(),
                        revision: revision.to_owned(),
                        capture_state,
                        active_states,
                        terminal_states,
                        workflow_supported,
                    }
                })
                .ok_or_else(|| unavailable(format!("missing file revision for {path}")))
        })
        .collect()
}

pub(super) fn index_error(error: exponential_index::IndexError) -> RpcError {
    match error {
        exponential_index::IndexError::InvalidQuery(error) => query_parse_error(error),
        other => unavailable(other.to_string()),
    }
}

pub(super) fn record_object(record: &NodeRecord) -> Result<Map<String, Value>, RpcError> {
    serde_json::to_value(record)
        .ok()
        .and_then(|value| value.as_object().cloned())
        .ok_or_else(|| unavailable("cannot encode node summary"))
}

pub(super) fn group_label_for_adhoc(key: &exponential_core::QueryGroupKey) -> String {
    use exponential_core::QueryGroupKey;
    match key {
        QueryGroupKey::Kind(kind) => kind.as_str().to_owned(),
        QueryGroupKey::State(state) => state.clone(),
        QueryGroupKey::Priority(priority) => priority.to_string(),
        QueryGroupKey::Missing => "(none)".to_owned(),
    }
}

pub(super) fn find_builtin_view(id: &str) -> Result<ViewDefinition, RpcError> {
    built_in_views()
        .into_iter()
        .find(|definition| definition.id == id)
        .ok_or_else(|| RpcError::invalid_params(format!("unknown built-in view: {id}")))
}

pub(super) fn node_locations<'a>(
    vault: &ReadVault,
    nodes: impl IntoIterator<Item = &'a IndexedNode>,
) -> Vec<Value> {
    nodes
        .into_iter()
        .map(|node| {
            json!({
                "path": node.path,
                "line": vault.line_of(&node.path, node.byte_start),
                "byte_start": node.byte_start,
                "byte_end": node.byte_end,
                "title": node.title,
                "id": node.id,
                "exp_key": node.exp_key,
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn detail_cache_bounds_entries_bytes_and_isolates_keys() {
        let mut cache = DetailCache::default();
        cache.insert("a.org", 0, &json!({"value": "alpha"}));
        assert_eq!(cache.get("a.org", 0), Some(json!({"value": "alpha"})));
        assert_eq!(cache.get("b.org", 0), None);
        assert_eq!(cache.get("a.org", 1), None);

        let replacement = json!({"value": "beta"});
        cache.insert("a.org", 0, &replacement);
        assert_eq!(cache.get("a.org", 0), Some(replacement));
        assert_eq!(cache.entries.len(), 1);

        let oversized = json!({"value": "x".repeat(DETAIL_CACHE_MAX_ENTRY_BYTES)});
        cache.insert("oversized.org", 0, &oversized);
        assert_eq!(cache.get("oversized.org", 0), None);

        for index in 0..DETAIL_CACHE_MAX_ENTRIES + 5 {
            cache.insert(&format!("{index}.org"), 0, &json!({"index": index}));
        }
        assert!(cache.entries.len() <= DETAIL_CACHE_MAX_ENTRIES);
        assert!(cache.bytes <= DETAIL_CACHE_MAX_BYTES);
        assert_eq!(cache.get("0.org", 0), None);
        assert!(cache.get("20.org", 0).is_some());

        let large = "y".repeat(DETAIL_CACHE_MAX_ENTRY_BYTES / 2);
        for index in 0..((DETAIL_CACHE_MAX_BYTES / large.len()) + 2) {
            cache.insert(&format!("large-{index}.org"), 0, &json!({"value": large}));
            assert!(cache.entries.len() <= DETAIL_CACHE_MAX_ENTRIES);
            assert!(cache.bytes <= DETAIL_CACHE_MAX_BYTES);
        }
        assert!(cache.entries.len() * large.len() <= DETAIL_CACHE_MAX_BYTES);
    }
}
