use std::collections::{HashMap, HashSet};

use exponential_core::{LocalDate, QueryParseError, QuerySort, SortDirection, parse_query};
use exponential_index::views::{LoadedSource, Node, ViewDefinition, built_in_views};
use exponential_index::{Index, IndexedNode};
use exponential_org::FileRevision;
use serde_json::{Map, Value, json};

use crate::protocol::{CURSOR_RESYNC, QUERY_TOO_LARGE};
use crate::{RpcError, VaultViews};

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

pub(super) struct ReadVault {
    pub(super) source: LoadedSource,
    pub(super) files: Vec<FileRecord>,
    pub(super) index: Index,
    indexed_by_location: HashMap<(String, usize), IndexedNode>,
    parsed_by_location: HashMap<(String, usize), usize>,
}

impl ReadVault {
    pub(super) fn open(views: &VaultViews) -> Result<Self, RpcError> {
        let (source, files) = views.load_source()?;
        Self::from_parts(source, files)
    }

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
            .into_iter()
            .map(|node| ((node.path.clone(), node.byte_start), node))
            .collect();
        let parsed_by_location = source
            .nodes
            .iter()
            .enumerate()
            .map(|(index, node)| ((node.path.clone(), node.byte_start), index))
            .collect();
        Ok(Self {
            source,
            files,
            index,
            indexed_by_location,
            parsed_by_location,
        })
    }

    pub(super) fn file_revision(&self, path: &str) -> Option<&str> {
        self.files
            .iter()
            .find(|file| file.path == path)
            .map(|file| file.revision.as_str())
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
        let indexed = self
            .indexed_by_location
            .get(&(parsed.path.clone(), parsed.byte_start))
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
                .map(|revision| FileRecord {
                    path: path.to_owned(),
                    revision: revision.to_owned(),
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

pub(super) fn node_locations(vault: &ReadVault, nodes: &[IndexedNode]) -> Vec<Value> {
    nodes
        .iter()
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
