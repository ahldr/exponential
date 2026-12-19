use std::io::Write;

use exponential_core::{LocalDate, QueryGroupKey};
use exponential_index::{IndexError, IndexedNode, IndexedQueryResults};
use serde::Serialize;

use crate::{
    context::{self, Activity, Blocker},
    date,
    exit::CliError,
    files::FilesRequest,
    vault::{LinkRecord, LoadedVault, NodeRecord, display_title},
};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ListRequest {
    pub files: FilesRequest,
    pub today: Option<LocalDate>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ShowRequest {
    pub files: FilesRequest,
    pub selector: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SearchRequest {
    pub files: FilesRequest,
    pub text: String,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct QueryRequest {
    pub files: FilesRequest,
    pub query: String,
    pub today: Option<LocalDate>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ContextRequest {
    pub files: FilesRequest,
    pub selector: String,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct ListReport {
    pub vault: String,
    pub excludes: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub today: Option<String>,
    pub count: usize,
    pub nodes: Vec<NodeRecord>,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct ShowReport {
    pub vault: String,
    pub excludes: Vec<String>,
    pub node: NodeRecord,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct SearchReport {
    pub vault: String,
    pub excludes: Vec<String>,
    pub query: String,
    pub count: usize,
    pub nodes: Vec<NodeRecord>,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct QueryGroupReport {
    pub key: Option<String>,
    pub label: String,
    pub count: usize,
    pub nodes: Vec<NodeRecord>,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct QueryReport {
    pub vault: String,
    pub excludes: Vec<String>,
    pub query: String,
    pub today: String,
    pub grouped: bool,
    pub count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nodes: Option<Vec<NodeRecord>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub groups: Option<Vec<QueryGroupReport>>,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct ContextReport {
    pub vault: String,
    pub excludes: Vec<String>,
    pub node: NodeRecord,
    pub ancestors: Vec<NodeRecord>,
    pub children: Vec<NodeRecord>,
    pub outgoing_links: Vec<LinkRecord>,
    pub backlinks: Vec<LinkRecord>,
    pub goals: Vec<NodeRecord>,
    pub blockers: Vec<Blocker>,
    pub recent_activity: Vec<Activity>,
    pub truncated: bool,
}

pub fn run_list(request: &ListRequest) -> Result<ListReport, CliError> {
    let vault = LoadedVault::open(&request.files)?;
    let nodes = vault
        .index()
        .all_nodes()
        .map_err(|error| vault.map_index_error(error))?
        .into_iter()
        .map(|node| vault.node_record(node))
        .collect::<Vec<_>>();
    let count = nodes.len();
    Ok(ListReport {
        vault: request.files.vault_display(),
        excludes: request.files.excludes_display(),
        today: request.today.map(date::format_iso_date),
        count,
        nodes,
    })
}

pub fn run_show(request: &ShowRequest) -> Result<ShowReport, CliError> {
    let vault = LoadedVault::open(&request.files)?;
    let node = vault.resolve_node(&request.selector)?;
    Ok(ShowReport {
        vault: request.files.vault_display(),
        excludes: request.files.excludes_display(),
        node: vault.node_record(node),
    })
}

pub fn run_search(request: &SearchRequest) -> Result<SearchReport, CliError> {
    let vault = LoadedVault::open(&request.files)?;
    let nodes = vault
        .index()
        .search(&request.text)
        .map_err(|error| vault.map_index_error(error))?
        .into_iter()
        .map(|node| vault.node_record(node))
        .collect::<Vec<_>>();
    let count = nodes.len();
    Ok(SearchReport {
        vault: request.files.vault_display(),
        excludes: request.files.excludes_display(),
        query: request.text.clone(),
        count,
        nodes,
    })
}

pub fn run_query(request: &QueryRequest) -> Result<QueryReport, CliError> {
    let today = match request.today {
        Some(today) => today,
        None => date::today_utc()?,
    };
    let vault = LoadedVault::open(&request.files)?;
    let results = vault
        .index()
        .query_str(&request.query, today)
        .map_err(|error| vault.map_index_error(error))?;

    match results {
        IndexedQueryResults::Flat(raw_nodes) => {
            let nodes: Vec<NodeRecord> = raw_nodes
                .into_iter()
                .map(|node| vault.node_record(node))
                .collect();
            let count = nodes.len();
            Ok(QueryReport {
                vault: request.files.vault_display(),
                excludes: request.files.excludes_display(),
                query: request.query.clone(),
                today: date::format_iso_date(today),
                grouped: false,
                count,
                nodes: Some(nodes),
                groups: None,
            })
        }
        IndexedQueryResults::Grouped(raw_groups) => {
            let mut count = 0;
            let mut groups = Vec::with_capacity(raw_groups.len());
            for (group_key, raw_nodes) in raw_groups {
                let (key, label) = format_group_key(group_key);
                let nodes: Vec<NodeRecord> = raw_nodes
                    .into_iter()
                    .map(|node| vault.node_record(node))
                    .collect();
                let group_count = nodes.len();
                count += group_count;
                groups.push(QueryGroupReport {
                    key,
                    label,
                    count: group_count,
                    nodes,
                });
            }
            Ok(QueryReport {
                vault: request.files.vault_display(),
                excludes: request.files.excludes_display(),
                query: request.query.clone(),
                today: date::format_iso_date(today),
                grouped: true,
                count,
                nodes: None,
                groups: Some(groups),
            })
        }
    }
}

pub fn run_context(request: &ContextRequest) -> Result<ContextReport, CliError> {
    let vault = LoadedVault::open(&request.files)?;
    let target = vault.resolve_node(&request.selector)?;

    let (raw_ancestors, raw_children, raw_backlinks) = match target.id.as_deref() {
        Some(id) => {
            let ancestors = vault
                .index()
                .ancestors(id)
                .map_err(|error| vault.map_index_error(error))?;
            let children = vault
                .index()
                .children(id)
                .map_err(|error| vault.map_index_error(error))?;
            let backlinks = vault
                .index()
                .backlinks(id)
                .map_err(|error| vault.map_index_error(error))?;
            (ancestors, children, backlinks)
        }
        None => (
            ancestors_from_parent(&vault, target.parent_id.as_deref())?,
            Vec::new(),
            Vec::new(),
        ),
    };
    let raw_outgoing = vault
        .index()
        .outgoing_links_at(&target.path, target.byte_start)
        .map_err(|error| vault.map_index_error(error))?;

    let goals = context::goals(&vault, &target, &raw_ancestors, &raw_outgoing)?;
    let blockers = context::blockers(&vault, &raw_outgoing)?;
    let recent_activity = context::activity(&vault, &target);
    let ancestors = raw_ancestors
        .into_iter()
        .map(|node| vault.node_record(node))
        .collect();
    let children = raw_children
        .into_iter()
        .map(|node| vault.node_record(node))
        .collect();
    let outgoing_links = raw_outgoing
        .into_iter()
        .map(|link| vault.link_record(link))
        .collect::<Result<Vec<_>, _>>()?;
    let backlinks = raw_backlinks
        .into_iter()
        .map(|link| vault.link_record(link))
        .collect::<Result<Vec<_>, _>>()?;

    let mut report = ContextReport {
        vault: request.files.vault_display(),
        excludes: request.files.excludes_display(),
        node: vault.node_record(target),
        ancestors,
        children,
        outgoing_links,
        backlinks,
        goals,
        blockers,
        recent_activity,
        truncated: false,
    };
    context::bound(&mut report);
    Ok(report)
}

pub fn write_node_list_human(
    writer: &mut impl Write,
    nodes: &[NodeRecord],
) -> Result<(), CliError> {
    for node in nodes {
        write_node_line(writer, node, "")?;
    }
    Ok(())
}

pub fn write_show_human(writer: &mut impl Write, report: &ShowReport) -> Result<(), CliError> {
    write_node_detail(writer, &report.node, "")
}

pub fn write_query_human(writer: &mut impl Write, report: &QueryReport) -> Result<(), CliError> {
    if let Some(nodes) = &report.nodes {
        return write_node_list_human(writer, nodes);
    }
    if let Some(groups) = &report.groups {
        for (index, group) in groups.iter().enumerate() {
            if index > 0 {
                writeln!(writer)
                    .map_err(|error| CliError::io(format!("cannot write query output: {error}")))?;
            }
            writeln!(writer, "[{}] ({})", group.label, group.count)
                .map_err(|error| CliError::io(format!("cannot write query output: {error}")))?;
            for node in &group.nodes {
                write_node_line(writer, node, "  ")?;
            }
        }
    }
    Ok(())
}

pub fn write_context_human(
    writer: &mut impl Write,
    report: &ContextReport,
) -> Result<(), CliError> {
    let write_err = |error| CliError::io(format!("cannot write context: {error}"));
    writeln!(writer, "Node:").map_err(write_err)?;
    write_node_detail(writer, &report.node, "  ")?;

    writeln!(writer, "\nAncestors ({}):", report.ancestors.len()).map_err(write_err)?;
    for ancestor in &report.ancestors {
        write_node_line(writer, ancestor, "  ")?;
    }

    writeln!(writer, "\nChildren ({}):", report.children.len()).map_err(write_err)?;
    for child in &report.children {
        write_node_line(writer, child, "  ")?;
    }

    writeln!(
        writer,
        "\nOutgoing links ({}):",
        report.outgoing_links.len()
    )
    .map_err(write_err)?;
    for link in &report.outgoing_links {
        let relation = link.relationship.unwrap_or("link");
        let target = link.target_exp_key.as_deref().unwrap_or(&link.target_id);
        let title = match (&link.target_title, link.target_ambiguous) {
            (Some(title), _) => format!("  {title}"),
            (None, true) => "  (ambiguous target)".to_owned(),
            (None, false) => link
                .description
                .as_deref()
                .map(|desc| format!("  {desc}"))
                .unwrap_or_default(),
        };
        writeln!(writer, "  {relation} -> {target}{title}").map_err(write_err)?;
    }

    writeln!(writer, "\nBacklinks ({}):", report.backlinks.len()).map_err(write_err)?;
    for link in &report.backlinks {
        let relation = link.relationship.unwrap_or("link");
        let source = link
            .source_exp_key
            .as_deref()
            .or(link.source_node_id.as_deref())
            .unwrap_or("-");
        writeln!(
            writer,
            "  {relation} <- {source}  {}  ({}:{})",
            display_title(&link.source_title),
            link.source_path,
            link.source_line
        )
        .map_err(write_err)?;
    }

    writeln!(writer, "\nGoals ({}):", report.goals.len()).map_err(write_err)?;
    for goal in &report.goals {
        write_node_line(writer, goal, "  ")?;
    }
    writeln!(writer, "\nBlockers ({}):", report.blockers.len()).map_err(write_err)?;
    for blocker in &report.blockers {
        writeln!(writer, "  {}: {}", blocker.status, blocker.link.target_id).map_err(write_err)?;
    }
    writeln!(
        writer,
        "\nRecent activity ({}):",
        report.recent_activity.len()
    )
    .map_err(write_err)?;
    for activity in &report.recent_activity {
        writeln!(writer, "  {} (line {})", activity.text, activity.line).map_err(write_err)?;
    }
    if report.truncated {
        writeln!(writer, "\nContext truncated; see CLI reference for limits.")
            .map_err(write_err)?;
    }

    Ok(())
}

fn ancestors_from_parent(
    vault: &LoadedVault,
    parent_id: Option<&str>,
) -> Result<Vec<IndexedNode>, CliError> {
    let Some(parent_id) = parent_id else {
        return Ok(Vec::new());
    };
    let matches = vault
        .index()
        .nodes_by_id(parent_id)
        .map_err(|error| vault.map_index_error(error))?;
    if matches.len() > 1 {
        return Err(vault.map_index_error(IndexError::AmbiguousId(parent_id.to_owned())));
    }
    let Some(parent) = matches.into_iter().next() else {
        return Ok(Vec::new());
    };
    let mut chain = vec![parent];
    let higher = vault
        .index()
        .ancestors(parent_id)
        .map_err(|error| vault.map_index_error(error))?;
    chain.extend(higher);
    Ok(chain)
}

fn format_group_key(key: QueryGroupKey) -> (Option<String>, String) {
    match key {
        QueryGroupKey::Kind(kind) => (Some(kind.as_str().to_owned()), kind.as_str().to_owned()),
        QueryGroupKey::State(state) => (Some(state.clone()), state),
        QueryGroupKey::Priority(priority) => (Some(priority.to_string()), priority.to_string()),
        QueryGroupKey::Missing => (None, "(none)".to_owned()),
    }
}

fn write_node_line(
    writer: &mut impl Write,
    node: &NodeRecord,
    indent: &str,
) -> Result<(), CliError> {
    let ident = node
        .exp_key
        .as_deref()
        .or(node.id.as_deref())
        .unwrap_or("-");
    let state = node.keyword.as_deref().unwrap_or("-");
    writeln!(
        writer,
        "{indent}{ident}  {state}  {}  {}  ({}:{})",
        node.kind,
        display_title(&node.title),
        node.path,
        node.line
    )
    .map_err(|error| CliError::io(format!("cannot write node: {error}")))
}

fn write_node_detail(
    writer: &mut impl Write,
    node: &NodeRecord,
    indent: &str,
) -> Result<(), CliError> {
    let write_err = |error| CliError::io(format!("cannot write node details: {error}"));
    writeln!(writer, "{indent}Title: {}", display_title(&node.title)).map_err(write_err)?;
    writeln!(writer, "{indent}Kind: {}", node.kind).map_err(write_err)?;
    if let Some(keyword) = &node.keyword {
        let status = match node.is_terminal {
            Some(true) => " (terminal)",
            Some(false) => " (open)",
            None => "",
        };
        writeln!(writer, "{indent}State: {keyword}{status}").map_err(write_err)?;
    }
    if let Some(exp_key) = &node.exp_key {
        writeln!(writer, "{indent}Key: {exp_key}").map_err(write_err)?;
    }
    if let Some(id) = &node.id {
        writeln!(writer, "{indent}ID: {id}").map_err(write_err)?;
    }
    writeln!(
        writer,
        "{indent}Location: {}:{} (bytes {}..{}, level {})",
        node.path, node.line, node.byte_start, node.byte_end, node.level
    )
    .map_err(write_err)?;
    if let Some(parent_id) = &node.parent_id {
        let external = if node.parent_is_external {
            " (external)"
        } else {
            ""
        };
        writeln!(writer, "{indent}Parent: {parent_id}{external}").map_err(write_err)?;
    }
    if let Some(priority) = node.priority {
        writeln!(writer, "{indent}Priority: {priority}").map_err(write_err)?;
    }
    if let Some(rank) = &node.rank {
        writeln!(writer, "{indent}Rank: {rank}").map_err(write_err)?;
    }
    if let Some(energy) = &node.energy {
        writeln!(writer, "{indent}Energy: {energy}").map_err(write_err)?;
    }
    if let Some(scheduled) = &node.scheduled {
        writeln!(writer, "{indent}Scheduled: {scheduled}").map_err(write_err)?;
    }
    if let Some(deadline) = &node.deadline {
        writeln!(writer, "{indent}Deadline: {deadline}").map_err(write_err)?;
    }
    if let Some(closed) = &node.closed {
        writeln!(writer, "{indent}Closed: {closed}").map_err(write_err)?;
    }
    if !node.tags.is_empty() {
        writeln!(writer, "{indent}Tags: {}", node.tags.join(", ")).map_err(write_err)?;
    }
    Ok(())
}
