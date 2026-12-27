use std::collections::BTreeMap;

use exponential_commands::{ApplyError as SharedApplyError, CommandError};
use exponential_index::VaultConfig;
use exponential_org::{FileRevision, MoveError, WriteCoordinator, WriterGuard};
use serde_json::Value;

use super::{ApplyError, RETRY_CONFLICT};
use crate::RpcError;
use crate::changes::validate_label;

pub(crate) use exponential_commands::{
    COMMAND_METHODS, Plan, Spec, is_command_method, parse_spec, parse_spec_map, response_files,
};

impl From<CommandError> for RpcError {
    fn from(error: CommandError) -> Self {
        match error {
            CommandError::InvalidParams(message) => RpcError::invalid_params(message),
            CommandError::Conflict(message) => RpcError::new(super::REVISION_CONFLICT, message),
            CommandError::Unavailable(message) => RpcError::new(-32006, message),
            CommandError::Io(message) => RpcError::new(super::REVISION_CONFLICT, message),
        }
    }
}

pub(crate) struct Snapshot(exponential_commands::Snapshot);

impl Snapshot {
    pub(crate) fn load(vault: &VaultConfig) -> Result<Self, RpcError> {
        exponential_commands::Snapshot::load(vault)
            .map(Self)
            .map_err(Into::into)
    }

    pub(crate) fn base_revisions(&self) -> BTreeMap<String, FileRevision> {
        self.0.base_revisions()
    }
}

pub(crate) fn plan(vault: &VaultConfig, spec: &Spec) -> Result<Plan, RpcError> {
    exponential_commands::plan(vault, spec).map_err(Into::into)
}

pub(crate) fn plan_in_snapshot(
    snapshot: &Snapshot,
    spec: &Spec,
    base: &BTreeMap<String, FileRevision>,
) -> Result<Plan, RpcError> {
    exponential_commands::plan_in_snapshot(&snapshot.0, spec, base).map_err(Into::into)
}

pub(crate) fn preview(vault: &VaultConfig, spec: &Spec) -> Result<Value, RpcError> {
    exponential_commands::preview(vault, spec).map_err(Into::into)
}

pub(crate) fn precheck_spec(
    snapshot: &Snapshot,
    base: &BTreeMap<String, FileRevision>,
    spec: &Spec,
) -> Result<(), RpcError> {
    exponential_commands::precheck_spec(&snapshot.0, base, spec).map_err(Into::into)
}

pub(crate) fn translate_offsets(
    snapshot: &Snapshot,
    base: &BTreeMap<String, FileRevision>,
    spec: &mut Spec,
    transforms: &BTreeMap<String, Vec<(String, String)>>,
) -> Result<(), RpcError> {
    exponential_commands::translate_offsets(&snapshot.0, base, spec, transforms).map_err(Into::into)
}

pub(crate) fn is_cross_file_move(snapshot: &Snapshot, spec: &Spec) -> bool {
    exponential_commands::is_cross_file_move(&snapshot.0, spec)
}

pub(crate) fn apply_plan_in_memory(snapshot: &mut Snapshot, plan: &Plan) -> Result<(), RpcError> {
    exponential_commands::apply_plan_in_memory(&mut snapshot.0, plan).map_err(Into::into)
}

pub(crate) fn execute(
    plan: &mut Plan,
    coordinator: &WriteCoordinator,
    vault: &VaultConfig,
    writer: &WriterGuard<'_>,
) -> Result<(), ApplyError> {
    exponential_commands::execute(plan, coordinator, vault, writer).map_err(map_apply)
}

pub(crate) fn move_error(error: MoveError) -> ApplyError {
    map_apply(exponential_commands::move_error(error))
}

fn map_apply(error: SharedApplyError) -> ApplyError {
    match error {
        SharedApplyError::Rejected(error) => ApplyError::Rejected(error.into()),
        SharedApplyError::Uncertain => ApplyError::Uncertain,
    }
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
    if exponential_commands::contains_control(retry_key) || retry_key.len() > 128 {
        return Err(RpcError::invalid_params(
            "retry_key must not contain control characters",
        ));
    }
    if retry_scope.trim().is_empty()
        || exponential_commands::contains_control(retry_scope)
        || retry_scope.len() > 256
    {
        return Err(RpcError::invalid_params("invalid retry_scope"));
    }
    if let Some(label) = actor_label {
        validate_label(label, "actor_label")?;
        if exponential_commands::contains_control(label) {
            return Err(RpcError::invalid_params(
                "actor_label must not contain control characters",
            ));
        }
    }
    Ok(())
}
