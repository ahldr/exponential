use std::collections::HashSet;

use crate::outline::directive;
use crate::regions::{Region, regions};
use crate::{Document, Headline, Text, Workflow, parse};

use super::metadata::{insert_into_drawer, property_patch};
use super::structure::{insert_snippet, shift_headlines_in, subtree_end};
use super::{
    EditError, EditTarget, Node, check_no_id_overlap, check_structure, check_subtree_ids, ending,
    headline_index, line_ending_at, nearest_id, nodes, resolve, resolve_headline, single_id,
};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ExtractKind {
    Headline,
    ContainerFile,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ExtractResult {
    pub source: String,
    pub extracted: String,
}

pub fn extract_subtree(
    current: &str,
    expected: &str,
    target: EditTarget<'_>,
    kind: ExtractKind,
) -> Result<ExtractResult, EditError> {
    if current != expected {
        return Err(EditError::StaleRevision);
    }
    let doc = parse(current);
    check_structure(&doc)?;
    if matches!(doc.workflow, Workflow::Unsupported) {
        return Err(EditError::Unsupported("ambiguous workflow declaration"));
    }

    let idx = resolve_headline(&doc, target)?;
    let end = subtree_end(&doc, idx);
    let _ = check_subtree_ids(&doc, idx..end)?;

    let headline = &doc.headlines[idx];
    let parent_id = headline.parent.map_or(Node::File(&doc.preamble), |parent| {
        Node::Heading(&doc.headlines[parent])
    });
    let parent_id = nearest_id(&doc, parent_id)?;
    let eol = line_ending_at(current, headline.source.start, "\n");
    let todo = todo_line(&doc);

    let extracted = match kind {
        ExtractKind::Headline => extract_headline(&doc, idx..end, parent_id, todo, eol)?,
        ExtractKind::ContainerFile => extract_container(&doc, idx..end, parent_id, todo, eol)?,
    };

    let mut source = current.to_owned();
    source.replace_range(headline.subtree.span(), "");
    Ok(ExtractResult { source, extracted })
}

pub fn inline_subtree(
    target_current: &str,
    target_expected: &str,
    parent: EditTarget<'_>,
    extracted_current: &str,
    extracted_expected: &str,
) -> Result<String, EditError> {
    if target_current != target_expected || extracted_current != extracted_expected {
        return Err(EditError::StaleRevision);
    }
    let target_doc = parse(target_current);
    let extracted_doc = parse(extracted_current);
    check_structure(&target_doc)?;
    check_structure(&extracted_doc)?;
    if matches!(target_doc.workflow, Workflow::Unsupported)
        || matches!(extracted_doc.workflow, Workflow::Unsupported)
    {
        return Err(EditError::Unsupported("ambiguous workflow declaration"));
    }

    let parent_node = resolve(&target_doc, parent)?;
    let inline_parent_id = nearest_id(&target_doc, parent_node)?;
    let (dest_level, dest_end) = match parent_node {
        Node::File(_) => (1, target_doc.source.value.len()),
        Node::Heading(heading) => (heading.level + 1, heading.subtree.span().end),
    };

    let extracted_ids = collect_document_ids(&extracted_doc)?;
    check_no_id_overlap(&target_doc, &extracted_ids)?;

    let eol = line_ending_at(
        target_current,
        dest_end,
        line_ending_at(extracted_current, 0, "\n"),
    );
    let snippet = if is_container_file(&extracted_doc)? {
        inline_container(&extracted_doc, dest_level, inline_parent_id, eol)?
    } else {
        inline_headlines(&extracted_doc, dest_level, inline_parent_id)?
    };

    let mut out = target_current.to_owned();
    insert_snippet(&mut out, dest_end, &snippet, eol);
    Ok(out)
}

fn extract_headline(
    doc: &Document<'_>,
    range: std::ops::Range<usize>,
    parent_id: Option<&str>,
    todo: Option<&str>,
    eol: &str,
) -> Result<String, EditError> {
    let headline = &doc.headlines[range.start];
    let raw = &doc.source.value[headline.subtree.span()];
    let delta = 1 - headline.level as isize;
    let mut body = shift_headlines_in(raw, &doc.headlines[range], headline.source.start, delta)?;

    if let Some(pid) = parent_id {
        let shifted = parse(&body);
        let patch = property_patch(
            &shifted,
            Node::Heading(&shifted.headlines[0]),
            "EXP_PARENT",
            pid,
        )?;
        body = patch.apply(&body);
    }

    let mut out = String::new();
    out.push_str(":PROPERTIES:");
    out.push_str(eol);
    out.push_str(":EXP_SCHEMA: 1");
    out.push_str(eol);
    out.push_str(":END:");
    out.push_str(eol);
    out.push_str("#+TITLE: ");
    out.push_str(&clean_title(headline));
    out.push_str(eol);
    if let Some(line) = todo {
        out.push_str(line);
        out.push_str(eol);
    }
    out.push_str(eol);
    out.push_str(&body);
    Ok(out)
}

fn extract_container(
    doc: &Document<'_>,
    range: std::ops::Range<usize>,
    parent_id: Option<&str>,
    todo: Option<&str>,
    eol: &str,
) -> Result<String, EditError> {
    let headline = &doc.headlines[range.start];
    if headline.keyword.is_some() {
        return Err(EditError::Unsupported(
            "headline with workflow keyword must be extracted as a headline",
        ));
    }
    if headline.priority.is_some() || !headline.section.planning.is_empty() {
        return Err(EditError::Unsupported(
            "headline with priority or planning must be extracted as a headline",
        ));
    }

    let mut out = build_container_drawer(headline, parent_id, eol)?;
    out.push_str("#+TITLE: ");
    out.push_str(&clean_title(headline));
    out.push_str(eol);
    if let Some(line) = todo {
        out.push_str(line);
        out.push_str(eol);
    }
    if let (Some(first), Some(last)) = (headline.tags.first(), headline.tags.last()) {
        let group = &doc.source.value[first.start - 1..last.span().end + 1];
        out.push_str("#+FILETAGS: ");
        out.push_str(group);
        out.push_str(eol);
    }

    let body_start = headline
        .section
        .properties
        .as_ref()
        .map_or(headline.section.source.start, |drawer| {
            drawer.source.span().end
        });
    let body_rest = &doc.source.value[body_start..headline.section.source.span().end];
    let has_children = range.start + 1 < range.end;
    if !body_rest.is_empty() {
        out.push_str(body_rest);
    } else if has_children {
        out.push_str(eol);
    }

    if has_children {
        let children = &doc.headlines[range.start + 1..range.end];
        let min_level = children.iter().map(|child| child.level).min().unwrap();
        let delta = 1 - min_level as isize;
        let children_start = headline.section.source.span().end;
        let raw_children = &doc.source.value[children_start..headline.subtree.span().end];
        out.push_str(&shift_headlines_in(
            raw_children,
            children,
            children_start,
            delta,
        )?);
    }
    Ok(out)
}

fn build_container_drawer(
    headline: &Headline<'_>,
    parent_id: Option<&str>,
    eol: &str,
) -> Result<String, EditError> {
    let Some(drawer) = &headline.section.properties else {
        let mut out = format!(":PROPERTIES:{eol}:EXP_SCHEMA: 1{eol}");
        if let Some(pid) = parent_id {
            out.push_str(":EXP_PARENT: ");
            out.push_str(pid);
            out.push_str(eol);
        }
        out.push_str(":END:");
        out.push_str(eol);
        return Ok(out);
    };

    let local_drawer = Text {
        start: 0,
        value: drawer.source.as_str(),
    };
    let mut shifted =
        insert_into_drawer(local_drawer, ":EXP_SCHEMA: 1", true).apply(local_drawer.value);
    if !shifted.ends_with('\n') {
        shifted.push_str(eol);
    }
    if let Some(pid) = parent_id {
        let parsed = parse(&shifted);
        let patch = property_patch(&parsed, Node::File(&parsed.preamble), "EXP_PARENT", pid)?;
        Ok(patch.apply(&shifted))
    } else {
        Ok(shifted)
    }
}

fn is_container_file(doc: &Document<'_>) -> Result<bool, EditError> {
    let Some(drawer) = &doc.preamble.properties else {
        return Ok(false);
    };
    let has_id = single_id(Node::File(&doc.preamble))?.is_some();
    let has_type = drawer
        .entries
        .iter()
        .any(|entry| entry.name.value.eq_ignore_ascii_case("EXP_TYPE"));
    let has_parent = drawer.entries.iter().any(|entry| {
        entry
            .name
            .value
            .trim_end_matches('+')
            .eq_ignore_ascii_case("EXP_PARENT")
    });
    if !has_id && !has_type && has_parent {
        return Err(EditError::Unsupported(
            "file EXP_PARENT requires a file node",
        ));
    }
    Ok(has_id || has_type)
}

fn inline_headlines(
    doc: &Document<'_>,
    dest_level: usize,
    inline_parent_id: Option<&str>,
) -> Result<String, EditError> {
    if doc.headlines.is_empty() {
        return Err(EditError::Invalid("extracted file has no node to inline"));
    }
    if has_malformed_filetags(doc) {
        return Err(EditError::Unsupported("malformed #+FILETAGS directive"));
    }
    let min_level = doc
        .headlines
        .iter()
        .map(|headline| headline.level)
        .min()
        .unwrap();
    let base_offset = doc.headlines[0].source.start;
    let delta = dest_level as isize - min_level as isize;
    let mut body = shift_headlines_in(
        &doc.source.value[base_offset..],
        &doc.headlines,
        base_offset,
        delta,
    )?;

    if let Some(pid) = inline_parent_id {
        let mut parsed = parse(&body);
        let top_indices: Vec<_> = parsed
            .headlines
            .iter()
            .filter(|headline| headline.parent.is_none())
            .map(|headline| headline_index(&parsed, headline))
            .collect();
        for idx in top_indices.into_iter().rev() {
            if parsed.headlines[idx].title.word().as_str() == "COMMENT" {
                return Err(EditError::Unsupported("COMMENT subtree"));
            }
            if let Some(next) = remove_matching_property(&parsed.headlines[idx], "EXP_PARENT", pid)?
            {
                body = next.apply(&body);
                parsed = parse(&body);
            }
        }
    } else {
        for headline in &doc.headlines {
            if headline.parent.is_none() && headline.title.word().as_str() == "COMMENT" {
                return Err(EditError::Unsupported("COMMENT subtree"));
            }
        }
    }
    Ok(body)
}

fn inline_container(
    doc: &Document<'_>,
    dest_level: usize,
    inline_parent_id: Option<&str>,
    eol: &str,
) -> Result<String, EditError> {
    let title = match doc.titles.as_slice() {
        [title] if !title.as_str().is_empty() => title.as_str(),
        [] => return Err(EditError::Invalid("container file requires #+TITLE")),
        _ => return Err(EditError::Ambiguous("multiple #+TITLE directives")),
    };
    if has_malformed_filetags(doc) {
        return Err(EditError::Unsupported("malformed #+FILETAGS directive"));
    }

    let mut out = format!("{} {title}", "*".repeat(dest_level));
    if !doc.file_tags.is_empty() {
        out.push_str(" :");
        for tag in &doc.file_tags {
            out.push_str(tag.as_str());
            out.push(':');
        }
    }
    out.push_str(eol);

    if let Some(drawer) = &doc.preamble.properties {
        let mut lines = drawer.source.lines();
        let (opening_full, opening) = lines.next().expect("drawer has opening line");
        let closing = lines.last().expect("drawer has closing line").0;
        let mut kept = Vec::new();
        let mut seen_parent = false;
        for entry in &drawer.entries {
            let name = entry.name.value;
            let base = name.trim_end_matches('+');
            if base.eq_ignore_ascii_case("EXP_SCHEMA") {
                continue;
            }
            if base.eq_ignore_ascii_case("EXP_PARENT") {
                if seen_parent || name.ends_with('+') {
                    return Err(EditError::Ambiguous("duplicate or additive property"));
                }
                seen_parent = true;
                if inline_parent_id == Some(entry.value.value) {
                    continue;
                }
            }
            let (full, line) = full_line(doc.source, entry.source);
            let line_eol = ending(full, line);
            if line_eol.is_empty() {
                kept.push(format!("{}{eol}", line.as_str()));
            } else {
                kept.push(full.as_str().to_owned());
            }
        }
        if !kept.is_empty() {
            out.push_str(opening_full.as_str());
            if ending(opening_full, opening).is_empty() {
                out.push_str(eol);
            }
            for line in kept {
                out.push_str(&line);
            }
            out.push_str(closing.as_str());
            if !out.ends_with('\n') {
                out.push_str(eol);
            }
        }
    }

    let body_start = doc
        .preamble
        .properties
        .as_ref()
        .map_or(0, |drawer| drawer.source.span().end);
    let preamble_rest = doc.source.slice(body_start..doc.preamble.source.span().end);
    let mut cursor = preamble_rest.start;
    for region in regions(preamble_rest) {
        if let Region::Line(line) = region
            && directive(line).is_some_and(|(key, _)| {
                ["TITLE", "TODO", "FILETAGS"]
                    .iter()
                    .any(|name| key.as_str().eq_ignore_ascii_case(name))
            })
        {
            let span = full_line(doc.source, line).0.span();
            out.push_str(&doc.source.value[cursor..span.start]);
            cursor = span.end;
        }
    }
    out.push_str(&doc.source.value[cursor..preamble_rest.span().end]);

    if let Some(first) = doc.headlines.first() {
        let min_level = doc
            .headlines
            .iter()
            .map(|headline| headline.level)
            .min()
            .unwrap();
        let delta = (dest_level as isize + 1) - min_level as isize;
        let raw_children = &doc.source.value[first.source.start..];
        out.push_str(&shift_headlines_in(
            raw_children,
            &doc.headlines,
            first.source.start,
            delta,
        )?);
    }
    Ok(out)
}

fn remove_matching_property(
    headline: &Headline<'_>,
    name: &str,
    expected_value: &str,
) -> Result<Option<super::Patch>, EditError> {
    let Some(drawer) = &headline.section.properties else {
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
    if field.value.value != expected_value {
        return Ok(None);
    }
    if drawer.entries.len() == 1 {
        return Ok(Some(super::Patch {
            span: drawer.source.span(),
            replacement: String::new(),
        }));
    }
    let (full, _) = full_line(drawer.source, field.source);
    Ok(Some(super::Patch {
        span: full.span(),
        replacement: String::new(),
    }))
}

fn collect_document_ids<'s>(doc: &Document<'s>) -> Result<HashSet<&'s str>, EditError> {
    let mut seen = HashSet::new();
    for node in nodes(doc) {
        if let Some(id) = single_id(node)?
            && !seen.insert(id)
        {
            return Err(EditError::Ambiguous("duplicate ID"));
        }
    }
    Ok(seen)
}

fn clean_title(headline: &Headline<'_>) -> String {
    let title = headline.title;
    let title_span = title.span();
    let mut out = String::with_capacity(title.value.len());
    let mut cursor = title_span.start;
    for cookie in &headline.section.progress {
        let span = cookie.source.span();
        if span.start >= title_span.start && span.end <= title_span.end {
            out.push_str(&title.value[cursor - title_span.start..span.start - title_span.start]);
            cursor = span.end;
        }
    }
    out.push_str(&title.value[cursor - title_span.start..]);
    let mut collapsed = String::with_capacity(out.len());
    for word in out.split([' ', '\t']).filter(|part| !part.is_empty()) {
        if !collapsed.is_empty() {
            collapsed.push(' ');
        }
        collapsed.push_str(word);
    }
    if collapsed.is_empty() {
        title.as_str().to_owned()
    } else {
        collapsed
    }
}

fn todo_line<'a>(doc: &Document<'a>) -> Option<&'a str> {
    if !matches!(doc.workflow, Workflow::Declared(_)) {
        return None;
    }
    regions(doc.source).find_map(|region| match region {
        Region::Line(line)
            if directive(line)
                .is_some_and(|(key, _)| key.as_str().eq_ignore_ascii_case("TODO")) =>
        {
            Some(line.as_str())
        }
        _ => None,
    })
}

fn has_malformed_filetags(doc: &Document<'_>) -> bool {
    let mut has_directive = false;
    for region in regions(doc.source) {
        if let Region::Line(line) = region
            && let Some((key, value)) = directive(line)
            && key.as_str().eq_ignore_ascii_case("FILETAGS")
        {
            has_directive = true;
            if crate::outline::tag_group(value).is_empty() {
                return true;
            }
        }
    }
    has_directive && doc.file_tags.is_empty()
}

fn full_line<'a>(source: Text<'a>, target: Text<'_>) -> (Text<'a>, Text<'a>) {
    source
        .lines()
        .find(|(_, line)| line.start == target.start)
        .expect("line belongs to source")
}
