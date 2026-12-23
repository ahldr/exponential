use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};

use exponential_core::{
    Query, QueryGroupKey, QueryParseError, QuerySort, SortDirection, parse_query,
};
use exponential_index::IndexedQueryResults;
use exponential_org::{Workflow, parse};

use crate::source::{LoadedSource, Node};

const BOARD_COLUMNS: [&str; 4] = ["TO DO", "IN PROGRESS", "WAITING", "COMPLETE"];
const STANDARD_KEYWORDS: [&str; 8] = [
    "INBOX",
    "TODO",
    "NEXT",
    "ACTIVE",
    "WAITING",
    "SOMEDAY",
    "DONE",
    "CANCELLED",
];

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
    pub label: String,
    pub items: Vec<usize>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum EvaluatedView {
    Flat(Vec<usize>),
    Grouped(Vec<ViewSection>),
    Board(Vec<BoardColumn>),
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
    source: &LoadedSource,
    view: &ViewDefinition,
    results: &IndexedQueryResults,
) -> EvaluatedView {
    let nodes = &source.nodes;
    let evaluated = map_query_results(nodes, results);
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
            if source.file_count > 1 {
                EvaluatedView::Grouped(group_by_key(items, |index| nodes[index].path.as_str()))
            } else {
                EvaluatedView::Flat(items)
            }
        }
        ViewLayout::Board => EvaluatedView::Board(board_columns(source, evaluated.into_flat())),
    }
}

fn board_columns(source: &LoadedSource, items: Vec<usize>) -> Vec<BoardColumn> {
    let workflows = board_workflows(source);
    let custom = workflows.iter().any(|workflow| !is_standard(workflow));
    let mut labels: Vec<&str> = if custom {
        let mut seen = HashSet::new();
        workflows
            .iter()
            .flatten()
            .filter_map(|(keyword, _)| seen.insert(keyword.as_str()).then_some(keyword.as_str()))
            .collect()
    } else {
        BOARD_COLUMNS.to_vec()
    };
    let mut items_by_label: HashMap<&str, Vec<usize>> = HashMap::new();
    for index in items {
        let node = &source.nodes[index];
        let label = if custom {
            node.status.as_deref().unwrap_or("NO STATE")
        } else {
            board_category(node.status.as_deref(), node.is_terminal)
        };
        items_by_label.entry(label).or_default().push(index);
    }
    if items_by_label.contains_key("NO STATE") {
        labels.push("NO STATE");
    }
    labels
        .into_iter()
        .map(|label| {
            let mut items = items_by_label.remove(label).unwrap_or_default();
            items.sort_by(|&left, &right| {
                compare_board_rank(&source.nodes[left], &source.nodes[right])
            });
            BoardColumn {
                label: label.to_owned(),
                items,
            }
        })
        .collect()
}

fn board_workflows(source: &LoadedSource) -> Vec<Vec<(String, bool)>> {
    let mut files: Vec<_> = source.files.iter().collect();
    files.sort_unstable_by_key(|(path, _)| path);
    files
        .into_iter()
        .map(|(_, contents)| match parse(contents).workflow {
            Workflow::Default => vec![("TODO".to_owned(), false), ("DONE".to_owned(), true)],
            Workflow::Declared(keywords) => keywords
                .into_iter()
                .map(|keyword| (keyword.name.as_str().to_owned(), keyword.terminal))
                .collect(),
            Workflow::Unsupported => Vec::new(),
        })
        .collect()
}

fn is_standard(workflow: &[(String, bool)]) -> bool {
    let mut standard = STANDARD_KEYWORDS.into_iter();
    workflow.iter().all(|(keyword, terminal)| {
        *terminal == matches!(keyword.as_str(), "DONE" | "CANCELLED")
            && standard.any(|standard| standard == keyword)
    })
}

fn map_query_results(nodes: &[Node], results: &IndexedQueryResults) -> QueryEvaluation {
    let indices: HashMap<(&str, usize), usize> = nodes
        .iter()
        .enumerate()
        .map(|(index, node)| ((node.path.as_str(), node.byte_start), index))
        .collect();
    let index_of =
        |node: &exponential_index::IndexedNode| indices[&(node.path.as_str(), node.byte_start)];
    match results {
        IndexedQueryResults::Flat(items) => {
            QueryEvaluation::Flat(items.iter().map(index_of).collect())
        }
        IndexedQueryResults::Grouped(groups) => QueryEvaluation::Grouped(
            groups
                .iter()
                .map(|(key, items)| (key.clone(), items.iter().map(index_of).collect()))
                .collect(),
        ),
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::source::{local_date_from_ymd, parse_org_files, parse_snapshot};
    use exponential_core::LocalDate;
    use exponential_index::Index;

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
        let loaded = parse_snapshot(org);
        let query_str = "kind:task state:ACTIVE tag:backend deadline:+3d archived:false group:priority sort:deadline";

        let view =
            ViewDefinition::from_query("custom", "Urgent active", query_str, ViewLayout::List)
                .unwrap();
        assert_eq!(view.query, parse_query(query_str).unwrap());

        let index = Index::from_files(
            loaded
                .files
                .iter()
                .map(|(path, content)| (path.as_str(), content.as_str())),
        )
        .unwrap();
        let results = index
            .query(&view.query, local_date_from_ymd(2026, 12, 20).unwrap())
            .unwrap();
        let evaluated = evaluate_view(&loaded, &view, &results);
        let EvaluatedView::Grouped(sections) = evaluated else {
            panic!("expected grouped results for group:priority");
        };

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
        let files = [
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
        ];
        let source = LoadedSource {
            title: "Test".to_owned(),
            badge: "TEST",
            file_count: files.len(),
            files: files
                .iter()
                .map(|&(path, contents)| (path.to_owned(), contents.to_owned()))
                .collect(),
            nodes: parse_org_files(files),
        };
        let index = Index::from_files(files).unwrap();

        let view = BuiltInView::Board.definition();
        let results = index
            .query(&view.query, LocalDate::from_day_number(0))
            .unwrap();
        let EvaluatedView::Board(columns) = evaluate_view(&source, &view, &results) else {
            panic!("expected board evaluation");
        };

        let todo_ids: Vec<&str> = columns[0]
            .items
            .iter()
            .map(|&index| source.nodes[index].id.as_str())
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
