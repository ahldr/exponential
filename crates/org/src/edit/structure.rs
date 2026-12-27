use crate::{Document, Headline, parse};

use super::preserve::{
    apply_properties_at, check_filetags, check_workflow_compatible, effective_attach_dir,
    effective_property, effective_tags, inherited_tags, move_properties, tag_patch_for_move,
};
use super::refile_context::{check_cross_file_refile_context, check_refile_context};
use super::{
    EditError, EditTarget, Node, Patch, apply_patches, check_no_id_overlap, check_structure,
    check_subtree_ids, headline_index, line_ending_at, resolve, resolve_headline,
};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RefileResult {
    pub source: String,
    pub destination: String,
}

pub fn promote_subtree(
    current: &str,
    expected: &str,
    target: EditTarget<'_>,
) -> Result<String, EditError> {
    shift_subtree(current, expected, target, -1)
}

pub fn demote_subtree(
    current: &str,
    expected: &str,
    target: EditTarget<'_>,
) -> Result<String, EditError> {
    shift_subtree(current, expected, target, 1)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ReorderPlacement {
    Before,
    After,
}

pub fn reorder_subtree(
    current: &str,
    expected: &str,
    target: EditTarget<'_>,
    anchor: EditTarget<'_>,
    placement: ReorderPlacement,
) -> Result<String, EditError> {
    if current != expected {
        return Err(EditError::StaleRevision);
    }
    let doc = parse(current);
    check_structure(&doc)?;
    let target_idx = resolve_headline(&doc, target)?;
    let anchor_idx = resolve_headline(&doc, anchor)?;
    if target_idx == anchor_idx {
        return Err(EditError::Invalid(
            "cannot reorder a headline relative to itself",
        ));
    }
    let target_end = subtree_end(&doc, target_idx);
    if (target_idx..target_end).contains(&anchor_idx) {
        return Err(EditError::Invalid(
            "cannot reorder a headline relative to its own subtree",
        ));
    }
    let target_headline = &doc.headlines[target_idx];
    let anchor_headline = &doc.headlines[anchor_idx];
    if target_headline.parent != anchor_headline.parent {
        return Err(EditError::Invalid(
            "reorder target and anchor must be siblings",
        ));
    }
    let target_span = target_headline.subtree.span();
    let anchor_span = anchor_headline.subtree.span();
    if match placement {
        ReorderPlacement::Before => anchor_span.start == target_span.end,
        ReorderPlacement::After => anchor_span.end == target_span.start,
    } {
        return Ok(current.to_owned());
    }
    let snippet = &current[target_span.clone()];
    let mut out = current.to_owned();
    out.replace_range(target_span.clone(), "");
    let absolute = match placement {
        ReorderPlacement::Before => anchor_span.start,
        ReorderPlacement::After => anchor_span.end,
    };
    let insert_at = if absolute > target_span.start {
        absolute - (target_span.end - target_span.start)
    } else {
        absolute
    };
    let eol = line_ending_at(&out, insert_at, line_ending_at(snippet, 0, "\n"));
    insert_snippet(&mut out, insert_at, snippet, eol);
    Ok(out)
}

pub fn refile_subtree(
    current: &str,
    expected: &str,
    source: EditTarget<'_>,
    destination: EditTarget<'_>,
) -> Result<String, EditError> {
    if current != expected {
        return Err(EditError::StaleRevision);
    }
    let doc = parse(current);
    check_structure(&doc)?;
    let src_idx = resolve_headline(&doc, source)?;
    let src_end = subtree_end(&doc, src_idx);
    let _ = check_subtree_ids(&doc, src_idx..src_end)?;

    let dest_node = resolve(&doc, destination)?;
    let (dest_level, dest_end) = match dest_node {
        Node::File(_) => (1, doc.source.value.len()),
        Node::Heading(dest) => {
            let dest_idx = headline_index(&doc, dest);
            if (src_idx..src_end).contains(&dest_idx) {
                return Err(EditError::Invalid(
                    "cannot refile subtree into itself or a descendant",
                ));
            }
            (dest.level + 1, dest.subtree.span().end)
        }
    };

    check_refile_context(&doc, src_idx..src_end, dest_node)?;
    let src_span = doc.headlines[src_idx].subtree.span();
    let delta = dest_level as isize - doc.headlines[src_idx].level as isize;
    if src_span.end == dest_end && delta == 0 {
        return Ok(current.to_owned());
    }
    let snippet = shift_headlines_in(
        &current[src_span.clone()],
        &doc.headlines[src_idx..src_end],
        src_span.start,
        delta,
    )?;
    let eol = line_ending_at(current, dest_end, line_ending_at(&snippet, 0, "\n"));

    let mut out = current.to_owned();
    out.replace_range(src_span.clone(), "");
    let insert_at = if dest_end > src_span.start {
        dest_end - (src_span.end - src_span.start)
    } else {
        dest_end
    };
    insert_snippet(&mut out, insert_at, &snippet, eol);
    Ok(out)
}

pub fn refile_subtree_to(
    source_current: &str,
    source_expected: &str,
    source: EditTarget<'_>,
    dest_current: &str,
    dest_expected: &str,
    destination: EditTarget<'_>,
) -> Result<RefileResult, EditError> {
    if source_current != source_expected || dest_current != dest_expected {
        return Err(EditError::StaleRevision);
    }
    refile_between_documents(source_current, source, dest_current, destination, None)
}

pub(crate) fn refile_subtree_to_with_context_guard(
    source_current: &str,
    source: EditTarget<'_>,
    dest_current: &str,
    destination: EditTarget<'_>,
    same_directory: bool,
) -> Result<RefileResult, EditError> {
    refile_between_documents(
        source_current,
        source,
        dest_current,
        destination,
        Some(same_directory),
    )
}

fn refile_between_documents(
    source_current: &str,
    source: EditTarget<'_>,
    dest_current: &str,
    destination: EditTarget<'_>,
    same_directory: Option<bool>,
) -> Result<RefileResult, EditError> {
    let src_doc = parse(source_current);
    let dest_doc = parse(dest_current);
    check_structure(&src_doc)?;
    check_structure(&dest_doc)?;
    check_filetags(&src_doc)?;
    check_filetags(&dest_doc)?;

    let src_idx = resolve_headline(&src_doc, source)?;
    let src_end = subtree_end(&src_doc, src_idx);
    let moving_ids = check_subtree_ids(&src_doc, src_idx..src_end)?;
    check_no_id_overlap(&dest_doc, &moving_ids)?;
    check_workflow_compatible(
        &src_doc.workflow,
        &dest_doc.workflow,
        &src_doc.headlines[src_idx..src_end],
    )?;

    if let Some(same_directory) = same_directory {
        check_cross_file_refile_context(&src_doc, src_idx..src_end, &dest_doc, same_directory)?;
    }
    let dest_node = resolve(&dest_doc, destination)?;
    let (dest_level, dest_end) = match dest_node {
        Node::File(_) => (1, dest_doc.source.value.len()),
        Node::Heading(dest) => (dest.level + 1, dest.subtree.span().end),
    };

    let src_root = &src_doc.headlines[src_idx];
    let src_tags = inherited_tags(&src_doc, src_root);
    let dest_tags = effective_tags(&dest_doc, dest_node);
    let dest_energy = effective_property(&dest_doc, dest_node, "EXP_ENERGY")?;
    let dest_attach_dir = effective_attach_dir(&dest_doc, dest_node)?;
    let props = move_properties(&src_doc, src_idx..src_end, dest_energy, dest_attach_dir)?;

    let src_span = src_root.subtree.span();
    let delta = dest_level as isize - src_root.level as isize;
    let mut patches = level_patches(&src_doc.headlines[src_idx..src_end], src_span.start, delta)?;
    if let Some(patch) = tag_patch_for_move(src_root, src_span.start, &src_tags, &dest_tags) {
        patches.push(patch);
    }
    let snippet = apply_patches(&source_current[src_span.clone()], patches);
    let eol = line_ending_at(dest_current, dest_end, line_ending_at(&snippet, 0, "\n"));
    let snippet = apply_properties_at(&snippet, 0, eol, &props)?;

    let mut updated_source = source_current.to_owned();
    updated_source.replace_range(src_span, "");
    let mut updated_destination = dest_current.to_owned();
    insert_snippet(&mut updated_destination, dest_end, &snippet, eol);

    Ok(RefileResult {
        source: updated_source,
        destination: updated_destination,
    })
}

fn shift_subtree(
    current: &str,
    expected: &str,
    target: EditTarget<'_>,
    delta: isize,
) -> Result<String, EditError> {
    if current != expected {
        return Err(EditError::StaleRevision);
    }
    let doc = parse(current);
    check_structure(&doc)?;
    let idx = resolve_headline(&doc, target)?;
    let end = subtree_end(&doc, idx);
    shift_headlines_in(current, &doc.headlines[idx..end], 0, delta)
}

pub(super) fn subtree_end(doc: &Document<'_>, idx: usize) -> usize {
    let base_level = doc.headlines[idx].level;
    doc.headlines[idx + 1..]
        .iter()
        .position(|headline| headline.level <= base_level)
        .map_or(doc.headlines.len(), |offset| idx + 1 + offset)
}

pub(super) fn shift_headlines_in(
    source: &str,
    headlines: &[Headline<'_>],
    base_offset: usize,
    delta: isize,
) -> Result<String, EditError> {
    let patches = level_patches(headlines, base_offset, delta)?;
    Ok(apply_patches(source, patches))
}

pub(super) fn level_patches(
    headlines: &[Headline<'_>],
    base_offset: usize,
    delta: isize,
) -> Result<Vec<Patch>, EditError> {
    let mut patches = Vec::with_capacity(headlines.len());
    for headline in headlines {
        let new_level = headline
            .level
            .checked_add_signed(delta)
            .filter(|&level| level >= 1)
            .ok_or(EditError::Invalid("cannot promote a level-1 headline"))?;
        let at = headline.source.start - base_offset;
        if new_level > headline.level {
            patches.push(Patch::insert(at, "*".repeat(new_level - headline.level)));
        } else if new_level < headline.level {
            patches.push(Patch {
                span: at..at + (headline.level - new_level),
                replacement: String::new(),
            });
        }
    }
    Ok(patches)
}

pub(super) fn insert_snippet(out: &mut String, at: usize, snippet: &str, eol: &str) {
    if snippet.is_empty() {
        return;
    }
    let needs_prefix = at > 0 && !out[..at].ends_with('\n');
    let needs_suffix = at < out.len() && !snippet.ends_with('\n');
    let mut piece = String::with_capacity(
        snippet.len()
            + usize::from(needs_prefix) * eol.len()
            + usize::from(needs_suffix) * eol.len(),
    );
    if needs_prefix {
        piece.push_str(eol);
    }
    piece.push_str(snippet);
    if needs_suffix {
        piece.push_str(eol);
    }
    out.replace_range(at..at, &piece);
}
