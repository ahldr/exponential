use std::collections::{BTreeMap, BTreeSet};

use exponential_core::QueryGroup;
use exponential_index::IndexedNode;
use exponential_index::views::{EvaluatedView, ViewDefinition, ViewLayout, evaluate_view};
use serde::Deserialize;
use serde_json::{Map, Value, json};

use crate::RpcError;
use crate::VaultViews;

use super::model::{
    ReadVault, VIEW_DEFAULT_LIMIT, VIEW_MAX_LIMIT, decode_cursor, encode_cursor, find_builtin_view,
    parse_direction, parse_limit, parse_query_param, parse_sort_param, parse_today, touched_files,
};

const CURSOR_LABEL: &str = "view.query";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ViewQueryParams {
    #[serde(default)]
    view: Option<String>,
    #[serde(default)]
    query: Option<String>,
    #[serde(default)]
    group: Option<String>,
    #[serde(default)]
    sort: Option<String>,
    #[serde(default)]
    direction: Option<String>,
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
    #[serde(default)]
    layout: Option<String>,
}

enum ItemId {
    Parsed(usize),
    Indexed(Box<IndexedNode>),
}

struct GroupItems {
    label: String,
    total: usize,
    items: Vec<ItemId>,
}

enum Evaluation {
    Flat(Vec<ItemId>),
    Grouped(Vec<GroupItems>),
}

pub(super) fn view_query(views: &VaultViews, params: Option<Value>) -> Result<Value, RpcError> {
    let params: ViewQueryParams = serde_json::from_value(params.unwrap_or(Value::Null))
        .map_err(|_| RpcError::invalid_params("expected view.query parameters"))?;
    if params.cursor.is_some() && params.offset.is_some() {
        return Err(RpcError::invalid_params(
            "provide either cursor or offset, not both",
        ));
    }
    let limit = parse_limit(params.limit, VIEW_DEFAULT_LIMIT, VIEW_MAX_LIMIT, "limit")?;
    let today = parse_today(params.today.as_deref())?;

    let layout_hint = match params.layout.as_deref() {
        None => None,
        Some("board") => Some(ViewLayout::Board),
        Some(_) => return Err(RpcError::invalid_params("layout must be board")),
    };
    let (mut query, view_id, label, mut layout) =
        match (params.view.as_deref(), params.query.as_deref()) {
            (Some(id), None) => {
                let definition = find_builtin_view(id)?;
                (
                    definition.query.clone(),
                    Some(definition.id.clone()),
                    Some(definition.label.clone()),
                    Some(definition.layout),
                )
            }
            (None, Some(raw)) => (parse_query_param(raw)?, None, None, None),
            (Some(_), Some(_)) => {
                return Err(RpcError::invalid_params(
                    "provide either view or query, not both",
                ));
            }
            (None, None) => {
                return Err(RpcError::invalid_params("view or query is required"));
            }
        };
    if view_id.is_none() {
        layout = layout_hint;
    }

    if let Some(raw) = params.group.as_deref() {
        query.saved.group = match raw {
            "none" => None,
            "kind" => Some(QueryGroup::Kind),
            "state" => Some(QueryGroup::State),
            "priority" => Some(QueryGroup::Priority),
            _ => {
                return Err(RpcError::invalid_params(
                    "group must be kind, state, priority or none",
                ));
            }
        };
    }
    if let Some(raw) = params.sort.as_deref() {
        let (sort, direction) = parse_sort_param(raw)?;
        query.saved.sort = sort;
        query.saved.direction = match params.direction.as_deref() {
            Some(raw) => parse_direction(raw)?,
            None => direction,
        };
    } else if let Some(raw) = params.direction.as_deref() {
        query.saved.direction = parse_direction(raw)?;
    }
    let canonical_query = query.to_string();

    let (vault, snapshot_revision) = views.read_vault_at(today)?;
    let today_iso = super::format_iso_date(today);
    let layout_text = layout.map(|layout| layout.as_str());
    let binding = format!(
        "{canonical_query}\0{}\0{}\0{snapshot_revision}",
        layout_text.unwrap_or(""),
        view_id.as_deref().unwrap_or("")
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
    let evaluation = match (view_id.as_deref(), layout) {
        (Some(id), Some(layout)) => {
            let definition = ViewDefinition {
                id: id.to_owned(),
                label: label.clone().unwrap_or_default(),
                query_source: canonical_query.clone(),
                query: query.clone(),
                layout,
            };
            let results = vault.query(&query, today)?;
            let evaluated = evaluate_view(&vault.source, &definition, &results);
            evaluation_from_view(evaluated)
        }
        (None, Some(ViewLayout::Board)) => {
            let definition = ViewDefinition {
                id: "board".to_owned(),
                label: "Board".to_owned(),
                query_source: canonical_query.clone(),
                query: query.clone(),
                layout: ViewLayout::Board,
            };
            let results = vault.query(&query, today)?;
            let evaluated = evaluate_view(&vault.source, &definition, &results);
            evaluation_from_view(evaluated)
        }
        _ => {
            let results = vault.query(&query, today)?;
            evaluation_from_query(results)
        }
    };

    let total = match &evaluation {
        Evaluation::Flat(items) => items.len(),
        Evaluation::Grouped(groups) => groups.iter().map(|group| group.items.len()).sum(),
    };
    let page_end = offset.saturating_add(limit).min(total);
    let grouped = matches!(evaluation, Evaluation::Grouped(_));
    let mut flat_records = Vec::new();
    let mut group_records: BTreeMap<usize, Vec<super::NodeRecord>> = BTreeMap::new();
    let mut group_labels: Vec<(String, usize)> = Vec::new();

    match &evaluation {
        Evaluation::Flat(items) => {
            for item in items
                .iter()
                .skip(offset)
                .take(page_end.saturating_sub(offset))
            {
                flat_records.push(summarize(&vault, item)?);
            }
        }
        Evaluation::Grouped(groups) => {
            let mut consumed = 0usize;
            for (group_index, group) in groups.iter().enumerate() {
                let group_start = consumed;
                let group_end = consumed + group.items.len();
                consumed = group_end;
                group_labels.push((group.label.clone(), group.total));
                if group.items.is_empty() {
                    if offset == 0 {
                        group_records.entry(group_index).or_default();
                    }
                    continue;
                }
                let start = offset.max(group_start);
                let end = page_end.min(group_end);
                if start < end {
                    let records = group_records.entry(group_index).or_default();
                    for item in &group.items[start - group_start..end - group_start] {
                        records.push(summarize(&vault, item)?);
                    }
                }
            }
        }
    }

    let mut paths = BTreeSet::new();
    let mut returned = 0usize;
    for record in flat_records.iter().chain(group_records.values().flatten()) {
        paths.insert(record.path.clone());
        returned += 1;
    }
    let files = if layout_text == Some("board") {
        let mut files = vault.files.clone();
        files.sort_by(|left, right| left.path.cmp(&right.path));
        files
    } else {
        touched_files(&vault, paths.iter().map(String::as_str))?
    };
    let has_more = offset.saturating_add(returned) < total;
    let next_cursor = has_more.then(|| encode_cursor(CURSOR_LABEL, &binding, offset + returned));

    let mut response = Map::new();
    response.insert("view".into(), view_id.map_or(Value::Null, Value::String));
    response.insert("label".into(), label.map_or(Value::Null, Value::String));
    response.insert(
        "layout".into(),
        layout_text.map_or(Value::Null, |layout| Value::String(layout.to_owned())),
    );
    response.insert("query".into(), Value::String(canonical_query));
    response.insert("today".into(), Value::String(today_iso));
    response.insert(
        "known_revision".into(),
        Value::String(snapshot_revision.clone()),
    );
    response.insert("snapshot_revision".into(), Value::String(snapshot_revision));
    response.insert("files".into(), json_result(files)?);
    response.insert("total".into(), json!(total));
    response.insert("offset".into(), json!(offset));
    response.insert("limit".into(), json!(limit));
    response.insert("returned".into(), json!(returned));
    response.insert("has_more".into(), json!(has_more));
    response.insert(
        "next_cursor".into(),
        next_cursor.map_or(Value::Null, Value::String),
    );
    response.insert("grouped".into(), json!(grouped));
    if grouped {
        let mut groups = Vec::with_capacity(group_records.len());
        for (index, records) in &group_records {
            let (label, total) = &group_labels[*index];
            groups.push(json!({
                "label": label,
                "total": total,
                "nodes": records,
            }));
        }
        response.insert("groups".into(), Value::Array(groups));
    } else {
        response.insert("nodes".into(), json_result(&flat_records)?);
    }
    Ok(Value::Object(response))
}

fn summarize(vault: &ReadVault, item: &ItemId) -> Result<super::NodeRecord, RpcError> {
    match item {
        ItemId::Parsed(index) => vault.summary_for_parsed_index(*index),
        ItemId::Indexed(node) => vault.summary_for_indexed(node),
    }
}

fn json_result(value: impl serde::Serialize) -> Result<Value, RpcError> {
    serde_json::to_value(value)
        .map_err(|error| RpcError::new(crate::SERVICE_UNAVAILABLE, error.to_string()))
}

fn evaluation_from_view(evaluated: EvaluatedView) -> Evaluation {
    match evaluated {
        EvaluatedView::Flat(items) => {
            Evaluation::Flat(items.into_iter().map(ItemId::Parsed).collect())
        }
        EvaluatedView::Grouped(sections) => Evaluation::Grouped(
            sections
                .into_iter()
                .map(|section| GroupItems {
                    total: section.items.len(),
                    label: section.label,
                    items: section.items.into_iter().map(ItemId::Parsed).collect(),
                })
                .collect(),
        ),
        EvaluatedView::Board(columns) => Evaluation::Grouped(
            columns
                .into_iter()
                .map(|column| GroupItems {
                    total: column.items.len(),
                    label: column.label,
                    items: column.items.into_iter().map(ItemId::Parsed).collect(),
                })
                .collect(),
        ),
    }
}

fn evaluation_from_query(results: exponential_index::IndexedQueryResults) -> Evaluation {
    match results {
        exponential_index::IndexedQueryResults::Flat(nodes) => Evaluation::Flat(
            nodes
                .into_iter()
                .map(|node| ItemId::Indexed(Box::new(node)))
                .collect(),
        ),
        exponential_index::IndexedQueryResults::Grouped(groups) => Evaluation::Grouped(
            groups
                .into_iter()
                .map(|(key, nodes)| {
                    let total = nodes.len();
                    let label = super::model::group_label_for_adhoc(&key);
                    GroupItems {
                        total,
                        label,
                        items: nodes
                            .into_iter()
                            .map(|node| ItemId::Indexed(Box::new(node)))
                            .collect(),
                    }
                })
                .collect(),
        ),
    }
}
