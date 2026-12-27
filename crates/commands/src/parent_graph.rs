use std::collections::{HashMap, HashSet, hash_map::Entry};

use exponential_core::{
    Command, DomainNode, DomainState, EntityKind, EntityType, NodeId, NodeRef, Workflow, apply,
};
use exponential_index::IndexedNode;
use exponential_org::parse;

use crate::CommandError;
use crate::vault::workflow_states;

pub fn validate_parent_graph<'a>(
    all_nodes: &[IndexedNode],
    moving: &IndexedNode,
    parent: &IndexedNode,
    source_for: impl Fn(&str) -> Option<&'a str>,
) -> Result<(), CommandError> {
    let id = node_id(moving)?;
    let target = parse_ref(id)?;
    let destination = node_ref(parent)?;
    let source = source_for(&moving.path)
        .ok_or_else(|| CommandError::io("refile source missing from vault snapshot"))?;
    let doc = parse(source);
    let root = doc
        .headlines
        .iter()
        .find(|headline| headline.source.span().start == moving.byte_start)
        .ok_or_else(|| CommandError::io("refile target missing from parsed source"))?;
    let span = root.subtree.span();
    let workflow = workflow_states(source)?.0;
    let affected: Vec<&IndexedNode> = all_nodes
        .iter()
        .filter(|node| {
            node.path == moving.path && node.level > 0 && span.contains(&node.byte_start)
        })
        .chain(std::iter::once(parent))
        .collect();
    let mut domain = refile_graph(all_nodes, &affected, &source_for)?;
    apply(
        &mut domain,
        &workflow,
        Command::SetParent {
            target,
            parent: Some(destination),
        },
    )
    .map_err(|error| CommandError::invalid_params(format!("invalid refile: {error:?}")))?;
    Ok(())
}

fn refile_graph<'s>(
    all_nodes: &[IndexedNode],
    affected: &[&IndexedNode],
    source_for: &impl Fn(&str) -> Option<&'s str>,
) -> Result<DomainState, CommandError> {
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
                CommandError::invalid_params(format!("missing or ambiguous refile ID: {id}"))
            })?;
            let workflow = match workflows.entry(resolved.path.as_str()) {
                Entry::Occupied(entry) => entry.into_mut(),
                Entry::Vacant(entry) => {
                    let source = source_for(&resolved.path).ok_or_else(|| {
                        CommandError::io("refile source missing from vault snapshot")
                    })?;
                    entry.insert(workflow_states(source)?.0)
                }
            };
            graph.push(domain_node(resolved, workflow)?);
            current = resolved.parent_id.as_deref();
        }
    }
    DomainState::new(graph)
        .map_err(|error| CommandError::invalid_params(format!("invalid refile graph: {error:?}")))
}

fn node_ref(node: &IndexedNode) -> Result<NodeRef, CommandError> {
    parse_ref(node_id(node)?)
}

fn node_id(node: &IndexedNode) -> Result<&str, CommandError> {
    node.id
        .as_deref()
        .ok_or_else(|| CommandError::invalid_params("refile headlines must have IDs"))
}

fn parse_ref(id: &str) -> Result<NodeRef, CommandError> {
    NodeId::parse(id).map(Into::into).map_err(|error| {
        CommandError::invalid_params(format!("invalid refile ID {id:?}: {error:?}"))
    })
}

fn domain_node(node: &IndexedNode, workflow: &Workflow) -> Result<DomainNode, CommandError> {
    let kind = EntityKind::parse(&node.kind).ok_or_else(|| {
        CommandError::invalid_params(format!("unsupported EXP_TYPE: {:?}", node.kind))
    })?;
    let state = node
        .keyword
        .as_deref()
        .and_then(|keyword| workflow.recognize(keyword));
    let entity_type = EntityType::new(kind, state).map_err(|error| {
        CommandError::invalid_params(format!("invalid refile entity type: {error:?}"))
    })?;
    Ok(DomainNode {
        id: node_ref(node)?,
        title: node.title.clone(),
        entity_type,
        parent: node.parent_id.as_deref().map(parse_ref).transpose()?,
        archived: node.tags.iter().any(|tag| tag == "ARCHIVE"),
        rank: node.rank.clone(),
    })
}
