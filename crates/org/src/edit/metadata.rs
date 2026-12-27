use crate::diagnostics::valid_property_value;
use crate::regions::{Region, regions};
use crate::section::planning;
use crate::{Document, Headline, PlanningKind, Text};

use super::{EditError, Node, Patch, ending, insert_lines_after, single_line};

pub(super) fn planning_patch(
    doc: &Document<'_>,
    headline: &Headline<'_>,
    kind: PlanningKind,
    timestamp: &str,
) -> Result<Patch, EditError> {
    single_line(timestamp)?;
    let key = match kind {
        PlanningKind::Scheduled => "SCHEDULED:",
        PlanningKind::Deadline => "DEADLINE:",
        PlanningKind::Closed => "CLOSED:",
    };
    let value = format!("{key} {timestamp}");
    let parsed = planning(Text {
        start: 0,
        value: &value,
    });
    if !matches!(parsed.as_deref(), Some([item]) if item.timestamp.value == timestamp) {
        return Err(EditError::Invalid("unsupported planning timestamp"));
    }

    let items = &headline.section.planning;
    for (index, region) in regions(headline.section.source).enumerate() {
        if index == 0 && !items.is_empty() {
            continue;
        }
        if matches!(region, Region::Line(line) if resembles_planning(line)) {
            return Err(EditError::Unsupported(
                "malformed or misplaced planning line",
            ));
        }
    }
    let mut matching = items.iter().filter(|item| item.kind == kind);
    if let Some(item) = matching.next() {
        if matching.next().is_some() {
            return Err(EditError::Ambiguous("duplicate planning field"));
        }
        Ok(Patch::replace(item.timestamp, timestamp))
    } else if let Some(last) = items.last() {
        Ok(Patch::insert(last.source.span().end, format!(" {value}")))
    } else {
        Ok(insert_lines_after(doc, headline.source, &[&value]))
    }
}

pub(super) fn remove_planning_patch(
    headline: &Headline<'_>,
    kind: PlanningKind,
) -> Result<Patch, EditError> {
    let items = &headline.section.planning;
    let mut matching = items.iter().filter(|item| item.kind == kind);
    let Some(closed) = matching.next() else {
        return Ok(Patch::insert(0, String::new()));
    };
    if matching.next().is_some() {
        return Err(EditError::Ambiguous("duplicate planning field"));
    }
    if items.len() == 1 {
        let (line, _) = headline
            .section
            .source
            .lines()
            .next()
            .ok_or(EditError::Unsupported("malformed planning line"))?;
        return Ok(Patch::replace(line, ""));
    }
    let (_, content) = headline
        .section
        .source
        .lines()
        .next()
        .ok_or(EditError::Unsupported("malformed planning line"))?;
    let start = closed
        .source
        .start
        .checked_sub(content.start)
        .filter(|offset| *offset <= content.value.len())
        .ok_or(EditError::Unsupported("malformed planning span"))?;
    let end = closed
        .source
        .span()
        .end
        .checked_sub(content.start)
        .filter(|offset| *offset <= content.value.len() && *offset >= start)
        .ok_or(EditError::Unsupported("malformed planning span"))?;
    let mut text = content.value.to_owned();
    let mut cut_start = start;
    let mut cut_end = end;
    let before_space = text[..cut_start]
        .chars()
        .next_back()
        .is_some_and(|ch| ch == ' ' || ch == '\t');
    let after_space = text[cut_end..]
        .chars()
        .next()
        .is_some_and(|ch| ch == ' ' || ch == '\t');
    if before_space {
        let ch = text[..cut_start].chars().next_back().unwrap_or(' ');
        cut_start -= ch.len_utf8();
    } else if after_space {
        let ch = text[cut_end..].chars().next().unwrap_or(' ');
        cut_end += ch.len_utf8();
    }
    text.replace_range(cut_start..cut_end, "");
    Ok(Patch::replace(content, text))
}

pub(super) fn property_patch(
    doc: &Document<'_>,
    node: Node<'_, '_>,
    name: &str,
    value: &str,
) -> Result<Patch, EditError> {
    if name.is_empty()
        || !name
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    {
        return Err(EditError::Invalid("unsupported property name"));
    }
    let upper = name.to_ascii_uppercase();
    if exponential_core::reserved_property_name(name) {
        return Err(EditError::Unsupported("reserved property"));
    }
    single_line(value)?;
    if !valid_property_value(&upper, value) {
        return Err(EditError::Invalid("invalid managed property value"));
    }
    if upper == "EXP_TYPE" && value == "task" && node.headline()?.keyword.is_none() {
        return Err(EditError::Invalid("a task requires a workflow keyword"));
    }

    let section = node.section();
    let line = format!(":{name}: {value}");
    let Some(drawer) = &section.properties else {
        let lines = [":PROPERTIES:", &line, ":END:"];
        return Ok(match node {
            Node::File(_) => {
                let eol = if doc
                    .source
                    .lines()
                    .next()
                    .is_some_and(|(full, line)| ending(full, line) == "\r\n")
                {
                    "\r\n"
                } else {
                    "\n"
                };
                let mut text = lines.join(eol);
                if !doc.source.value.is_empty() {
                    text.push_str(eol);
                }
                Patch::insert(0, text)
            }
            Node::Heading(headline) => insert_lines_after(doc, metadata_end(headline)?, &lines),
        });
    };

    let mut matching = drawer.entries.iter().filter(|field| {
        field
            .name
            .value
            .trim_end_matches('+')
            .eq_ignore_ascii_case(name)
    });
    if let Some(field) = matching.next() {
        if matching.next().is_some() || !field.name.value.eq_ignore_ascii_case(name) {
            return Err(EditError::Ambiguous("duplicate or additive property"));
        }
        if field.value.value.is_empty() && field.source.span().end == field.name.span().end + 1 {
            return Ok(Patch::insert(field.value.start, format!(" {value}")));
        }
        return Ok(Patch::replace(field.value, value));
    }

    Ok(insert_into_drawer(drawer.source, &line, false))
}

fn resembles_planning(line: Text<'_>) -> bool {
    line.trim_start()
        .value
        .split_once(':')
        .is_some_and(|(key, _)| {
            ["SCHEDULED", "DEADLINE", "CLOSED"]
                .iter()
                .any(|candidate| key.eq_ignore_ascii_case(candidate))
        })
}

pub(super) fn metadata_end<'a>(headline: &Headline<'a>) -> Result<Text<'a>, EditError> {
    if let Some(drawer) = &headline.section.properties {
        return Ok(drawer
            .source
            .lines()
            .last()
            .expect("drawer has closing line")
            .1);
    }
    if let Some((_, first)) = headline.section.source.lines().next() {
        if !headline.section.planning.is_empty() {
            return Ok(first);
        }
        if resembles_planning(first) {
            return Err(EditError::Unsupported(
                "malformed planning before insertion",
            ));
        }
    }
    Ok(headline.source)
}

pub(super) fn insert_into_drawer(drawer: Text<'_>, line: &str, first: bool) -> Patch {
    let mut lines = drawer.lines();
    let (opening_full, opening) = lines.next().expect("drawer has opening line");
    let at = if first {
        opening_full.span().end
    } else {
        lines.last().expect("drawer has closing line").1.start
    };
    let indent = &opening.value[..opening.trim_start().start - opening.start];
    let eol = ending(opening_full, opening);
    Patch::insert(at, format!("{indent}{line}{eol}"))
}
