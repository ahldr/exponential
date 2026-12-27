use std::collections::{HashMap, HashSet};
use std::ops::Range;

use crate::links::id_links;
use crate::regions::{Region, local_variables, non_literal_lines, regions};
use crate::{Document, Headline, Section, Text, parse};

use super::preserve::{
    check_filetags, effective_attach_dir, effective_property, effective_tags, inherited_attach_dir,
    inherited_property, inherited_tags,
};
use super::structure::{level_patches, subtree_end};
use super::{
    EditError, EditTarget, Node, Patch, apply_patches, check_structure, line_ending_at,
    resolve_headline,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DuplicateNode {
    pub old_id: Option<String>,
    pub new_id: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct DuplicateResult {
    pub source: String,
    pub nodes: Vec<DuplicateNode>,
    pub root_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DuplicatePlacement {
    After,
    Before,
    LastChild,
}

pub fn delete_subtree(
    current: &str,
    expected: &str,
    target: EditTarget<'_>,
) -> Result<String, EditError> {
    if current != expected {
        return Err(EditError::StaleRevision);
    }
    let doc = parse(current);
    check_structure(&doc)?;
    reject_local_variables(current)?;
    let idx = resolve_headline(&doc, target)?;
    let end = subtree_end(&doc, idx);
    validate_subtree_ids(&doc, idx..end)?;
    let span = doc.headlines[idx].subtree.span();
    let mut output = current.to_owned();
    output.replace_range(span, "");
    Ok(output)
}

pub fn duplicate_subtree(
    current: &str,
    expected: &str,
    source: EditTarget<'_>,
    anchor: EditTarget<'_>,
    placement: DuplicatePlacement,
    allocate_id: &mut dyn FnMut() -> String,
) -> Result<DuplicateResult, EditError> {
    if current != expected {
        return Err(EditError::StaleRevision);
    }
    let doc = parse(current);
    check_structure(&doc)?;
    reject_local_variables(current)?;
    let source_idx = resolve_headline(&doc, source)?;
    let source_end = subtree_end(&doc, source_idx);
    let old_ids = validate_subtree_ids(&doc, source_idx..source_end)?;
    let anchor_idx = resolve_headline(&doc, anchor)?;
    if anchor_idx != source_idx && (source_idx..source_end).contains(&anchor_idx) {
        return Err(EditError::Invalid(
            "duplicate anchor cannot be inside the copied subtree",
        ));
    }
    let anchor_headline = &doc.headlines[anchor_idx];
    let destination = match placement {
        DuplicatePlacement::LastChild => Node::Heading(anchor_headline),
        DuplicatePlacement::After | DuplicatePlacement::Before => match anchor_headline.parent {
            Some(parent) => Node::Heading(&doc.headlines[parent]),
            None => Node::File(&doc.preamble),
        },
    };
    check_filetags(&doc)?;
    let source_root = &doc.headlines[source_idx];
    if inherited_tags(&doc, source_root) != effective_tags(&doc, destination)
        || inherited_property(&doc, source_root, "EXP_ENERGY")?
            != effective_property(&doc, destination, "EXP_ENERGY")?
        || inherited_attach_dir(&doc, source_root)? != effective_attach_dir(&doc, destination)?
    {
        return Err(EditError::Unsupported(
            "duplicate placement would change inherited metadata",
        ));
    }
    let dest_level = match placement {
        DuplicatePlacement::After | DuplicatePlacement::Before => anchor_headline.level,
        DuplicatePlacement::LastChild => anchor_headline.level + 1,
    };
    let source_span = source_root.subtree.span();
    let snippet_source = &current[source_span.clone()];

    let existing_ids = all_ids(&doc);
    let mut nodes = Vec::with_capacity(old_ids.len());
    let mut old_to_new = HashMap::new();
    let mut new_ids = HashSet::new();
    for old_id in old_ids {
        let new_id = allocate_id();
        if new_id.is_empty() || new_id.trim() != new_id || new_id.contains(['\r', '\n', '\0']) {
            return Err(EditError::Invalid("invalid allocated node ID"));
        }
        if existing_ids.contains(&new_id) || !new_ids.insert(new_id.clone()) {
            return Err(EditError::Invalid("allocated duplicate node ID"));
        }
        if let Some(old) = &old_id {
            old_to_new.insert(old.clone(), new_id.clone());
        }
        nodes.push(DuplicateNode { old_id, new_id });
    }

    let mut patches: Vec<Patch> = Vec::new();
    let delta = dest_level as isize - source_root.level as isize;
    patches.extend(level_patches(
        &doc.headlines[source_idx..source_end],
        source_span.start,
        delta,
    )?);
    for (offset, headline) in doc.headlines[source_idx..source_end].iter().enumerate() {
        let new_id = &nodes[offset].new_id;
        match local_id_entry(&headline.section)? {
            Some(entry) => patches.push(Patch {
                span: relative(entry.value.span(), source_span.start),
                replacement: new_id.clone(),
            }),
            None => patches.push(insert_id_patch(
                current,
                headline,
                new_id,
                source_span.start,
            )),
        }
    }
    for (target, span) in collect_id_links(snippet_source) {
        let mapped = old_to_new.get(&target).ok_or(EditError::Invalid(
            "copied subtree contains an external or unresolved id link",
        ))?;
        patches.push(Patch {
            span,
            replacement: mapped.clone(),
        });
    }
    let snippet = apply_patches_checked(snippet_source, patches)?;
    let insertion_at = match placement {
        DuplicatePlacement::Before => anchor_headline.subtree.span().start,
        DuplicatePlacement::After | DuplicatePlacement::LastChild => {
            anchor_headline.subtree.span().end
        }
    };
    let eol = line_ending_at(current, insertion_at, line_ending_at(&snippet, 0, "\n"));
    let mut output = current.to_owned();
    super::structure::insert_snippet(&mut output, insertion_at, &snippet, eol);
    let result = parse(&output);
    if result.headlines.len() != doc.headlines.len() + nodes.len() {
        return Err(EditError::Invalid(
            "duplicated subtree layout changed unexpectedly",
        ));
    }
    let output_ids = all_ids(&result);
    for node in &nodes {
        if output_ids.iter().filter(|id| *id == &node.new_id).count() != 1 {
            return Err(EditError::Invalid(
                "duplicated subtree IDs do not match allocation",
            ));
        }
    }
    Ok(DuplicateResult {
        source: output,
        root_id: nodes
            .first()
            .map(|node| node.new_id.clone())
            .ok_or(EditError::Invalid("copied subtree contains no headline"))?,
        nodes,
    })
}

fn reject_local_variables(source: &str) -> Result<(), EditError> {
    if source
        .lines()
        .any(|line| local_variables(line.trim_end_matches(['\r'])))
    {
        return Err(EditError::Invalid(
            "subtree edits do not support a Local Variables footer",
        ));
    }
    Ok(())
}

fn validate_subtree_ids(
    doc: &Document<'_>,
    range: Range<usize>,
) -> Result<Vec<Option<String>>, EditError> {
    let mut ids = Vec::with_capacity(range.len());
    let mut seen = HashSet::new();
    for headline in &doc.headlines[range.clone()] {
        let id = local_id_entry(&headline.section)?.map(|entry| entry.value.as_str().to_owned());
        if let Some(id) = &id
            && !seen.insert(id.clone())
        {
            return Err(EditError::Ambiguous("duplicate ID"));
        }
        ids.push(id);
    }
    if !seen.is_empty() {
        for (index, section) in std::iter::once(&doc.preamble)
            .chain(doc.headlines.iter().map(|headline| &headline.section))
            .enumerate()
        {
            let node_index = index.checked_sub(1);
            if node_index.is_some_and(|node| range.contains(&node)) {
                continue;
            }
            for id in section_ids(section) {
                if seen.contains(id) {
                    return Err(EditError::Ambiguous("duplicate ID"));
                }
            }
        }
    }
    Ok(ids)
}

fn local_id_entry<'a>(
    section: &'a Section<'a>,
) -> Result<Option<&'a crate::Property<'a>>, EditError> {
    let Some(drawer) = section.properties.as_ref() else {
        return Ok(None);
    };
    if drawer
        .entries
        .iter()
        .any(|entry| entry.name.as_str().eq_ignore_ascii_case("ID+"))
    {
        return Err(EditError::Invalid(
            "additive ID property is unsupported for subtree edits",
        ));
    }
    let mut matching = drawer
        .entries
        .iter()
        .filter(|entry| entry.name.as_str().eq_ignore_ascii_case("ID"));
    let entry = matching.next();
    if matching.next().is_some() {
        return Err(EditError::Ambiguous("duplicate ID"));
    }
    if let Some(entry) = entry {
        if entry.value.as_str().is_empty() {
            return Err(EditError::Invalid("empty ID property"));
        }
        return Ok(Some(entry));
    }
    Ok(None)
}

fn section_ids<'a>(section: &'a Section<'a>) -> Vec<&'a str> {
    let Some(drawer) = section.properties.as_ref() else {
        return Vec::new();
    };
    drawer
        .entries
        .iter()
        .filter(|entry| {
            entry.name.as_str().eq_ignore_ascii_case("ID")
                || entry.name.as_str().eq_ignore_ascii_case("ID+")
        })
        .filter_map(|entry| {
            let value = entry.value.as_str();
            (!value.is_empty()).then_some(value)
        })
        .collect()
}

fn all_ids(doc: &Document<'_>) -> HashSet<String> {
    std::iter::once(section_ids(&doc.preamble))
        .chain(
            doc.headlines
                .iter()
                .map(|headline| section_ids(&headline.section)),
        )
        .flatten()
        .map(str::to_owned)
        .collect()
}

fn relative(span: Range<usize>, base: usize) -> Range<usize> {
    span.start - base..span.end - base
}

fn insert_id_patch(current: &str, headline: &Headline<'_>, new_id: &str, base: usize) -> Patch {
    if let Some(drawer) = headline.section.properties.as_ref() {
        let opening = drawer
            .source
            .lines()
            .next()
            .expect("property drawer has opening line");
        let indent_len = opening.1.value.len() - opening.1.value.trim_start().len();
        let indent = &opening.1.value[..indent_len];
        let closing = drawer
            .source
            .lines()
            .last()
            .expect("property drawer has closing line");
        let eol = line_ending_after(current, opening.0.span().start);
        let mut text = String::new();
        text.push_str(indent);
        text.push_str(":ID: ");
        text.push_str(new_id);
        text.push_str(eol);
        return Patch {
            span: relative(closing.0.span().start..closing.0.span().start, base),
            replacement: text,
        };
    }
    let (insert_at, line_start) = if !headline.section.planning.is_empty() {
        let planning = headline
            .section
            .source
            .lines()
            .next()
            .expect("planning line");
        (planning.0.span().end, planning.0.span().start)
    } else {
        let end = headline.source.span().end;
        let after = if current[end..].starts_with("\r\n") {
            end + 2
        } else if current[end..].starts_with('\n') {
            end + 1
        } else {
            end
        };
        (after, headline.source.span().start)
    };
    let eol = line_ending_after(current, line_start);
    let mut text = String::new();
    if insert_at > 0 && !current[..insert_at].ends_with('\n') {
        text.push_str(eol);
    }
    text.push_str(":PROPERTIES:");
    text.push_str(eol);
    text.push_str(":ID: ");
    text.push_str(new_id);
    text.push_str(eol);
    text.push_str(":END:");
    text.push_str(eol);
    Patch {
        span: relative(insert_at..insert_at, base),
        replacement: text,
    }
}

fn line_ending_after(source: &str, offset: usize) -> &str {
    if let Some(newline) = source[offset.min(source.len())..].find('\n') {
        let index = offset.min(source.len()) + newline;
        if index > 0 && source.as_bytes()[index - 1] == b'\r' {
            return "\r\n";
        }
        return "\n";
    }
    if source.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    }
}

fn collect_id_links(source: &str) -> Vec<(String, Range<usize>)> {
    let mut links = Vec::new();
    let text = Text {
        start: 0,
        value: source,
    };
    for content in non_literal_lines(text) {
        let trimmed = content.value.trim_start();
        if trimmed == "#"
            || trimmed.starts_with("# ")
            || trimmed.starts_with("#\t")
            || trimmed.starts_with("#+")
        {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix(':')
            && (rest.is_empty() || rest.starts_with([' ', '\t']))
        {
            continue;
        }
        collect_line_links(content, false, &mut links);
    }
    for region in regions(text) {
        if let Region::Drawer { body, .. } = region {
            for content in non_literal_lines(body) {
                let trimmed = content.value.trim_start();
                if trimmed == "#"
                    || trimmed.starts_with("# ")
                    || trimmed.starts_with("#\t")
                    || trimmed.starts_with("#+")
                {
                    continue;
                }
                collect_line_links(content, true, &mut links);
            }
        }
    }
    links
}

fn collect_line_links(
    content: Text<'_>,
    allow_property_prefix: bool,
    links: &mut Vec<(String, Range<usize>)>,
) {
    let trimmed = content.value.trim_start();
    if !allow_property_prefix
        && let Some(rest) = trimmed.strip_prefix(':')
        && (rest.is_empty() || rest.starts_with([' ', '\t']))
    {
        return;
    }
    for link in id_links(content) {
        links.push((link.target.as_str().to_owned(), link.target.span()));
    }
}

fn apply_patches_checked(source: &str, patches: Vec<Patch>) -> Result<String, EditError> {
    let mut patches = patches;
    patches.sort_by_key(|patch| {
        (
            std::cmp::Reverse(patch.span.start),
            std::cmp::Reverse(patch.span.end),
        )
    });
    let mut previous_start = source.len();
    for patch in &patches {
        if patch.span.end > previous_start || patch.span.start > patch.span.end {
            return Err(EditError::Ambiguous("overlapping subtree patches"));
        }
        previous_start = patch.span.start;
    }
    Ok(apply_patches(source, patches))
}
