use crate::{EntityKind, LocalDate, NodeRef, PlanningTime, WorkflowState};
use std::collections::BTreeMap;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QueryItem {
    pub id: NodeRef,
    pub title: String,
    pub kind: Option<EntityKind>,
    pub state: Option<WorkflowState>,
    pub priority: Option<char>,
    pub tags: Vec<String>,
    pub scheduled: Option<PlanningTime>,
    pub deadline: Option<PlanningTime>,
    pub closed: Option<PlanningTime>,
    pub terminal: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RelativeDate {
    Today,
    BeforeToday { days: u32 },
    AfterToday { days: u32 },
}

impl RelativeDate {
    pub fn matches(self, date: LocalDate, today: LocalDate) -> bool {
        let delta = i64::from(date.day_number()) - i64::from(today.day_number());
        match self {
            Self::Today => delta == 0,
            Self::BeforeToday { days } => delta < 0 && -delta <= i64::from(days),
            Self::AfterToday { days } => delta > 0 && delta <= i64::from(days),
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum QueryFilter {
    Kind(EntityKind),
    State(String),
    HasTag(String),
    Priority(char),
    Scheduled(RelativeDate),
    Deadline(RelativeDate),
    Closed(RelativeDate),
    Archived(bool),
    Terminal(bool),
    All(Vec<QueryFilter>),
    Any(Vec<QueryFilter>),
    Not(Box<QueryFilter>),
}

impl QueryFilter {
    pub fn matches(&self, item: &QueryItem, archived: bool, today: LocalDate) -> bool {
        match self {
            Self::Kind(kind) => item.kind == Some(*kind),
            Self::State(state) => item.state.as_ref().is_some_and(|s| s.keyword() == state),
            Self::HasTag(tag) => item.tags.iter().any(|value| value == tag),
            Self::Priority(priority) => item.priority == Some(*priority),
            Self::Scheduled(range) => item
                .scheduled
                .map(planning_date)
                .is_some_and(|date| range.matches(date, today)),
            Self::Deadline(range) => item
                .deadline
                .map(planning_date)
                .is_some_and(|date| range.matches(date, today)),
            Self::Closed(range) => item
                .closed
                .map(planning_date)
                .is_some_and(|date| range.matches(date, today)),
            Self::Archived(value) => archived == *value,
            Self::Terminal(value) => item.terminal == *value,
            Self::All(filters) => filters
                .iter()
                .all(|filter| filter.matches(item, archived, today)),
            Self::Any(filters) => filters
                .iter()
                .any(|filter| filter.matches(item, archived, today)),
            Self::Not(filter) => !filter.matches(item, archived, today),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum QueryGroup {
    Kind,
    State,
    Priority,
}

#[derive(Clone, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum QueryGroupKey {
    Kind(EntityKind),
    State(String),
    Priority(char),
    Missing,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum QuerySort {
    Title,
    State,
    Priority,
    Deadline,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SortDirection {
    Ascending,
    Descending,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SavedQuery {
    pub filters: Vec<QueryFilter>,
    pub group: Option<QueryGroup>,
    pub sort: QuerySort,
    pub direction: SortDirection,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum QueryResults<'a> {
    Flat(Vec<&'a QueryItem>),
    Grouped(BTreeMap<QueryGroupKey, Vec<&'a QueryItem>>),
}

impl<'a> QueryResults<'a> {
    pub fn flat(self) -> Option<Vec<&'a QueryItem>> {
        match self {
            Self::Flat(items) => Some(items),
            Self::Grouped(_) => None,
        }
    }

    pub fn groups(self) -> Option<BTreeMap<QueryGroupKey, Vec<&'a QueryItem>>> {
        match self {
            Self::Grouped(groups) => Some(groups),
            Self::Flat(_) => None,
        }
    }
}

impl Default for SavedQuery {
    fn default() -> Self {
        Self {
            filters: Vec::new(),
            group: None,
            sort: QuerySort::Title,
            direction: SortDirection::Ascending,
        }
    }
}

impl SavedQuery {
    pub fn evaluate<'a>(
        &self,
        items: &'a [QueryItem],
        archived: impl Fn(&NodeRef) -> bool,
        today: LocalDate,
    ) -> QueryResults<'a> {
        let mut results: Vec<_> = items
            .iter()
            .filter(|item| {
                let is_archived = archived(&item.id);
                self.filters
                    .iter()
                    .all(|filter| filter.matches(item, is_archived, today))
            })
            .collect();
        results.sort_by(|left, right| {
            let ordering = compare_items(left, right, self.sort);
            let ordering = if has_sort_value(left, self.sort) && has_sort_value(right, self.sort) {
                match self.direction {
                    SortDirection::Ascending => ordering,
                    SortDirection::Descending => ordering.reverse(),
                }
            } else {
                ordering
            };
            ordering.then_with(|| left.id.cmp(&right.id))
        });
        match self.group {
            Some(group) => {
                let mut groups = BTreeMap::new();
                for item in results {
                    let key = match group {
                        QueryGroup::Kind => item
                            .kind
                            .map(QueryGroupKey::Kind)
                            .unwrap_or(QueryGroupKey::Missing),
                        QueryGroup::State => item
                            .state
                            .as_ref()
                            .map(|state| QueryGroupKey::State(state.keyword().to_owned()))
                            .unwrap_or(QueryGroupKey::Missing),
                        QueryGroup::Priority => item
                            .priority
                            .map(QueryGroupKey::Priority)
                            .unwrap_or(QueryGroupKey::Missing),
                    };
                    groups.entry(key).or_insert_with(Vec::new).push(item);
                }
                QueryResults::Grouped(groups)
            }
            None => QueryResults::Flat(results),
        }
    }
}

fn has_sort_value(item: &QueryItem, sort: QuerySort) -> bool {
    match sort {
        QuerySort::Title => true,
        QuerySort::State => item.state.is_some(),
        QuerySort::Priority => item.priority.is_some(),
        QuerySort::Deadline => item.deadline.is_some(),
    }
}

fn planning_date(time: PlanningTime) -> LocalDate {
    match time {
        PlanningTime::Date(date) => date,
        PlanningTime::DateTime(datetime) => datetime.date,
    }
}

fn compare_items(left: &QueryItem, right: &QueryItem, sort: QuerySort) -> std::cmp::Ordering {
    match sort {
        QuerySort::Title => left.title.cmp(&right.title),
        QuerySort::State => compare_optional(
            left.state.as_ref().map(WorkflowState::keyword),
            right.state.as_ref().map(WorkflowState::keyword),
        ),
        QuerySort::Priority => compare_optional(left.priority, right.priority),
        QuerySort::Deadline => compare_optional(
            left.deadline.map(planning_date),
            right.deadline.map(planning_date),
        ),
    }
}

fn compare_optional<T: Ord>(left: Option<T>, right: Option<T>) -> std::cmp::Ordering {
    match (left, right) {
        (Some(left), Some(right)) => left.cmp(&right),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => std::cmp::Ordering::Equal,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{Workflow, WorkflowDeclaration};

    fn item(id: &str, state: Option<WorkflowState>, deadline: Option<PlanningTime>) -> QueryItem {
        QueryItem {
            id: crate::NodeId::parse(id).unwrap().into(),
            title: id.into(),
            kind: Some(EntityKind::Task),
            state,
            priority: None,
            tags: vec!["work".into()],
            scheduled: None,
            deadline,
            closed: None,
            terminal: false,
        }
    }

    #[test]
    fn filters_compose_and_missing_values_do_not_match() {
        let workflow = Workflow::new(WorkflowDeclaration::standard()).unwrap();
        let items = [
            item("a", workflow.recognize("TODO"), None),
            item("b", None, None),
        ];
        let query = SavedQuery {
            filters: vec![
                QueryFilter::Kind(EntityKind::Task),
                QueryFilter::State("TODO".into()),
                QueryFilter::HasTag("work".into()),
            ],
            ..SavedQuery::default()
        };
        assert_eq!(
            query
                .evaluate(&items, |_| false, LocalDate::from_day_number(0))
                .flat()
                .unwrap()
                .len(),
            1
        );
    }

    #[test]
    fn grouped_filters_and_closed_windows_follow_boolean_and_missing_value_semantics() {
        let workflow = Workflow::new(WorkflowDeclaration::standard()).unwrap();
        let today = LocalDate::from_day_number(100);
        let date = |day| Some(PlanningTime::Date(LocalDate::from_day_number(day)));
        let mut a = item("a", workflow.recognize("TODO"), None);
        a.kind = Some(EntityKind::Task);
        a.closed = date(100);
        let mut b = item("b", None, None);
        b.kind = None;
        b.priority = Some('A');
        b.closed = date(98);
        let mut c = item("c", workflow.recognize("ACTIVE"), None);
        c.kind = Some(EntityKind::Note);
        c.tags.clear();
        let items = [a, b, c];
        let titles = |filter: QueryFilter| {
            SavedQuery {
                filters: vec![filter],
                ..SavedQuery::default()
            }
            .evaluate(&items, |_| false, today)
            .flat()
            .unwrap()
            .iter()
            .map(|item| item.title.as_str())
            .collect::<Vec<_>>()
        };

        assert_eq!(
            titles(QueryFilter::Any(vec![
                QueryFilter::State("TODO".into()),
                QueryFilter::Priority('A'),
            ])),
            ["a", "b"]
        );
        assert_eq!(
            titles(QueryFilter::Not(Box::new(QueryFilter::State(
                "TODO".into()
            )))),
            ["b", "c"]
        );
        assert_eq!(titles(QueryFilter::Closed(RelativeDate::Today)), ["a"]);
        assert_eq!(
            titles(QueryFilter::Closed(RelativeDate::BeforeToday { days: 2 })),
            ["b"]
        );
        assert_eq!(
            titles(QueryFilter::Not(Box::new(QueryFilter::Closed(
                RelativeDate::Today
            )))),
            ["b", "c"]
        );
        assert_eq!(titles(QueryFilter::Kind(EntityKind::Note)), ["c"]);
        assert_eq!(
            titles(QueryFilter::Not(Box::new(QueryFilter::Kind(
                EntityKind::Task
            )))),
            ["b", "c"]
        );
    }

    #[test]
    fn sorting_is_stable_and_keeps_missing_dates_last_in_both_directions() {
        let items = [
            item("missing", None, None),
            item(
                "late",
                None,
                Some(PlanningTime::Date(LocalDate::from_day_number(12))),
            ),
            item(
                "tie-b",
                None,
                Some(PlanningTime::Date(LocalDate::from_day_number(10))),
            ),
            item(
                "early",
                None,
                Some(PlanningTime::Date(LocalDate::from_day_number(8))),
            ),
            item(
                "tie-a",
                None,
                Some(PlanningTime::Date(LocalDate::from_day_number(10))),
            ),
        ];
        let ids = |direction| {
            SavedQuery {
                sort: QuerySort::Deadline,
                direction,
                ..SavedQuery::default()
            }
            .evaluate(&items, |_| false, LocalDate::from_day_number(0))
            .flat()
            .unwrap()
            .iter()
            .map(|item| item.title.as_str())
            .collect::<Vec<_>>()
        };
        assert_eq!(
            ids(SortDirection::Ascending),
            ["early", "tie-a", "tie-b", "late", "missing"]
        );
        assert_eq!(
            ids(SortDirection::Descending),
            ["late", "tie-a", "tie-b", "early", "missing"]
        );
    }

    #[test]
    fn relative_windows_use_wide_deltas_at_date_boundaries() {
        assert!(RelativeDate::AfterToday { days: u32::MAX }.matches(
            LocalDate::from_day_number(i32::MAX),
            LocalDate::from_day_number(i32::MIN)
        ));
        assert!(
            !RelativeDate::BeforeToday { days: 0 }
                .matches(LocalDate::from_day_number(1), LocalDate::from_day_number(0))
        );
    }

    #[test]
    fn grouping_keeps_missing_values_distinct() {
        let workflow = Workflow::new(WorkflowDeclaration::standard()).unwrap();
        let items = [
            item("a", workflow.recognize("TODO"), None),
            item("b", None, None),
            item("c", None, None),
        ];
        let query = SavedQuery {
            filters: vec![QueryFilter::HasTag("work".into())],
            group: Some(QueryGroup::State),
            sort: QuerySort::Title,
            direction: SortDirection::Descending,
        };
        let groups = query
            .evaluate(&items, |_| false, LocalDate::from_day_number(0))
            .groups()
            .unwrap();
        assert_eq!(
            groups[&QueryGroupKey::State("TODO".into())]
                .iter()
                .map(|item| item.title.as_str())
                .collect::<Vec<_>>(),
            ["a"]
        );
        assert_eq!(
            groups[&QueryGroupKey::Missing]
                .iter()
                .map(|item| item.title.as_str())
                .collect::<Vec<_>>(),
            ["c", "b"]
        );
    }

    #[test]
    fn grouping_by_kind_places_unknown_kinds_in_missing() {
        let mut items = [item("known", None, None), item("unknown", None, None)];
        items[0].kind = Some(EntityKind::Task);
        items[1].kind = None;
        let groups = SavedQuery {
            group: Some(QueryGroup::Kind),
            ..SavedQuery::default()
        }
        .evaluate(&items, |_| false, LocalDate::from_day_number(0))
        .groups()
        .unwrap();
        assert_eq!(
            groups[&QueryGroupKey::Kind(EntityKind::Task)]
                .iter()
                .map(|item| item.title.as_str())
                .collect::<Vec<_>>(),
            ["known"]
        );
        assert_eq!(
            groups[&QueryGroupKey::Missing]
                .iter()
                .map(|item| item.title.as_str())
                .collect::<Vec<_>>(),
            ["unknown"]
        );
    }

    #[test]
    fn terminal_filter_uses_supplied_workflow_terminal_metadata() {
        let mut shipped = item("shipped", None, None);
        shipped.terminal = true;
        shipped.title = "SHIPPED".into();
        let open = item("open", None, None);
        let items = [shipped, open];
        let evaluate = |terminal| {
            SavedQuery {
                filters: vec![QueryFilter::Terminal(terminal)],
                ..SavedQuery::default()
            }
            .evaluate(&items, |_| false, LocalDate::from_day_number(0))
            .flat()
            .unwrap()
            .iter()
            .map(|item| item.title.as_str())
            .collect::<Vec<_>>()
        };
        assert_eq!(evaluate(false), ["open"]);
        assert_eq!(evaluate(true), ["SHIPPED"]);
    }
}
