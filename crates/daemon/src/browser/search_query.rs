use std::collections::{BTreeSet, HashMap, HashSet};

use exponential_core::{EntityKind, Query, QueryFilter, QuerySort, SavedQuery, SortDirection};
use exponential_index::IndexedNode;
use serde::Deserialize;
use serde_json::{Map, Value, json};

use crate::RpcError;
use crate::VaultViews;
use crate::protocol::QUERY_TOO_LARGE;

use super::model::{
    ReadVault, SEARCH_DEFAULT_LIMIT, SEARCH_MAX_LIMIT, SEARCH_QUERY_MAX_BYTES, SEARCH_TERM_LIMIT,
    SEARCH_TOTAL_LIMIT, decode_cursor, encode_cursor, find_builtin_view, index_error, parse_limit,
    parse_query_param, parse_sort_param, parse_today, record_object, touched_files,
};

const CURSOR_LABEL: &str = "search.query";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct SearchQueryParams {
    #[serde(default)]
    query: Option<String>,
    #[serde(default)]
    scope: Option<String>,
    #[serde(default)]
    filters: Option<String>,
    #[serde(default)]
    sort: Option<String>,
    #[serde(default)]
    direction: Option<String>,
    #[serde(default)]
    archived: Option<bool>,
    #[serde(default)]
    today: Option<String>,
    #[serde(default)]
    known_revision: Option<String>,
    #[serde(default)]
    limit: Option<usize>,
    #[serde(default)]
    offset: Option<usize>,
    #[serde(default)]
    cursor: Option<String>,
}

enum Scope {
    Vault,
    PathPrefix(String),
    Filter(QueryFilter),
}

impl Scope {
    fn parse(raw: &str) -> Result<Self, RpcError> {
        if raw == "vault" {
            return Ok(Self::Vault);
        }
        if let Some(prefix) = raw.strip_prefix("path:") {
            let prefix = prefix.trim_end_matches('/');
            if prefix.is_empty()
                || prefix.starts_with('/')
                || prefix
                    .split('/')
                    .any(|part| part == ".." || part == "." || part.is_empty())
                || prefix.chars().any(char::is_control)
            {
                return Err(RpcError::invalid_params(
                    "scope path prefix must be a relative vault path",
                ));
            }
            return Ok(Self::PathPrefix(prefix.to_owned()));
        }
        let kind = match raw {
            "task" | "tasks" => Some(EntityKind::Task),
            "project" | "projects" => Some(EntityKind::Project),
            "goal" | "goals" => Some(EntityKind::Goal),
            "area" | "areas" => Some(EntityKind::Area),
            "milestone" | "milestones" => Some(EntityKind::Milestone),
            "epic" | "epics" => Some(EntityKind::Epic),
            "note" | "notes" => Some(EntityKind::Note),
            _ => None,
        };
        if let Some(kind) = kind {
            return Ok(Self::Filter(QueryFilter::Kind(kind)));
        }
        if let Some(id) = raw.strip_prefix("view:") {
            find_builtin_view(id)?;
            return Ok(Self::Vault);
        }
        Err(RpcError::invalid_params(
            "scope must be vault, path:PREFIX, a node kind or view:ID",
        ))
    }

    fn matches_path(&self, path: &str) -> bool {
        match self {
            Self::PathPrefix(prefix) => path == prefix || path.starts_with(&format!("{prefix}/")),
            _ => true,
        }
    }
}

struct Candidate {
    node: IndexedNode,
    exact: Option<&'static str>,
    ambiguous: bool,
}

pub(super) fn search_query(views: &VaultViews, params: Option<Value>) -> Result<Value, RpcError> {
    let params: SearchQueryParams = serde_json::from_value(params.unwrap_or(Value::Null))
        .map_err(|_| RpcError::invalid_params("expected search.query parameters"))?;
    if params.cursor.is_some() && params.offset.is_some() {
        return Err(RpcError::invalid_params(
            "provide either cursor or offset, not both",
        ));
    }
    let limit = parse_limit(
        params.limit,
        SEARCH_DEFAULT_LIMIT,
        SEARCH_MAX_LIMIT,
        "limit",
    )?;
    let today = parse_today(params.today.as_deref())?;
    let scope_raw = params.scope.as_deref().unwrap_or("vault").to_owned();
    let scope = Scope::parse(&scope_raw)?;

    let main_raw = params.query.as_deref().unwrap_or("");
    if main_raw.len() > SEARCH_QUERY_MAX_BYTES {
        return Err(RpcError::new(
            QUERY_TOO_LARGE,
            format!("search query exceeds {SEARCH_QUERY_MAX_BYTES} bytes"),
        )
        .with_data(json!({
            "field": "query",
            "max_bytes": SEARCH_QUERY_MAX_BYTES,
            "bytes": main_raw.len(),
        })));
    }
    let filters_raw = params.filters.as_deref().unwrap_or("");
    if filters_raw.len() > SEARCH_QUERY_MAX_BYTES {
        return Err(RpcError::new(
            QUERY_TOO_LARGE,
            format!("search filters exceed {SEARCH_QUERY_MAX_BYTES} bytes"),
        )
        .with_data(json!({
            "field": "filters",
            "max_bytes": SEARCH_QUERY_MAX_BYTES,
            "bytes": filters_raw.len(),
        })));
    }
    let combined_bytes = main_raw.len().saturating_add(filters_raw.len());
    if combined_bytes > SEARCH_QUERY_MAX_BYTES {
        return Err(RpcError::new(
            QUERY_TOO_LARGE,
            format!("combined search query and filters exceed {SEARCH_QUERY_MAX_BYTES} bytes"),
        )
        .with_data(json!({
            "field": "query+filters",
            "max_bytes": SEARCH_QUERY_MAX_BYTES,
            "bytes": combined_bytes,
        })));
    }
    let main_query = parse_query_param(main_raw)?;
    let filter_query = if filters_raw.is_empty() {
        Query::default()
    } else {
        parse_query_param(filters_raw)?
    };
    if main_query.saved.group.is_some() || filter_query.saved.group.is_some() {
        return Err(RpcError::invalid_params(
            "search.query does not support group clauses",
        ));
    }
    let mut query = Query {
        text: main_query
            .text
            .into_iter()
            .chain(filter_query.text)
            .collect(),
        saved: SavedQuery {
            filters: main_query
                .saved
                .filters
                .into_iter()
                .chain(filter_query.saved.filters)
                .collect(),
            group: None,
            sort: if filter_query.saved.sort != QuerySort::Title
                || filter_query.saved.direction != SortDirection::Ascending
            {
                filter_query.saved.sort
            } else {
                main_query.saved.sort
            },
            direction: if filter_query.saved.sort != QuerySort::Title
                || filter_query.saved.direction != SortDirection::Ascending
            {
                filter_query.saved.direction
            } else {
                main_query.saved.direction
            },
        },
    };
    let mut clause_archived: Option<bool> = None;
    for filter in &query.saved.filters {
        if let QueryFilter::Archived(value) = filter {
            if let Some(previous) = clause_archived
                && previous != *value
            {
                return Err(RpcError::invalid_params(
                    "conflicting archived: clauses in query and filters",
                ));
            }
            clause_archived = Some(*value);
        }
    }
    let archived = match (params.archived, clause_archived) {
        (Some(parameter), Some(clause)) if parameter != clause => {
            return Err(RpcError::invalid_params(
                "archived parameter conflicts with archived: clause in query or filters",
            ));
        }
        (Some(parameter), _) => parameter,
        (None, Some(clause)) => clause,
        (None, None) => false,
    };
    if query.text.len() > SEARCH_TERM_LIMIT {
        return Err(RpcError::new(
            QUERY_TOO_LARGE,
            format!("search query contains more than {SEARCH_TERM_LIMIT} terms"),
        )
        .with_data(json!({"max_terms": SEARCH_TERM_LIMIT})));
    }

    let (explicit_sort, direction) = match (params.sort.as_deref(), params.direction.as_deref()) {
        (Some("relevance"), direction) => {
            if direction.is_some() {
                return Err(RpcError::invalid_params(
                    "direction is not valid with relevance sort",
                ));
            }
            (None, None)
        }
        (Some(raw), direction) => {
            let (sort, parsed_direction) = parse_sort_param(raw)?;
            let direction = match direction {
                Some(raw) => super::model::parse_direction(raw)?,
                None => parsed_direction,
            };
            (Some(sort), Some(direction))
        }
        (None, Some(_)) => {
            return Err(RpcError::invalid_params(
                "direction requires an explicit sort",
            ));
        }
        (None, None) => {
            if query.saved.sort != QuerySort::Title
                || query.saved.direction != SortDirection::Ascending
            {
                (Some(query.saved.sort), Some(query.saved.direction))
            } else {
                (None, None)
            }
        }
    };
    let relevance = explicit_sort.is_none();
    if let (Some(sort), Some(direction)) = (explicit_sort, direction) {
        query.saved.sort = sort;
        query.saved.direction = direction;
    } else {
        query.saved.sort = QuerySort::Title;
        query.saved.direction = SortDirection::Ascending;
    }
    let canonical_query = query.to_string();

    let mut evaluation_query = query.clone();
    match &scope {
        Scope::Filter(filter) => evaluation_query.saved.filters.push(filter.clone()),
        Scope::Vault | Scope::PathPrefix(_) => {}
    }
    if let Some(raw) = scope_raw.strip_prefix("view:") {
        let definition = find_builtin_view(raw)?;
        if !definition.query.text.is_empty() {
            return Err(RpcError::invalid_params(
                "built-in view scope with text terms is unsupported",
            ));
        }
        evaluation_query
            .saved
            .filters
            .extend(definition.query.saved.filters);
    }

    let (source, files) = views.load_source()?;
    let snapshot_revision = super::snapshot_revision(&source.files, today);
    let today_iso = super::format_iso_date(today);
    let sort_label = if relevance {
        "relevance"
    } else {
        match query.saved.sort {
            QuerySort::Title => "title",
            QuerySort::State => "state",
            QuerySort::Priority => "priority",
            QuerySort::Deadline => "deadline",
        }
    };
    let direction_label = if relevance {
        None
    } else {
        Some(match query.saved.direction {
            SortDirection::Ascending => "asc",
            SortDirection::Descending => "desc",
        })
    };
    let binding = format!(
        "{canonical_query}\0{}\0{archived}\0{sort_label}\0{}\0{snapshot_revision}",
        scope_raw,
        direction_label.unwrap_or("")
    );
    let offset = match params.cursor.as_deref() {
        Some(cursor) => decode_cursor(CURSOR_LABEL, &binding, cursor)?,
        None => params.offset.unwrap_or(0),
    };
    if params.known_revision.as_deref() == Some(snapshot_revision.as_str()) {
        return Ok(json!({
            "unchanged": true,
            "snapshot_revision": snapshot_revision,
            "known_revision": snapshot_revision,
            "today": today_iso,
        }));
    }
    let vault = ReadVault::from_parts(source, files)?;

    let all_nodes = vault.index.all_nodes().map_err(index_error)?;
    let mut id_counts: HashMap<&str, usize> = HashMap::new();
    let mut key_counts: HashMap<&str, usize> = HashMap::new();
    for node in &all_nodes {
        if let Some(id) = node.id.as_deref() {
            *id_counts.entry(id).or_default() += 1;
        }
        if let Some(key) = node.exp_key.as_deref() {
            *key_counts.entry(key).or_default() += 1;
        }
    }

    let filter_only = Query {
        text: Vec::new(),
        saved: SavedQuery {
            filters: evaluation_query.saved.filters.clone(),
            group: None,
            sort: QuerySort::Title,
            direction: SortDirection::Ascending,
        },
    };
    let allowed: HashSet<(String, usize)> = vault
        .index
        .query(&filter_only, today)
        .map_err(index_error)?
        .flat()
        .ok_or_else(|| super::unavailable("filter query unexpectedly grouped"))?
        .into_iter()
        .map(|node| (node.path, node.byte_start))
        .collect();

    let terms = query.text.clone();
    let mut exact_map: HashMap<(String, usize), (&'static str, bool)> = HashMap::new();
    if terms.len() == 1 {
        let selector = terms[0].as_str();
        for node in &all_nodes {
            let exact = if node.id.as_deref() == Some(selector) {
                Some("id")
            } else if node.exp_key.as_deref() == Some(selector) {
                Some("key")
            } else {
                None
            };
            let Some(exact) = exact else {
                continue;
            };
            let location = (node.path.clone(), node.byte_start);
            if !allowed.contains(&location) || !scope.matches_path(&node.path) {
                continue;
            }
            let ambiguous = match exact {
                "id" => id_counts.get(selector).copied().unwrap_or(0) > 1,
                _ => key_counts.get(selector).copied().unwrap_or(0) > 1,
            };
            exact_map.insert(location, (exact, ambiguous));
        }
    }

    let mut fts_candidates: Vec<IndexedNode> = Vec::new();
    if !terms.is_empty() {
        let fts = vault.index.search_terms(&terms).map_err(index_error)?;
        for node in fts {
            let location = (node.path.clone(), node.byte_start);
            if exact_map.contains_key(&location)
                || !allowed.contains(&location)
                || !scope.matches_path(&node.path)
                || (!archived && node_is_archived(&node))
            {
                continue;
            }
            fts_candidates.push(node);
        }
    }

    let filter_only_search = terms.is_empty() && !evaluation_query.saved.filters.is_empty();
    let mut ordered: Vec<Candidate> = Vec::new();
    if filter_only_search {
        let filtered_query = Query {
            text: Vec::new(),
            saved: SavedQuery {
                filters: evaluation_query.saved.filters.clone(),
                group: None,
                sort: query.saved.sort,
                direction: query.saved.direction,
            },
        };
        let filtered = vault
            .index
            .query(&filtered_query, today)
            .map_err(index_error)?
            .flat()
            .ok_or_else(|| super::unavailable("filter-only search query unexpectedly grouped"))?;
        for node in filtered {
            if !scope.matches_path(&node.path) || (!archived && node_is_archived(&node)) {
                continue;
            }
            ordered.push(Candidate {
                node,
                exact: None,
                ambiguous: false,
            });
        }
    } else if relevance {
        let mut exact_entries: Vec<_> = exact_map.into_iter().collect();
        exact_entries.sort_by(|left, right| {
            let left_kind = usize::from(left.1.0 != "id");
            let right_kind = usize::from(right.1.0 != "id");
            (left_kind, left.0.0.as_str(), left.0.1).cmp(&(
                right_kind,
                right.0.0.as_str(),
                right.0.1,
            ))
        });
        for ((path, byte_start), (exact, ambiguous)) in exact_entries {
            let node = all_nodes
                .iter()
                .find(|node| node.path == path && node.byte_start == byte_start)
                .cloned()
                .ok_or_else(|| super::unavailable("search candidate disappeared"))?;
            ordered.push(Candidate {
                node,
                exact: Some(exact),
                ambiguous,
            });
        }
        fts_candidates.sort_by_key(search_band);
        for node in fts_candidates {
            ordered.push(Candidate {
                node,
                exact: None,
                ambiguous: false,
            });
        }
    } else {
        let sorted_query = Query {
            text: Vec::new(),
            saved: SavedQuery {
                filters: evaluation_query.saved.filters.clone(),
                group: None,
                sort: query.saved.sort,
                direction: query.saved.direction,
            },
        };
        let sorted = vault
            .index
            .query(&sorted_query, today)
            .map_err(index_error)?
            .flat()
            .ok_or_else(|| super::unavailable("sorted search query unexpectedly grouped"))?;
        let mut exact_pending = exact_map;
        let fts_locations: HashMap<(String, usize), IndexedNode> = fts_candidates
            .into_iter()
            .map(|node| ((node.path.clone(), node.byte_start), node))
            .collect();
        for node in sorted {
            if !scope.matches_path(&node.path) {
                continue;
            }
            let location = (node.path.clone(), node.byte_start);
            if let Some((exact, ambiguous)) = exact_pending.remove(&location) {
                ordered.push(Candidate {
                    node,
                    exact: Some(exact),
                    ambiguous,
                });
            } else if let Some(candidate) = fts_locations.get(&location) {
                ordered.push(Candidate {
                    node: candidate.clone(),
                    exact: None,
                    ambiguous: false,
                });
            }
        }
    }

    let total_matches = ordered.len();
    let total = total_matches.min(SEARCH_TOTAL_LIMIT);
    let truncated = total_matches > SEARCH_TOTAL_LIMIT;
    let page_end = offset.saturating_add(limit).min(total);
    let page: &[Candidate] = if offset >= total {
        &[]
    } else {
        &ordered[offset..page_end]
    };

    let mut hits = Vec::with_capacity(page.len());
    let mut paths = BTreeSet::new();
    for candidate in page {
        paths.insert(candidate.node.path.clone());
        hits.push(build_hit(
            &vault,
            &candidate.node,
            candidate.exact,
            candidate.ambiguous,
            &terms,
        )?);
    }
    let files = touched_files(&vault, paths.iter().map(String::as_str))?;
    let returned = hits.len();
    let has_more = offset.saturating_add(returned) < total;
    let next_cursor = has_more.then(|| encode_cursor(CURSOR_LABEL, &binding, offset + returned));

    let mut response = Map::new();
    response.insert("query".into(), Value::String(canonical_query));
    response.insert("scope".into(), Value::String(scope_raw));
    response.insert("archived".into(), json!(archived));
    response.insert("sort".into(), Value::String(sort_label.to_owned()));
    response.insert(
        "direction".into(),
        direction_label.map_or(Value::Null, |value| Value::String(value.to_owned())),
    );
    response.insert("today".into(), Value::String(today_iso));
    response.insert(
        "known_revision".into(),
        Value::String(snapshot_revision.clone()),
    );
    response.insert("snapshot_revision".into(), Value::String(snapshot_revision));
    response.insert("files".into(), json!(files));
    response.insert("total".into(), json!(total));
    response.insert("truncated".into(), json!(truncated));
    response.insert("offset".into(), json!(offset));
    response.insert("limit".into(), json!(limit));
    response.insert("returned".into(), json!(returned));
    response.insert("has_more".into(), json!(has_more));
    response.insert(
        "next_cursor".into(),
        next_cursor.map_or(Value::Null, Value::String),
    );
    response.insert("hits".into(), Value::Array(hits));
    Ok(Value::Object(response))
}

fn node_is_archived(node: &IndexedNode) -> bool {
    node.tags.iter().any(|tag| tag == "ARCHIVE")
}

fn search_band(node: &IndexedNode) -> u8 {
    if node_is_archived(node) {
        return 6;
    }
    match node.keyword.as_deref() {
        Some("NEXT" | "ACTIVE" | "TODO") => 1,
        Some("INBOX") => 2,
        Some("WAITING") => 3,
        Some("SOMEDAY") => 4,
        Some(_) if node.is_terminal == Some(true) => 5,
        Some(_) => 4,
        None => 5,
    }
}

fn build_hit(
    vault: &ReadVault,
    node: &IndexedNode,
    exact: Option<&'static str>,
    ambiguous: bool,
    terms: &[String],
) -> Result<Value, RpcError> {
    let summary = vault.summary_for_indexed(node)?;
    let mut object = record_object(&summary)?;
    object.insert(
        "exact".into(),
        exact.map_or(Value::Null, |value| Value::String(value.to_owned())),
    );
    object.insert("ambiguous".into(), json!(ambiguous));
    let (snippets, matched_fields) =
        super::search_snippets::build_snippets(vault, node, exact, terms);
    object.insert("matched_fields".into(), json!(matched_fields));
    object.insert("snippets".into(), json!(snippets));
    Ok(Value::Object(object))
}
