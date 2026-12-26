mod execute;
mod plan;
mod preview;
mod spec;
mod validate;
mod vault;

pub(crate) use execute::{execute, move_error, response_files};
pub(crate) use plan::{
    Plan, apply_plan_in_memory, is_cross_file_move, plan, plan_in_snapshot, precheck_spec,
    translate_offsets,
};
pub(crate) use preview::preview;
pub(crate) use spec::{COMMAND_METHODS, is_command_method, parse_spec, parse_spec_map};
pub(crate) use vault::Snapshot;

use super::{RETRY_CONFLICT, contains_control};
use crate::RpcError;
use crate::changes::validate_label;

pub(crate) fn unavailable_message(message: String) -> RpcError {
    RpcError::new(-32006, message)
}

pub(crate) fn conflict(message: impl Into<String>) -> RpcError {
    RpcError::new(super::REVISION_CONFLICT, message)
}

pub(crate) fn retry_scope_error() -> RpcError {
    RpcError::new(
        RETRY_CONFLICT,
        "retry scope does not match; inspect the vault before submitting a new mutation",
    )
}

pub(crate) fn validate_envelope(
    retry_scope: &str,
    retry_key: &str,
    actor_label: Option<&str>,
) -> Result<(), RpcError> {
    validate_label(retry_key, "retry_key")?;
    if contains_control(retry_key) || retry_key.len() > 128 {
        return Err(RpcError::invalid_params(
            "retry_key must not contain control characters",
        ));
    }
    if retry_scope.trim().is_empty() || contains_control(retry_scope) || retry_scope.len() > 256 {
        return Err(RpcError::invalid_params("invalid retry_scope"));
    }
    if let Some(label) = actor_label {
        validate_label(label, "actor_label")?;
        if contains_control(label) {
            return Err(RpcError::invalid_params(
                "actor_label must not contain control characters",
            ));
        }
    }
    Ok(())
}
