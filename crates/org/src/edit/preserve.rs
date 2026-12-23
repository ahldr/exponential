use std::collections::HashSet;
use std::ops::Range;

use crate::outline::{directive, heading_fields};
use crate::regions::{Region, regions};
use crate::{Document, Headline, Section, Workflow, parse};

use super::metadata::property_patch;
use super::{EditError, Node, Patch};

pub(super) fn check_workflow_compatible(
    source: &Workflow<'_>,
    destination: &Workflow<'_>,
    headlines: &[Headline<'_>],
) -> Result<(), EditError> {
    if matches!(source, Workflow::Unsupported) || matches!(destination, Workflow::Unsupported) {
        return Err(EditError::Unsupported("ambiguous workflow declaration"));
    }
    for headline in headlines {
        let Some(keyword) = headline.keyword else {
            check_note_workflow(headline.source, headline.level, destination)?;
            continue;
        };
        let name = keyword.as_str();
        let src_terminal = source
            .terminal(name)
            .expect("recognized headline keyword exists in source workflow");
        match destination.terminal(name) {
            None => {
                return Err(EditError::Unsupported(
                    "destination workflow does not recognize moving keyword",
                ));
            }
            Some(dest_terminal) if dest_terminal != src_terminal => {
                return Err(EditError::Unsupported(
                    "destination workflow gives moving keyword different terminal semantics",
                ));
            }
            Some(_) => {}
        }
    }
    Ok(())
}

pub(super) fn check_note_workflow(
    line: crate::Text<'_>,
    level: usize,
    destination: &Workflow<'_>,
) -> Result<(), EditError> {
    if heading_fields(line, level, destination).keyword.is_some() {
        return Err(EditError::Unsupported(
            "destination workflow would assign a keyword to a moved note",
        ));
    }
    Ok(())
}

pub(super) fn check_filetags(doc: &Document<'_>) -> Result<(), EditError> {
    let mut has_directive = false;
    for region in regions(doc.source) {
        if let Region::Line(line) = region
            && let Some((key, value)) = directive(line)
            && key.as_str().eq_ignore_ascii_case("FILETAGS")
        {
            has_directive = true;
            if crate::outline::tag_group(value).is_empty() {
                return Err(EditError::Unsupported("malformed #+FILETAGS directive"));
            }
        }
    }
    if has_directive && doc.file_tags.is_empty() {
        return Err(EditError::Unsupported("malformed #+FILETAGS directive"));
    }
    Ok(())
}

pub(super) fn dedupe_tags<'a>(tags: impl IntoIterator<Item = &'a str>) -> Vec<&'a str> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for tag in tags {
        if seen.insert(tag) {
            out.push(tag);
        }
    }
    out
}

pub(super) fn inherited_tags<'a>(doc: &Document<'a>, headline: &Headline<'a>) -> Vec<&'a str> {
    let mut chain = Vec::new();
    let mut cursor = headline.parent;
    while let Some(idx) = cursor {
        chain.push(&doc.headlines[idx]);
        cursor = doc.headlines[idx].parent;
    }
    chain.reverse();
    dedupe_tags(
        doc.file_tags.iter().map(|tag| tag.as_str()).chain(
            chain
                .into_iter()
                .flat_map(|ancestor| ancestor.tags.iter().map(|tag| tag.as_str())),
        ),
    )
}

pub(super) fn effective_tags<'a>(doc: &Document<'a>, node: Node<'_, 'a>) -> Vec<&'a str> {
    match node {
        Node::File(_) => dedupe_tags(doc.file_tags.iter().map(|tag| tag.as_str())),
        Node::Heading(headline) => {
            let mut tags = inherited_tags(doc, headline);
            tags.extend(headline.tags.iter().map(|tag| tag.as_str()));
            dedupe_tags(tags)
        }
    }
}

pub(super) fn missing_inherited_tags<'a>(
    src_inherited: &[&'a str],
    dest_inherited: &[&str],
    local_tags: &[&str],
) -> Vec<&'a str> {
    src_inherited
        .iter()
        .copied()
        .filter(|tag| !dest_inherited.contains(tag) && !local_tags.contains(tag))
        .collect()
}

pub(super) fn tag_patch_for_move(
    headline: &Headline<'_>,
    base_offset: usize,
    src_inherited: &[&str],
    dest_inherited: &[&str],
) -> Option<Patch> {
    let local: Vec<_> = headline.tags.iter().map(|tag| tag.as_str()).collect();
    let missing = missing_inherited_tags(src_inherited, dest_inherited, &local);
    if missing.is_empty() {
        return None;
    }
    let merged = dedupe_tags(missing.into_iter().chain(local));
    Some(replace_tags_patch(headline, base_offset, &merged))
}

pub(super) fn tag_patch_for_inline(
    headline: &Headline<'_>,
    base_offset: usize,
    file_tags: &[&str],
    target_inherited: &[&str],
) -> Option<Patch> {
    let local: Vec<_> = headline.tags.iter().map(|tag| tag.as_str()).collect();
    let to_add: Vec<_> = file_tags
        .iter()
        .copied()
        .filter(|tag| !target_inherited.contains(tag) && !local.contains(tag))
        .collect();
    let has_redundant = local.iter().any(|tag| target_inherited.contains(tag));
    if to_add.is_empty() && !has_redundant {
        return None;
    }
    let merged = dedupe_tags(
        to_add.into_iter().chain(
            local
                .into_iter()
                .filter(|tag| !target_inherited.contains(tag)),
        ),
    );
    if merged.is_empty() && headline.title.value.is_empty() {
        return None;
    }
    Some(replace_tags_patch(headline, base_offset, &merged))
}

pub(super) fn format_tag_group(tags: &[&str]) -> String {
    let mut out = String::from(":");
    for tag in tags {
        out.push_str(tag);
        out.push(':');
    }
    out
}

fn replace_tags_patch(headline: &Headline<'_>, base_offset: usize, tags: &[&str]) -> Patch {
    match (headline.tags.first(), headline.tags.last()) {
        (Some(_), Some(last)) if tags.is_empty() => Patch {
            span: headline.title.span().end - base_offset..last.span().end + 1 - base_offset,
            replacement: String::new(),
        },
        (Some(first), Some(last)) => Patch {
            span: first.start - 1 - base_offset..last.span().end + 1 - base_offset,
            replacement: format_tag_group(tags),
        },
        _ if tags.is_empty() => {
            Patch::insert(headline.title.span().end - base_offset, String::new())
        }
        _ => Patch::insert(
            headline.title.span().end - base_offset,
            format!(" {}", format_tag_group(tags)),
        ),
    }
}

pub(super) fn local_property<'a>(
    section: &Section<'a>,
    name: &str,
) -> Result<Option<&'a str>, EditError> {
    let Some(drawer) = &section.properties else {
        return Ok(None);
    };
    let mut matching = drawer.entries.iter().filter(|field| {
        field
            .name
            .value
            .trim_end_matches('+')
            .eq_ignore_ascii_case(name)
    });
    let Some(field) = matching.next() else {
        return Ok(None);
    };
    if matching.next().is_some() || !field.name.value.eq_ignore_ascii_case(name) {
        return Err(EditError::Ambiguous("duplicate or additive property"));
    }
    Ok((!field.value.value.is_empty()).then_some(field.value.value))
}

pub(super) fn effective_property<'a>(
    doc: &Document<'a>,
    start: Node<'_, 'a>,
    name: &str,
) -> Result<Option<&'a str>, EditError> {
    let mut current = start;
    loop {
        if let Some(value) = local_property(current.section(), name)? {
            return Ok(Some(value));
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

pub(super) fn inherited_property<'a>(
    doc: &Document<'a>,
    headline: &Headline<'_>,
    name: &str,
) -> Result<Option<&'a str>, EditError> {
    let parent = headline.parent.map_or(Node::File(&doc.preamble), |idx| {
        Node::Heading(&doc.headlines[idx])
    });
    effective_property(doc, parent, name)
}

pub(super) fn local_attach_dir<'a>(section: &Section<'a>) -> Result<Option<&'a str>, EditError> {
    if let Some(dir) = local_property(section, "DIR")? {
        return Ok(Some(dir));
    }
    local_property(section, "ATTACH_DIR")
}

pub(super) fn effective_attach_dir<'a>(
    doc: &Document<'a>,
    start: Node<'_, 'a>,
) -> Result<Option<&'a str>, EditError> {
    let mut current = start;
    loop {
        if let Some(value) = local_attach_dir(current.section())? {
            return Ok(Some(value));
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

pub(super) fn inherited_attach_dir<'a>(
    doc: &Document<'a>,
    headline: &Headline<'_>,
) -> Result<Option<&'a str>, EditError> {
    let parent = headline.parent.map_or(Node::File(&doc.preamble), |idx| {
        Node::Heading(&doc.headlines[idx])
    });
    effective_attach_dir(doc, parent)
}

/// Returns the matching attach property name only when removing it cannot uncover another one.
pub(super) fn unshadowed_attach_prop(section: &Section<'_>, value: &str) -> Option<&'static str> {
    let drawer = section.properties.as_ref()?;
    let mut matching = drawer.entries.iter().filter(|field| {
        let base = field.name.value.trim_end_matches('+');
        base.eq_ignore_ascii_case("DIR") || base.eq_ignore_ascii_case("ATTACH_DIR")
    });
    let field = matching.next()?;
    if matching.next().is_some() || field.value.value != value {
        return None;
    }
    if field.name.value.eq_ignore_ascii_case("DIR") {
        Some("DIR")
    } else if field.name.value.eq_ignore_ascii_case("ATTACH_DIR") {
        Some("ATTACH_DIR")
    } else {
        None
    }
}

pub(super) fn subtree_needs_attach_dir(
    doc: &Document<'_>,
    range: Range<usize>,
) -> Result<bool, EditError> {
    for idx in range.clone() {
        if doc.headlines[idx].section.attachments.is_empty() {
            continue;
        }
        let mut cursor = Some(idx);
        let mut covered = false;
        while let Some(current) = cursor {
            if current < range.start {
                break;
            }
            if local_attach_dir(&doc.headlines[current].section)?.is_some() {
                covered = true;
                break;
            }
            cursor = doc.headlines[current].parent;
        }
        if !covered {
            return Ok(true);
        }
    }
    Ok(false)
}

pub(super) fn move_properties<'a>(
    src_doc: &Document<'a>,
    range: Range<usize>,
    dest_energy: Option<&str>,
    dest_attach_dir: Option<&str>,
) -> Result<Vec<(&'static str, &'a str)>, EditError> {
    let root = &src_doc.headlines[range.start];
    let mut props = Vec::new();
    if local_property(&root.section, "EXP_ENERGY")?.is_none()
        && let Some(energy) = inherited_property(src_doc, root, "EXP_ENERGY")?
        && dest_energy != Some(energy)
    {
        props.push(("EXP_ENERGY", energy));
    }
    if local_attach_dir(&root.section)?.is_none()
        && subtree_needs_attach_dir(src_doc, range)?
        && let Some(dir) =
            attachment_dir_to_preserve(inherited_attach_dir(src_doc, root)?, dest_attach_dir)?
    {
        props.push(("DIR", dir));
    }
    Ok(props)
}

pub(super) fn attachment_dir_to_preserve<'a>(
    source_dir: Option<&'a str>,
    destination_dir: Option<&str>,
) -> Result<Option<&'a str>, EditError> {
    if source_dir == destination_dir {
        return Ok(None);
    }
    source_dir.map(Some).ok_or(EditError::Unsupported(
        "destination would override the implicit attachment directory",
    ))
}

pub(super) fn apply_properties_at(
    source: &str,
    headline_index: usize,
    eol: &str,
    props: &[(&str, &str)],
) -> Result<String, EditError> {
    if props.is_empty() {
        return Ok(source.to_owned());
    }
    let had_trailing_nl = source.ends_with('\n');
    let mut out = source.to_owned();
    if !had_trailing_nl {
        out.push_str(eol);
    }
    for &(name, value) in props {
        let parsed = parse(&out);
        let patch = property_patch(
            &parsed,
            Node::Heading(&parsed.headlines[headline_index]),
            name,
            value,
        )?;
        out = patch.apply(&out);
    }
    if !had_trailing_nl {
        let stripped = out.strip_suffix(eol).expect("appended line ending remains");
        out.truncate(stripped.len());
    }
    Ok(out)
}
