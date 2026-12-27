use std::fmt;

use super::{
    MAX_FILTER_NESTING, QueryParseError, QueryParseErrorKind, QuerySpan, is_known_key,
    parse_quoted_with_close, token_end, write_atom, write_relative_date,
};
use crate::{EntityKind, QueryFilter, RelativeDate};

pub(super) fn is_filter_key(key: &str) -> bool {
    matches!(
        key,
        "kind"
            | "state"
            | "tag"
            | "priority"
            | "scheduled"
            | "deadline"
            | "closed"
            | "archived"
            | "terminal"
    )
}

pub(super) fn parse_filter_clause(
    key: &str,
    value: String,
    token_span: QuerySpan,
    val_span: QuerySpan,
) -> Result<QueryFilter, QueryParseError> {
    if !is_filter_key(key) {
        let kind = if is_known_key(key) {
            QueryParseErrorKind::UnsupportedFilterClause {
                key: key.to_owned(),
            }
        } else {
            QueryParseErrorKind::UnknownClause {
                key: key.to_owned(),
            }
        };
        return Err(QueryParseError {
            span: token_span,
            kind,
        });
    }
    if value.trim().is_empty() {
        return Err(QueryParseError {
            span: QuerySpan {
                start: token_span.start,
                end: val_span.start,
            },
            kind: QueryParseErrorKind::EmptyValue {
                key: key.to_owned(),
            },
        });
    }

    let invalid = || QueryParseError {
        span: val_span,
        kind: QueryParseErrorKind::InvalidValue {
            key: key.to_owned(),
            value: value.clone(),
        },
    };

    match key {
        "kind" => EntityKind::parse(&value)
            .map(QueryFilter::Kind)
            .ok_or_else(invalid),
        "state" => Ok(QueryFilter::State(value)),
        "tag" => Ok(QueryFilter::HasTag(value)),
        "priority" => parse_priority(&value)
            .map(QueryFilter::Priority)
            .ok_or_else(invalid),
        "scheduled" => parse_relative_date(&value)
            .map(QueryFilter::Scheduled)
            .ok_or_else(invalid),
        "deadline" => parse_relative_date(&value)
            .map(QueryFilter::Deadline)
            .ok_or_else(invalid),
        "closed" => parse_relative_date(&value)
            .map(QueryFilter::Closed)
            .ok_or_else(invalid),
        "archived" => match value.as_str() {
            "true" => Ok(QueryFilter::Archived(true)),
            "false" => Ok(QueryFilter::Archived(false)),
            _ => Err(invalid()),
        },
        "terminal" => match value.as_str() {
            "true" => Ok(QueryFilter::Terminal(true)),
            "false" => Ok(QueryFilter::Terminal(false)),
            _ => Err(invalid()),
        },
        _ => unreachable!("is_filter_key covered all filter clauses"),
    }
}

pub(super) fn parse_filter_group(
    input: &str,
    open_pos: usize,
) -> Result<(QueryFilter, usize), QueryParseError> {
    let mut parser = FilterExpressionParser {
        input,
        pos: open_pos,
    };
    let filter = parser.parse_group(1)?;
    let next = parser.pos;
    if next < input.len() && !input[next..].starts_with(char::is_whitespace) {
        return Err(QueryParseError {
            span: QuerySpan {
                start: next,
                end: token_end(input, next),
            },
            kind: QueryParseErrorKind::UnexpectedFilterGroupSuffix,
        });
    }
    Ok((filter, next))
}

struct FilterExpressionParser<'a> {
    input: &'a str,
    pos: usize,
}

impl FilterExpressionParser<'_> {
    fn parse_group(&mut self, depth: usize) -> Result<QueryFilter, QueryParseError> {
        let open = self.pos;
        self.check_nesting(depth, open, open + 1)?;
        self.pos += 1;
        self.skip_whitespace();
        if self.at_end() {
            return Err(QueryParseError {
                span: QuerySpan {
                    start: open,
                    end: self.input.len(),
                },
                kind: QueryParseErrorKind::UnclosedFilterGroup,
            });
        }
        if self.peek() == Some(')') {
            return Err(QueryParseError {
                span: QuerySpan {
                    start: open,
                    end: self.pos + 1,
                },
                kind: QueryParseErrorKind::EmptyFilterGroup,
            });
        }
        let expression = self.parse_or(depth)?;
        self.skip_whitespace();
        if self.peek() != Some(')') {
            return Err(QueryParseError {
                span: QuerySpan {
                    start: open,
                    end: self.input.len(),
                },
                kind: QueryParseErrorKind::UnclosedFilterGroup,
            });
        }
        self.pos += 1;
        Ok(expression)
    }

    fn parse_or(&mut self, depth: usize) -> Result<QueryFilter, QueryParseError> {
        let mut items = vec![self.parse_and(depth)?];
        loop {
            self.skip_whitespace();
            if !self.keyword_at("OR") {
                break;
            }
            let start = self.pos;
            let end = start + 2;
            self.pos = end;
            self.skip_whitespace();
            if self.at_end() || self.peek() == Some(')') {
                return Err(self.missing_operand(start, end));
            }
            items.push(self.parse_and(depth)?);
        }
        Ok(combine_any(items))
    }

    fn parse_and(&mut self, depth: usize) -> Result<QueryFilter, QueryParseError> {
        let mut items = Vec::new();
        loop {
            self.skip_whitespace();
            if self.at_end() || self.peek() == Some(')') {
                break;
            }
            if self.keyword_at("OR") {
                if items.is_empty() {
                    let start = self.pos;
                    return Err(self.missing_operand(start, start + 2));
                }
                break;
            }
            if self.keyword_at("AND") {
                let start = self.pos;
                let end = start + 3;
                if items.is_empty() {
                    return Err(self.missing_operand(start, end));
                }
                self.pos = end;
                self.skip_whitespace();
                if self.at_end()
                    || self.peek() == Some(')')
                    || self.keyword_at("AND")
                    || self.keyword_at("OR")
                {
                    return Err(self.missing_operand(start, end));
                }
                continue;
            }
            items.push(self.parse_unary(depth)?);
        }
        if items.is_empty() {
            let start = self.pos;
            let end = self.next_char_end().unwrap_or(start);
            return Err(self.missing_operand(start, end));
        }
        Ok(combine_all(items))
    }

    fn parse_unary(&mut self, depth: usize) -> Result<QueryFilter, QueryParseError> {
        self.skip_whitespace();
        let start = self.pos;
        if self.at_end() {
            return Err(self.missing_operand(start, start));
        }
        if self.keyword_at("OR") {
            return Err(self.missing_operand(start, start + 2));
        }
        if self.keyword_at("AND") {
            return Err(self.missing_operand(start, start + 3));
        }
        if self.keyword_at("NOT") {
            let next_depth = depth + 1;
            self.check_nesting(next_depth, start, start + 3)?;
            let end = start + 3;
            self.pos = end;
            self.skip_whitespace();
            if self.at_end()
                || self.peek() == Some(')')
                || self.keyword_at("AND")
                || self.keyword_at("OR")
            {
                return Err(self.missing_operand(start, end));
            }
            let inner = self.parse_unary(next_depth)?;
            return Ok(QueryFilter::Not(Box::new(inner)));
        }
        if self.peek() == Some('(') {
            return self.parse_group(depth + 1);
        }
        if self.peek() == Some(')') {
            let end = self.next_char_end().unwrap_or(start + 1);
            return Err(self.missing_operand(start, end));
        }
        self.parse_clause()
    }

    fn parse_clause(&mut self) -> Result<QueryFilter, QueryParseError> {
        let start = self.pos;
        let colon = loop {
            if self.at_end() {
                break None;
            }
            let ch = self.peek().expect("checked end of input");
            if ch == ':' {
                break Some(self.pos);
            }
            if ch == '"' {
                return Err(QueryParseError {
                    span: QuerySpan {
                        start: self.pos,
                        end: self.pos + 1,
                    },
                    kind: QueryParseErrorKind::UnexpectedQuote,
                });
            }
            if ch.is_whitespace() || ch == '(' || ch == ')' {
                break None;
            }
            self.pos += ch.len_utf8();
        };
        let Some(colon) = colon else {
            let end = if self.pos == start {
                self.next_char_end().unwrap_or(self.pos)
            } else {
                self.pos
            };
            return Err(QueryParseError {
                span: QuerySpan { start, end },
                kind: QueryParseErrorKind::ExpectedFilterClause,
            });
        };
        let key = &self.input[start..colon];
        let val_start = colon + 1;
        if self.at_end_from(val_start)
            || self.input[val_start..].starts_with(char::is_whitespace)
            || self.input[val_start..].starts_with([')', '('])
        {
            let span = QuerySpan {
                start,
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

        let (value, val_span, next_pos) = if self.input[val_start..].starts_with('"') {
            parse_quoted_with_close(self.input, val_start, true)?
        } else {
            let mut end = val_start;
            while end < self.input.len() {
                let ch = self.input[end..]
                    .chars()
                    .next()
                    .expect("index is on a char boundary");
                if ch == '"' {
                    return Err(QueryParseError {
                        span: QuerySpan {
                            start: end,
                            end: end + 1,
                        },
                        kind: QueryParseErrorKind::UnexpectedQuote,
                    });
                }
                if ch.is_whitespace() || ch == '(' || ch == ')' {
                    break;
                }
                end += ch.len_utf8();
            }
            (
                self.input[val_start..end].to_owned(),
                QuerySpan {
                    start: val_start,
                    end,
                },
                end,
            )
        };
        self.pos = next_pos;
        parse_filter_clause(
            key,
            value,
            QuerySpan {
                start,
                end: next_pos,
            },
            val_span,
        )
    }

    fn check_nesting(&self, depth: usize, start: usize, end: usize) -> Result<(), QueryParseError> {
        if depth > MAX_FILTER_NESTING {
            return Err(QueryParseError {
                span: QuerySpan { start, end },
                kind: QueryParseErrorKind::FilterNestingTooDeep {
                    limit: MAX_FILTER_NESTING,
                },
            });
        }
        Ok(())
    }

    fn skip_whitespace(&mut self) {
        while let Some(ch) = self.peek() {
            if !ch.is_whitespace() {
                break;
            }
            self.pos += ch.len_utf8();
        }
    }

    fn keyword_at(&self, keyword: &str) -> bool {
        let Some(after) = self.input[self.pos..].strip_prefix(keyword) else {
            return false;
        };
        after.is_empty()
            || after
                .chars()
                .next()
                .is_some_and(|ch| ch.is_whitespace() || ch == '(' || ch == ')')
    }

    fn peek(&self) -> Option<char> {
        self.input[self.pos..].chars().next()
    }

    fn at_end(&self) -> bool {
        self.pos >= self.input.len()
    }

    fn at_end_from(&self, pos: usize) -> bool {
        pos >= self.input.len()
    }

    fn next_char_end(&self) -> Option<usize> {
        self.peek().map(|ch| self.pos + ch.len_utf8())
    }

    fn missing_operand(&self, start: usize, end: usize) -> QueryParseError {
        QueryParseError {
            span: QuerySpan { start, end },
            kind: QueryParseErrorKind::MissingFilterOperand,
        }
    }
}

fn combine_filters(
    items: Vec<QueryFilter>,
    unwrap: fn(QueryFilter) -> Result<Vec<QueryFilter>, QueryFilter>,
    wrap: fn(Vec<QueryFilter>) -> QueryFilter,
) -> QueryFilter {
    let mut flat = Vec::new();
    for item in items {
        match unwrap(item) {
            Ok(children) => flat.extend(children),
            Err(single) => flat.push(single),
        }
    }
    if flat.len() == 1
        && let Some(only) = flat.pop()
    {
        return only;
    }
    wrap(flat)
}

fn combine_all(items: Vec<QueryFilter>) -> QueryFilter {
    combine_filters(
        items,
        |item| match item {
            QueryFilter::All(children) => Ok(children),
            other => Err(other),
        },
        QueryFilter::All,
    )
}

fn combine_any(items: Vec<QueryFilter>) -> QueryFilter {
    combine_filters(
        items,
        |item| match item {
            QueryFilter::Any(children) => Ok(children),
            other => Err(other),
        },
        QueryFilter::Any,
    )
}

fn parse_priority(value: &str) -> Option<char> {
    match value {
        "A" => Some('A'),
        "B" => Some('B'),
        "C" => Some('C'),
        _ => None,
    }
}

fn parse_relative_date(value: &str) -> Option<RelativeDate> {
    if value == "today" {
        return Some(RelativeDate::Today);
    }
    let (after_today, rest) = if let Some(rest) = value.strip_prefix('+') {
        (true, rest)
    } else {
        (false, value.strip_prefix('-')?)
    };
    let digits = rest.strip_suffix('d')?;
    if digits.is_empty() || !digits.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    let days = digits.parse::<u32>().ok()?;
    Some(if after_today {
        RelativeDate::AfterToday { days }
    } else {
        RelativeDate::BeforeToday { days }
    })
}

const PRECEDENCE_OR: u8 = 1;
const PRECEDENCE_AND: u8 = 2;
const PRECEDENCE_NOT: u8 = 3;
const PRECEDENCE_ATOM: u8 = 4;

pub(super) fn write_filter_expression(
    f: &mut fmt::Formatter<'_>,
    filter: &QueryFilter,
) -> fmt::Result {
    write_filter_tree(f, filter, 0)
}

fn write_filter_tree(
    f: &mut fmt::Formatter<'_>,
    filter: &QueryFilter,
    parent_precedence: u8,
) -> fmt::Result {
    let precedence = match filter {
        QueryFilter::Any(_) => PRECEDENCE_OR,
        QueryFilter::All(_) => PRECEDENCE_AND,
        QueryFilter::Not(_) => PRECEDENCE_NOT,
        _ => PRECEDENCE_ATOM,
    };
    let parenthesize = precedence < parent_precedence;
    if parenthesize {
        f.write_str("(")?;
    }
    match filter {
        QueryFilter::Any(items) => {
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    f.write_str(" OR ")?;
                }
                write_filter_tree(f, item, PRECEDENCE_OR)?;
            }
        }
        QueryFilter::All(items) => {
            for (index, item) in items.iter().enumerate() {
                if index > 0 {
                    f.write_str(" ")?;
                }
                write_filter_tree(f, item, PRECEDENCE_AND)?;
            }
        }
        QueryFilter::Not(inner) => {
            f.write_str("NOT ")?;
            write_filter_tree(f, inner, PRECEDENCE_NOT)?;
        }
        leaf => write_filter_clause(f, leaf, true)?,
    }
    if parenthesize {
        f.write_str(")")?;
    }
    Ok(())
}

pub(super) fn write_filter_clause(
    f: &mut fmt::Formatter<'_>,
    filter: &QueryFilter,
    quote_group_delimiters: bool,
) -> fmt::Result {
    match filter {
        QueryFilter::Kind(kind) => write!(f, "kind:{}", kind.as_str()),
        QueryFilter::State(state) => {
            f.write_str("state:")?;
            write_atom(f, state, false, quote_group_delimiters)
        }
        QueryFilter::HasTag(tag) => {
            f.write_str("tag:")?;
            write_atom(f, tag, false, quote_group_delimiters)
        }
        QueryFilter::Priority(priority) => write!(f, "priority:{priority}"),
        QueryFilter::Scheduled(date) => {
            f.write_str("scheduled:")?;
            write_relative_date(f, *date)
        }
        QueryFilter::Deadline(date) => {
            f.write_str("deadline:")?;
            write_relative_date(f, *date)
        }
        QueryFilter::Closed(date) => {
            f.write_str("closed:")?;
            write_relative_date(f, *date)
        }
        QueryFilter::Archived(archived) => write!(f, "archived:{archived}"),
        QueryFilter::Terminal(terminal) => write!(f, "terminal:{terminal}"),
        QueryFilter::All(_) | QueryFilter::Any(_) | QueryFilter::Not(_) => {
            unreachable!("expression nodes are written by write_filter_expression")
        }
    }
}
