use std::cmp::Ordering;
use std::collections::HashMap;

use exponential_core::{
    EntityKind, LocalDate, NodeRef, ProvisionalId, Query, QueryFilter, QueryGroupKey, QueryItem,
    QueryParseError, QueryResults, QuerySort, SortDirection, Workflow, WorkflowDeclaration,
    WorkflowState, parse_query,
};

use crate::source::Node;

pub const BOARD_COLUMNS: [&str; 4] = ["TO DO", "IN PROGRESS", "WAITING", "COMPLETE"];

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ViewLayout {
    List,
    Backlog,
    Outline,
    Board,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum BuiltInView {
    Inbox,
    Backlog,
    Outline,
    List,
    Board,
}

impl BuiltInView {
    pub const ALL: [Self; 5] = [
        Self::Inbox,
        Self::Backlog,
        Self::Outline,
        Self::List,
        Self::Board,
    ];

    pub const fn index(self) -> usize {
        match self {
            Self::Inbox => 0,
            Self::Backlog => 1,
            Self::Outline => 2,
            Self::List => 3,
            Self::Board => 4,
        }
    }

    pub fn definition(self) -> ViewDefinition {
        let (id, label, query_source, layout) = match self {
            Self::Inbox => ("inbox", "Inbox", "kind:task state:INBOX", ViewLayout::List),
            Self::Backlog => (
                "backlog",
                "Backlog",
                "kind:task archived:false",
                ViewLayout::Backlog,
            ),
            Self::Outline => ("outline", "Outline", "archived:false", ViewLayout::Outline),
            Self::List => ("list", "List", "kind:task archived:false", ViewLayout::List),
            Self::Board => (
                "board",
                "Board",
                "kind:task archived:false",
                ViewLayout::Board,
            ),
        };
        ViewDefinition::from_query(id, label, query_source, layout)
            .expect("built-in saved query definitions must be valid")
    }
}

pub fn built_in_views() -> Vec<ViewDefinition> {
    BuiltInView::ALL
        .into_iter()
        .map(BuiltInView::definition)
        .collect()
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ViewDefinition {
    pub id: String,
    pub label: String,
    pub query_source: String,
    pub query: Query,
    pub layout: ViewLayout,
}

impl ViewDefinition {
    pub fn from_query(
        id: impl Into<String>,
        label: impl Into<String>,
        query_source: impl Into<String>,
        layout: ViewLayout,
    ) -> Result<Self, QueryParseError> {
        let query_source = query_source.into();
        let query = parse_query(&query_source)?;
        Ok(Self {
            id: id.into(),
            label: label.into(),
            query_source,
            query,
            layout,
        })
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ViewSection {
    pub label: String,
    pub items: Vec<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct BoardColumn {
    pub category: &'static str,
    pub items: Vec<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EvaluatedView {
    Flat(Vec<usize>),
    Grouped(Vec<ViewSection>),
    Board([BoardColumn; 4]),
}

impl EvaluatedView {
    pub fn visible_order(&self) -> Vec<usize> {
        match self {
            Self::Flat(items) => items.clone(),
            Self::Grouped(sections) => sections
                .iter()
                .flat_map(|section| section.items.iter().copied())
                .collect(),
            Self::Board(columns) => columns
                .iter()
                .flat_map(|column| column.items.iter().copied())
                .collect(),
        }
    }

    pub fn item_count(&self) -> usize {
        match self {
            Self::Flat(items) => items.len(),
            Self::Grouped(sections) => sections.iter().map(|section| section.items.len()).sum(),
            Self::Board(columns) => columns.iter().map(|column| column.items.len()).sum(),
        }
    }
}

pub fn evaluate_view(
    nodes: &[Node],
    view: &ViewDefinition,
    file_count: usize,
    today: LocalDate,
) -> EvaluatedView {
    let evaluated = evaluate_query(nodes, &view.query, today);
    match view.layout {
        ViewLayout::List => match evaluated {
            QueryEvaluation::Flat(items) => EvaluatedView::Flat(items),
            QueryEvaluation::Grouped(groups) => EvaluatedView::Grouped(
                groups
                    .into_iter()
                    .map(|(key, items)| ViewSection {
                        label: format_group_key(&key),
                        items,
                    })
                    .collect(),
            ),
        },
        ViewLayout::Backlog => match evaluated {
            QueryEvaluation::Grouped(groups) => EvaluatedView::Grouped(
                groups
                    .into_iter()
                    .map(|(key, items)| ViewSection {
                        label: format_group_key(&key),
                        items,
                    })
                    .collect(),
            ),
            QueryEvaluation::Flat(mut items) => {
                if uses_default_sort(&view.query) {
                    items.sort_unstable();
                }
                EvaluatedView::Grouped(group_by_key(items, |index| nodes[index].epic.as_str()))
            }
        },
        ViewLayout::Outline => {
            let mut items = evaluated.into_flat();
            items.sort_unstable();
            if file_count > 1 {
                EvaluatedView::Grouped(group_by_key(items, |index| nodes[index].path.as_str()))
            } else {
                EvaluatedView::Flat(items)
            }
        }
        ViewLayout::Board => {
            let items = evaluated.into_flat();
            let mut columns = BOARD_COLUMNS.map(|category| BoardColumn {
                category,
                items: Vec::new(),
            });
            for index in items {
                let category =
                    board_category(nodes[index].status.as_deref(), nodes[index].is_terminal);
                if let Some(column) = columns
                    .iter_mut()
                    .find(|column| column.category == category)
                {
                    column.items.push(index);
                }
            }
            for column in &mut columns {
                column
                    .items
                    .sort_by(|&left, &right| compare_board_rank(&nodes[left], &nodes[right]));
            }
            EvaluatedView::Board(columns)
        }
    }
}

pub fn board_category(status: Option<&str>, is_terminal: Option<bool>) -> &'static str {
    match status {
        Some("INBOX" | "TODO") => "TO DO",
        Some("NEXT" | "ACTIVE") => "IN PROGRESS",
        Some("WAITING" | "SOMEDAY") => "WAITING",
        Some("DONE" | "CANCELLED") => "COMPLETE",
        Some(_) if is_terminal == Some(true) => "COMPLETE",
        _ => "TO DO",
    }
}

enum QueryEvaluation {
    Flat(Vec<usize>),
    Grouped(Vec<(QueryGroupKey, Vec<usize>)>),
}

impl QueryEvaluation {
    fn into_flat(self) -> Vec<usize> {
        match self {
            Self::Flat(items) => items,
            Self::Grouped(groups) => groups
                .into_iter()
                .flat_map(|(_, items)| items.into_iter())
                .collect(),
        }
    }
}

fn evaluate_query(nodes: &[Node], query: &Query, today: LocalDate) -> QueryEvaluation {
    let has_kind_filter = query
        .saved
        .filters
        .iter()
        .any(|filter| matches!(filter, QueryFilter::Kind(_)));
    let lowered_terms: Vec<String> = query.text.iter().map(|term| term.to_lowercase()).collect();

    let mut state_cache = HashMap::new();
    let mut items = Vec::with_capacity(nodes.len());
    let mut index_by_ref = HashMap::with_capacity(nodes.len());

    for (node_index, node) in nodes.iter().enumerate() {
        if !matches_text_terms(node, &lowered_terms) {
            continue;
        }
        if has_kind_filter && node.kind.is_none() {
            continue;
        }
        let kind = node.kind.unwrap_or(if node.status.is_some() {
            EntityKind::Task
        } else {
            EntityKind::Note
        });
        let state = node.status.as_deref().and_then(|keyword| {
            workflow_state(keyword, node.is_terminal.unwrap_or(false), &mut state_cache)
        });
        let id = NodeRef::Provisional(ProvisionalId::new(node_index as u64));
        index_by_ref.insert(id.clone(), node_index);
        items.push(QueryItem {
            id,
            title: node.title.clone(),
            kind,
            state,
            priority: node.priority,
            tags: node.tags.clone(),
            scheduled: node.scheduled,
            deadline: node.deadline,
        });
    }

    let evaluated = query
        .saved
        .evaluate(&items, |id| nodes[index_by_ref[id]].archived, today);

    match evaluated {
        QueryResults::Flat(matched) => QueryEvaluation::Flat(
            matched
                .into_iter()
                .map(|item| index_by_ref[&item.id])
                .collect(),
        ),
        QueryResults::Grouped(groups) => QueryEvaluation::Grouped(
            groups
                .into_iter()
                .map(|(key, matched)| {
                    (
                        key,
                        matched
                            .into_iter()
                            .map(|item| index_by_ref[&item.id])
                            .collect(),
                    )
                })
                .collect(),
        ),
    }
}

fn matches_text_terms(node: &Node, lowered_terms: &[String]) -> bool {
    if lowered_terms.is_empty() {
        return true;
    }
    let title = node.title.to_lowercase();
    let body = node.body.to_lowercase();
    let key = node.key.to_lowercase();
    let tags: Vec<String> = node.tags.iter().map(|tag| tag.to_lowercase()).collect();

    lowered_terms.iter().all(|term| {
        title.contains(term)
            || body.contains(term)
            || key.contains(term)
            || tags.iter().any(|tag| tag.contains(term))
    })
}

fn uses_default_sort(query: &Query) -> bool {
    query.saved.sort == QuerySort::Title && query.saved.direction == SortDirection::Ascending
}

fn group_by_key<'a>(
    items: Vec<usize>,
    mut key_fn: impl FnMut(usize) -> &'a str,
) -> Vec<ViewSection> {
    let mut sections: Vec<ViewSection> = Vec::new();
    let mut positions: HashMap<&'a str, usize> = HashMap::new();
    for index in items {
        let key = key_fn(index);
        if let Some(&pos) = positions.get(key) {
            sections[pos].items.push(index);
        } else {
            let pos = sections.len();
            positions.insert(key, pos);
            sections.push(ViewSection {
                label: key.to_owned(),
                items: vec![index],
            });
        }
    }
    sections
}

fn compare_board_rank(left: &Node, right: &Node) -> Ordering {
    match (left.rank.as_deref(), right.rank.as_deref()) {
        (Some(left_rank), Some(right_rank)) => left_rank.as_bytes().cmp(right_rank.as_bytes()),
        (Some(_), None) => Ordering::Less,
        (None, Some(_)) => Ordering::Greater,
        (None, None) => Ordering::Equal,
    }
    .then_with(|| left.path.cmp(&right.path))
    .then_with(|| left.byte_start.cmp(&right.byte_start))
}

fn format_group_key(key: &QueryGroupKey) -> String {
    match key {
        QueryGroupKey::Kind(kind) => kind.as_str().to_uppercase(),
        QueryGroupKey::State(state) => state.clone(),
        QueryGroupKey::Priority(priority) => format!("PRIORITY {priority}"),
        QueryGroupKey::Missing => "UNSPECIFIED".to_owned(),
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::source::{local_date_from_ymd, parse_org_files, parse_snapshot};

    #[test]
    fn custom_saved_query_matches_core_parse_query_evaluation() {
        let org = "\
#+TODO: INBOX TODO NEXT ACTIVE WAITING | DONE CANCELLED

* Work
:PROPERTIES:
:ID: epic-work
:EXP_TYPE: epic
:END:
** ACTIVE [#B] Beta release :backend:
DEADLINE: <2026-12-22 Tue>
:PROPERTIES:
:ID: task-beta
:END:
** ACTIVE [#A] Alpha hotfix :backend:
DEADLINE: <2026-12-21 Mon>
:PROPERTIES:
:ID: task-alpha
:END:
** TODO [#A] Unmatched state :backend:
DEADLINE: <2026-12-21 Mon>
:PROPERTIES:
:ID: task-todo
:END:
** ACTIVE [#A] Archived hotfix :backend:ARCHIVE:
DEADLINE: <2026-12-21 Mon>
:PROPERTIES:
:ID: task-archived
:END:
** ACTIVE [#A] Late hotfix :backend:
DEADLINE: <2026-12-30 Wed>
:PROPERTIES:
:ID: task-late
:END:
";
        let today = local_date_from_ymd(2026, 12, 20).unwrap();
        let loaded = parse_snapshot(org);
        let query_str = "kind:task state:ACTIVE tag:backend deadline:+3d archived:false group:priority sort:deadline";

        let view =
            ViewDefinition::from_query("custom", "Urgent active", query_str, ViewLayout::List)
                .unwrap();
        assert_eq!(view.query, parse_query(query_str).unwrap());

        let evaluated = evaluate_view(&loaded.nodes, &view, loaded.file_count, today);
        let EvaluatedView::Grouped(sections) = evaluated else {
            panic!("expected grouped results for group:priority");
        };

        let mut cache = HashMap::new();
        let query_items: Vec<QueryItem> = loaded
            .nodes
            .iter()
            .enumerate()
            .map(|(index, node)| QueryItem {
                id: NodeRef::Provisional(ProvisionalId::new(index as u64)),
                title: node.title.clone(),
                kind: node.kind.unwrap_or(EntityKind::Note),
                state: node.status.as_deref().and_then(|kw| {
                    workflow_state(kw, node.is_terminal.unwrap_or(false), &mut cache)
                }),
                priority: node.priority,
                tags: node.tags.clone(),
                scheduled: node.scheduled,
                deadline: node.deadline,
            })
            .collect();
        let direct = parse_query(query_str)
            .unwrap()
            .saved
            .evaluate(
                &query_items,
                |id| {
                    let pos = query_items.iter().position(|item| &item.id == id).unwrap();
                    loaded.nodes[pos].archived
                },
                today,
            )
            .groups()
            .unwrap();

        let direct_groups: Vec<(String, Vec<&str>)> = direct
            .into_iter()
            .map(|(key, items)| {
                (
                    format_group_key(&key),
                    items.into_iter().map(|item| item.title.as_str()).collect(),
                )
            })
            .collect();
        let view_groups: Vec<(String, Vec<&str>)> = sections
            .iter()
            .map(|section| {
                (
                    section.label.clone(),
                    section
                        .items
                        .iter()
                        .map(|&index| loaded.nodes[index].title.as_str())
                        .collect(),
                )
            })
            .collect();

        assert_eq!(view_groups, direct_groups);
        assert_eq!(
            view_groups,
            vec![
                ("PRIORITY A".to_owned(), vec!["Alpha hotfix"]),
                ("PRIORITY B".to_owned(), vec!["Beta release"]),
            ]
        );
    }

    #[test]
    fn board_orders_ranked_cards_before_unranked_and_breaks_ties_by_path_and_position() {
        let nodes = parse_org_files([
            (
                "b.org",
                "\
#+TODO: INBOX TODO NEXT ACTIVE WAITING | DONE CANCELLED
* TODO Unranked B
:PROPERTIES:
:ID: b-unranked
:END:
* TODO Rank 20
:PROPERTIES:
:ID: b-rank-20
:EXP_RANK: 0020
:END:
* TODO Rank 10 from B
:PROPERTIES:
:ID: b-rank-10
:EXP_RANK: 0010
:END:
",
            ),
            (
                "a.org",
                "\
#+TODO: INBOX TODO NEXT ACTIVE WAITING | DONE CANCELLED
* TODO Unranked A
:PROPERTIES:
:ID: a-unranked
:END:
* TODO Rank 10 from A
:PROPERTIES:
:ID: a-rank-10
:EXP_RANK: 0010
:END:
",
            ),
        ]);

        let view = BuiltInView::Board.definition();
        let EvaluatedView::Board(columns) =
            evaluate_view(&nodes, &view, 2, LocalDate::from_day_number(0))
        else {
            panic!("expected board evaluation");
        };

        let todo_ids: Vec<&str> = columns[0]
            .items
            .iter()
            .map(|&index| nodes[index].id.as_str())
            .collect();
        assert_eq!(
            todo_ids,
            [
                "a-rank-10",
                "b-rank-10",
                "b-rank-20",
                "a-unranked",
                "b-unranked"
            ]
        );
    }
}
