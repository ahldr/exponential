mod filter;

use std::fmt;
use std::str::FromStr;

use crate::{QueryFilter, QueryGroup, QuerySort, RelativeDate, SavedQuery, SortDirection};
use filter::{
    is_filter_key, parse_filter_clause, parse_filter_group, write_filter_clause,
    write_filter_expression,
};

pub const MAX_QUERY_BYTES: usize = 8192;
pub const MAX_FILTER_NESTING: usize = 16;

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Query {
    pub text: Vec<String>,
    pub saved: SavedQuery,
}

impl From<SavedQuery> for Query {
    fn from(saved: SavedQuery) -> Self {
        Self {
            text: Vec::new(),
            saved,
        }
    }
}

impl FromStr for Query {
    type Err = QueryParseError;

    fn from_str(input: &str) -> Result<Self, Self::Err> {
        parse_query(input)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct QuerySpan {
    pub start: usize,
    pub end: usize,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum QueryParseErrorKind {
    UnclosedQuote,
    InvalidEscape(char),
    TrailingEscape,
    UnexpectedQuote,
    UnexpectedTrailingChars,
    EmptyValue { key: String },
    EmptyText,
    UnknownClause { key: String },
    InvalidValue { key: String, value: String },
    DuplicateClause { key: String },
    QueryTooLong { max_bytes: usize },
    ExpectedFilterGroup,
    EmptyFilterGroup,
    UnclosedFilterGroup,
    FilterNestingTooDeep { limit: usize },
    ExpectedFilterClause,
    MissingFilterOperand,
    UnsupportedFilterClause { key: String },
    UnexpectedFilterGroupSuffix,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QueryParseError {
    pub span: QuerySpan,
    pub kind: QueryParseErrorKind,
}

impl fmt::Display for QueryParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let start = self.span.start;
        match &self.kind {
            QueryParseErrorKind::UnclosedQuote => write!(f, "unclosed quote at byte {start}"),
            QueryParseErrorKind::InvalidEscape(ch) => {
                write!(f, "invalid escape sequence '\\{ch}' at byte {start}")
            }
            QueryParseErrorKind::TrailingEscape => {
                write!(f, "incomplete escape sequence at byte {start}")
            }
            QueryParseErrorKind::UnexpectedQuote => write!(f, "unexpected quote at byte {start}"),
            QueryParseErrorKind::UnexpectedTrailingChars => {
                write!(f, "unexpected text after closing quote at byte {start}")
            }
            QueryParseErrorKind::EmptyValue { key } => {
                write!(f, "missing value for clause '{key}:' at byte {start}")
            }
            QueryParseErrorKind::EmptyText => {
                write!(f, "empty quoted search term at byte {start}")
            }
            QueryParseErrorKind::UnknownClause { key } => {
                write!(f, "unknown query clause '{key}:' at byte {start}")
            }
            QueryParseErrorKind::InvalidValue { key, value } => {
                write!(
                    f,
                    "invalid value '{value}' for clause '{key}:' at byte {start}"
                )
            }
            QueryParseErrorKind::DuplicateClause { key } => {
                write!(f, "duplicate clause '{key}:' at byte {start}")
            }
            QueryParseErrorKind::QueryTooLong { max_bytes } => {
                write!(f, "query exceeds {max_bytes}-byte limit at byte {start}")
            }
            QueryParseErrorKind::ExpectedFilterGroup => {
                write!(f, "expected '(' to start filter group at byte {start}")
            }
            QueryParseErrorKind::EmptyFilterGroup => {
                write!(f, "empty filter group at byte {start}")
            }
            QueryParseErrorKind::UnclosedFilterGroup => {
                write!(f, "unclosed filter group at byte {start}")
            }
            QueryParseErrorKind::FilterNestingTooDeep { limit } => {
                write!(f, "filter nesting exceeds limit of {limit} at byte {start}")
            }
            QueryParseErrorKind::ExpectedFilterClause => {
                write!(f, "expected filter clause 'key:value' at byte {start}")
            }
            QueryParseErrorKind::MissingFilterOperand => {
                write!(f, "missing filter operand at byte {start}")
            }
            QueryParseErrorKind::UnsupportedFilterClause { key } => {
                write!(
                    f,
                    "clause '{key}:' is not allowed inside a filter group at byte {start}"
                )
            }
            QueryParseErrorKind::UnexpectedFilterGroupSuffix => {
                write!(f, "unexpected text after filter group at byte {start}")
            }
        }
    }
}

impl std::error::Error for QueryParseError {}

pub fn parse_query(input: &str) -> Result<Query, QueryParseError> {
    if input.len() > MAX_QUERY_BYTES {
        let start = input.floor_char_boundary(MAX_QUERY_BYTES);
        return Err(QueryParseError {
            span: QuerySpan {
                start,
                end: input.len(),
            },
            kind: QueryParseErrorKind::QueryTooLong {
                max_bytes: MAX_QUERY_BYTES,
            },
        });
    }
    let mut parser = Parser::default();
    let mut cursor = 0;

    while let Some(offset) = input[cursor..].find(|ch: char| !ch.is_whitespace()) {
        cursor += offset;
        let token_start = cursor;

        if input[cursor..].starts_with('"') {
            let (value, span, next_pos) = parse_quoted(input, cursor)?;
            if value.trim().is_empty() {
                return Err(QueryParseError {
                    span,
                    kind: QueryParseErrorKind::EmptyText,
                });
            }
            parser.query.text.push(value);
            cursor = next_pos;
            continue;
        }

        let Some((delim_pos, delim)) = find_delim(&input[token_start..], &[':', '"']) else {
            parser.query.text.push(input[token_start..].to_owned());
            break;
        };
        let abs_delim = token_start + delim_pos;

        match delim {
            '"' => {
                return Err(QueryParseError {
                    span: QuerySpan {
                        start: abs_delim,
                        end: abs_delim + 1,
                    },
                    kind: QueryParseErrorKind::UnexpectedQuote,
                });
            }
            ':' => {
                let key = &input[token_start..abs_delim];
                let val_start = abs_delim + 1;
                if val_start == input.len() || input[val_start..].starts_with(char::is_whitespace) {
                    let span = QuerySpan {
                        start: token_start,
                        end: val_start,
                    };
                    let kind = if is_known_key(key) {
                        QueryParseErrorKind::EmptyValue {
                            key: key.to_owned(),
                        }
                    } else {
                        QueryParseErrorKind::UnknownClause {
                            key: key.to_owned(),
                        }
                    };
                    return Err(QueryParseError { span, kind });
                }

                if key == "filter" {
                    if !input[val_start..].starts_with('(') {
                        return Err(QueryParseError {
                            span: QuerySpan {
                                start: val_start,
                                end: token_end(input, val_start),
                            },
                            kind: QueryParseErrorKind::ExpectedFilterGroup,
                        });
                    }
                    let (filter, next_pos) = parse_filter_group(input, val_start)?;
                    parser.push_filter(filter);
                    cursor = next_pos;
                    continue;
                }

                let (value, val_span, next_pos) = if input[val_start..].starts_with('"') {
                    parse_quoted(input, val_start)?
                } else {
                    let val_end = match find_delim(&input[val_start..], &['"']) {
                        Some((rel, '"')) => {
                            let quote_pos = val_start + rel;
                            return Err(QueryParseError {
                                span: QuerySpan {
                                    start: quote_pos,
                                    end: quote_pos + 1,
                                },
                                kind: QueryParseErrorKind::UnexpectedQuote,
                            });
                        }
                        Some((rel, _)) => val_start + rel,
                        None => input.len(),
                    };
                    (
                        input[val_start..val_end].to_owned(),
                        QuerySpan {
                            start: val_start,
                            end: val_end,
                        },
                        val_end,
                    )
                };

                let token_span = QuerySpan {
                    start: token_start,
                    end: next_pos,
                };
                parser.apply_clause(key, value, token_span, val_span)?;
                cursor = next_pos;
            }
            _ => {
                parser
                    .query
                    .text
                    .push(input[token_start..abs_delim].to_owned());
                cursor = abs_delim;
            }
        }
    }

    Ok(parser.query)
}

#[derive(Default)]
struct SeenClauses {
    kind: bool,
    state: bool,
    priority: bool,
    scheduled: bool,
    deadline: bool,
    closed: bool,
    archived: bool,
    terminal: bool,
    group: bool,
    sort: bool,
}

#[derive(Default)]
struct Parser {
    query: Query,
    seen: SeenClauses,
}

impl Parser {
    fn push_filter(&mut self, filter: QueryFilter) {
        self.query.saved.filters.push(filter);
    }

    fn apply_clause(
        &mut self,
        key: &str,
        value: String,
        token_span: QuerySpan,
        val_span: QuerySpan,
    ) -> Result<(), QueryParseError> {
        let duplicate = |key: &str| QueryParseError {
            span: token_span,
            kind: QueryParseErrorKind::DuplicateClause {
                key: key.to_owned(),
            },
        };
        let empty = |key: &str| QueryParseError {
            span: token_span,
            kind: QueryParseErrorKind::EmptyValue {
                key: key.to_owned(),
            },
        };
        let invalid = |key: &str, value: String| QueryParseError {
            span: val_span,
            kind: QueryParseErrorKind::InvalidValue {
                key: key.to_owned(),
                value,
            },
        };

        if !is_known_key(key) {
            return Err(QueryParseError {
                span: token_span,
                kind: QueryParseErrorKind::UnknownClause {
                    key: key.to_owned(),
                },
            });
        }

        if value.trim().is_empty() {
            return Err(empty(key));
        }

        match key {
            "group" => {
                if std::mem::replace(&mut self.seen.group, true) {
                    return Err(duplicate(key));
                }
                let group = match value.as_str() {
                    "kind" => QueryGroup::Kind,
                    "state" => QueryGroup::State,
                    "priority" => QueryGroup::Priority,
                    _ => return Err(invalid(key, value)),
                };
                self.query.saved.group = Some(group);
            }
            "sort" => {
                if std::mem::replace(&mut self.seen.sort, true) {
                    return Err(duplicate(key));
                }
                let (sort, direction) = parse_sort(&value).ok_or_else(|| invalid(key, value))?;
                self.query.saved.sort = sort;
                self.query.saved.direction = direction;
            }
            "filter" => unreachable!("filter groups are parsed separately"),
            _ if is_filter_key(key) => {
                if key != "tag" {
                    let seen = match key {
                        "kind" => &mut self.seen.kind,
                        "state" => &mut self.seen.state,
                        "priority" => &mut self.seen.priority,
                        "scheduled" => &mut self.seen.scheduled,
                        "deadline" => &mut self.seen.deadline,
                        "closed" => &mut self.seen.closed,
                        "archived" => &mut self.seen.archived,
                        "terminal" => &mut self.seen.terminal,
                        _ => unreachable!("is_filter_key covered filter clauses"),
                    };
                    if std::mem::replace(seen, true) {
                        return Err(duplicate(key));
                    }
                }
                let filter = parse_filter_clause(key, value, token_span, val_span)?;
                self.query.saved.filters.push(filter);
            }
            _ => unreachable!("is_known_key covered all clauses"),
        }

        Ok(())
    }
}

fn is_known_key(key: &str) -> bool {
    is_filter_key(key) || matches!(key, "group" | "sort" | "filter")
}

fn find_delim(slice: &str, stop_chars: &[char]) -> Option<(usize, char)> {
    for (pos, ch) in slice.char_indices() {
        if ch.is_whitespace() || stop_chars.contains(&ch) {
            return Some((pos, ch));
        }
    }
    None
}

pub(super) fn token_end(input: &str, start: usize) -> usize {
    input[start..]
        .find(char::is_whitespace)
        .map_or(input.len(), |rel| start + rel)
}

fn parse_quoted(input: &str, start: usize) -> Result<(String, QuerySpan, usize), QueryParseError> {
    parse_quoted_with_close(input, start, false)
}

pub(super) fn parse_quoted_with_close(
    input: &str,
    start: usize,
    allow_closing_paren: bool,
) -> Result<(String, QuerySpan, usize), QueryParseError> {
    let mut value = String::new();
    let mut chars = input[start + 1..].char_indices();

    while let Some((rel, ch)) = chars.next() {
        let abs = start + 1 + rel;
        match ch {
            '"' => {
                let end = abs + 1;
                if end < input.len()
                    && !input[end..].starts_with(char::is_whitespace)
                    && !(allow_closing_paren && input[end..].starts_with(')'))
                {
                    return Err(QueryParseError {
                        span: QuerySpan {
                            start: end,
                            end: token_end(input, end),
                        },
                        kind: QueryParseErrorKind::UnexpectedTrailingChars,
                    });
                }
                return Ok((value, QuerySpan { start, end }, end));
            }
            '\\' => match chars.next() {
                Some((_, escaped @ ('"' | '\\'))) => value.push(escaped),
                Some((esc_rel, other)) => {
                    return Err(QueryParseError {
                        span: QuerySpan {
                            start: abs,
                            end: start + 1 + esc_rel + other.len_utf8(),
                        },
                        kind: QueryParseErrorKind::InvalidEscape(other),
                    });
                }
                None => {
                    return Err(QueryParseError {
                        span: QuerySpan {
                            start: abs,
                            end: input.len(),
                        },
                        kind: QueryParseErrorKind::TrailingEscape,
                    });
                }
            },
            _ => value.push(ch),
        }
    }

    Err(QueryParseError {
        span: QuerySpan {
            start,
            end: input.len(),
        },
        kind: QueryParseErrorKind::UnclosedQuote,
    })
}

fn parse_sort(value: &str) -> Option<(QuerySort, SortDirection)> {
    let (direction, field) = if let Some(field) = value.strip_prefix('-') {
        (SortDirection::Descending, field)
    } else if let Some(field) = value.strip_prefix('+') {
        (SortDirection::Ascending, field)
    } else {
        (SortDirection::Ascending, value)
    };
    let sort = match field {
        "title" => QuerySort::Title,
        "state" => QuerySort::State,
        "priority" => QuerySort::Priority,
        "deadline" => QuerySort::Deadline,
        _ => return None,
    };
    Some((sort, direction))
}

impl fmt::Display for Query {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut needs_space = false;
        for term in &self.text {
            write_sep(f, &mut needs_space)?;
            write_atom(f, term, true, false)?;
        }
        write_saved(&self.saved, f, &mut needs_space)
    }
}

impl fmt::Display for SavedQuery {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        let mut needs_space = false;
        write_saved(self, f, &mut needs_space)
    }
}

fn write_saved(
    saved: &SavedQuery,
    f: &mut fmt::Formatter<'_>,
    needs_space: &mut bool,
) -> fmt::Result {
    for filter in &saved.filters {
        write_sep(f, needs_space)?;
        if matches!(
            filter,
            QueryFilter::All(_) | QueryFilter::Any(_) | QueryFilter::Not(_)
        ) {
            f.write_str("filter:(")?;
            write_filter_expression(f, filter)?;
            f.write_str(")")?;
        } else {
            write_filter_clause(f, filter, false)?;
        }
    }
    if let Some(group) = saved.group {
        write_sep(f, needs_space)?;
        let label = match group {
            QueryGroup::Kind => "kind",
            QueryGroup::State => "state",
            QueryGroup::Priority => "priority",
        };
        write!(f, "group:{label}")?;
    }
    if saved.sort != QuerySort::Title || saved.direction != SortDirection::Ascending {
        write_sep(f, needs_space)?;
        let prefix = match saved.direction {
            SortDirection::Ascending => "",
            SortDirection::Descending => "-",
        };
        let field = match saved.sort {
            QuerySort::Title => "title",
            QuerySort::State => "state",
            QuerySort::Priority => "priority",
            QuerySort::Deadline => "deadline",
        };
        write!(f, "sort:{prefix}{field}")?;
    }
    Ok(())
}

fn write_sep(f: &mut fmt::Formatter<'_>, needs_space: &mut bool) -> fmt::Result {
    if *needs_space {
        f.write_str(" ")?;
    }
    *needs_space = true;
    Ok(())
}

pub(super) fn write_atom(
    f: &mut fmt::Formatter<'_>,
    value: &str,
    quote_colon: bool,
    quote_group_delimiters: bool,
) -> fmt::Result {
    let needs_quotes = value.is_empty()
        || value.chars().any(|ch| {
            ch.is_whitespace()
                || ch == '"'
                || ch == '\\'
                || (quote_colon && ch == ':')
                || (quote_group_delimiters && (ch == '(' || ch == ')'))
        });
    if !needs_quotes {
        return f.write_str(value);
    }
    f.write_str("\"")?;
    for ch in value.chars() {
        match ch {
            '"' => f.write_str("\\\"")?,
            '\\' => f.write_str("\\\\")?,
            _ => write!(f, "{ch}")?,
        }
    }
    f.write_str("\"")
}

pub(super) fn write_relative_date(f: &mut fmt::Formatter<'_>, date: RelativeDate) -> fmt::Result {
    match date {
        RelativeDate::Today => f.write_str("today"),
        RelativeDate::BeforeToday { days } => write!(f, "-{days}d"),
        RelativeDate::AfterToday { days } => write!(f, "+{days}d"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::EntityKind;

    #[test]
    fn empty_input_parses_to_default_query_and_formats_empty() {
        let query = parse_query("   \t\n ").unwrap();
        assert_eq!(query, Query::default());
        assert_eq!(query.to_string(), "");
    }

    #[test]
    fn parses_all_clauses_and_text_terms_and_round_trips() {
        let input = r#"quantum "solar panels" "foo:bar" kind:task state:ACTIVE tag:work tag:"deep focus" priority:A scheduled:-7d deadline:+3d archived:false group:priority sort:-deadline"#;
        let query = parse_query(input).unwrap();
        assert_eq!(query.text, ["quantum", "solar panels", "foo:bar"]);
        assert_eq!(
            query.saved,
            SavedQuery {
                filters: vec![
                    QueryFilter::Kind(EntityKind::Task),
                    QueryFilter::State("ACTIVE".into()),
                    QueryFilter::HasTag("work".into()),
                    QueryFilter::HasTag("deep focus".into()),
                    QueryFilter::Priority('A'),
                    QueryFilter::Scheduled(RelativeDate::BeforeToday { days: 7 }),
                    QueryFilter::Deadline(RelativeDate::AfterToday { days: 3 }),
                    QueryFilter::Archived(false),
                ],
                group: Some(QueryGroup::Priority),
                sort: QuerySort::Deadline,
                direction: SortDirection::Descending,
            }
        );
        assert_eq!(query.to_string(), input);
        assert_eq!(parse_query(&query.to_string()).unwrap(), query);
    }

    #[test]
    fn normalizes_sort_plus_prefix_default_sort_and_term_order() {
        let query =
            parse_query("kind:epic sort:+title scheduled:today \"say \\\"hi\\\"\" \\\\path")
                .unwrap();
        assert_eq!(query.saved.sort, QuerySort::Title);
        assert_eq!(query.saved.direction, SortDirection::Ascending);
        assert_eq!(query.text, ["say \"hi\"", "\\\\path"]);
        assert_eq!(
            query.to_string(),
            r#""say \"hi\"" "\\\\path" kind:epic scheduled:today"#
        );
        assert_eq!(parse_query(&query.to_string()).unwrap(), query);

        let desc_title = parse_query("sort:-title").unwrap();
        assert_eq!(desc_title.to_string(), "sort:-title");
    }

    #[test]
    fn parses_terminal_filter_and_round_trips() {
        let query = parse_query("terminal:false filter:(terminal:true OR state:OPEN)").unwrap();
        assert_eq!(
            query.saved.filters,
            vec![
                QueryFilter::Terminal(false),
                QueryFilter::Any(vec![
                    QueryFilter::Terminal(true),
                    QueryFilter::State("OPEN".into()),
                ]),
            ]
        );
        assert_eq!(
            query.to_string(),
            "terminal:false filter:(terminal:true OR state:OPEN)"
        );
        let error = parse_query("terminal:yes").unwrap_err();
        assert_eq!(
            error,
            QueryParseError {
                span: QuerySpan { start: 9, end: 12 },
                kind: QueryParseErrorKind::InvalidValue {
                    key: "terminal".into(),
                    value: "yes".into(),
                },
            }
        );
        assert!(matches!(
            parse_query("terminal:true terminal:false").unwrap_err().kind,
            QueryParseErrorKind::DuplicateClause { ref key } if key == "terminal"
        ));
    }

    #[test]
    fn rejects_malformed_clauses_quotes_and_duplicates_with_byte_spans() {
        let cases = [
            (
                "café bogus:val",
                QueryParseError {
                    span: QuerySpan { start: 6, end: 15 },
                    kind: QueryParseErrorKind::UnknownClause {
                        key: "bogus".into(),
                    },
                },
            ),
            (
                "kind:",
                QueryParseError {
                    span: QuerySpan { start: 0, end: 5 },
                    kind: QueryParseErrorKind::EmptyValue { key: "kind".into() },
                },
            ),
            (
                "kind:story",
                QueryParseError {
                    span: QuerySpan { start: 5, end: 10 },
                    kind: QueryParseErrorKind::InvalidValue {
                        key: "kind".into(),
                        value: "story".into(),
                    },
                },
            ),
            (
                "priority:a",
                QueryParseError {
                    span: QuerySpan { start: 9, end: 10 },
                    kind: QueryParseErrorKind::InvalidValue {
                        key: "priority".into(),
                        value: "a".into(),
                    },
                },
            ),
            (
                "deadline:++7d",
                QueryParseError {
                    span: QuerySpan { start: 9, end: 13 },
                    kind: QueryParseErrorKind::InvalidValue {
                        key: "deadline".into(),
                        value: "++7d".into(),
                    },
                },
            ),
            (
                "deadline:+999999999999d",
                QueryParseError {
                    span: QuerySpan { start: 9, end: 23 },
                    kind: QueryParseErrorKind::InvalidValue {
                        key: "deadline".into(),
                        value: "+999999999999d".into(),
                    },
                },
            ),
            (
                "archived:yes",
                QueryParseError {
                    span: QuerySpan { start: 9, end: 12 },
                    kind: QueryParseErrorKind::InvalidValue {
                        key: "archived".into(),
                        value: "yes".into(),
                    },
                },
            ),
            (
                "group:kind group:state",
                QueryParseError {
                    span: QuerySpan { start: 11, end: 22 },
                    kind: QueryParseErrorKind::DuplicateClause {
                        key: "group".into(),
                    },
                },
            ),
            (
                "sort:title sort:-deadline",
                QueryParseError {
                    span: QuerySpan { start: 11, end: 25 },
                    kind: QueryParseErrorKind::DuplicateClause { key: "sort".into() },
                },
            ),
            (
                "kind:task kind:epic",
                QueryParseError {
                    span: QuerySpan { start: 10, end: 19 },
                    kind: QueryParseErrorKind::DuplicateClause { key: "kind".into() },
                },
            ),
            (
                "\"unclosed",
                QueryParseError {
                    span: QuerySpan { start: 0, end: 9 },
                    kind: QueryParseErrorKind::UnclosedQuote,
                },
            ),
            (
                "\"bad\\n\"",
                QueryParseError {
                    span: QuerySpan { start: 4, end: 6 },
                    kind: QueryParseErrorKind::InvalidEscape('n'),
                },
            ),
            (
                "\"hello\"tail",
                QueryParseError {
                    span: QuerySpan { start: 7, end: 11 },
                    kind: QueryParseErrorKind::UnexpectedTrailingChars,
                },
            ),
            (
                "\"   \"",
                QueryParseError {
                    span: QuerySpan { start: 0, end: 5 },
                    kind: QueryParseErrorKind::EmptyText,
                },
            ),
            (
                "foo\"bar",
                QueryParseError {
                    span: QuerySpan { start: 3, end: 4 },
                    kind: QueryParseErrorKind::UnexpectedQuote,
                },
            ),
        ];

        for (input, expected) in cases {
            assert_eq!(parse_query(input), Err(expected), "input: {input}");
        }
    }

    #[test]
    fn parses_grouped_filters_closed_windows_and_round_trips_canonically() {
        let input = r#"quantum filter:(state:TODO OR state:ACTIVE) filter:(NOT (kind:task OR kind:note) tag:"deep focus") closed:-7d group:state sort:-deadline"#;
        let query = parse_query(input).unwrap();
        assert_eq!(query.text, ["quantum"]);
        assert_eq!(
            query.saved.filters,
            vec![
                QueryFilter::Any(vec![
                    QueryFilter::State("TODO".into()),
                    QueryFilter::State("ACTIVE".into()),
                ]),
                QueryFilter::All(vec![
                    QueryFilter::Not(Box::new(QueryFilter::Any(vec![
                        QueryFilter::Kind(EntityKind::Task),
                        QueryFilter::Kind(EntityKind::Note),
                    ]))),
                    QueryFilter::HasTag("deep focus".into()),
                ]),
                QueryFilter::Closed(RelativeDate::BeforeToday { days: 7 }),
            ]
        );
        assert_eq!(
            query.to_string(),
            r#"quantum filter:(state:TODO OR state:ACTIVE) filter:(NOT (kind:task OR kind:note) tag:"deep focus") closed:-7d group:state sort:-deadline"#
        );
        assert_eq!(parse_query(&query.to_string()).unwrap(), query);
    }

    #[test]
    fn normalizes_filter_groups_precedence_and_parentheses() {
        let query = parse_query(
            "filter:(((state:TODO AND state:ACTIVE))) filter:(tag:a AND NOT archived:true) filter:(kind:task tag:x OR kind:note)",
        )
        .unwrap();
        assert_eq!(
            query.saved.filters,
            vec![
                QueryFilter::All(vec![
                    QueryFilter::State("TODO".into()),
                    QueryFilter::State("ACTIVE".into()),
                ]),
                QueryFilter::All(vec![
                    QueryFilter::HasTag("a".into()),
                    QueryFilter::Not(Box::new(QueryFilter::Archived(true))),
                ]),
                QueryFilter::Any(vec![
                    QueryFilter::All(vec![
                        QueryFilter::Kind(EntityKind::Task),
                        QueryFilter::HasTag("x".into()),
                    ]),
                    QueryFilter::Kind(EntityKind::Note),
                ]),
            ]
        );
        assert_eq!(
            query.to_string(),
            "filter:(state:TODO state:ACTIVE) filter:(tag:a NOT archived:true) filter:(kind:task tag:x OR kind:note)"
        );
        assert_eq!(parse_query(&query.to_string()).unwrap(), query);
    }

    #[test]
    fn keeps_free_text_terms_backward_compatible_with_grouped_filters() {
        let query = parse_query("OR NOT (bar) filter:(tag:\"x)y\" OR closed:today)").unwrap();
        assert_eq!(query.text, ["OR", "NOT", "(bar)"]);
        assert_eq!(
            query.saved.filters,
            vec![QueryFilter::Any(vec![
                QueryFilter::HasTag("x)y".into()),
                QueryFilter::Closed(RelativeDate::Today),
            ])]
        );
        assert_eq!(
            query.to_string(),
            r#"OR NOT (bar) filter:(tag:"x)y" OR closed:today)"#
        );
        assert_eq!(parse_query(&query.to_string()).unwrap(), query);
    }

    #[test]
    fn parses_closed_clause_and_rejects_duplicate_top_level_windows() {
        let query = parse_query("closed:+3d").unwrap();
        assert_eq!(
            query.saved.filters,
            vec![QueryFilter::Closed(RelativeDate::AfterToday { days: 3 })]
        );
        assert_eq!(query.to_string(), "closed:+3d");
        assert_eq!(
            parse_query("closed:today closed:+1d"),
            Err(QueryParseError {
                span: QuerySpan { start: 13, end: 23 },
                kind: QueryParseErrorKind::DuplicateClause {
                    key: "closed".into(),
                },
            })
        );
    }

    #[test]
    fn rejects_malformed_grouped_filters_with_byte_spans() {
        let cases = [
            (
                "filter:()",
                QueryParseError {
                    span: QuerySpan { start: 7, end: 9 },
                    kind: QueryParseErrorKind::EmptyFilterGroup,
                },
            ),
            (
                "filter:(state:TODO",
                QueryParseError {
                    span: QuerySpan { start: 7, end: 18 },
                    kind: QueryParseErrorKind::UnclosedFilterGroup,
                },
            ),
            (
                "filter:(state:TODO OR)",
                QueryParseError {
                    span: QuerySpan { start: 19, end: 21 },
                    kind: QueryParseErrorKind::MissingFilterOperand,
                },
            ),
            (
                "filter:(NOT)",
                QueryParseError {
                    span: QuerySpan { start: 8, end: 11 },
                    kind: QueryParseErrorKind::MissingFilterOperand,
                },
            ),
            (
                "filter:(state:TODO tag:)",
                QueryParseError {
                    span: QuerySpan { start: 19, end: 23 },
                    kind: QueryParseErrorKind::EmptyValue { key: "tag".into() },
                },
            ),
            (
                "filter:(state:TODO foo)",
                QueryParseError {
                    span: QuerySpan { start: 19, end: 22 },
                    kind: QueryParseErrorKind::ExpectedFilterClause,
                },
            ),
            (
                "filter:(group:state)",
                QueryParseError {
                    span: QuerySpan { start: 8, end: 19 },
                    kind: QueryParseErrorKind::UnsupportedFilterClause {
                        key: "group".into(),
                    },
                },
            ),
            (
                "filter:(bogus:x)",
                QueryParseError {
                    span: QuerySpan { start: 8, end: 15 },
                    kind: QueryParseErrorKind::UnknownClause {
                        key: "bogus".into(),
                    },
                },
            ),
            (
                "filter:(state:TODO)tail",
                QueryParseError {
                    span: QuerySpan { start: 19, end: 23 },
                    kind: QueryParseErrorKind::UnexpectedFilterGroupSuffix,
                },
            ),
            (
                "filter:state:TODO",
                QueryParseError {
                    span: QuerySpan { start: 7, end: 17 },
                    kind: QueryParseErrorKind::ExpectedFilterGroup,
                },
            ),
            (
                "filter:(tag:\"unclosed)",
                QueryParseError {
                    span: QuerySpan { start: 12, end: 22 },
                    kind: QueryParseErrorKind::UnclosedQuote,
                },
            ),
        ];
        for (input, expected) in cases {
            assert_eq!(parse_query(input), Err(expected), "input: {input}");
        }
    }

    #[test]
    fn enforces_query_size_and_nesting_limits() {
        let too_long = "a".repeat(MAX_QUERY_BYTES + 1);
        assert_eq!(
            parse_query(&too_long),
            Err(QueryParseError {
                span: QuerySpan {
                    start: MAX_QUERY_BYTES,
                    end: too_long.len(),
                },
                kind: QueryParseErrorKind::QueryTooLong {
                    max_bytes: MAX_QUERY_BYTES,
                },
            })
        );

        let multibyte_2 = format!("{}é", "a".repeat(MAX_QUERY_BYTES - 1));
        let err_2 = parse_query(&multibyte_2).unwrap_err();
        assert_eq!(
            err_2.kind,
            QueryParseErrorKind::QueryTooLong {
                max_bytes: MAX_QUERY_BYTES
            }
        );
        assert_eq!(err_2.span.start, MAX_QUERY_BYTES - 1);
        assert!(multibyte_2.is_char_boundary(err_2.span.start));
        assert_eq!(&multibyte_2[err_2.span.start..err_2.span.end], "é");

        let multibyte_4 = format!("{}😀", "a".repeat(MAX_QUERY_BYTES - 2));
        let err_4 = parse_query(&multibyte_4).unwrap_err();
        assert_eq!(err_4.span.start, MAX_QUERY_BYTES - 2);
        assert!(multibyte_4.is_char_boundary(err_4.span.start));
        assert_eq!(&multibyte_4[err_4.span.start..err_4.span.end], "😀");

        let nested = format!(
            "filter:({}state:TODO{})",
            "(".repeat(MAX_FILTER_NESTING + 1),
            ")".repeat(MAX_FILTER_NESTING + 1)
        );
        assert!(matches!(
            parse_query(&nested),
            Err(QueryParseError {
                kind: QueryParseErrorKind::FilterNestingTooDeep { limit },
                ..
            }) if limit == MAX_FILTER_NESTING
        ));

        let negated = format!(
            "filter:({}state:TODO)",
            "NOT ".repeat(MAX_FILTER_NESTING + 1)
        );
        assert!(matches!(
            parse_query(&negated),
            Err(QueryParseError {
                kind: QueryParseErrorKind::FilterNestingTooDeep { limit },
                ..
            }) if limit == MAX_FILTER_NESTING
        ));

        let at_limit = format!(
            "filter:({}state:TODO{})",
            "(".repeat(MAX_FILTER_NESTING - 1),
            ")".repeat(MAX_FILTER_NESTING - 1)
        );
        assert_eq!(parse_query(&at_limit).unwrap().to_string(), "state:TODO");
    }
}
