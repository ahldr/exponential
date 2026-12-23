use std::collections::{HashMap, HashSet, hash_map::Entry};

use exponential_core::{
    Command, DomainNode, DomainState, EntityKind, EntityType, NodeId, NodeRef, Workflow, apply,
};
use exponential_index::IndexedNode;
use exponential_org::{EditTarget, is_syncthing_conflict_copy, parse, refile_subtree};

use crate::{exit::CliError, vault::LoadedVault};

use super::build_workflow_model;

pub(super) fn plan(
    vault: &LoadedVault,
    source: &str,
    moving: &IndexedNode,
    parent: &IndexedNode,
) -> Result<String, CliError> {
    if moving.path != parent.path {
        return Err(CliError::validation(
            "refile requires both headlines in the same file",
        ));
    }
    validate_pair(moving, parent)?;
    let updated = refile_subtree(
        source,
        source,
        EditTarget::HeadlineAt(moving.byte_start),
        EditTarget::HeadlineAt(parent.byte_start),
    )
    .map_err(|error| CliError::validation(error.to_string()))?;
    validate_graph(vault, source, moving, parent)?;
    Ok(updated)
}

pub(super) fn validate_pair(moving: &IndexedNode, parent: &IndexedNode) -> Result<(), CliError> {
    if is_syncthing_conflict_copy(&moving.path) || is_syncthing_conflict_copy(&parent.path) {
        return Err(CliError::validation(
            "refile refuses a Syncthing conflict copy",
        ));
    }
    if moving.level == 0 || parent.level == 0 {
        return Err(CliError::validation(
            "refile requires two headlines, not file nodes",
        ));
    }
    Ok(())
}

pub(super) fn validate_graph(
    vault: &LoadedVault,
    source: &str,
    moving: &IndexedNode,
    parent: &IndexedNode,
) -> Result<String, CliError> {
    let id = node_id(moving)?;
    let target = parse_ref(id)?;
    let destination = node_ref(parent)?;
    let doc = parse(source);
    let root = doc
        .headlines
        .iter()
        .find(|headline| headline.source.span().start == moving.byte_start)
        .ok_or_else(|| CliError::io("refile target missing from parsed source"))?;
    let span = root.subtree.span();
    let workflow = build_workflow_model(&doc.workflow)?.workflow;
    let all_nodes = vault
        .index()
        .all_nodes()
        .map_err(|error| vault.map_index_error(error))?;
    let affected = all_nodes
        .iter()
        .filter(|node| {
            node.path == moving.path && node.level > 0 && span.contains(&node.byte_start)
        })
        .chain(std::iter::once(parent));
    let mut domain = refile_graph(vault, &all_nodes, affected)?;
    apply(
        &mut domain,
        &workflow,
        Command::SetParent {
            target,
            parent: Some(destination),
        },
    )
    .map_err(|error| CliError::validation(format!("invalid refile: {error:?}")))?;
    Ok(id.to_owned())
}

fn refile_graph<'a>(
    vault: &LoadedVault,
    all_nodes: &'a [IndexedNode],
    affected: impl Iterator<Item = &'a IndexedNode>,
) -> Result<DomainState, CliError> {
    let mut by_id = HashMap::<&str, Option<&IndexedNode>>::new();
    for node in all_nodes {
        if let Some(id) = node.id.as_deref() {
            by_id
                .entry(id)
                .and_modify(|entry| *entry = None)
                .or_insert(Some(node));
        }
    }
    let mut visited = HashSet::new();
    let mut workflows = HashMap::new();
    let mut graph = Vec::new();
    for node in affected {
        let mut current = node.id.as_deref();
        while let Some(id) = current {
            if !visited.insert(id) {
                break;
            }
            let resolved = by_id.get(id).copied().flatten().ok_or_else(|| {
                CliError::validation(format!("missing or ambiguous refile ID: {id}"))
            })?;
            let workflow = match workflows.entry(resolved.path.as_str()) {
                Entry::Occupied(entry) => entry.into_mut(),
                Entry::Vacant(entry) => {
                    let source = vault
                        .source(&resolved.path)
                        .ok_or_else(|| CliError::io("refile source missing from vault snapshot"))?;
                    entry.insert(build_workflow_model(&parse(source).workflow)?.workflow)
                }
            };
            graph.push(domain_node(resolved, workflow)?);
            current = resolved.parent_id.as_deref();
        }
    }
    DomainState::new(graph)
        .map_err(|error| CliError::validation(format!("invalid refile graph: {error:?}")))
}

fn node_ref(node: &IndexedNode) -> Result<NodeRef, CliError> {
    parse_ref(node_id(node)?)
}

fn node_id(node: &IndexedNode) -> Result<&str, CliError> {
    node.id
        .as_deref()
        .ok_or_else(|| CliError::validation("refile headlines must have IDs"))
}

fn parse_ref(id: &str) -> Result<NodeRef, CliError> {
    NodeId::parse(id)
        .map(Into::into)
        .map_err(|error| CliError::validation(format!("invalid refile ID {id:?}: {error:?}")))
}

fn domain_node(node: &IndexedNode, workflow: &Workflow) -> Result<DomainNode, CliError> {
    let kind = EntityKind::parse(&node.kind)
        .ok_or_else(|| CliError::validation(format!("unsupported EXP_TYPE: {:?}", node.kind)))?;
    let state = node
        .keyword
        .as_deref()
        .and_then(|keyword| workflow.recognize(keyword));
    let entity_type = EntityType::new(kind, state)
        .map_err(|error| CliError::validation(format!("invalid refile entity type: {error:?}")))?;
    Ok(DomainNode {
        id: node_ref(node)?,
        title: node.title.clone(),
        entity_type,
        parent: node.parent_id.as_deref().map(parse_ref).transpose()?,
        archived: node.tags.iter().any(|tag| tag == "ARCHIVE"),
        rank: node.rank.clone(),
    })
}
