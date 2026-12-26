use std::fmt;
use std::str::FromStr;

use crate::{Query, QueryGroup, QueryParseError, QuerySort, SortDirection, parse_query};

pub const MAX_VIEW_LABEL_CHARS: usize = 80;

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum SavedViewField {
    Id,
    Label,
    Scope,
    Query,
    Layout,
    Grouping,
    Subgrouping,
    Ordering,
    Direction,
    Display,
    Nested,
    Empty,
    CompletedWindow,
    HiddenColumns,
    Zoom,
    Mode,
}

impl SavedViewField {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Id => "ID",
            Self::Label => "label",
            Self::Scope => "EXP_VIEW_SCOPE",
            Self::Query => "EXP_VIEW_QUERY",
            Self::Layout => "EXP_VIEW_LAYOUT",
            Self::Grouping => "EXP_VIEW_GROUPING",
            Self::Subgrouping => "EXP_VIEW_SUBGROUPING",
            Self::Ordering => "EXP_VIEW_ORDERING",
            Self::Direction => "EXP_VIEW_DIRECTION",
            Self::Display => "EXP_VIEW_DISPLAY",
            Self::Nested => "EXP_VIEW_NESTED",
            Self::Empty => "EXP_VIEW_EMPTY",
            Self::CompletedWindow => "EXP_VIEW_COMPLETED",
            Self::HiddenColumns => "EXP_VIEW_HIDDEN_COLUMNS",
            Self::Zoom => "EXP_VIEW_ZOOM",
            Self::Mode => "EXP_VIEW_MODE",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SavedViewError {
    pub field: SavedViewField,
    pub message: String,
}

impl SavedViewError {
    fn new(field: SavedViewField, message: impl Into<String>) -> Self {
        Self {
            field,
            message: message.into(),
        }
    }

    fn invalid_value(field: SavedViewField, value: &str, expected: &str) -> Self {
        Self::new(
            field,
            format!(
                "invalid {} value {value:?} (expected {expected})",
                field.as_str()
            ),
        )
    }
}

impl fmt::Display for SavedViewError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.message)
    }
}

impl std::error::Error for SavedViewError {}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SavedViewQueryError {
    pub error: QueryParseError,
}

impl fmt::Display for SavedViewQueryError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "invalid EXP_VIEW_QUERY: {}", self.error)
    }
}

impl std::error::Error for SavedViewQueryError {}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SavedViewScope {
    Tasks,
    Projects,
}

impl SavedViewScope {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Tasks => "tasks",
            Self::Projects => "projects",
        }
    }
}

impl fmt::Display for SavedViewScope {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for SavedViewScope {
    type Err = SavedViewError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "tasks" => Ok(Self::Tasks),
            "projects" => Ok(Self::Projects),
            _ => Err(SavedViewError::invalid_value(
                SavedViewField::Scope,
                value,
                "tasks or projects",
            )),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SavedViewLayout {
    List,
    Board,
    Timeline,
}

impl SavedViewLayout {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::List => "list",
            Self::Board => "board",
            Self::Timeline => "timeline",
        }
    }

    pub const fn supported_for(self, scope: SavedViewScope) -> bool {
        matches!(
            (scope, self),
            (SavedViewScope::Tasks, Self::List | Self::Board)
                | (SavedViewScope::Projects, Self::List | Self::Timeline)
        )
    }
}

impl fmt::Display for SavedViewLayout {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for SavedViewLayout {
    type Err = SavedViewError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "list" => Ok(Self::List),
            "board" => Ok(Self::Board),
            "timeline" => Ok(Self::Timeline),
            _ => Err(SavedViewError::invalid_value(
                SavedViewField::Layout,
                value,
                "list, board or timeline",
            )),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SavedViewGrouping {
    None,
    Kind,
    State,
    Priority,
    Project,
    Label,
    Milestone,
    Cycle,
    Goal,
}

impl SavedViewGrouping {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Kind => "kind",
            Self::State => "state",
            Self::Priority => "priority",
            Self::Project => "project",
            Self::Label => "label",
            Self::Milestone => "milestone",
            Self::Cycle => "cycle",
            Self::Goal => "goal",
        }
    }

    const fn query_group(self) -> Option<QueryGroup> {
        match self {
            Self::Kind => Some(QueryGroup::Kind),
            Self::State => Some(QueryGroup::State),
            Self::Priority => Some(QueryGroup::Priority),
            Self::None
            | Self::Project
            | Self::Label
            | Self::Milestone
            | Self::Cycle
            | Self::Goal => None,
        }
    }
}

impl fmt::Display for SavedViewGrouping {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for SavedViewGrouping {
    type Err = SavedViewError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "none" => Ok(Self::None),
            "kind" => Ok(Self::Kind),
            "state" => Ok(Self::State),
            "priority" => Ok(Self::Priority),
            "project" => Ok(Self::Project),
            "label" => Ok(Self::Label),
            "milestone" => Ok(Self::Milestone),
            "cycle" => Ok(Self::Cycle),
            "goal" => Ok(Self::Goal),
            _ => Err(SavedViewError::invalid_value(
                SavedViewField::Grouping,
                value,
                "none, kind, state, priority, project, label, milestone, cycle or goal",
            )),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum SavedViewSubgrouping {
    #[default]
    None,
    Priority,
}

impl SavedViewSubgrouping {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::None => "none",
            Self::Priority => "priority",
        }
    }
}

impl fmt::Display for SavedViewSubgrouping {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for SavedViewSubgrouping {
    type Err = SavedViewError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "none" => Ok(Self::None),
            "priority" => Ok(Self::Priority),
            _ => Err(SavedViewError::invalid_value(
                SavedViewField::Subgrouping,
                value,
                "none or priority",
            )),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SavedViewOrdering {
    Manual,
    Title,
    State,
    Priority,
    Deadline,
    Scheduled,
    Created,
    Updated,
}

impl SavedViewOrdering {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Manual => "manual",
            Self::Title => "title",
            Self::State => "state",
            Self::Priority => "priority",
            Self::Deadline => "deadline",
            Self::Scheduled => "scheduled",
            Self::Created => "created",
            Self::Updated => "updated",
        }
    }

    const fn query_sort(self) -> Option<QuerySort> {
        match self {
            Self::Title => Some(QuerySort::Title),
            Self::State => Some(QuerySort::State),
            Self::Priority => Some(QuerySort::Priority),
            Self::Deadline => Some(QuerySort::Deadline),
            Self::Manual | Self::Scheduled | Self::Created | Self::Updated => None,
        }
    }
}

impl fmt::Display for SavedViewOrdering {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for SavedViewOrdering {
    type Err = SavedViewError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "manual" => Ok(Self::Manual),
            "title" => Ok(Self::Title),
            "state" => Ok(Self::State),
            "priority" => Ok(Self::Priority),
            "deadline" => Ok(Self::Deadline),
            "scheduled" => Ok(Self::Scheduled),
            "created" => Ok(Self::Created),
            "updated" => Ok(Self::Updated),
            _ => Err(SavedViewError::invalid_value(
                SavedViewField::Ordering,
                value,
                "manual, title, state, priority, deadline, scheduled, created or updated",
            )),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum SavedViewDirection {
    Ascending,
    Descending,
}

impl SavedViewDirection {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Ascending => "asc",
            Self::Descending => "desc",
        }
    }

    pub const fn sort_direction(self) -> SortDirection {
        match self {
            Self::Ascending => SortDirection::Ascending,
            Self::Descending => SortDirection::Descending,
        }
    }
}

impl fmt::Display for SavedViewDirection {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for SavedViewDirection {
    type Err = SavedViewError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "asc" | "ascending" => Ok(Self::Ascending),
            "desc" | "descending" => Ok(Self::Descending),
            _ => Err(SavedViewError::invalid_value(
                SavedViewField::Direction,
                value,
                "asc or desc",
            )),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum DisplayProperty {
    Id,
    Priority,
    Labels,
    Project,
    Milestone,
    Cycle,
    Scheduled,
    Deadline,
    Effort,
    Energy,
    Created,
    Updated,
}

impl DisplayProperty {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Id => "id",
            Self::Priority => "priority",
            Self::Labels => "labels",
            Self::Project => "project",
            Self::Milestone => "milestone",
            Self::Cycle => "cycle",
            Self::Scheduled => "scheduled",
            Self::Deadline => "deadline",
            Self::Effort => "effort",
            Self::Energy => "energy",
            Self::Created => "created",
            Self::Updated => "updated",
        }
    }
}

impl fmt::Display for DisplayProperty {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for DisplayProperty {
    type Err = SavedViewError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "id" => Ok(Self::Id),
            "priority" => Ok(Self::Priority),
            "labels" => Ok(Self::Labels),
            "project" => Ok(Self::Project),
            "milestone" => Ok(Self::Milestone),
            "cycle" => Ok(Self::Cycle),
            "scheduled" => Ok(Self::Scheduled),
            "deadline" => Ok(Self::Deadline),
            "effort" => Ok(Self::Effort),
            "energy" => Ok(Self::Energy),
            "created" => Ok(Self::Created),
            "updated" => Ok(Self::Updated),
            _ => Err(SavedViewError::new(
                SavedViewField::Display,
                format!(
                    "invalid EXP_VIEW_DISPLAY value {value:?}: expected id, priority, labels, project, milestone, cycle, scheduled, deadline, effort, energy, created or updated"
                ),
            )),
        }
    }
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum CompletedWindow {
    #[default]
    All,
    Last7Days,
    Last30Days,
    Last90Days,
    None,
}

impl CompletedWindow {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::All => "all",
            Self::Last7Days => "7d",
            Self::Last30Days => "30d",
            Self::Last90Days => "90d",
            Self::None => "none",
        }
    }
}

impl fmt::Display for CompletedWindow {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for CompletedWindow {
    type Err = SavedViewError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "all" => Ok(Self::All),
            "7d" => Ok(Self::Last7Days),
            "30d" => Ok(Self::Last30Days),
            "90d" => Ok(Self::Last90Days),
            "none" => Ok(Self::None),
            _ => Err(SavedViewError::invalid_value(
                SavedViewField::CompletedWindow,
                value,
                "all, 7d, 30d, 90d or none",
            )),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TimelineZoom {
    Week,
    Month,
    Quarter,
    Year,
}

impl TimelineZoom {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Week => "week",
            Self::Month => "month",
            Self::Quarter => "quarter",
            Self::Year => "year",
        }
    }
}

impl fmt::Display for TimelineZoom {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for TimelineZoom {
    type Err = SavedViewError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "week" => Ok(Self::Week),
            "month" => Ok(Self::Month),
            "quarter" => Ok(Self::Quarter),
            "year" => Ok(Self::Year),
            _ => Err(SavedViewError::invalid_value(
                SavedViewField::Zoom,
                value,
                "week, month, quarter or year",
            )),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CalendarMode {
    Month,
    Week,
    Agenda,
}

impl CalendarMode {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Month => "month",
            Self::Week => "week",
            Self::Agenda => "agenda",
        }
    }
}

impl fmt::Display for CalendarMode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

impl FromStr for CalendarMode {
    type Err = SavedViewError;

    fn from_str(value: &str) -> Result<Self, Self::Err> {
        match value {
            "month" => Ok(Self::Month),
            "week" => Ok(Self::Week),
            "agenda" => Ok(Self::Agenda),
            _ => Err(SavedViewError::invalid_value(
                SavedViewField::Mode,
                value,
                "month, week or agenda",
            )),
        }
    }
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct SavedViewFlags {
    pub nested_subtasks: bool,
    pub show_empty: bool,
    pub completed_window: CompletedWindow,
    pub hidden_columns: Vec<String>,
    pub timeline_zoom: Option<TimelineZoom>,
    pub calendar_mode: Option<CalendarMode>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SavedView {
    pub id: String,
    pub label: String,
    pub scope: SavedViewScope,
    pub query: Query,
    pub layout: SavedViewLayout,
    pub grouping: SavedViewGrouping,
    pub subgrouping: SavedViewSubgrouping,
    pub ordering: SavedViewOrdering,
    pub direction: SavedViewDirection,
    pub display_properties: Vec<DisplayProperty>,
    pub flags: SavedViewFlags,
}

impl SavedView {
    pub fn parse_query(value: &str) -> Result<Query, SavedViewQueryError> {
        parse_query(value).map_err(|error| SavedViewQueryError { error })
    }

    pub fn validate(&self) -> Result<(), SavedViewError> {
        validate_id(&self.id)?;
        validate_label(&self.label)?;
        if !self.layout.supported_for(self.scope) {
            return Err(SavedViewError::new(
                SavedViewField::Layout,
                format!(
                    "layout {} is not supported for scope {}",
                    self.layout.as_str(),
                    self.scope.as_str()
                ),
            ));
        }
        let mut seen_display = Vec::with_capacity(self.display_properties.len());
        for property in &self.display_properties {
            if seen_display.contains(property) {
                return Err(SavedViewError::new(
                    SavedViewField::Display,
                    format!("duplicate display property {:?}", property.as_str()),
                ));
            }
            seen_display.push(*property);
        }
        let mut seen_columns: Vec<&str> = Vec::with_capacity(self.flags.hidden_columns.len());
        for column in &self.flags.hidden_columns {
            validate_hidden_column(column)?;
            if seen_columns.contains(&column.as_str()) {
                return Err(SavedViewError::new(
                    SavedViewField::HiddenColumns,
                    format!("duplicate hidden column {column:?}"),
                ));
            }
            seen_columns.push(column);
        }
        let canonical_query = self.query.to_string();
        if canonical_query.contains(['\n', '\r', '\0']) {
            return Err(SavedViewError::new(
                SavedViewField::Query,
                "EXP_VIEW_QUERY must be a single line without NUL",
            ));
        }
        validate_query_agreement(self)
    }

    pub fn canonical_query(&self) -> String {
        self.query.to_string()
    }
}

fn validate_id(id: &str) -> Result<(), SavedViewError> {
    if id.is_empty() || id.trim().is_empty() {
        return Err(SavedViewError::new(
            SavedViewField::Id,
            "saved view ID must not be empty",
        ));
    }
    if id.trim() != id {
        return Err(SavedViewError::new(
            SavedViewField::Id,
            "saved view ID must not have leading or trailing whitespace",
        ));
    }
    if id.chars().any(char::is_control) {
        return Err(SavedViewError::new(
            SavedViewField::Id,
            "saved view ID must not contain control characters",
        ));
    }
    Ok(())
}

fn validate_label(label: &str) -> Result<(), SavedViewError> {
    if label.is_empty() || label.trim().is_empty() {
        return Err(SavedViewError::new(
            SavedViewField::Label,
            "saved view label must not be empty",
        ));
    }
    if label.trim() != label {
        return Err(SavedViewError::new(
            SavedViewField::Label,
            "saved view label must not have leading or trailing whitespace",
        ));
    }
    if label.chars().any(char::is_control) {
        return Err(SavedViewError::new(
            SavedViewField::Label,
            "saved view label must not contain control characters",
        ));
    }
    if label.chars().count() > MAX_VIEW_LABEL_CHARS {
        return Err(SavedViewError::new(
            SavedViewField::Label,
            format!("saved view label exceeds {MAX_VIEW_LABEL_CHARS} characters"),
        ));
    }
    if label_has_headline_metadata(label) {
        return Err(SavedViewError::new(
            SavedViewField::Label,
            "saved view label must not contain Org headline metadata",
        ));
    }
    Ok(())
}

fn label_has_headline_metadata(label: &str) -> bool {
    let first = label.split_whitespace().next().unwrap_or_default();
    if matches!(
        first,
        "TODO" | "DONE" | "INBOX" | "NEXT" | "ACTIVE" | "WAITING" | "SOMEDAY" | "CANCELLED"
    ) {
        return true;
    }
    if matches!(first, "[#A]" | "[#B]" | "[#C]") {
        return true;
    }
    let last_start = label.rfind([' ', '\t']).map_or(0, |boundary| boundary + 1);
    valid_tag_group(&label[last_start..])
}

fn valid_tag_group(text: &str) -> bool {
    let Some(inner) = text
        .strip_prefix(':')
        .and_then(|text| text.strip_suffix(':'))
    else {
        return false;
    };
    if inner.is_empty() {
        return false;
    }
    inner.split(':').all(|tag| {
        !tag.is_empty()
            && (tag == "exp-views"
                || tag
                    .chars()
                    .all(|ch| ch.is_alphanumeric() || matches!(ch, '_' | '@' | '#' | '%')))
    })
}

fn validate_hidden_column(column: &str) -> Result<(), SavedViewError> {
    if column.is_empty()
        || column
            .chars()
            .any(|ch| ch.is_whitespace() || ch.is_control() || matches!(ch, ',' | ':'))
    {
        return Err(SavedViewError::new(
            SavedViewField::HiddenColumns,
            format!("invalid hidden column {column:?}"),
        ));
    }
    Ok(())
}

fn validate_query_agreement(view: &SavedView) -> Result<(), SavedViewError> {
    let expected_group = view.grouping.query_group();
    match (view.query.saved.group, expected_group) {
        (Some(actual), Some(expected)) if actual == expected => {}
        (Some(_), _) => {
            return Err(SavedViewError::new(
                SavedViewField::Query,
                format!(
                    "EXP_VIEW_QUERY group clause does not match EXP_VIEW_GROUPING ({})",
                    view.grouping.as_str()
                ),
            ));
        }
        (None, None) => {}
        (None, Some(_)) => {}
    }
    let query_has_explicit_sort = view.query.saved.sort != QuerySort::Title
        || view.query.saved.direction != SortDirection::Ascending;
    if query_has_explicit_sort {
        let matches = view.ordering.query_sort().is_some_and(|sort| {
            view.query.saved.sort == sort
                && view.query.saved.direction == view.direction.sort_direction()
        });
        if !matches {
            return Err(SavedViewError::new(
                SavedViewField::Query,
                format!(
                    "EXP_VIEW_QUERY sort clause does not match EXP_VIEW_ORDERING ({}) and EXP_VIEW_DIRECTION ({})",
                    view.ordering.as_str(),
                    view.direction.as_str()
                ),
            ));
        }
    }
    Ok(())
}

pub fn parse_bool(field: SavedViewField, value: &str) -> Result<bool, SavedViewError> {
    match value {
        "true" => Ok(true),
        "false" => Ok(false),
        _ => Err(SavedViewError::invalid_value(field, value, "true or false")),
    }
}

pub fn parse_display_list(value: &str) -> Result<Vec<DisplayProperty>, SavedViewError> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed == "none" {
        return Ok(Vec::new());
    }
    let mut properties = Vec::new();
    for part in trimmed.split(',') {
        let token = part.trim();
        if token.is_empty() {
            return Err(SavedViewError::new(
                SavedViewField::Display,
                "empty entry in EXP_VIEW_DISPLAY",
            ));
        }
        let property: DisplayProperty = token.parse()?;
        if properties.contains(&property) {
            return Err(SavedViewError::new(
                SavedViewField::Display,
                format!("duplicate display property {token:?}"),
            ));
        }
        properties.push(property);
    }
    Ok(properties)
}

pub fn format_display_list(properties: &[DisplayProperty]) -> String {
    if properties.is_empty() {
        return "none".to_owned();
    }
    properties
        .iter()
        .map(|property| property.as_str())
        .collect::<Vec<_>>()
        .join(",")
}

pub fn parse_hidden_columns(value: &str) -> Result<Vec<String>, SavedViewError> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed == "none" {
        return Ok(Vec::new());
    }
    let mut columns = Vec::new();
    for part in trimmed.split(',') {
        let token = part.trim();
        if token.is_empty() {
            return Err(SavedViewError::new(
                SavedViewField::HiddenColumns,
                "empty entry in EXP_VIEW_HIDDEN_COLUMNS",
            ));
        }
        validate_hidden_column(token)?;
        if columns.iter().any(|column| column == token) {
            return Err(SavedViewError::new(
                SavedViewField::HiddenColumns,
                format!("duplicate hidden column {token:?}"),
            ));
        }
        columns.push(token.to_owned());
    }
    Ok(columns)
}

pub fn format_hidden_columns(columns: &[String]) -> String {
    if columns.is_empty() {
        return "none".to_owned();
    }
    columns.join(",")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn view(query: &str) -> SavedView {
        SavedView {
            id: "view-1".into(),
            label: "This week".into(),
            scope: SavedViewScope::Tasks,
            query: parse_query(query).unwrap(),
            layout: SavedViewLayout::List,
            grouping: SavedViewGrouping::None,
            subgrouping: SavedViewSubgrouping::None,
            ordering: SavedViewOrdering::Title,
            direction: SavedViewDirection::Ascending,
            display_properties: vec![DisplayProperty::Priority, DisplayProperty::Deadline],
            flags: SavedViewFlags::default(),
        }
    }

    #[test]
    fn enums_parse_canonical_values_and_aliases() {
        assert_eq!("tasks".parse(), Ok(SavedViewScope::Tasks));
        assert_eq!("board".parse(), Ok(SavedViewLayout::Board));
        assert_eq!("state".parse(), Ok(SavedViewGrouping::State));
        assert_eq!("ascending".parse(), Ok(SavedViewDirection::Ascending));
        assert_eq!("descending".parse(), Ok(SavedViewDirection::Descending));
        assert_eq!(SavedViewDirection::Descending.to_string(), "desc");
        assert!("sideways".parse::<SavedViewDirection>().is_err());
        assert!("not-a-layout".parse::<SavedViewLayout>().is_err());
    }

    #[test]
    fn validates_label_id_layout_and_display_lists() {
        let valid = view("kind:task archived:false");
        assert_eq!(valid.validate(), Ok(()));

        let mut too_long = valid.clone();
        too_long.label = "x".repeat(MAX_VIEW_LABEL_CHARS + 1);
        assert_eq!(
            too_long.validate().unwrap_err().field,
            SavedViewField::Label
        );

        let mut padded = valid.clone();
        padded.label = " This week".into();
        assert!(padded.validate().is_err());

        let mut untrimmed_id = valid.clone();
        untrimmed_id.id = " view-1 ".into();
        assert_eq!(
            untrimmed_id.validate().unwrap_err().field,
            SavedViewField::Id
        );
        for label in ["TODO plan", "[#A] plan", "Plan :work:"] {
            let mut metadata = valid.clone();
            metadata.label = label.into();
            assert_eq!(
                metadata.validate().unwrap_err().field,
                SavedViewField::Label,
                "{label}"
            );
        }
        for label in ["Plan [A]", "Plan :not a tag:", "Plan :work: extra"] {
            let mut safe = valid.clone();
            safe.label = label.into();
            assert_eq!(safe.validate(), Ok(()), "{label}");
        }

        let mut wrong_layout = valid.clone();
        wrong_layout.layout = SavedViewLayout::Timeline;
        assert_eq!(
            wrong_layout.validate().unwrap_err().field,
            SavedViewField::Layout
        );
        wrong_layout.scope = SavedViewScope::Projects;
        assert_eq!(wrong_layout.validate(), Ok(()));

        let mut duplicate_display = valid.clone();
        duplicate_display
            .display_properties
            .push(DisplayProperty::Priority);
        assert_eq!(
            duplicate_display.validate().unwrap_err().field,
            SavedViewField::Display
        );

        assert_eq!(format_display_list(&[]), "none");
        assert_eq!(
            parse_display_list("priority, deadline").unwrap(),
            [DisplayProperty::Priority, DisplayProperty::Deadline]
        );
        assert!(parse_display_list("priority,priority").is_err());
        assert!(parse_display_list("unknown").is_err());
        assert_eq!(
            format_hidden_columns(&["INBOX".into(), "CANCELLED".into()]),
            "INBOX,CANCELLED"
        );
        assert_eq!(parse_hidden_columns("none").unwrap(), Vec::<String>::new());
        assert!(parse_hidden_columns("INBOX, INBOX").is_err());
    }

    #[test]
    fn query_group_sort_and_direction_must_agree_with_view_fields() {
        let mut grouped = view("kind:task group:state sort:priority");
        grouped.grouping = SavedViewGrouping::State;
        grouped.ordering = SavedViewOrdering::Priority;
        assert_eq!(grouped.validate(), Ok(()));

        grouped.grouping = SavedViewGrouping::None;
        let error = grouped.validate().unwrap_err();
        assert_eq!(error.field, SavedViewField::Query);
        assert!(error.message.contains("group"));

        grouped.grouping = SavedViewGrouping::State;
        grouped.direction = SavedViewDirection::Descending;
        assert!(grouped.validate().unwrap_err().message.contains("sort"));

        let fields_only = view("kind:task");
        let mut fields_view = fields_only.clone();
        fields_view.grouping = SavedViewGrouping::State;
        fields_view.ordering = SavedViewOrdering::Priority;
        fields_view.direction = SavedViewDirection::Descending;
        assert_eq!(fields_view.validate(), Ok(()));

        let manual = view("kind:task");
        let mut manual_view = manual.clone();
        manual_view.ordering = SavedViewOrdering::Manual;
        assert_eq!(manual_view.validate(), Ok(()));

        manual_view.query = parse_query("kind:task sort:priority").unwrap();
        assert!(manual_view.validate().is_err());

        let future = view("kind:task");
        let mut future_view = future.clone();
        future_view.grouping = SavedViewGrouping::Project;
        assert_eq!(future_view.validate(), Ok(()));
        future_view.query = parse_query("kind:task group:state").unwrap();
        assert!(future_view.validate().is_err());
    }

    #[test]
    fn rejects_multiline_or_nul_query_terms() {
        let mut invalid = view("kind:task");
        invalid.query = parse_query("\"line\nbreak\"").unwrap();
        assert_eq!(invalid.validate().unwrap_err().field, SavedViewField::Query);
        invalid.query.text = vec!["with\0nul".into()];
        assert_eq!(invalid.validate().unwrap_err().field, SavedViewField::Query);
    }

    #[test]
    fn bool_parser_rejects_non_canonical_values() {
        assert_eq!(parse_bool(SavedViewField::Nested, "true"), Ok(true));
        assert_eq!(parse_bool(SavedViewField::Nested, "false"), Ok(false));
        assert!(parse_bool(SavedViewField::Nested, "yes").is_err());
    }
}
