use std::{
    collections::{HashMap, HashSet, hash_map::Entry},
    ffi::OsString,
    io::Write,
    path::Path,
};

use exponential_core::{
    Command, DomainNode, DomainState, EntityKind, EntityType, NodeId, NodeRef, Workflow, apply,
};
use exponential_index::IndexedNode;
use exponential_org::{
    EditTarget, FileRevision, MoveEndpoint, WriteCoordinator, is_syncthing_conflict_copy, parse,
    refile_subtree,
};
use serde::Serialize;

use crate::{
    exit::CliError,
    move_journal::move_error,
    output::{self, OutputFormat},
    vault::LoadedVault,
};

use super::{build_workflow_model, check_revision, open_for_write, text_arg};

#[derive(Serialize)]
pub struct MoveReport {
    id: String,
    source_path: String,
    source_revision: String,
    destination_path: String,
    destination_revision: String,
    journal_retained: bool,
}

pub fn run_move(args: &[OsString]) -> Result<MoveReport, CliError> {
    let lock_dir = Path::new(&args[1]);
    let (root, _, vault) = open_for_write(Path::new(&args[0]), lock_dir)?;
    let moving = vault.resolve_node(text_arg(args, 2)?)?;
    let parent = vault.resolve_node(text_arg(args, 4)?)?;
    if moving.path == parent.path {
        return Err(CliError::validation(
            "move requires different files; use refile within a file",
        ));
    }
    validate_pair(&moving, &parent)?;
    let source = vault
        .source(&moving.path)
        .ok_or_else(|| CliError::io("move source missing from vault snapshot"))?;
    let destination = vault
        .source(&parent.path)
        .ok_or_else(|| CliError::io("move destination missing from vault snapshot"))?;
    let source_revision = FileRevision::from_bytes(source.as_bytes());
    let destination_revision = FileRevision::from_bytes(destination.as_bytes());
    check_revision(&moving.path, source_revision, text_arg(args, 3)?)?;
    check_revision(&parent.path, destination_revision, text_arg(args, 5)?)?;
    let id = validate_graph(&vault, source, &moving, &parent)?;

    let revisions = WriteCoordinator::new(lock_dir)
        .move_subtree_checked_with_metadata_guard(
            MoveEndpoint {
                path: &root.join(&moving.path),
                revision: source_revision,
                target: EditTarget::HeadlineAt(moving.byte_start),
            },
            MoveEndpoint {
                path: &root.join(&parent.path),
                revision: destination_revision,
                target: EditTarget::HeadlineAt(parent.byte_start),
            },
        )
        .map_err(move_error)?;
    Ok(MoveReport {
        id,
        source_path: moving.path,
        source_revision: revisions.source.to_string(),
        destination_path: parent.path,
        destination_revision: revisions.destination.to_string(),
        journal_retained: true,
    })
}

pub fn write_move_result(
    writer: &mut impl Write,
    format: OutputFormat,
    lock_dir: &std::ffi::OsStr,
    report: &MoveReport,
) -> Result<(), CliError> {
    let result = match format {
        OutputFormat::Human => writeln!(
            writer,
            "Moved {} from {:?} (revision {}) to {:?} (revision {}). Journal retained in {:?}.",
            report.id,
            report.source_path,
            report.source_revision,
            report.destination_path,
            report.destination_revision,
            lock_dir
        )
        .map_err(|error| CliError::io(format!("cannot report move: {error}"))),
        OutputFormat::Json => output::write_success(writer, "move", report),
    };
    result
        .and_then(|()| writer.flush().map_err(|error| CliError::io(error.to_string())))
        .map_err(|error| {
            CliError::committed_output(format!(
                "move committed from {:?} to {:?}; journal retained in {:?}; output failed: {}; inspect before retrying",
                report.source_path, report.destination_path, lock_dir, error.message()
            ))
        })
}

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

fn validate_pair(moving: &IndexedNode, parent: &IndexedNode) -> Result<(), CliError> {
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

fn validate_graph(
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
