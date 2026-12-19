mod body;
mod heading;
mod metadata;

use std::fmt;
use std::ops::Range;

use crate::regions::{Region, regions};
use crate::{CheckboxState, Document, Headline, PlanningKind, Priority, Section, Text, parse};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EditTarget<'a> {
    File,
    Id(&'a str),
    /// Byte offset of the first star in the expected revision.
    HeadlineAt(usize),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Edit<'a> {
    Title(&'a str),
    Keyword(&'a str),
    Priority(Priority),
    Tags(&'a str),
    Planning(PlanningKind, &'a str),
    Property { name: &'a str, value: &'a str },
    Checkbox { line: usize, state: CheckboxState },
    PrependLog(LogEntry<'a>),
    ReplaceLog { line: usize, entry: LogEntry<'a> },
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogEntry<'a> {
    /// Text after the list marker.
    Note(&'a str),
    /// Clock interval after `CLOCK:`.
    Clock(&'a str),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum EditError {
    StaleRevision,
    TargetNotFound,
    Ambiguous(&'static str),
    Unsupported(&'static str),
    Invalid(&'static str),
}

impl fmt::Display for EditError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::StaleRevision => f.write_str("source changed; reload before editing"),
            Self::TargetNotFound => f.write_str("edit target not found in the selected node"),
            Self::Ambiguous(reason) => write!(f, "ambiguous Org edit: {reason}"),
            Self::Unsupported(reason) => write!(f, "unsupported Org edit: {reason}"),
            Self::Invalid(reason) => write!(f, "invalid Org edit: {reason}"),
        }
    }
}

impl std::error::Error for EditError {}

/// Apply one source-span edit to `current` if it exactly matches `expected`.
pub fn edit(
    current: &str,
    expected: &str,
    target: EditTarget<'_>,
    change: Edit<'_>,
) -> Result<String, EditError> {
    if current != expected {
        return Err(EditError::StaleRevision);
    }
    let doc = parse(current);
    check_structure(&doc)?;
    let node = resolve(&doc, target)?;
    let patch = match change {
        Edit::Title(_) | Edit::Keyword(_) | Edit::Priority(_) | Edit::Tags(_) => {
            heading::patch(node.headline()?, &doc.workflow, change)?
        }
        Edit::Planning(kind, timestamp) => {
            metadata::planning_patch(&doc, node.headline()?, kind, timestamp)?
        }
        Edit::Property { name, value } => metadata::property_patch(&doc, node, name, value)?,
        Edit::Checkbox { line, state } => body::checkbox_patch(node.headline()?, line, state)?,
        Edit::PrependLog(entry) => body::prepend_log(&doc, node.headline()?, entry)?,
        Edit::ReplaceLog { line, entry } => body::replace_log(node.headline()?, line, entry)?,
    };
    Ok(patch.apply(current))
}

#[derive(Clone, Copy)]
enum Node<'d, 's> {
    File(&'d Section<'s>),
    Heading(&'d Headline<'s>),
}

impl<'d, 's> Node<'d, 's> {
    fn section(self) -> &'d Section<'s> {
        match self {
            Self::File(section) => section,
            Self::Heading(heading) => &heading.section,
        }
    }

    fn headline(self) -> Result<&'d Headline<'s>, EditError> {
        match self {
            Self::Heading(heading) => Ok(heading),
            Self::File(_) => Err(EditError::Unsupported("this edit requires a headline")),
        }
    }
}

fn nodes<'d, 's>(doc: &'d Document<'s>) -> impl Iterator<Item = Node<'d, 's>> {
    std::iter::once(Node::File(&doc.preamble)).chain(doc.headlines.iter().map(Node::Heading))
}

fn resolve<'d, 's>(
    doc: &'d Document<'s>,
    target: EditTarget<'_>,
) -> Result<Node<'d, 's>, EditError> {
    let node = match target {
        EditTarget::File => Node::File(&doc.preamble),
        EditTarget::HeadlineAt(start) => Node::Heading(
            doc.headlines
                .iter()
                .find(|heading| heading.source.start == start)
                .ok_or(EditError::TargetNotFound)?,
        ),
        EditTarget::Id(id) if !id.is_empty() => {
            let mut matches = nodes(doc).filter(|node| ids(*node).any(|value| value == id));
            let node = matches.next().ok_or(EditError::TargetNotFound)?;
            if matches.next().is_some() {
                return Err(EditError::Ambiguous("duplicate ID"));
            }
            node
        }
        EditTarget::Id(_) => return Err(EditError::Invalid("empty target ID")),
    };
    let mut local_ids = ids(node);
    if let Some(id) = local_ids.next() {
        if id.is_empty() || local_ids.next().is_some() {
            return Err(EditError::Ambiguous("invalid local ID properties"));
        }
        if nodes(doc)
            .flat_map(ids)
            .filter(|value| *value == id)
            .count()
            > 1
        {
            return Err(EditError::Ambiguous("duplicate ID"));
        }
    }
    if let Node::Heading(mut heading) = node {
        loop {
            if heading.title.word().as_str() == "COMMENT" {
                return Err(EditError::Unsupported("COMMENT subtree"));
            }
            let Some(parent) = heading.parent else { break };
            heading = &doc.headlines[parent];
        }
    }
    Ok(node)
}

fn ids<'s>(node: Node<'_, 's>) -> impl Iterator<Item = &'s str> {
    node.section()
        .properties
        .iter()
        .flat_map(|drawer| &drawer.entries)
        .filter(|field| {
            field.name.value.eq_ignore_ascii_case("ID")
                || field.name.value.eq_ignore_ascii_case("ID+")
        })
        .map(|field| {
            if field.name.value.ends_with('+') {
                ""
            } else {
                field.value.value
            }
        })
}

fn check_structure(doc: &Document<'_>) -> Result<(), EditError> {
    if doc.source.value.starts_with('\u{feff}')
        || doc
            .source
            .lines()
            .any(|(_, line)| line.value.contains('\r') || conflict_marker(line.value))
    {
        return Err(EditError::Unsupported(
            "BOM, lone CR, or merge conflict marker",
        ));
    }
    let mut drawers = nodes(doc)
        .filter_map(|node| node.section().properties.as_ref())
        .peekable();
    for region in regions(doc.source) {
        match region {
            Region::Unclosed(_) => return Err(EditError::Unsupported("unclosed Org structure")),
            Region::Drawer { source, name, .. } if name.eq_ignore_ascii_case("PROPERTIES") => {
                let drawer = drawers.next_if(|drawer| drawer.source == source).ok_or(
                    EditError::Unsupported("malformed or misplaced property drawer"),
                )?;
                let mut schema = drawer.entries.iter().filter(|field| {
                    field.name.value.eq_ignore_ascii_case("EXP_SCHEMA")
                        || field.name.value.eq_ignore_ascii_case("EXP_SCHEMA+")
                });
                if let Some(field) = schema.next()
                    && (!field.name.value.eq_ignore_ascii_case("EXP_SCHEMA")
                        || field.value.value != "1"
                        || schema.next().is_some()
                        || !doc
                            .preamble
                            .properties
                            .as_ref()
                            .is_some_and(|d| d.source == source))
                {
                    return Err(EditError::Unsupported(
                        "unsupported or misplaced schema marker",
                    ));
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn conflict_marker(line: &str) -> bool {
    let Some(marker @ (b'<' | b'|' | b'=' | b'>')) = line.bytes().next() else {
        return false;
    };
    let count = line.bytes().take_while(|byte| *byte == marker).count();
    count >= 7 && (line.len() == count || line.as_bytes()[count] == b' ')
}

struct Patch {
    span: Range<usize>,
    replacement: String,
}

impl Patch {
    fn replace(text: Text<'_>, replacement: impl Into<String>) -> Self {
        Self {
            span: text.span(),
            replacement: replacement.into(),
        }
    }

    fn insert(at: usize, replacement: String) -> Self {
        Self {
            span: at..at,
            replacement,
        }
    }

    fn apply(self, source: &str) -> String {
        let mut output = source.to_owned();
        output.replace_range(self.span, &self.replacement);
        output
    }
}

fn single_line(value: &str) -> Result<(), EditError> {
    if value.contains(['\r', '\n', '\0']) || value.is_empty() || value.trim() != value {
        return Err(EditError::Invalid(
            "expected a nonempty, trimmed single line",
        ));
    }
    Ok(())
}

fn ending<'a>(full: Text<'a>, line: Text<'_>) -> &'a str {
    &full.value[line.value.len()..]
}

fn insert_lines_after(doc: &Document<'_>, line: Text<'_>, lines: &[&str]) -> Patch {
    let after = &doc.source.value[line.span().end..];
    let eol = if after.starts_with("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    let mut text = lines.join(eol);
    let at = if after.starts_with(eol) {
        text.push_str(eol);
        line.span().end + eol.len()
    } else {
        // An unterminated final line needs a separator, but not a new final newline.
        let before = &doc.source.value[..line.start];
        let eol = if before.ends_with("\r\n") {
            "\r\n"
        } else {
            "\n"
        };
        text = format!("{eol}{}", lines.join(eol));
        line.span().end
    };
    Patch::insert(at, text)
}
