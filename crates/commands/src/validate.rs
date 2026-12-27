use std::collections::{BTreeMap, HashSet};

use exponential_core::{
    Command, MAX_EFFORT_BYTES, MAX_RANK_BYTES, NodeId, NodeRef, reserved_property_name,
    valid_effort, valid_energy, valid_managed_property_value, valid_rank,
};

use crate::{CommandError, contains_control, is_full_revision};

use super::spec::Spec;

pub(super) fn validate_title(spec: &Spec) -> Result<(), CommandError> {
    if let Spec::EditTitle { id, title, .. } = spec {
        validate_id_field(id)?;
        validate_title_value(title)?;
    }
    Ok(())
}

pub(super) fn validate_single_revision(revision: &str) -> Result<(), CommandError> {
    if !is_full_revision(revision) {
        return Err(CommandError::invalid_params("expected full file revision"));
    }
    Ok(())
}

pub(super) fn validate_expected_revisions(
    map: &BTreeMap<String, String>,
) -> Result<(), CommandError> {
    if map.is_empty() || map.len() > 8 {
        return Err(CommandError::invalid_params(
            "expected_revisions must contain 1 to 8 files",
        ));
    }
    for (path, revision) in map {
        validate_path_field(path)?;
        validate_single_revision(revision)?;
    }
    Ok(())
}

pub(super) fn validate_path_field(path: &str) -> Result<(), CommandError> {
    if path.is_empty()
        || path.len() > 1024
        || path.starts_with('/')
        || path.split('/').any(|part| {
            part.is_empty()
                || part == "."
                || part == ".."
                || part.contains('\\')
                || part.contains('\0')
        })
    {
        return Err(CommandError::invalid_params(
            "path must be a vault-relative .org path",
        ));
    }
    Ok(())
}

pub(super) fn validate_state_name(state: &str) -> Result<(), CommandError> {
    if state.is_empty()
        || state.len() > 64
        || state.trim() != state
        || state.chars().any(|ch| {
            ch.is_control() || ch.is_whitespace() || matches!(ch, '|' | '(' | ')' | '[' | ']')
        })
    {
        return Err(CommandError::invalid_params("invalid workflow state name"));
    }
    Ok(())
}

pub(super) fn validate_title_value(title: &str) -> Result<(), CommandError> {
    if title.len() > 4096 || title.trim() != title || title.chars().any(char::is_control) {
        return Err(CommandError::invalid_params(
            "title must be trimmed, within 4096 bytes and contain no control characters",
        ));
    }
    Command::EditTitle {
        target: NodeRef::Provisional(exponential_core::ProvisionalId::new(0)),
        title: title.to_owned(),
    }
    .validate()
    .map_err(|error| CommandError::invalid_params(format!("invalid title: {error:?}")))?;
    Ok(())
}

pub(super) fn validate_id_field(id: &str) -> Result<(), CommandError> {
    if id.len() > 256 || id.trim() != id || contains_control(id) {
        return Err(CommandError::invalid_params(
            "id must be trimmed, within 256 bytes and contain no control characters",
        ));
    }
    NodeId::parse(id).map_err(|_| CommandError::invalid_params("expected node ID"))?;
    Ok(())
}

pub(super) fn validate_generated_id(id: &str) -> Result<(), CommandError> {
    validate_id_field(id)?;
    let parsed = uuid::Uuid::parse_str(id)
        .map_err(|_| CommandError::invalid_params("id must be a canonical UUIDv7"))?;
    if parsed.get_version_num() != 7 || parsed.hyphenated().to_string() != id {
        return Err(CommandError::invalid_params(
            "id must be a canonical UUIDv7",
        ));
    }
    Ok(())
}

pub(super) fn validate_tags(tags: &[String]) -> Result<(), CommandError> {
    if tags.len() > 64 {
        return Err(CommandError::invalid_params("at most 64 tags"));
    }
    let mut total = 0usize;
    let mut seen = HashSet::new();
    for tag in tags {
        total += tag.len();
        if tag.is_empty()
            || tag.len() > 128
            || !seen.insert(tag.as_str())
            || !tag
                .chars()
                .all(|ch| ch.is_alphanumeric() || matches!(ch, '_' | '@' | '#' | '%'))
        {
            return Err(CommandError::invalid_params(
                "invalid, duplicate or oversized tag",
            ));
        }
    }
    if total > 4096 {
        return Err(CommandError::invalid_params("tags exceed byte limit"));
    }
    Ok(())
}

pub(super) fn validate_timestamp_field(timestamp: &str) -> Result<(), CommandError> {
    if timestamp.is_empty()
        || timestamp.len() > 256
        || timestamp.trim() != timestamp
        || timestamp.contains(['\r', '\n', '\0'])
    {
        return Err(CommandError::invalid_params("invalid planning timestamp"));
    }
    Ok(())
}

pub(super) fn validate_rank(rank: &str) -> Result<(), CommandError> {
    if !valid_rank(rank) {
        return Err(CommandError::invalid_params(format!(
            "rank must be 1-{MAX_RANK_BYTES} ASCII alphanumeric bytes"
        )));
    }
    Ok(())
}

pub(super) fn validate_effort(effort: &str) -> Result<(), CommandError> {
    if !valid_effort(effort) {
        return Err(CommandError::invalid_params(format!(
            "effort must be H:MM within {MAX_EFFORT_BYTES} bytes"
        )));
    }
    Ok(())
}

pub(super) fn validate_energy(energy: &str) -> Result<(), CommandError> {
    if !valid_energy(energy) {
        return Err(CommandError::invalid_params(
            "energy must be low, medium or high",
        ));
    }
    Ok(())
}

pub(super) fn validate_property(name: &str, value: &str) -> Result<(), CommandError> {
    if reserved_property_name(name) || name.eq_ignore_ascii_case("EXP_TEMPLATE") {
        return Err(CommandError::invalid_params(format!(
            "property {name} is reserved"
        )));
    }
    if !valid_managed_property_value(name, value) {
        return Err(CommandError::invalid_params(format!(
            "invalid value for managed property {name}"
        )));
    }
    Ok(())
}
