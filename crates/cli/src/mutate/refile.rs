use exponential_commands::CommandError;
use exponential_index::IndexedNode;
use exponential_org::{EditTarget, is_syncthing_conflict_copy, refile_subtree};

use crate::{exit::CliError, vault::LoadedVault};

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
    validate_graph(vault, moving, parent)?;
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
    moving: &IndexedNode,
    parent: &IndexedNode,
) -> Result<String, CliError> {
    let id = moving
        .id
        .as_deref()
        .ok_or_else(|| CliError::validation("refile headlines must have IDs"))?
        .to_owned();
    let all_nodes = vault
        .index()
        .all_nodes()
        .map_err(|error| vault.map_index_error(error))?;
    exponential_commands::validate_parent_graph(&all_nodes, moving, parent, |path| {
        vault.source(path)
    })
    .map_err(|error| match error {
        CommandError::Io(message) => CliError::io(message),
        other => CliError::validation(other.message().to_owned()),
    })?;
    Ok(id)
}
