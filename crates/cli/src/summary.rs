use std::{
    collections::{BTreeMap, HashMap, HashSet, VecDeque},
    io::Write,
};

use exponential_index::IndexedNode;
use serde::Serialize;

use crate::{
    exit::CliError,
    files::FilesRequest,
    vault::{LoadedVault, display_title},
};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SummaryRequest {
    pub files: FilesRequest,
    pub target: Option<String>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize)]
pub struct NodeCounts {
    pub total: usize,
    pub open: usize,
    pub terminal: usize,
    pub without_state: usize,
    pub by_kind: BTreeMap<String, usize>,
    pub by_keyword: BTreeMap<String, usize>,
}

impl NodeCounts {
    fn from_nodes<'a>(nodes: impl IntoIterator<Item = &'a IndexedNode>) -> Self {
        let mut counts = Self::default();
        for node in nodes {
            counts.total += 1;
            *counts.by_kind.entry(node.kind.clone()).or_insert(0) += 1;
            match node.is_terminal {
                Some(false) => counts.open += 1,
                Some(true) => counts.terminal += 1,
                None => counts.without_state += 1,
            }
            if let Some(keyword) = &node.keyword {
                *counts.by_keyword.entry(keyword.clone()).or_insert(0) += 1;
            }
        }
        counts
    }
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct EpicSummary {
    pub id: Option<String>,
    pub exp_key: Option<String>,
    pub title: String,
    pub keyword: Option<String>,
    pub is_terminal: Option<bool>,
    pub path: String,
    pub line: usize,
    pub counts: NodeCounts,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct ProjectSummary {
    pub id: Option<String>,
    pub exp_key: Option<String>,
    pub title: String,
    pub keyword: Option<String>,
    pub is_terminal: Option<bool>,
    pub path: String,
    pub line: usize,
    pub counts: NodeCounts,
    pub epics: Vec<EpicSummary>,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct SummaryReport {
    pub vault: String,
    pub excludes: Vec<String>,
    pub files: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub target: Option<String>,
    pub totals: NodeCounts,
    pub projects: Vec<ProjectSummary>,
}

pub fn run(request: &SummaryRequest) -> Result<SummaryReport, CliError> {
    let vault = LoadedVault::open(&request.files)?;
    let nodes = vault
        .index()
        .all_nodes()
        .map_err(|error| vault.map_index_error(error))?;
    let graph = Hierarchy::new(&nodes);

    if let Some(selector) = &request.target {
        let target = vault.resolve_node(selector)?;
        if target.kind != "project" {
            return Err(CliError::validation(format!(
                "node {selector:?} is a {}, expected project",
                target.kind
            )));
        }
        let target_index = nodes
            .iter()
            .position(|node| {
                node.path == target.path
                    && node.byte_start == target.byte_start
                    && node.byte_end == target.byte_end
            })
            .ok_or_else(|| CliError::validation(format!("node not found: {selector}")))?;
        let project = summarize_project(&vault, &nodes, &graph, target_index);
        let totals = project.counts.clone();
        return Ok(SummaryReport {
            vault: request.files.vault_display(),
            excludes: request.files.excludes_display(),
            files: vault.file_count(),
            target: Some(selector.clone()),
            totals,
            projects: vec![project],
        });
    }

    let totals = NodeCounts::from_nodes(nodes.iter());
    let projects = nodes
        .iter()
        .enumerate()
        .filter(|(_, node)| node.kind == "project")
        .map(|(index, _)| summarize_project(&vault, &nodes, &graph, index))
        .collect();

    Ok(SummaryReport {
        vault: request.files.vault_display(),
        excludes: request.files.excludes_display(),
        files: vault.file_count(),
        target: None,
        totals,
        projects,
    })
}

pub fn write_human(writer: &mut impl Write, report: &SummaryReport) -> Result<(), CliError> {
    let write_err = |error| CliError::io(format!("cannot write summary: {error}"));
    if report.target.is_none() {
        writeln!(writer, "Vault: {} ({} files)", report.vault, report.files).map_err(write_err)?;
        write_counts(writer, &report.totals, "")?;
    }

    for (index, project) in report.projects.iter().enumerate() {
        if report.target.is_none() || index > 0 {
            writeln!(writer).map_err(write_err)?;
        }
        let ident = project
            .exp_key
            .as_deref()
            .or(project.id.as_deref())
            .map(|value| format!(" [{value}]"))
            .unwrap_or_default();
        writeln!(
            writer,
            "Project: {}{ident} ({}:{})",
            display_title(&project.title),
            project.path,
            project.line
        )
        .map_err(write_err)?;
        write_counts(writer, &project.counts, "  ")?;
        if !project.epics.is_empty() {
            writeln!(writer, "  Epics ({}):", project.epics.len()).map_err(write_err)?;
            for epic in &project.epics {
                let state = epic
                    .keyword
                    .as_deref()
                    .map(|kw| format!(" [{kw}]"))
                    .unwrap_or_default();
                writeln!(
                    writer,
                    "    - {}{state} ({} total: {} open, {} terminal)",
                    display_title(&epic.title),
                    epic.counts.total,
                    epic.counts.open,
                    epic.counts.terminal
                )
                .map_err(write_err)?;
            }
        }
    }

    Ok(())
}

struct Hierarchy<'a> {
    children_by_parent: HashMap<&'a str, Vec<usize>>,
    id_counts: HashMap<&'a str, usize>,
}

impl<'a> Hierarchy<'a> {
    fn new(nodes: &'a [IndexedNode]) -> Self {
        let mut children_by_parent: HashMap<&'a str, Vec<usize>> = HashMap::new();
        let mut id_counts: HashMap<&'a str, usize> = HashMap::new();
        for (index, node) in nodes.iter().enumerate() {
            if let Some(id) = node.id.as_deref() {
                *id_counts.entry(id).or_insert(0) += 1;
            }
            if let Some(parent_id) = node.parent_id.as_deref() {
                children_by_parent.entry(parent_id).or_default().push(index);
            }
        }
        Self {
            children_by_parent,
            id_counts,
        }
    }

    fn descendants(&self, nodes: &[IndexedNode], root_index: usize) -> Vec<usize> {
        let mut visited = HashSet::from([root_index]);
        let mut queue = VecDeque::from([root_index]);
        let mut out = Vec::new();

        while let Some(current) = queue.pop_front() {
            let Some(id) = nodes[current].id.as_deref() else {
                continue;
            };
            if self.id_counts.get(id) != Some(&1) {
                continue;
            }
            if let Some(children) = self.children_by_parent.get(id) {
                for &child in children {
                    if visited.insert(child) {
                        out.push(child);
                        queue.push_back(child);
                    }
                }
            }
        }

        out.sort_unstable();
        out
    }
}

fn summarize_project(
    vault: &LoadedVault,
    nodes: &[IndexedNode],
    graph: &Hierarchy<'_>,
    project_index: usize,
) -> ProjectSummary {
    let project = &nodes[project_index];
    let descendants = graph.descendants(nodes, project_index);
    let counts = NodeCounts::from_nodes(descendants.iter().map(|&idx| &nodes[idx]));
    let epics = descendants
        .iter()
        .copied()
        .filter(|&idx| nodes[idx].kind == "epic")
        .map(|epic_index| {
            let epic = &nodes[epic_index];
            let epic_descendants = graph.descendants(nodes, epic_index);
            EpicSummary {
                id: epic.id.clone(),
                exp_key: epic.exp_key.clone(),
                title: epic.title.clone(),
                keyword: epic.keyword.clone(),
                is_terminal: epic.is_terminal,
                path: epic.path.clone(),
                line: vault.line_number(&epic.path, epic.byte_start),
                counts: NodeCounts::from_nodes(epic_descendants.iter().map(|&idx| &nodes[idx])),
            }
        })
        .collect();

    ProjectSummary {
        id: project.id.clone(),
        exp_key: project.exp_key.clone(),
        title: project.title.clone(),
        keyword: project.keyword.clone(),
        is_terminal: project.is_terminal,
        path: project.path.clone(),
        line: vault.line_number(&project.path, project.byte_start),
        counts,
        epics,
    }
}

fn write_counts(
    writer: &mut impl Write,
    counts: &NodeCounts,
    indent: &str,
) -> Result<(), CliError> {
    let write_err = |error| CliError::io(format!("cannot write summary: {error}"));
    writeln!(
        writer,
        "{indent}Nodes: {} total ({} open, {} terminal, {} without state)",
        counts.total, counts.open, counts.terminal, counts.without_state
    )
    .map_err(write_err)?;
    if !counts.by_kind.is_empty() {
        writeln!(writer, "{indent}Kinds: {}", format_pairs(&counts.by_kind)).map_err(write_err)?;
    }
    if !counts.by_keyword.is_empty() {
        writeln!(
            writer,
            "{indent}States: {}",
            format_pairs(&counts.by_keyword)
        )
        .map_err(write_err)?;
    }
    Ok(())
}

fn format_pairs(map: &BTreeMap<String, usize>) -> String {
    map.iter()
        .map(|(key, count)| format!("{key}={count}"))
        .collect::<Vec<_>>()
        .join(", ")
}
