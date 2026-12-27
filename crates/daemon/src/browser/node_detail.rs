use std::cmp::Ordering;
use std::collections::HashSet;

use exponential_org::{
    CheckboxState, Document, PlanningKind, RelationshipKind, Section, Workflow, parse,
};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::RpcError;
use crate::VaultViews;
use crate::protocol::{AMBIGUOUS_NODE, NODE_NOT_FOUND};

use super::FileRecord;
use super::model::{DETAIL_LIST_LIMIT, DETAIL_TEXT_CHARS, ReadVault, bounded_text, node_locations};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct NodeDetailParams {
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    key: Option<String>,
}

struct Target {
    kind: &'static str,
    value: String,
}

pub(super) fn node_detail(views: &VaultViews, params: Option<Value>) -> Result<Value, RpcError> {
    let params: NodeDetailParams = serde_json::from_value(params.unwrap_or(Value::Null))
        .map_err(|_| RpcError::invalid_params("expected node.detail parameters"))?;
    let target = match (params.id, params.key) {
        (Some(id), None) => Target {
            kind: "id",
            value: id,
        },
        (None, Some(key)) => Target {
            kind: "key",
            value: key,
        },
        (Some(_), Some(_)) => {
            return Err(RpcError::invalid_params(
                "provide either id or key, not both",
            ));
        }
        (None, None) => {
            return Err(RpcError::invalid_params("id or key is required"));
        }
    };
    validate_selector(&target.value)?;

    let vault = views.open_read_vault()?;
    let matches = vault.find_nodes(target.kind, &target.value);
    let indexed = match matches.as_slice() {
        [] => {
            return Err(RpcError::new(
                NODE_NOT_FOUND,
                format!("node {} not found: {}", target.kind, target.value),
            )
            .with_data(json!({
                "kind": target.kind,
                "selector": target.value,
            })));
        }
        [single] => *single,
        many => {
            let locations = node_locations(&vault, many.iter().copied());
            let formatted: Vec<String> = locations
                .iter()
                .map(|location| {
                    format!(
                        "{}:{} ({:?})",
                        location["path"].as_str().unwrap_or(""),
                        location["line"].as_u64().unwrap_or(0),
                        location["title"].as_str().unwrap_or("")
                    )
                })
                .collect();
            return Err(RpcError::new(
                AMBIGUOUS_NODE,
                format!(
                    "ambiguous node {} {:?} matches {} locations: {}",
                    target.kind,
                    target.value,
                    many.len(),
                    formatted.join(", ")
                ),
            )
            .with_data(json!({
                "kind": target.kind,
                "selector": target.value,
                "matches": locations,
            })));
        }
    };

    if let Some(cached) = vault.cached_detail(&indexed.path, indexed.byte_start) {
        return Ok(cached);
    }

    let mut truncated = false;
    let mut summary = vault.summary_for_indexed(indexed)?;
    truncate_summary(&mut summary, &mut truncated);
    let file_record = vault
        .file_record(&indexed.path)
        .ok_or_else(|| super::unavailable(format!("missing file revision for {}", indexed.path)))?;
    let file_revision = file_record.revision.clone();
    let source_text = vault
        .source_text(&indexed.path)
        .ok_or_else(|| super::unavailable(format!("missing source for {}", indexed.path)))?;
    let document = parse(source_text);
    let headline_index = if indexed.level == 0 {
        None
    } else {
        Some(
            document
                .headlines
                .iter()
                .position(|headline| headline.source.span().start == indexed.byte_start)
                .ok_or_else(|| super::unavailable("parsed headline is missing from outline"))?,
        )
    };
    let headline = headline_index.map(|index| &document.headlines[index]);
    let section: &Section<'_> = match headline {
        Some(headline) => &headline.section,
        None => &document.preamble,
    };
    let mut local_tags: Vec<String> = match headline {
        Some(headline) => headline
            .tags
            .iter()
            .map(|tag| tag.as_str().to_owned())
            .collect(),
        None => document
            .file_tags
            .iter()
            .map(|tag| tag.as_str().to_owned())
            .collect(),
    };
    if local_tags.len() > DETAIL_LIST_LIMIT {
        local_tags.truncate(DETAIL_LIST_LIMIT);
        truncated = true;
    }
    for tag in &mut local_tags {
        *tag = cap_text(tag, &mut truncated);
    }

    let mut properties = Vec::new();
    if let Some(drawer) = section.properties.as_ref() {
        for entry in drawer.entries.iter().take(DETAIL_LIST_LIMIT) {
            let value = cap_text(entry.value.as_str(), &mut truncated);
            let name = cap_text(entry.name.as_str(), &mut truncated);
            properties.push(json!({
                "name": name,
                "value": value,
                "line": vault.line_of(&indexed.path, entry.source.span().start),
                "byte_start": entry.source.span().start,
                "byte_end": entry.source.span().end,
                "value_byte_start": entry.value.span().start,
                "value_byte_end": entry.value.span().end,
            }));
        }
        truncated |= drawer.entries.len() > DETAIL_LIST_LIMIT;
    }

    let mut planning = Vec::new();
    for entry in section.planning.iter().take(DETAIL_LIST_LIMIT) {
        let timestamp = cap_text(entry.timestamp.as_str(), &mut truncated);
        planning.push(json!({
            "kind": planning_kind(entry.kind),
            "timestamp": timestamp,
            "line": vault.line_of(&indexed.path, entry.source.span().start),
            "byte_start": entry.source.span().start,
            "byte_end": entry.source.span().end,
            "timestamp_byte_start": entry.timestamp.span().start,
            "timestamp_byte_end": entry.timestamp.span().end,
        }));
    }
    truncated |= section.planning.len() > DETAIL_LIST_LIMIT;

    let mut checklists = Vec::new();
    for checkbox in section.checkboxes.iter().take(DETAIL_LIST_LIMIT) {
        let text = cap_text(checkbox.source.as_str().trim(), &mut truncated);
        checklists.push(json!({
            "state": checkbox_state(checkbox.state),
            "text": text,
            "line": vault.line_of(&indexed.path, checkbox.source.span().start),
            "offset": checkbox.source.span().start,
            "byte_start": checkbox.source.span().start,
            "byte_end": checkbox.source.span().end,
            "marker_byte_start": checkbox.marker.span().start,
            "marker_byte_end": checkbox.marker.span().end,
        }));
    }
    truncated |= section.checkboxes.len() > DETAIL_LIST_LIMIT;

    let body_span = section.source.span();
    let body_line_start = vault.line_of(&indexed.path, body_span.start);
    let body_line_end = if body_span.end > body_span.start {
        vault.line_of(&indexed.path, body_span.end - 1)
    } else {
        body_line_start
    };
    let subtree_end = headline.map_or(body_span.end, |headline| headline.subtree.span().end);

    let relations = relations(&vault, indexed, &mut truncated)?;
    let activity = build_activity(&vault, &indexed.path, section, &mut truncated);
    let (children, open_subtasks) = subtree_children(
        &document,
        headline_index,
        &vault,
        &indexed.path,
        &mut truncated,
    );

    let mut diagnostics_raw = vault.diagnostics_for_path(&indexed.path);
    if diagnostics_raw.len() > DETAIL_LIST_LIMIT {
        diagnostics_raw.truncate(DETAIL_LIST_LIMIT);
        truncated = true;
    }
    let mut diagnostics = Vec::with_capacity(diagnostics_raw.len());
    for diagnostic in &diagnostics_raw {
        diagnostics.push(json!({
            "kind": diagnostic.kind,
            "scope": diagnostic.scope,
            "path": cap_text(&diagnostic.path, &mut truncated),
            "line": diagnostic.line,
            "byte_start": diagnostic.byte_start,
            "byte_end": diagnostic.byte_end,
            "message": cap_text(&diagnostic.message, &mut truncated),
            "guidance": diagnostic.guidance,
        }));
    }

    let effective_tags = summary.tags.clone();
    let mut body_editable = false;
    let mut body_reason = None;
    let mut body_text_value = None;
    match summary.id.as_deref() {
        Some(id) => {
            match exponential_org::body_text(source_text, exponential_org::EditTarget::Id(id)) {
                Ok(text) => {
                    if text.len() > exponential_commands::MAX_BODY_BYTES {
                        body_reason = Some(format!(
                            "body exceeds the {} byte shared command limit",
                            exponential_commands::MAX_BODY_BYTES
                        ));
                    } else if text.contains('\0') {
                        body_reason = Some("body contains a NUL byte".to_owned());
                    } else {
                        body_editable = true;
                        body_text_value = Some(text.replace("\r\n", "\n"));
                    }
                }
                Err(error) => body_reason = Some(error.to_string()),
            }
        }
        None => {
            body_reason =
                Some("this node has no Org ID; body editing requires a managed ID".to_owned())
        }
    }
    let inherited_tags = inherited_tag_sources(&document, headline, &local_tags, &effective_tags);
    let vault_name = cap_text(&views.name, &mut truncated);
    let output_path = cap_text(&indexed.path, &mut truncated);
    let response = json!({
        "vault": vault_name,
        "node": summary,
        "file": FileRecord {
            path: cap_text(&indexed.path, &mut truncated),
            revision: cap_text(&file_revision, &mut truncated),
            capture_state: file_record.capture_state,
            active_states: file_record.active_states.clone(),
            terminal_states: file_record.terminal_states.clone(),
            workflow_supported: file_record.workflow_supported,
        },
        "location": {
            "path": output_path,
            "line": vault.line_of(&indexed.path, indexed.byte_start),
            "byte_start": indexed.byte_start,
            "byte_end": indexed.byte_end,
            "level": indexed.level,
        },
        "span": {
            "byte_start": indexed.byte_start,
            "byte_end": indexed.byte_end,
            "subtree_byte_start": indexed.byte_start,
            "subtree_byte_end": subtree_end,
        },
        "body": {
            "byte_start": body_span.start,
            "byte_end": body_span.end,
            "line_start": body_line_start,
            "line_end": body_line_end,
            "length_bytes": body_span.end.saturating_sub(body_span.start),
            "text": body_text_value,
            "editable": body_editable,
            "reason": body_reason,
        },
        "tags": effective_tags,
        "local_tags": local_tags,
        "inherited_tags": inherited_tags,
        "properties": properties,
        "planning": planning,
        "checklists": checklists,
        "relations": relations,
        "activity": activity,
        "activity_recorded": !activity.is_empty(),
        "workflow": workflow_value(&document.workflow, &mut truncated),
        "lifecycle": {
            "habit": headline.is_some_and(|headline| headline.has_habit_style()),
            "repeating": headline.is_some_and(|headline| headline.has_repeating_planning()),
        },
        "children": children,
        "open_subtasks": open_subtasks,
        "diagnostics": diagnostics,
        "truncated": truncated,
    });
    vault.cache_detail(&indexed.path, indexed.byte_start, &response);
    Ok(response)
}

fn inherited_tag_sources(
    document: &exponential_org::Document<'_>,
    headline: Option<&exponential_org::Headline<'_>>,
    local_tags: &[String],
    effective_tags: &[String],
) -> Vec<Value> {
    let mut sources: Vec<(String, String)> = Vec::new();
    let add_source = |tag: &str, source: String, sources: &mut Vec<(String, String)>| {
        if !sources.iter().any(|(existing, _)| existing == tag) {
            sources.push((tag.to_owned(), source));
        }
    };
    for tag in &document.file_tags {
        add_source(
            tag.as_str(),
            "file tags (#+FILETAGS)".to_owned(),
            &mut sources,
        );
    }
    if let Some(headline) = headline {
        let parent = headline.parent;
        let mut chain = Vec::new();
        let mut cursor = headline.parent;
        while let Some(index) = cursor {
            chain.push(index);
            cursor = document.headlines[index].parent;
        }
        chain.reverse();
        for index in chain {
            let ancestor = &document.headlines[index];
            let label = if Some(index) == parent {
                "parent"
            } else {
                "ancestor"
            };
            let (title, _) = bounded_text(ancestor.title.as_str(), DETAIL_TEXT_CHARS);
            for tag in &ancestor.tags {
                add_source(
                    tag.as_str(),
                    format!("{label} task \"{title}\""),
                    &mut sources,
                );
            }
        }
    }
    let local: HashSet<&str> = local_tags.iter().map(String::as_str).collect();
    let mut seen = HashSet::new();
    let mut inherited = Vec::new();
    for tag in effective_tags {
        if local.contains(tag.as_str()) || !seen.insert(tag.as_str()) {
            continue;
        }
        let source = sources
            .iter()
            .find(|(candidate, _)| candidate == tag)
            .map(|(_, source)| source.clone())
            .unwrap_or_else(|| "inherited tag".to_owned());
        inherited.push(json!({ "tag": tag, "source": source }));
    }
    inherited
}

fn workflow_value(workflow: &Workflow<'_>, truncated: &mut bool) -> Value {
    match workflow.active_and_terminal() {
        Ok((active, terminal)) => {
            let declaration = workflow
                .declaration()
                .map(|value| cap_text(value.trim_end_matches(['\r', '\n']), truncated));
            json!({
                "supported": true,
                "declaration": declaration,
                "active": workflow_state_list(active, truncated),
                "terminal": workflow_state_list(terminal, truncated),
            })
        }
        Err(_) => json!({
            "supported": false,
            "declaration": Value::Null,
            "active": Vec::<String>::new(),
            "terminal": Vec::<String>::new(),
        }),
    }
}

fn workflow_state_list(states: Vec<String>, truncated: &mut bool) -> Vec<String> {
    if states.len() > DETAIL_LIST_LIMIT {
        *truncated = true;
    }
    states
        .into_iter()
        .take(DETAIL_LIST_LIMIT)
        .map(|state| cap_text(&state, truncated))
        .collect()
}

fn subtree_children(
    document: &Document<'_>,
    target_index: Option<usize>,
    vault: &ReadVault,
    path: &str,
    truncated: &mut bool,
) -> (Vec<Value>, usize) {
    let Some(target_index) = target_index else {
        return (Vec::new(), 0);
    };
    let indexed_by_start: std::collections::HashMap<usize, &exponential_index::IndexedNode> = vault
        .indexed_nodes()
        .iter()
        .filter(|node| node.path == path)
        .map(|node| (node.byte_start, node))
        .collect();
    let mut children = Vec::new();
    for child in document
        .headlines
        .iter()
        .filter(|child| child.parent == Some(target_index))
        .take(DETAIL_LIST_LIMIT)
    {
        let indexed = indexed_by_start.get(&child.source.span().start).copied();
        let keyword = child
            .keyword
            .map(|keyword| cap_text(keyword.as_str(), truncated));
        let is_terminal = child
            .keyword
            .and_then(|keyword| document.workflow.terminal(keyword.as_str()));
        let line = vault.line_of(path, child.source.span().start);
        let title = cap_text(child.title.as_str(), truncated);
        let id = indexed
            .and_then(|node| node.id.as_deref())
            .map(|value| cap_text(value, truncated));
        let key = indexed
            .and_then(|node| node.exp_key.as_deref())
            .map(|value| cap_text(value, truncated));
        children.push(json!({
            "id": id,
            "key": key,
            "title": title,
            "keyword": keyword,
            "is_terminal": is_terminal,
            "level": child.level,
            "line": line,
            "byte_start": child.source.span().start,
            "byte_end": indexed.map_or(child.source.span().end, |node| node.byte_end),
        }));
    }
    if document
        .headlines
        .iter()
        .filter(|child| child.parent == Some(target_index))
        .count()
        > DETAIL_LIST_LIMIT
    {
        *truncated = true;
    }
    let mut descendants = vec![false; document.headlines.len()];
    for (index, headline) in document.headlines.iter().enumerate() {
        if let Some(parent) = headline.parent {
            descendants[index] = parent == target_index || descendants[parent];
        }
    }
    let open_subtasks = document
        .headlines
        .iter()
        .enumerate()
        .filter(|(index, _)| descendants[*index])
        .filter(|(_, headline)| {
            headline
                .keyword
                .and_then(|keyword| document.workflow.terminal(keyword.as_str()))
                == Some(false)
        })
        .count();
    (children, open_subtasks)
}

fn cap_text(value: &str, truncated: &mut bool) -> String {
    let (text, cut) = bounded_text(value, DETAIL_TEXT_CHARS);
    *truncated |= cut;
    text
}

fn cap_opt(value: &Option<String>, truncated: &mut bool) -> Option<String> {
    value.as_deref().map(|value| cap_text(value, truncated))
}

fn truncate_summary(record: &mut super::NodeRecord, truncated: &mut bool) {
    record.path = cap_text(&record.path, truncated);
    record.title = cap_text(&record.title, truncated);
    record.kind = cap_text(&record.kind, truncated);
    record.id = cap_opt(&record.id, truncated);
    record.parent_id = cap_opt(&record.parent_id, truncated);
    record.keyword = cap_opt(&record.keyword, truncated);
    record.exp_key = cap_opt(&record.exp_key, truncated);
    record.rank = cap_opt(&record.rank, truncated);
    record.energy = cap_opt(&record.energy, truncated);
    record.scheduled = cap_opt(&record.scheduled, truncated);
    record.deadline = cap_opt(&record.deadline, truncated);
    record.closed = cap_opt(&record.closed, truncated);
    record.epic = cap_text(&record.epic, truncated);
    if record.tags.len() > DETAIL_LIST_LIMIT {
        record.tags.truncate(DETAIL_LIST_LIMIT);
        *truncated = true;
    }
    for tag in &mut record.tags {
        *tag = cap_text(tag, truncated);
    }
}

fn validate_selector(value: &str) -> Result<(), RpcError> {
    if value.is_empty()
        || value.trim() != value
        || value.len() > 256
        || value.chars().any(char::is_control)
    {
        return Err(RpcError::invalid_params(
            "id or key must be trimmed, non-empty, at most 256 bytes and free of control characters",
        ));
    }
    Ok(())
}

fn planning_kind(kind: PlanningKind) -> &'static str {
    match kind {
        PlanningKind::Scheduled => "scheduled",
        PlanningKind::Deadline => "deadline",
        PlanningKind::Closed => "closed",
    }
}

fn checkbox_state(state: CheckboxState) -> &'static str {
    match state {
        CheckboxState::Unchecked => "unchecked",
        CheckboxState::Partial => "partial",
        CheckboxState::Checked => "checked",
    }
}

fn relationship_name(kind: RelationshipKind) -> &'static str {
    match kind {
        RelationshipKind::DependsOn => "depends_on",
        RelationshipKind::RelatedTo => "related_to",
        RelationshipKind::DuplicateOf => "duplicate_of",
        RelationshipKind::ContributesTo => "contributes_to",
        RelationshipKind::PartOf => "part_of",
    }
}

fn relations(
    vault: &ReadVault,
    indexed: &exponential_index::IndexedNode,
    truncated: &mut bool,
) -> Result<Value, RpcError> {
    let outgoing_raw = vault.outgoing_links_at(&indexed.path, indexed.byte_start)?;
    *truncated |= outgoing_raw.len() > DETAIL_LIST_LIMIT;
    let mut outgoing = Vec::new();
    for link in outgoing_raw.iter().take(DETAIL_LIST_LIMIT) {
        let targets_raw = vault.nodes_by_id(&link.target_id);
        let resolution = match targets_raw.len() {
            0 => "missing",
            1 => "resolved",
            _ => "ambiguous",
        };
        let mut targets = Vec::with_capacity(targets_raw.len());
        for target in targets_raw.iter().take(DETAIL_LIST_LIMIT) {
            let mut summary = vault.summary_for_indexed(target)?;
            truncate_summary(&mut summary, truncated);
            targets.push(summary);
        }
        if targets_raw.len() > DETAIL_LIST_LIMIT {
            *truncated = true;
        }
        outgoing.push(json!({
            "relationship": link.relationship.map(relationship_name),
            "target_id": cap_text(&link.target_id, truncated),
            "description": cap_opt(&link.description, truncated),
            "line": vault.line_of(&link.source_path, link.link_byte_start),
            "byte_start": link.link_byte_start,
            "byte_end": link.link_byte_end,
            "resolution": resolution,
            "targets": targets,
        }));
    }

    let mut incoming = Vec::new();
    if let Some(id) = indexed.id.as_deref() {
        let same_id = vault.nodes_by_id(id);
        if same_id.len() == 1 {
            let backlinks = vault.backlinks(id)?;
            *truncated |= backlinks.len() > DETAIL_LIST_LIMIT;
            for link in backlinks.iter().take(DETAIL_LIST_LIMIT) {
                let source = match link.source_node_id.as_deref() {
                    Some(source_id) => {
                        let matches = vault.nodes_by_id(source_id);
                        if matches.len() == 1 {
                            let mut summary = vault.summary_for_indexed(matches[0])?;
                            truncate_summary(&mut summary, truncated);
                            Some(summary)
                        } else {
                            None
                        }
                    }
                    None => None,
                };
                incoming.push(json!({
                    "relationship": link.relationship.map(relationship_name),
                    "source_id": cap_opt(&link.source_node_id, truncated),
                    "source_title": cap_text(&link.source_title, truncated),
                    "source_path": cap_text(&link.source_path, truncated),
                    "line": vault.line_of(&link.source_path, link.link_byte_start),
                    "byte_start": link.link_byte_start,
                    "byte_end": link.link_byte_end,
                    "description": cap_opt(&link.description, truncated),
                    "source": source,
                }));
            }
        }
    }
    Ok(json!({
        "outgoing": outgoing,
        "incoming": incoming,
    }))
}

fn build_activity(
    vault: &ReadVault,
    path: &str,
    section: &Section<'_>,
    truncated: &mut bool,
) -> Vec<Value> {
    struct Entry {
        kind: &'static str,
        timestamp: String,
        text: String,
        line: usize,
        byte_start: usize,
        byte_end: usize,
    }
    let mut raw = Vec::new();
    for line in &section.state_logs {
        let text = line.as_str().trim();
        if let Some(timestamp) = timestamp(text) {
            raw.push(Entry {
                kind: "state_log",
                timestamp: timestamp.to_owned(),
                text: text.to_owned(),
                line: vault.line_of(path, line.span().start),
                byte_start: line.span().start,
                byte_end: line.span().end,
            });
        }
    }
    for clock in &section.clocks {
        let text = clock.source.as_str().trim();
        let stamp_text = clock.end.unwrap_or(clock.start);
        if let Some(timestamp) = timestamp(stamp_text.as_str()) {
            raw.push(Entry {
                kind: "clock",
                timestamp: timestamp.to_owned(),
                text: text.to_owned(),
                line: vault.line_of(path, clock.source.span().start),
                byte_start: clock.source.span().start,
                byte_end: clock.source.span().end,
            });
        }
    }
    for entry in &section.planning {
        if entry.kind != PlanningKind::Closed {
            continue;
        }
        let text = entry.source.as_str().trim();
        if let Some(timestamp) = timestamp(entry.timestamp.as_str()) {
            raw.push(Entry {
                kind: "closed",
                timestamp: timestamp.to_owned(),
                text: text.to_owned(),
                line: vault.line_of(path, entry.source.span().start),
                byte_start: entry.source.span().start,
                byte_end: entry.source.span().end,
            });
        }
    }
    raw.sort_by(|left, right| {
        let (left_date, left_time) = activity_key(&left.timestamp);
        let (right_date, right_time) = activity_key(&right.timestamp);
        right_date
            .cmp(left_date)
            .then_with(|| match (left_time.is_empty(), right_time.is_empty()) {
                (true, false) => Ordering::Less,
                (false, true) => Ordering::Greater,
                _ => right_time.cmp(left_time),
            })
            .then_with(|| right.line.cmp(&left.line))
            .then_with(|| right.byte_start.cmp(&left.byte_start))
    });
    *truncated |= raw.len() > DETAIL_LIST_LIMIT;
    let mut activity = Vec::new();
    for entry in raw.into_iter().take(DETAIL_LIST_LIMIT) {
        activity.push(json!({
            "kind": entry.kind,
            "timestamp": cap_text(&entry.timestamp, truncated),
            "text": cap_text(&entry.text, truncated),
            "line": entry.line,
            "byte_start": entry.byte_start,
            "byte_end": entry.byte_end,
        }));
    }
    activity
}

fn activity_key(timestamp: &str) -> (&str, &str) {
    let time = timestamp
        .as_bytes()
        .windows(5)
        .position(|part| {
            part[0].is_ascii_digit()
                && part[1].is_ascii_digit()
                && part[2] == b':'
                && part[3].is_ascii_digit()
                && part[4].is_ascii_digit()
        })
        .map(|at| &timestamp[at..at + 5])
        .unwrap_or("");
    (&timestamp[..timestamp.len().min(10)], time)
}

fn timestamp(text: &str) -> Option<&str> {
    let start = text.find('[')? + 1;
    let end = text[start..].find(']')? + start;
    let value = &text[start..end];
    let bytes = value.as_bytes();
    if bytes.len() < 10
        || bytes[4] != b'-'
        || bytes[7] != b'-'
        || ![0, 1, 2, 3, 5, 6, 8, 9]
            .into_iter()
            .all(|index| bytes[index].is_ascii_digit())
    {
        return None;
    }
    Some(value)
}
