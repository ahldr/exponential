use exponential_index::IndexedNode;
use exponential_org::parse;
use serde_json::{Value, json};

use super::model::ReadVault;

pub(super) fn build_snippets(
    vault: &ReadVault,
    node: &IndexedNode,
    exact: Option<&'static str>,
    terms: &[String],
) -> (Vec<Value>, Vec<String>) {
    let mut snippets = Vec::new();
    let mut fields = Vec::new();

    if exact == Some("id")
        && let Some(id) = node.id.as_deref()
        && !id.is_empty()
    {
        push_snippet(&mut snippets, &mut fields, "id", id, vec![(0, id.len())]);
    } else if exact == Some("key")
        && let Some(key) = node.exp_key.as_deref()
        && !key.is_empty()
    {
        push_snippet(&mut snippets, &mut fields, "key", key, vec![(0, key.len())]);
    }

    if let Some((text, ranges)) = snippet_for(&node.title, terms, 240) {
        push_snippet(&mut snippets, &mut fields, "title", &text, ranges);
    }
    if let Some(body) = body_for_node(vault, node)
        && let Some((text, ranges)) = snippet_for(&body, terms, 320)
    {
        push_snippet(&mut snippets, &mut fields, "body", &text, ranges);
    }
    if !node.tags.is_empty() {
        let joined = node.tags.join(" ");
        if let Some((text, ranges)) = snippet_for(&joined, terms, 240) {
            push_snippet(&mut snippets, &mut fields, "tags", &text, ranges);
        }
    }
    if exact != Some("key")
        && let Some(key) = node.exp_key.as_deref()
        && !key.is_empty()
        && let Some((text, ranges)) = snippet_for(key, terms, 240)
    {
        push_snippet(&mut snippets, &mut fields, "key", &text, ranges);
    }
    if snippets.is_empty() && !node.title.is_empty() {
        let (title, _) = super::model::bounded_text(&node.title, 240);
        push_snippet(&mut snippets, &mut fields, "title", &title, Vec::new());
    }
    (snippets, fields)
}

fn push_snippet(
    snippets: &mut Vec<Value>,
    fields: &mut Vec<String>,
    field: &str,
    text: &str,
    ranges: Vec<(usize, usize)>,
) {
    let ranges: Vec<Value> = ranges
        .into_iter()
        .map(|(start, end)| json!({"start": start, "end": end}))
        .collect();
    snippets.push(json!({
        "field": field,
        "text": text,
        "ranges": ranges,
    }));
    if !fields.iter().any(|candidate| candidate == field) {
        fields.push(field.to_owned());
    }
}

fn body_for_node(vault: &ReadVault, node: &IndexedNode) -> Option<String> {
    let source = vault.source_text(&node.path)?;
    let document = parse(source);
    if node.level == 0 {
        return Some(document.preamble.source.as_str().to_owned());
    }
    document
        .headlines
        .iter()
        .find(|headline| headline.source.span().start == node.byte_start)
        .map(|headline| headline.section.source.as_str().to_owned())
}

fn snippet_for(
    text: &str,
    terms: &[String],
    max_chars: usize,
) -> Option<(String, Vec<(usize, usize)>)> {
    let ranges = find_ranges(text, terms);
    let first = *ranges.first()?;
    let before = &text[..first.0];
    let after = &text[first.1..];
    let before_budget = max_chars / 3;
    let before_taken = take_last_chars(before, before_budget);
    let before_used = before_taken.chars().count();
    let matched_chars = text[first.0..first.1].chars().count();
    let after_budget = max_chars.saturating_sub(before_used + matched_chars);
    let after_taken = take_first_chars(after, after_budget);
    let prefix_ellipsis = before_taken.len() < before.len();
    let suffix_ellipsis = after_taken.len() < after.len();
    let mut snippet = String::new();
    if prefix_ellipsis {
        snippet.push('…');
    }
    snippet.push_str(before_taken);
    snippet.push_str(&text[first.0..first.1]);
    snippet.push_str(after_taken);
    if suffix_ellipsis {
        snippet.push('…');
    }
    let ranges = find_ranges(&snippet, terms);
    Some((snippet, ranges))
}

fn take_first_chars(text: &str, max_chars: usize) -> &str {
    match text.char_indices().nth(max_chars) {
        Some((index, _)) => &text[..index],
        None => text,
    }
}

fn take_last_chars(text: &str, max_chars: usize) -> &str {
    let count = text.chars().count();
    if count <= max_chars {
        text
    } else {
        let skip = count - max_chars;
        let index = text.char_indices().nth(skip).map_or(0, |(index, _)| index);
        &text[index..]
    }
}

fn find_ranges(text: &str, terms: &[String]) -> Vec<(usize, usize)> {
    let (folded, entries) = fold_with_map(text);
    let mut ranges = Vec::new();
    for term in terms {
        let needle: String = term.chars().flat_map(char::to_lowercase).collect();
        if needle.is_empty() {
            continue;
        }
        let mut search_from = 0usize;
        while let Some(relative) = folded[search_from..].find(&needle) {
            let start = search_from + relative;
            let end = start + needle.len();
            if let (Some(original_start), Some(original_end)) =
                (map_start(&entries, start), map_end(&entries, end))
                && original_start < original_end
            {
                ranges.push((original_start, original_end));
            }
            search_from = end.max(start + 1);
            if search_from >= folded.len() {
                break;
            }
        }
    }
    ranges.sort_unstable();
    let mut merged: Vec<(usize, usize)> = Vec::new();
    for range in ranges {
        if let Some(last) = merged.last_mut()
            && range.0 <= last.1
        {
            last.1 = last.1.max(range.1);
            continue;
        }
        merged.push(range);
    }
    merged
}

fn fold_with_map(text: &str) -> (String, Vec<(usize, usize, usize)>) {
    let mut folded = String::new();
    let mut entries = Vec::new();
    for (offset, ch) in text.char_indices() {
        let end = offset + ch.len_utf8();
        for lower in ch.to_lowercase() {
            let folded_start = folded.len();
            folded.push(lower);
            entries.push((folded_start, offset, end));
        }
    }
    (folded, entries)
}

fn map_start(entries: &[(usize, usize, usize)], position: usize) -> Option<usize> {
    entries
        .iter()
        .find(|(folded_start, _, _)| *folded_start == position)
        .map(|(_, original_start, _)| *original_start)
}

fn map_end(entries: &[(usize, usize, usize)], position: usize) -> Option<usize> {
    entries
        .iter()
        .rev()
        .find(|(folded_start, _, _)| *folded_start < position)
        .map(|(_, _, original_end)| *original_end)
}
