use crate::regions::{Region, regions};
use crate::section::clock;
use crate::{CheckboxState, Document, Headline, Text, parse};

use super::metadata::{insert_into_drawer, metadata_end};
use super::{EditError, LogEntry, Node, Patch, insert_lines_after, single_line};

pub(super) fn checkbox_patch(
    headline: &Headline<'_>,
    line: usize,
    state: CheckboxState,
) -> Result<Patch, EditError> {
    let checkbox = headline
        .section
        .checkboxes
        .iter()
        .find(|item| item.source.start == line)
        .ok_or(EditError::TargetNotFound)?;
    let marker = match state {
        CheckboxState::Unchecked => " ",
        CheckboxState::Partial => "-",
        CheckboxState::Checked => "X",
    };
    Ok(Patch::replace(checkbox.marker.slice(1..2), marker))
}

pub(super) fn prepend_log(
    doc: &Document<'_>,
    headline: &Headline<'_>,
    entry: LogEntry<'_>,
) -> Result<Patch, EditError> {
    let (marker, value) = log_input(entry)?;
    let line = format!("{marker} {value}");
    if let Some((source, _)) = logbook(headline)? {
        Ok(insert_into_drawer(source, &line, true))
    } else {
        Ok(insert_lines_after(
            doc,
            metadata_end(headline)?,
            &[":LOGBOOK:", &line, ":END:"],
        ))
    }
}

pub(super) fn replace_log(
    headline: &Headline<'_>,
    at: usize,
    entry: LogEntry<'_>,
) -> Result<Patch, EditError> {
    let (marker, value) = log_input(entry)?;
    let (_, body) = logbook(headline)?.ok_or(EditError::TargetNotFound)?;
    let line = regions(body)
        .find_map(|region| match region {
            Region::Line(line) if line.start == at => Some(line),
            _ => None,
        })
        .ok_or(EditError::TargetNotFound)?;
    let text = line.trim();
    let payload = text
        .tail(
            text.value
                .strip_prefix(marker)
                .filter(|tail| tail.starts_with([' ', '\t']))
                .map(|_| marker.len())
                .ok_or(EditError::Unsupported("log entry kind does not match"))?,
        )
        .trim_start();
    if payload.value.is_empty()
        || (marker == "CLOCK:" && clock(line).is_none())
        || payload.value.ends_with("\\\\")
    {
        return Err(EditError::Unsupported("malformed or multiline log entry"));
    }
    Ok(Patch::replace(payload, value))
}

fn logbook<'a>(headline: &Headline<'a>) -> Result<Option<(Text<'a>, Text<'a>)>, EditError> {
    match headline.section.logbooks.as_slice() {
        [] => Ok(None),
        [drawer] => {
            let Some(Region::Drawer { source, body, .. }) = regions(*drawer).next() else {
                return Err(EditError::Unsupported("malformed logbook"));
            };
            if regions(body).any(|region| matches!(region, Region::Unclosed(_))) {
                return Err(EditError::Unsupported("unclosed structure inside logbook"));
            }
            Ok(Some((source, body)))
        }
        _ => Err(EditError::Ambiguous("multiple logbook drawers")),
    }
}

fn log_input(entry: LogEntry<'_>) -> Result<(&'static str, &str), EditError> {
    match entry {
        LogEntry::Note(value) => {
            single_line(value)?;
            if value.ends_with("\\\\") {
                return Err(EditError::Invalid("multiline log note"));
            }
            Ok(("-", value))
        }
        LogEntry::Clock(value) => {
            single_line(value)?;
            let line = format!("CLOCK: {value}");
            clock(Text {
                start: 0,
                value: &line,
            })
            .ok_or(EditError::Invalid("unsupported clock interval"))?;
            Ok(("CLOCK:", value))
        }
    }
}

fn body_bounds<'d, 's>(
    doc: &'d Document<'s>,
    node: Node<'d, 's>,
) -> Result<(&'d Headline<'s>, usize, usize, &'s str), EditError> {
    let headline = node.headline()?;
    let section = &headline.section;
    if !section.logbooks.is_empty()
        || !section.state_logs.is_empty()
        || !section.clocks.is_empty()
        || !section.relationships.is_empty()
        || !section.links.is_empty()
        || !section.attachments.is_empty()
    {
        return Err(EditError::Unsupported(
            "body edit requires a section without drawers, logs, links or relationships",
        ));
    }
    let section_start = section.source.span().start;
    let section_end = section.source.span().end;
    let mut body_start = section_start;
    if !section.planning.is_empty() {
        let (first, _) = section
            .source
            .lines()
            .next()
            .ok_or(EditError::Unsupported("malformed planning line"))?;
        body_start = first.span().end;
    }
    if let Some(drawer) = &section.properties {
        body_start = body_start.max(drawer.source.span().end);
    }
    if body_start > section_end {
        return Err(EditError::Unsupported("malformed section metadata"));
    }
    let rest = doc
        .source
        .slice(body_start - doc.source.start..section_end - doc.source.start);
    for region in regions(rest) {
        match region {
            Region::Line(line) => {
                let trimmed = line.value.trim_start();
                if trimmed.starts_with('#') {
                    return Err(EditError::Unsupported(
                        "body edit refuses comments, directives or blocks in the existing body",
                    ));
                }
            }
            Region::Drawer { .. } | Region::Unclosed(_) | Region::Opaque => {
                return Err(EditError::Unsupported(
                    "body edit refuses drawers or blocks in the existing body",
                ));
            }
        }
    }
    let eol = if doc.source.value[headline.source.span().end..].starts_with("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let mut body_end = section_end;
    let lines: Vec<_> = section.source.lines().collect();
    for (full, content) in lines.into_iter().rev() {
        if content.value.trim().is_empty() {
            body_end = full.span().start;
        } else {
            break;
        }
    }
    if body_end < body_start {
        body_end = body_start;
    }
    Ok((headline, body_start, body_end, eol))
}

pub(super) fn editable_body(doc: &Document<'_>, node: Node<'_, '_>) -> Result<String, EditError> {
    let (_, body_start, body_end, _) = body_bounds(doc, node)?;
    Ok(doc.source.value[body_start..body_end].to_owned())
}

pub(super) fn body_patch(
    doc: &Document<'_>,
    node: Node<'_, '_>,
    value: &str,
) -> Result<super::Patch, EditError> {
    let (headline, body_start, body_end, eol) = body_bounds(doc, node)?;
    let mut normalized = normalize_body(value, eol)?;
    if !normalized.is_empty() && body_start > 0 && !doc.source.value[..body_start].ends_with('\n') {
        let mut with_separator = String::from(eol);
        with_separator.push_str(&normalized);
        normalized = with_separator;
    }
    let original_ends_with_eol = doc.source.value.ends_with('\n');
    let has_trailing_content = body_end < doc.source.value.len();
    if !normalized.is_empty()
        && !normalized.ends_with(eol)
        && (has_trailing_content || original_ends_with_eol)
    {
        normalized.push_str(eol);
    }
    finish_body_patch(doc, headline, body_start, body_end, normalized)
}

fn finish_body_patch(
    doc: &Document<'_>,
    headline: &Headline<'_>,
    body_start: usize,
    body_end: usize,
    replacement: String,
) -> Result<super::Patch, EditError> {
    let mut candidate = doc.source.value.to_owned();
    candidate.replace_range(body_start..body_end, &replacement);
    let parsed = parse(&candidate);
    super::check_structure(&parsed)?;
    if parsed.headlines.len() != doc.headlines.len() {
        return Err(EditError::Invalid("body would create or remove headlines"));
    }
    if parsed.titles.len() != doc.titles.len()
        || parsed.file_tags.len() != doc.file_tags.len()
        || parsed
            .titles
            .iter()
            .zip(&doc.titles)
            .any(|(a, b)| a.value != b.value)
        || parsed
            .file_tags
            .iter()
            .zip(&doc.file_tags)
            .any(|(a, b)| a.value != b.value)
        || doc.workflow.active_and_terminal() != parsed.workflow.active_and_terminal()
    {
        return Err(EditError::Invalid("body would change file metadata"));
    }
    let before = doc
        .headlines
        .iter()
        .find(|item| item.source.start == headline.source.start)
        .ok_or(EditError::TargetNotFound)?;
    let after = parsed
        .headlines
        .iter()
        .find(|item| item.source.start == headline.source.start)
        .ok_or(EditError::TargetNotFound)?;
    if before.title.value != after.title.value
        || before.keyword.map(Text::as_str) != after.keyword.map(Text::as_str)
        || before.priority.map(|(p, _)| p) != after.priority.map(|(p, _)| p)
        || before.tags.len() != after.tags.len()
        || before
            .tags
            .iter()
            .zip(&after.tags)
            .any(|(a, b)| a.value != b.value)
        || before.section.planning.len() != after.section.planning.len()
        || before
            .section
            .planning
            .iter()
            .zip(&after.section.planning)
            .any(|(a, b)| a.kind != b.kind || a.timestamp.value != b.timestamp.value)
        || !same_properties(before, after)
        || before.section.logbooks.len() != after.section.logbooks.len()
        || before.section.state_logs.len() != after.section.state_logs.len()
        || before.section.clocks.len() != after.section.clocks.len()
        || before.section.links.len() != after.section.links.len()
        || before.section.relationships.len() != after.section.relationships.len()
        || before.section.attachments.len() != after.section.attachments.len()
        || before
            .section
            .links
            .iter()
            .zip(&after.section.links)
            .any(|(a, b)| a.target.value != b.target.value)
        || before
            .section
            .attachments
            .iter()
            .zip(&after.section.attachments)
            .any(|(a, b)| a.target.value != b.target.value)
    {
        return Err(EditError::Invalid("body would change headline metadata"));
    }
    let source = doc
        .source
        .slice(body_start - doc.source.start..body_end - doc.source.start);
    Ok(super::Patch::replace(source, replacement))
}

fn same_properties(before: &Headline<'_>, after: &Headline<'_>) -> bool {
    match (&before.section.properties, &after.section.properties) {
        (None, None) => true,
        (Some(left), Some(right)) => {
            left.entries.len() == right.entries.len()
                && left.entries.iter().zip(&right.entries).all(|(a, b)| {
                    a.name.value.eq_ignore_ascii_case(b.name.value)
                        && a.value.value == b.value.value
                })
        }
        _ => false,
    }
}

fn normalize_body(value: &str, eol: &str) -> Result<String, EditError> {
    if value.contains('\0') || value.starts_with('\u{feff}') {
        return Err(EditError::Invalid("body must not contain NUL or a BOM"));
    }
    for line in value.lines() {
        if is_structural_line(line) {
            return Err(EditError::Invalid(
                "body must not contain structural Org drawers, blocks, comments or metadata",
            ));
        }
    }
    let mut out = String::with_capacity(value.len());
    let mut chars = value.chars().peekable();
    while let Some(ch) = chars.next() {
        match ch {
            '\r' => {
                if chars.peek() == Some(&'\n') {
                    chars.next();
                    out.push_str(eol);
                } else {
                    return Err(EditError::Invalid("body contains a lone carriage return"));
                }
            }
            '\n' => out.push_str(eol),
            other => out.push(other),
        }
    }
    validate_body_regions(&out)?;
    Ok(out)
}

fn validate_body_regions(body: &str) -> Result<(), EditError> {
    for region in regions(Text {
        start: 0,
        value: body,
    }) {
        match region {
            Region::Line(_) => {}
            Region::Drawer { .. } | Region::Unclosed(_) | Region::Opaque => {
                return Err(EditError::Invalid(
                    "body must not contain structural Org drawers, blocks, comments or file-local sections",
                ));
            }
        }
    }
    Ok(())
}

fn is_structural_line(line: &str) -> bool {
    let trimmed = line.trim();
    if trimmed.is_empty() {
        return false;
    }
    let raw_stars = line.trim_start_matches('*');
    if line.starts_with('*') && raw_stars.len() != line.len() && raw_stars.starts_with([' ', '\t'])
    {
        return true;
    }
    if trimmed.starts_with('#') {
        return true;
    }
    if trimmed
        .trim_start_matches('#')
        .trim_start()
        .eq_ignore_ascii_case("Local Variables:")
    {
        return true;
    }
    if let Some(inner) = trimmed
        .strip_prefix(':')
        .and_then(|text| text.strip_suffix(':'))
        && !inner.is_empty()
        && inner
            .bytes()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
    {
        return true;
    }
    let upper = trimmed.to_ascii_uppercase();
    ["SCHEDULED:", "DEADLINE:", "CLOSED:"]
        .iter()
        .any(|key| upper.starts_with(key))
}
