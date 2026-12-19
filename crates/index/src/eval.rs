use std::collections::{BTreeMap, HashMap};

use exponential_core::{
    EntityKind, LocalDate, NodeRef, ProvisionalId, Query, QueryFilter, QueryGroupKey, QueryItem,
    QueryResults, Workflow, WorkflowDeclaration, WorkflowState,
};
use rusqlite::Connection;

use crate::timestamp::parse_org_timestamp;
use crate::{IndexError, IndexedNode, query};

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum IndexedQueryResults {
    Flat(Vec<IndexedNode>),
    Grouped(BTreeMap<QueryGroupKey, Vec<IndexedNode>>),
}

impl IndexedQueryResults {
    pub fn flat(self) -> Option<Vec<IndexedNode>> {
        match self {
            Self::Flat(nodes) => Some(nodes),
            Self::Grouped(_) => None,
        }
    }

    pub fn groups(self) -> Option<BTreeMap<QueryGroupKey, Vec<IndexedNode>>> {
        match self {
            Self::Grouped(groups) => Some(groups),
            Self::Flat(_) => None,
        }
    }
}

pub(crate) fn run(
    conn: &Connection,
    query_spec: &Query,
    today: LocalDate,
) -> Result<IndexedQueryResults, IndexError> {
    let mut candidates = if query_spec.text.is_empty() {
        query::all_nodes(conn)?
    } else {
        match fts_query_from_terms(&query_spec.text) {
            Some(match_expr) => query::search_fts(conn, &match_expr)?,
            None => return Ok(empty_results(query_spec)),
        }
    };

    candidates.sort_by(|left, right| {
        (
            left.id.is_none(),
            left.id.as_deref().unwrap_or(""),
            left.path.as_str(),
            left.byte_start,
        )
            .cmp(&(
                right.id.is_none(),
                right.id.as_deref().unwrap_or(""),
                right.path.as_str(),
                right.byte_start,
            ))
    });

    let has_kind_filter = query_spec
        .saved
        .filters
        .iter()
        .any(|filter| matches!(filter, QueryFilter::Kind(_)));
    let mut state_cache = HashMap::new();
    let mut items = Vec::with_capacity(candidates.len());
    let mut index_by_ref = HashMap::with_capacity(candidates.len());

    for (idx, node) in candidates.iter().enumerate() {
        let parsed_kind = EntityKind::parse(&node.kind);
        if has_kind_filter && parsed_kind.is_none() {
            continue;
        }
        let kind = parsed_kind.unwrap_or(if node.keyword.is_some() {
            EntityKind::Task
        } else {
            EntityKind::Note
        });
        let state = node.keyword.as_deref().and_then(|keyword| {
            workflow_state(keyword, node.is_terminal.unwrap_or(false), &mut state_cache)
        });
        let id = NodeRef::Provisional(ProvisionalId::new(idx as u64));
        index_by_ref.insert(id.clone(), idx);
        items.push(QueryItem {
            id,
            title: node.title.clone(),
            kind,
            state,
            priority: node.priority,
            tags: node.tags.clone(),
            scheduled: node.scheduled.as_deref().and_then(parse_org_timestamp),
            deadline: node.deadline.as_deref().and_then(parse_org_timestamp),
        });
    }

    let archived = |id: &NodeRef| {
        candidates[index_by_ref[id]]
            .tags
            .iter()
            .any(|tag| tag == "ARCHIVE")
    };
    let evaluated = query_spec.saved.evaluate(&items, archived, today);

    Ok(match evaluated {
        QueryResults::Flat(matched) => IndexedQueryResults::Flat(
            matched
                .into_iter()
                .map(|item| candidates[index_by_ref[&item.id]].clone())
                .collect(),
        ),
        QueryResults::Grouped(groups) => IndexedQueryResults::Grouped(
            groups
                .into_iter()
                .map(|(key, matched)| {
                    (
                        key,
                        matched
                            .into_iter()
                            .map(|item| candidates[index_by_ref[&item.id]].clone())
                            .collect(),
                    )
                })
                .collect(),
        ),
    })
}

fn empty_results(query_spec: &Query) -> IndexedQueryResults {
    if query_spec.saved.group.is_some() {
        IndexedQueryResults::Grouped(BTreeMap::new())
    } else {
        IndexedQueryResults::Flat(Vec::new())
    }
}

fn fts_query_from_terms(terms: &[String]) -> Option<String> {
    let clauses: Vec<String> = terms
        .iter()
        .filter(|term| !term.trim().is_empty())
        .map(|term| format!("\"{}\"", term.replace('"', "\"\"")))
        .collect();
    if clauses.is_empty() {
        None
    } else {
        Some(clauses.join(" "))
    }
}

fn workflow_state(
    keyword: &str,
    is_terminal: bool,
    cache: &mut HashMap<(String, bool), WorkflowState>,
) -> Option<WorkflowState> {
    if keyword.is_empty() {
        return None;
    }
    let key = (keyword.to_owned(), is_terminal);
    if let Some(state) = cache.get(&key) {
        return Some(state.clone());
    }
    let declaration = if is_terminal {
        WorkflowDeclaration {
            active: Vec::new(),
            terminal: vec![keyword.to_owned()],
        }
    } else {
        WorkflowDeclaration {
            active: vec![keyword.to_owned()],
            terminal: Vec::new(),
        }
    };
    let state = Workflow::new(declaration).ok()?.recognize(keyword)?;
    cache.insert(key, state.clone());
    Some(state)
}
