use crate::regions::{Region, regions};
use crate::section::clock;
use crate::{CheckboxState, Document, Headline, Text};

use super::metadata::{insert_into_drawer, metadata_end};
use super::{EditError, LogEntry, Patch, insert_lines_after, single_line};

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
