use std::{cmp::Ordering, collections::HashSet};

use exponential_core::{PrerequisiteStatus, prerequisite_status};
use exponential_index::{Backlink, IndexedNode};
use exponential_org::{RelationshipKind, Section};
use serde::Serialize;

use crate::{
    exit::CliError,
    read::ContextReport,
    vault::{LinkRecord, LoadedVault, NodeRecord},
};

const ITEMS: usize = 20;
const TEXT_CHARS: usize = 512;

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct Blocker {
    pub link: LinkRecord,
    pub status: &'static str,
    pub node: Option<NodeRecord>,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct Activity {
    pub timestamp: String,
    pub text: String,
    pub line: usize,
}

pub fn goals(
    vault: &LoadedVault,
    target: &IndexedNode,
    ancestors: &[IndexedNode],
    outgoing: &[Backlink],
) -> Result<Vec<NodeRecord>, CliError> {
    let mut result = Vec::new();
    let mut seen = HashSet::new();
    for node in std::iter::once(target).chain(ancestors) {
        if node.kind == "goal" && seen.insert((node.path.clone(), node.byte_start)) {
            result.push(vault.node_record(node.clone()));
        }
        let links = if std::ptr::eq(node, target) {
            outgoing.to_vec()
        } else if let Some(id) = &node.id {
            vault
                .index()
                .outgoing_links(id)
                .map_err(|e| vault.map_index_error(e))?
        } else {
            Vec::new()
        };
        for link in links {
            if link.relationship != Some(RelationshipKind::ContributesTo) {
                continue;
            }
            let matches = vault
                .index()
                .nodes_by_id(&link.target_id)
                .map_err(|e| vault.map_index_error(e))?;
            if let [goal] = matches.as_slice()
                && goal.kind == "goal"
                && seen.insert((goal.path.clone(), goal.byte_start))
            {
                result.push(vault.node_record(goal.clone()));
            }
        }
    }
    Ok(result)
}

pub fn blockers(vault: &LoadedVault, links: &[Backlink]) -> Result<Vec<Blocker>, CliError> {
    let mut result = Vec::new();
    for link in links
        .iter()
        .filter(|link| link.relationship == Some(RelationshipKind::DependsOn))
    {
        let matches = vault
            .index()
            .nodes_by_id(&link.target_id)
            .map_err(|e| vault.map_index_error(e))?;
        let (status, node) = match matches.as_slice() {
            [] => ("missing", None),
            [node] => {
                let state = node.keyword.as_deref().zip(node.is_terminal);
                let status = match prerequisite_status(state) {
                    PrerequisiteStatus::Delivered => continue,
                    PrerequisiteStatus::Cancelled => "cancelled",
                    PrerequisiteStatus::Unfinished => "open",
                    PrerequisiteStatus::NoWorkflowState => "unknown",
                };
                (status, Some(vault.node_record(node.clone())))
            }
            _ => ("ambiguous", None),
        };
        result.push(Blocker {
            link: vault.link_record(link.clone())?,
            status,
            node,
        });
    }
    Ok(result)
}

pub fn activity(vault: &LoadedVault, node: &IndexedNode) -> Vec<Activity> {
    let Some(source) = vault.source(&node.path) else {
        return Vec::new();
    };
    let document = exponential_org::parse(source);
    let section = if node.level == 0 {
        Some(&document.preamble)
    } else {
        document
            .headlines
            .iter()
            .find(|h| h.source.span().start == node.byte_start)
            .map(|h| &h.section)
    };
    let Some(section) = section else {
        return Vec::new();
    };
    activity_in_section(vault, &node.path, section)
}

fn activity_in_section(vault: &LoadedVault, path: &str, section: &Section<'_>) -> Vec<Activity> {
    let mut entries = Vec::new();
    for line in &section.state_logs {
        let text = line.as_str().trim();
        if let Some(timestamp) = timestamp(text) {
            entries.push(Activity {
                timestamp: timestamp.to_owned(),
                text: text.to_owned(),
                line: vault.line_number(path, line.span().start),
            });
        }
    }
    for clock in &section.clocks {
        let text = clock.source.as_str().trim();
        if let Some(timestamp) = timestamp(clock.end.unwrap_or(clock.start).as_str()) {
            entries.push(Activity {
                timestamp: timestamp.to_owned(),
                text: text.to_owned(),
                line: vault.line_number(path, clock.source.span().start),
            });
        }
    }
    entries.sort_by(|a, b| {
        let (a_date, a_time) = activity_key(&a.timestamp);
        let (b_date, b_time) = activity_key(&b.timestamp);
        b_date
            .cmp(a_date)
            .then_with(|| match (a_time.is_empty(), b_time.is_empty()) {
                (true, false) => Ordering::Less,
                (false, true) => Ordering::Greater,
                _ => b_time.cmp(a_time),
            })
            .then_with(|| b.line.cmp(&a.line))
    });
    entries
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
    (&timestamp[..10], time)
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
            .all(|i| bytes[i].is_ascii_digit())
    {
        return None;
    }
    Some(value)
}

pub fn bound(report: &mut ContextReport) {
    let mut truncated = false;
    text(&mut report.vault, &mut truncated);
    list(&mut report.excludes, &mut truncated);
    for value in &mut report.excludes {
        text(value, &mut truncated);
    }
    node(&mut report.node, &mut truncated);
    for nodes in [
        &mut report.ancestors,
        &mut report.children,
        &mut report.goals,
    ] {
        list(nodes, &mut truncated);
        for value in nodes {
            node(value, &mut truncated);
        }
    }
    for links in [&mut report.outgoing_links, &mut report.backlinks] {
        list(links, &mut truncated);
        for value in links {
            link(value, &mut truncated);
        }
    }
    list(&mut report.blockers, &mut truncated);
    for blocker in &mut report.blockers {
        link(&mut blocker.link, &mut truncated);
        if let Some(value) = &mut blocker.node {
            node(value, &mut truncated);
        }
    }
    list(&mut report.recent_activity, &mut truncated);
    for activity in &mut report.recent_activity {
        text(&mut activity.timestamp, &mut truncated);
        text(&mut activity.text, &mut truncated);
    }
    report.truncated = truncated;
}

fn list<T>(values: &mut Vec<T>, truncated: &mut bool) {
    if values.len() > ITEMS {
        values.truncate(ITEMS);
        *truncated = true;
    }
}

fn text(value: &mut String, truncated: &mut bool) {
    if let Some((index, _)) = value.char_indices().nth(TEXT_CHARS) {
        value.truncate(index);
        *truncated = true;
    }
}

fn optional(value: &mut Option<String>, truncated: &mut bool) {
    if let Some(value) = value {
        text(value, truncated);
    }
}

fn node(value: &mut NodeRecord, truncated: &mut bool) {
    for s in [&mut value.path, &mut value.title, &mut value.kind] {
        text(s, truncated);
    }
    for s in [
        &mut value.id,
        &mut value.parent_id,
        &mut value.keyword,
        &mut value.exp_key,
        &mut value.rank,
        &mut value.energy,
        &mut value.scheduled,
        &mut value.deadline,
        &mut value.closed,
    ] {
        optional(s, truncated);
    }
    list(&mut value.tags, truncated);
    for tag in &mut value.tags {
        text(tag, truncated);
    }
}

fn link(value: &mut LinkRecord, truncated: &mut bool) {
    for s in [
        &mut value.source_path,
        &mut value.source_title,
        &mut value.target_id,
    ] {
        text(s, truncated);
    }
    for s in [
        &mut value.source_node_id,
        &mut value.source_exp_key,
        &mut value.target_exp_key,
        &mut value.target_title,
        &mut value.description,
    ] {
        optional(s, truncated);
    }
}
