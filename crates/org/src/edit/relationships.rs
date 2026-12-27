use crate::regions::local_variables_start;
use crate::{Document, RelationshipKind};

use super::{EditError, Node, Patch};

pub(super) fn relationship_patch(
    doc: &Document<'_>,
    node: Node<'_, '_>,
    kind: RelationshipKind,
    target: &str,
    add: bool,
) -> Result<Patch, EditError> {
    if target.is_empty()
        || target.len() > 256
        || target
            .chars()
            .any(|ch| ch.is_whitespace() || ch.is_control() || matches!(ch, '[' | ']'))
    {
        return Err(EditError::Invalid("invalid relationship target ID"));
    }
    let headline = node.headline()?;
    let section = &headline.section;
    let label = relationship_label(kind);
    let mut matching = section.relationships.iter().filter_map(|relationship| {
        if relationship.kind != kind {
            return None;
        }
        let link = section.links.get(relationship.link)?;
        (link.target.value == target).then_some(link)
    });
    let existing = matching.next();
    if add {
        if existing.is_some() {
            return Ok(Patch::insert(0, String::new()));
        }
        let line = format!("{label}: [[id:{target}]]");
        let active_section = match local_variables_start(section.source) {
            Some(footer_start) => section.source.slice(0..footer_start - section.source.start),
            None => section.source,
        };
        let mut at = active_section.span().end;
        let lines: Vec<_> = active_section.lines().collect();
        for (full, content) in lines.into_iter().rev() {
            if content.value.trim().is_empty() {
                at = full.span().start;
            } else {
                break;
            }
        }
        let eol = line_ending_before(doc.source.value, at, headline.source.span().end);
        let ends_with_eol = doc.source.value[..at].ends_with('\n');
        let insertion = if ends_with_eol {
            format!("{line}{eol}")
        } else {
            format!("{eol}{line}")
        };
        return Ok(Patch::insert(at, insertion));
    }
    if matching.next().is_some() {
        return Err(EditError::Ambiguous("duplicate relationship"));
    }
    let link = existing.ok_or(EditError::TargetNotFound)?;
    let target_span = link.source.span();
    let mut found = None;
    for (full, content) in section.source.lines() {
        if full.span().start <= target_span.start && target_span.end <= full.span().end {
            found = Some((full, content));
            break;
        }
    }
    let (full, content) = found.ok_or(EditError::Unsupported("relationship line is malformed"))?;
    let link_start = target_span.start - content.start;
    let link_end = target_span.end - content.start;
    let before = &content.value[..link_start];
    let after = &content.value[link_end..];
    if before.trim() != format!("{label}:") || !after.trim().is_empty() {
        return Err(EditError::Unsupported(
            "relationship line contains other content",
        ));
    }
    if !full.value.ends_with('\n') {
        let line_start = full.span().start;
        let prefix = &doc.source.value[..line_start];
        let remove = if prefix.ends_with("\r\n") {
            2
        } else if prefix.ends_with('\n') {
            1
        } else {
            0
        };
        let mut span = full.span();
        span.start -= remove;
        return Ok(Patch {
            span,
            replacement: String::new(),
        });
    }
    Ok(Patch::replace(full, ""))
}

fn relationship_label(kind: RelationshipKind) -> &'static str {
    match kind {
        RelationshipKind::DependsOn => "Depends on",
        RelationshipKind::RelatedTo => "Related to",
        RelationshipKind::DuplicateOf => "Duplicate of",
        RelationshipKind::ContributesTo => "Contributes to",
        RelationshipKind::PartOf => "Part of",
    }
}

fn line_ending_before(text: &str, at: usize, heading_at: usize) -> &'static str {
    if text[..at].ends_with("\r\n") {
        "\r\n"
    } else if text[..at].ends_with('\n') {
        "\n"
    } else if text.get(heading_at..heading_at + 2) == Some("\r\n") {
        "\r\n"
    } else {
        "\n"
    }
}
