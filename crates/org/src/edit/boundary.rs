use std::collections::HashSet;

use crate::links::attachment_links;
use crate::outline::{directive, heading_fields};
use crate::regions::{Region, regions};
use crate::{Document, Headline, Text, Workflow, parse};

use super::metadata::{insert_into_drawer, property_patch};
use super::preserve::{
    apply_properties_at, attachment_dir_to_preserve, check_filetags, check_note_workflow,
    check_workflow_compatible, dedupe_tags, effective_attach_dir, effective_property,
    effective_tags, format_tag_group, inherited_tags, local_attach_dir, local_property,
    missing_inherited_tags, move_properties, subtree_needs_attach_dir, tag_patch_for_inline,
    tag_patch_for_move, unshadowed_attach_prop,
};
use super::structure::{insert_snippet, level_patches, shift_headlines_in, subtree_end};
use super::{
    EditError, EditTarget, Node, apply_patches, check_no_id_overlap, check_structure,
    check_subtree_ids, ending, headline_index, line_ending_at, nearest_id, nodes, resolve,
    resolve_headline, single_id,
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
    check_filetags(&doc)?;

    let idx = resolve_headline(&doc, target)?;
    let end = subtree_end(&doc, idx);
    let _ = check_subtree_ids(&doc, idx..end)?;

    let headline = &doc.headlines[idx];
    let parent_id = headline.parent.map_or(Node::File(&doc.preamble), |parent| {
        Node::Heading(&doc.headlines[parent])
    });
    let parent_id = nearest_id(&doc, parent_id)?;
    let props = move_properties(&doc, idx..end, None, None)?;
    let eol = line_ending_at(current, headline.source.start, "\n");
    let todo = todo_line(&doc);

    let extracted = match kind {
        ExtractKind::Headline => extract_headline(&doc, idx..end, parent_id, &props, todo, eol)?,
        ExtractKind::ContainerFile => {
            extract_container(&doc, idx..end, parent_id, &props, todo, eol)?
        }
    };

    let mut source = current.to_owned();
    source.replace_range(headline.subtree.span(), "");
    Ok(ExtractResult { source, extracted })
}

struct InlineContext<'a> {
    parent_id: Option<&'a str>,
    tags: &'a [&'a str],
    energy: Option<&'a str>,
    attach_dir: Option<&'a str>,
    eol: &'a str,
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
    check_filetags(&target_doc)?;
    check_filetags(&extracted_doc)?;
    check_workflow_compatible(
        &extracted_doc.workflow,
        &target_doc.workflow,
        &extracted_doc.headlines,
    )?;

    let parent_node = resolve(&target_doc, parent)?;
    let inline_parent_id = nearest_id(&target_doc, parent_node)?;
    let (dest_level, dest_end) = match parent_node {
        Node::File(_) => (1, target_doc.source.value.len()),
        Node::Heading(heading) => (heading.level + 1, heading.subtree.span().end),
    };

    let extracted_ids = collect_document_ids(&extracted_doc)?;
    check_no_id_overlap(&target_doc, &extracted_ids)?;

    let target_tags = effective_tags(&target_doc, parent_node);
    let target_energy = effective_property(&target_doc, parent_node, "EXP_ENERGY")?;
    let target_attach_dir = effective_attach_dir(&target_doc, parent_node)?;
    let eol = line_ending_at(
        target_current,
        dest_end,
        line_ending_at(extracted_current, 0, "\n"),
    );
    let ctx = InlineContext {
        parent_id: inline_parent_id,
        tags: &target_tags,
        energy: target_energy,
        attach_dir: target_attach_dir,
        eol,
    };
    let snippet = if is_container_file(&extracted_doc)? {
        inline_container(&extracted_doc, dest_level, &ctx, &target_doc.workflow)?
    } else {
        inline_headlines(&extracted_doc, dest_level, &ctx, &target_doc.workflow)?
    };

    let mut out = target_current.to_owned();
    insert_snippet(&mut out, dest_end, &snippet, eol);
    Ok(out)
}

fn extract_headline(
    doc: &Document<'_>,
    range: std::ops::Range<usize>,
    parent_id: Option<&str>,
    props: &[(&str, &str)],
    todo: Option<&str>,
    eol: &str,
) -> Result<String, EditError> {
    let headline = &doc.headlines[range.start];
    let raw = &doc.source.value[headline.subtree.span()];
    let delta = 1 - headline.level as isize;
    let src_tags = inherited_tags(doc, headline);
    let mut patches = level_patches(&doc.headlines[range], headline.source.start, delta)?;
    if let Some(patch) = tag_patch_for_move(headline, headline.source.start, &src_tags, &[]) {
        patches.push(patch);
    }
    let body = apply_patches(raw, patches);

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

    let mut all_props = Vec::with_capacity(props.len() + usize::from(parent_id.is_some()));
    if let Some(pid) = parent_id {
        all_props.push(("EXP_PARENT", pid));
    }
    all_props.extend_from_slice(props);
    apply_properties_at(&out, 0, eol, &all_props)
}

fn extract_container(
    doc: &Document<'_>,
    range: std::ops::Range<usize>,
    parent_id: Option<&str>,
    props: &[(&str, &str)],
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

    let mut out = build_container_drawer(headline, parent_id, props, eol)?;
    out.push_str("#+TITLE: ");
    out.push_str(&clean_title(headline));
    out.push_str(eol);
    if let Some(line) = todo {
        out.push_str(line);
        out.push_str(eol);
    }
    let src_tags = inherited_tags(doc, headline);
    let local_tags: Vec<_> = headline.tags.iter().map(|tag| tag.as_str()).collect();
    let missing_tags = missing_inherited_tags(&src_tags, &[], &local_tags);
    if !missing_tags.is_empty() {
        let merged = dedupe_tags(missing_tags.into_iter().chain(local_tags));
        out.push_str("#+FILETAGS: ");
        out.push_str(&format_tag_group(&merged));
        out.push_str(eol);
    } else if let (Some(first), Some(last)) = (headline.tags.first(), headline.tags.last()) {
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
    props: &[(&str, &str)],
    eol: &str,
) -> Result<String, EditError> {
    let mut shifted = match &headline.section.properties {
        Some(drawer) => {
            let local_drawer = Text {
                start: 0,
                value: drawer.source.as_str(),
            };
            insert_into_drawer(local_drawer, ":EXP_SCHEMA: 1", true).apply(local_drawer.value)
        }
        None => format!(":PROPERTIES:{eol}:EXP_SCHEMA: 1{eol}:END:{eol}"),
    };
    if !shifted.ends_with('\n') {
        shifted.push_str(eol);
    }
    let mut all_props = Vec::with_capacity(props.len() + usize::from(parent_id.is_some()));
    if let Some(pid) = parent_id {
        all_props.push(("EXP_PARENT", pid));
    }
    all_props.extend_from_slice(props);
    for (name, value) in all_props {
        let parsed = parse(&shifted);
        let patch = property_patch(&parsed, Node::File(&parsed.preamble), name, value)?;
        shifted = patch.apply(&shifted);
    }
    Ok(shifted)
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
    ctx: &InlineContext<'_>,
    destination_workflow: &Workflow<'_>,
) -> Result<String, EditError> {
    if doc.headlines.is_empty() {
        return Err(EditError::Invalid("extracted file has no node to inline"));
    }
    for headline in &doc.headlines {
        if headline.parent.is_none() && headline.title.word().as_str() == "COMMENT" {
            return Err(EditError::Unsupported("COMMENT subtree"));
        }
    }
    let file_tags = dedupe_tags(doc.file_tags.iter().map(|tag| tag.as_str()));
    let file_energy = local_property(&doc.preamble, "EXP_ENERGY")?;
    let file_attach_dir = local_attach_dir(&doc.preamble)?;
    let min_level = doc
        .headlines
        .iter()
        .map(|headline| headline.level)
        .min()
        .unwrap();
    let base_offset = doc.headlines[0].source.start;
    let delta = dest_level as isize - min_level as isize;
    let mut patches = level_patches(&doc.headlines, base_offset, delta)?;
    for headline in &doc.headlines {
        if headline.parent.is_none()
            && let Some(patch) = tag_patch_for_inline(headline, base_offset, &file_tags, ctx.tags)
        {
            patches.push(patch);
        }
    }
    let mut body = apply_patches(&doc.source.value[base_offset..], patches);

    let top_indices: Vec<_> = {
        let parsed = parse(&body);
        if parsed.headlines.len() != doc.headlines.len() {
            return Err(EditError::Invalid(
                "inlined headline layout changed unexpectedly",
            ));
        }
        for (original, formatted) in doc.headlines.iter().zip(&parsed.headlines) {
            let fields = heading_fields(formatted.source, formatted.level, destination_workflow);
            if fields.keyword.map(Text::as_str) != original.keyword.map(Text::as_str)
                || fields.priority.map(|(priority, _)| priority)
                    != original.priority.map(|(priority, _)| priority)
                || fields.title.as_str() != original.title.as_str()
                || (original.parent.is_none() && fields.title.word().as_str() == "COMMENT")
            {
                return Err(EditError::Invalid(
                    "inlined headline would be interpreted as another Org headline field",
                ));
            }
        }
        parsed
            .headlines
            .iter()
            .filter(|headline| headline.parent.is_none())
            .map(|headline| headline_index(&parsed, headline))
            .collect()
    };
    for idx in top_indices.into_iter().rev() {
        body = reconcile_inlined_headline(body, idx, file_energy, file_attach_dir, ctx)?;
    }
    Ok(body)
}

fn reconcile_inlined_headline(
    mut body: String,
    idx: usize,
    file_energy: Option<&str>,
    file_attach_dir: Option<&str>,
    ctx: &InlineContext<'_>,
) -> Result<String, EditError> {
    let mut parsed = parse(&body);
    if let Some(pid) = ctx.parent_id
        && let Some(patch) = remove_matching_property(&parsed.headlines[idx], "EXP_PARENT", pid)?
    {
        body = patch.apply(&body);
        parsed = parse(&body);
    }

    let mut to_add = Vec::new();
    let energy_remove = match local_property(&parsed.headlines[idx].section, "EXP_ENERGY")? {
        Some(local_energy) => (ctx.energy == Some(local_energy)).then_some(local_energy),
        None => {
            if let Some(val) = file_energy
                && ctx.energy != Some(val)
            {
                to_add.push(("EXP_ENERGY", val));
            }
            None
        }
    };
    if let Some(val) = energy_remove
        && let Some(patch) = remove_matching_property(&parsed.headlines[idx], "EXP_ENERGY", val)?
    {
        body = patch.apply(&body);
        parsed = parse(&body);
    }

    let top_end = subtree_end(&parsed, idx);
    let attach_remove = match local_attach_dir(&parsed.headlines[idx].section)? {
        Some(local_dir) => (ctx.attach_dir == Some(local_dir))
            .then(|| unshadowed_attach_prop(&parsed.headlines[idx].section, local_dir))
            .flatten()
            .map(|prop| (prop, local_dir)),
        None => {
            if subtree_needs_attach_dir(&parsed, idx..top_end)?
                && let Some(dir) = attachment_dir_to_preserve(file_attach_dir, ctx.attach_dir)?
            {
                to_add.push(("DIR", dir));
            }
            None
        }
    };
    if let Some((prop, val)) = attach_remove
        && let Some(patch) = remove_matching_property(&parsed.headlines[idx], prop, val)?
    {
        body = patch.apply(&body);
    }

    apply_properties_at(&body, idx, ctx.eol, &to_add)
}

fn inline_container(
    doc: &Document<'_>,
    dest_level: usize,
    ctx: &InlineContext<'_>,
    destination_workflow: &Workflow<'_>,
) -> Result<String, EditError> {
    let title = match doc.titles.as_slice() {
        [title] if !title.as_str().is_empty() => *title,
        [] => return Err(EditError::Invalid("container file requires #+TITLE")),
        _ => return Err(EditError::Ambiguous("multiple #+TITLE directives")),
    };
    let container_energy = local_property(&doc.preamble, "EXP_ENERGY")?;
    let drop_energy = container_energy.is_some() && container_energy == ctx.energy;
    let container_dir = local_attach_dir(&doc.preamble)?;
    let drop_attach_prop = container_dir
        .filter(|dir| ctx.attach_dir == Some(*dir))
        .and_then(|dir| unshadowed_attach_prop(&doc.preamble, dir));

    if container_dir.is_none()
        && ctx.attach_dir.is_some()
        && (attachment_links(title).next().is_some()
            || !doc.preamble.attachments.is_empty()
            || subtree_needs_attach_dir(doc, 0..doc.headlines.len())?)
    {
        attachment_dir_to_preserve(container_dir, ctx.attach_dir)?;
    }

    let mut out = format!("{} {}", "*".repeat(dest_level), title.as_str());
    check_note_workflow(
        Text {
            value: &out,
            start: 0,
        },
        dest_level,
        destination_workflow,
    )?;
    let base_fields = heading_fields(
        Text {
            value: &out,
            start: 0,
        },
        dest_level,
        destination_workflow,
    );
    if base_fields.title.word().as_str() == "COMMENT" {
        return Err(EditError::Unsupported("COMMENT subtree"));
    }
    if base_fields.priority.is_some()
        || base_fields.title.as_str().starts_with("[#")
        || !base_fields.tags.is_empty()
        || base_fields.title.as_str() != title.as_str()
    {
        return Err(EditError::Invalid(
            "container title would be interpreted as Org headline metadata",
        ));
    }
    let kept_tags = dedupe_tags(
        doc.file_tags
            .iter()
            .map(|tag| tag.as_str())
            .filter(|tag| !ctx.tags.contains(tag)),
    );
    if !kept_tags.is_empty() {
        out.push(' ');
        out.push_str(&format_tag_group(&kept_tags));
    }
    let final_fields = heading_fields(
        Text {
            value: &out,
            start: 0,
        },
        dest_level,
        destination_workflow,
    );
    if final_fields.keyword.is_some()
        || final_fields.priority.is_some()
        || final_fields.title.as_str() != title.as_str()
        || !final_fields
            .tags
            .iter()
            .map(|tag| tag.as_str())
            .eq(kept_tags.iter().copied())
    {
        return Err(EditError::Invalid(
            "container title would be interpreted as Org headline metadata",
        ));
    }
    out.push_str(ctx.eol);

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
                if ctx.parent_id == Some(entry.value.value) {
                    continue;
                }
            }
            if drop_energy && base.eq_ignore_ascii_case("EXP_ENERGY") {
                continue;
            }
            if drop_attach_prop.is_some_and(|prop| base.eq_ignore_ascii_case(prop)) {
                continue;
            }
            let (full, line) = full_line(doc.source, entry.source);
            let line_eol = ending(full, line);
            if line_eol.is_empty() {
                kept.push(format!("{}{}", line.as_str(), ctx.eol));
            } else {
                kept.push(full.as_str().to_owned());
            }
        }
        if !kept.is_empty() {
            out.push_str(opening_full.as_str());
            if ending(opening_full, opening).is_empty() {
                out.push_str(ctx.eol);
            }
            for line in kept {
                out.push_str(&line);
            }
            out.push_str(closing.as_str());
            if !out.ends_with('\n') {
                out.push_str(ctx.eol);
            }
        }
    }

    if let Some(drawer) = &doc.preamble.properties {
        out.push_str(&doc.source.value[doc.preamble.source.start..drawer.source.span().start]);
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

fn full_line<'a>(source: Text<'a>, target: Text<'_>) -> (Text<'a>, Text<'a>) {
    source
        .lines()
        .find(|(_, line)| line.start == target.start)
        .expect("line belongs to source")
}
