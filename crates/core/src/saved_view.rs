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

macro_rules! string_enum {
    (
        $(#[$meta:meta])*
        pub enum $name:ident,
        field = $field:ident,
        error = |$val:ident| $err:expr,
        {
            $(
                $(#[$vmeta:meta])*
                $variant:ident => $canonical:literal $(| $alias:literal)*
            ),+ $(,)?
        }
    ) => {
        $(#[$meta])*
        #[derive(Clone, Copy, Debug, Eq, PartialEq)]
        pub enum $name {
            $(
                $(#[$vmeta])*
                $variant,
            )+
        }

        impl $name {
            pub const fn as_str(self) -> &'static str {
                match self {
                    $(Self::$variant => $canonical,)+
                }
            }
        }

        impl fmt::Display for $name {
            fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
                f.write_str(self.as_str())
            }
        }

        impl FromStr for $name {
            type Err = SavedViewError;

            fn from_str($val: &str) -> Result<Self, Self::Err> {
                match $val {
                    $($canonical $(| $alias)* => Ok(Self::$variant),)+
                    _ => Err($err),
                }
            }
        }
    };
    (
        $(#[$meta:meta])*
        pub enum $name:ident,
        field = $field:ident,
        expected = $expected:literal,
        {
            $(
                $(#[$vmeta:meta])*
                $variant:ident => $canonical:literal $(| $alias:literal)*
            ),+ $(,)?
        }
    ) => {
        string_enum! {
            $(#[$meta])*
            pub enum $name,
            field = $field,
            error = |value| SavedViewError::invalid_value(SavedViewField::$field, value, $expected),
            {
                $(
                    $(#[$vmeta])*
                    $variant => $canonical $(| $alias)*
                ),+
            }
        }
    };
}

string_enum! {
    pub enum SavedViewScope,
    field = Scope,
    expected = "tasks or projects",
    {
        Tasks => "tasks",
        Projects => "projects",
    }
}

string_enum! {
    pub enum SavedViewLayout,
    field = Layout,
    expected = "list, board or timeline",
    {
        List => "list",
        Board => "board",
        Timeline => "timeline",
    }
}

impl SavedViewLayout {
    pub const fn supported_for(self, scope: SavedViewScope) -> bool {
        matches!(
            (scope, self),
            (SavedViewScope::Tasks, Self::List | Self::Board)
                | (SavedViewScope::Projects, Self::List | Self::Timeline)
        )
    }
}

string_enum! {
    pub enum SavedViewGrouping,
    field = Grouping,
    expected = "none, kind, state, priority, project, label, milestone, cycle or goal",
    {
        None => "none",
        Kind => "kind",
        State => "state",
        Priority => "priority",
        Project => "project",
        Label => "label",
        Milestone => "milestone",
        Cycle => "cycle",
        Goal => "goal",
    }
}

impl SavedViewGrouping {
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

string_enum! {
    #[derive(Default)]
    pub enum SavedViewSubgrouping,
    field = Subgrouping,
    expected = "none or priority",
    {
        #[default]
        None => "none",
        Priority => "priority",
    }
}

string_enum! {
    pub enum SavedViewOrdering,
    field = Ordering,
    expected = "manual, title, state, priority, deadline, scheduled, created or updated",
    {
        Manual => "manual",
        Title => "title",
        State => "state",
        Priority => "priority",
        Deadline => "deadline",
        Scheduled => "scheduled",
        Created => "created",
        Updated => "updated",
    }
}

impl SavedViewOrdering {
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

string_enum! {
    pub enum SavedViewDirection,
    field = Direction,
    expected = "asc or desc",
    {
        Ascending => "asc" | "ascending",
        Descending => "desc" | "descending",
    }
}

impl SavedViewDirection {
    pub const fn sort_direction(self) -> SortDirection {
        match self {
            Self::Ascending => SortDirection::Ascending,
            Self::Descending => SortDirection::Descending,
        }
    }
}

string_enum! {
    pub enum DisplayProperty,
    field = Display,
    error = |value| SavedViewError::new(
        SavedViewField::Display,
        format!(
            "invalid EXP_VIEW_DISPLAY value {value:?}: expected id, priority, labels, project, milestone, cycle, scheduled, deadline, effort, energy, created or updated"
        ),
    ),
    {
        Id => "id",
        Priority => "priority",
        Labels => "labels",
        Project => "project",
        Milestone => "milestone",
        Cycle => "cycle",
        Scheduled => "scheduled",
        Deadline => "deadline",
        Effort => "effort",
        Energy => "energy",
        Created => "created",
        Updated => "updated",
    }
}

string_enum! {
    #[derive(Default)]
    pub enum CompletedWindow,
    field = CompletedWindow,
    expected = "all, 7d, 30d, 90d or none",
    {
        #[default]
        All => "all",
        Last7Days => "7d",
        Last30Days => "30d",
        Last90Days => "90d",
        None => "none",
    }
}

string_enum! {
    pub enum TimelineZoom,
    field = Zoom,
    expected = "week, month, quarter or year",
    {
        Week => "week",
        Month => "month",
        Quarter => "quarter",
        Year => "year",
    }
}

string_enum! {
    pub enum CalendarMode,
    field = Mode,
    expected = "month, week or agenda",
    {
        Month => "month",
        Week => "week",
        Agenda => "agenda",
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
        assert_eq!("projects".parse(), Ok(SavedViewScope::Projects));
        assert_eq!("board".parse(), Ok(SavedViewLayout::Board));
        assert_eq!("state".parse(), Ok(SavedViewGrouping::State));
        assert_eq!(SavedViewSubgrouping::default(), SavedViewSubgrouping::None);
        assert_eq!("priority".parse(), Ok(SavedViewSubgrouping::Priority));
        assert_eq!("manual".parse(), Ok(SavedViewOrdering::Manual));
        assert_eq!("ascending".parse(), Ok(SavedViewDirection::Ascending));
        assert_eq!("descending".parse(), Ok(SavedViewDirection::Descending));
        assert_eq!(SavedViewDirection::Descending.to_string(), "desc");
        assert_eq!(CompletedWindow::default(), CompletedWindow::All);
        assert_eq!("30d".parse(), Ok(CompletedWindow::Last30Days));
        assert_eq!("quarter".parse(), Ok(TimelineZoom::Quarter));
        assert_eq!("agenda".parse(), Ok(CalendarMode::Agenda));
        assert_eq!(
            "bad".parse::<DisplayProperty>().unwrap_err().message,
            "invalid EXP_VIEW_DISPLAY value \"bad\": expected id, priority, labels, project, milestone, cycle, scheduled, deadline, effort, energy, created or updated"
        );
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
