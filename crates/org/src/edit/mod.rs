mod body;
mod boundary;
mod create;
mod heading;
mod metadata;
mod preserve;
mod refile_context;
mod relationships;
mod structure;
mod tree;

use std::collections::HashSet;
use std::fmt;
use std::ops::Range;

use crate::regions::{Region, regions};
use crate::{CheckboxState, Document, Headline, PlanningKind, Priority, Section, Text, parse};

pub use boundary::{ExtractKind, ExtractResult, extract_subtree, inline_subtree};
pub use create::{
    AppendCapture, TaskPlacement, append_capture, append_task, append_task_with_priority,
    insert_task_with_placement,
};
pub(crate) use structure::refile_subtree_to_with_context_guard;
pub use structure::{
    RefileResult, ReorderPlacement, demote_subtree, promote_subtree, refile_subtree,
    refile_subtree_to, reorder_subtree,
};
pub use tree::{
    DuplicateNode, DuplicatePlacement, DuplicateResult, delete_subtree, duplicate_subtree,
};

pub fn refile_subtree_to_checked(
    source_current: &str,
    source_expected: &str,
    source: EditTarget<'_>,
    dest_current: &str,
    dest_expected: &str,
    destination: EditTarget<'_>,
    same_directory: bool,
) -> Result<RefileResult, EditError> {
    if source_current != source_expected || dest_current != dest_expected {
        return Err(EditError::StaleRevision);
    }
    structure::refile_subtree_to_with_context_guard(
        source_current,
        source,
        dest_current,
        destination,
        same_directory,
    )
}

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
    RemovePlanning(PlanningKind),
    Property {
        name: &'a str,
        value: &'a str,
    },
    Checkbox {
        line: usize,
        state: CheckboxState,
    },
    PrependLog(LogEntry<'a>),
    ReplaceLog {
        line: usize,
        entry: LogEntry<'a>,
    },
    Body(&'a str),
    AddRelationship {
        kind: crate::RelationshipKind,
        target: &'a str,
    },
    RemoveRelationship {
        kind: crate::RelationshipKind,
        target: &'a str,
    },
    Delete,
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

pub fn count_id_occurrences(source: &str, id: &str) -> usize {
    nodes(&parse(source))
        .flat_map(ids)
        .filter(|value| *value == id)
        .count()
}

/// Read the editable body region of a headline without changing it.
pub fn body_text(current: &str, target: EditTarget<'_>) -> Result<String, EditError> {
    let doc = parse(current);
    check_structure(&doc)?;
    let node = resolve(&doc, target)?;
    body::editable_body(&doc, node)
}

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
        Edit::RemovePlanning(kind) => metadata::remove_planning_patch(node.headline()?, kind)?,
        Edit::Property { name, value } => metadata::property_patch(&doc, node, name, value)?,
        Edit::Checkbox { line, state } => body::checkbox_patch(node.headline()?, line, state)?,
        Edit::PrependLog(entry) => body::prepend_log(&doc, node.headline()?, entry)?,
        Edit::ReplaceLog { line, entry } => body::replace_log(node.headline()?, line, entry)?,
        Edit::Body(value) => body::body_patch(&doc, node, value)?,
        Edit::AddRelationship { kind, target } => {
            relationships::relationship_patch(&doc, node, kind, target, true)?
        }
        Edit::RemoveRelationship { kind, target } => {
            relationships::relationship_patch(&doc, node, kind, target, false)?
        }
        Edit::Delete => {
            let heading = node.headline()?;
            Patch::replace(heading.subtree, "")
        }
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
    if let Some(id) = single_id(node)?
        && nodes(doc)
            .flat_map(ids)
            .filter(|value| *value == id)
            .count()
            > 1
    {
        return Err(EditError::Ambiguous("duplicate ID"));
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

fn resolve_headline(doc: &Document<'_>, target: EditTarget<'_>) -> Result<usize, EditError> {
    let heading = resolve(doc, target)?.headline()?;
    Ok(headline_index(doc, heading))
}

fn headline_index(doc: &Document<'_>, target: &Headline<'_>) -> usize {
    doc.headlines
        .iter()
        .position(|heading| heading.source.start == target.source.start)
        .expect("headline belongs to document")
}

fn single_id<'s>(node: Node<'_, 's>) -> Result<Option<&'s str>, EditError> {
    let mut local_ids = ids(node);
    let Some(id) = local_ids.next() else {
        return Ok(None);
    };
    if id.is_empty() || local_ids.next().is_some() {
        return Err(EditError::Ambiguous("invalid local ID properties"));
    }
    Ok(Some(id))
}

fn nearest_id<'s>(doc: &Document<'s>, start: Node<'_, 's>) -> Result<Option<&'s str>, EditError> {
    let mut current = start;
    loop {
        if let Some(id) = single_id(current)? {
            return Ok(Some(id));
        }
        match current {
            Node::File(_) => return Ok(None),
            Node::Heading(heading) => {
                current = heading.parent.map_or(Node::File(&doc.preamble), |parent| {
                    Node::Heading(&doc.headlines[parent])
                });
            }
        }
    }
}

fn check_subtree_ids<'s>(
    doc: &Document<'s>,
    range: Range<usize>,
) -> Result<HashSet<&'s str>, EditError> {
    let mut seen = HashSet::new();
    for headline in &doc.headlines[range.clone()] {
        if let Some(id) = single_id(Node::Heading(headline))?
            && !seen.insert(id)
        {
            return Err(EditError::Ambiguous("duplicate ID"));
        }
    }
    if !seen.is_empty() {
        for (index, node) in nodes(doc).enumerate() {
            if index > 0 && range.contains(&(index - 1)) {
                continue;
            }
            for id in ids(node) {
                if seen.contains(id) {
                    return Err(EditError::Ambiguous("duplicate ID"));
                }
            }
        }
    }
    Ok(seen)
}

fn check_no_id_overlap(doc: &Document<'_>, moving: &HashSet<&str>) -> Result<(), EditError> {
    if moving.is_empty() {
        return Ok(());
    }
    for node in nodes(doc) {
        for id in ids(node) {
            if moving.contains(id) {
                return Err(EditError::Ambiguous("duplicate ID in destination document"));
            }
        }
    }
    Ok(())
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
        || doc.source.lines().any(|(_, line)| {
            line.value.contains('\r') || crate::diagnostics::conflict_marker(line.value)
        })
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

fn apply_patches(source: &str, mut patches: Vec<Patch>) -> String {
    patches.sort_unstable_by_key(|patch| std::cmp::Reverse(patch.span.start));
    let mut output = source.to_owned();
    for patch in patches {
        output.replace_range(patch.span, &patch.replacement);
    }
    output
}

fn line_ending_at<'a>(text: &str, at: usize, fallback: &'a str) -> &'a str {
    let before = &text[..at];
    if let Some(pos) = before.rfind('\n') {
        return if pos > 0 && before.as_bytes()[pos - 1] == b'\r' {
            "\r\n"
        } else {
            "\n"
        };
    }
    let after = &text[at..];
    if let Some(pos) = after.find('\n') {
        return if pos > 0 && after.as_bytes()[pos - 1] == b'\r' {
            "\r\n"
        } else {
            "\n"
        };
    }
    fallback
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
