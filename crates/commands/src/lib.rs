//! Shared validated command planning, previews and coordinated execution for CLI and RPC adapters.

mod batch_history;
mod cache;
mod diff;
mod execute;
mod parent_graph;
mod plan;
mod preview;
mod spec;
mod validate;
mod vault;

use std::fmt;

use exponential_org::{EditError, WriteError};

pub use batch_history::{
    HistoryReplayFile, apply_report, ensure_batch_no_mixed_cross_file_move, history_report,
    merge_plan_history, parse_batch_specs, prepare_batch_item, record_offset_transforms,
    replay_history_files,
};
pub use cache::{SNAPSHOT_CACHE_MAX_FILES, SNAPSHOT_CACHE_MAX_SOURCE_BYTES, SnapshotCache};
pub use execute::{execute, move_error, response_files};
pub use parent_graph::validate_parent_graph;
pub use plan::{
    FilePlan, Plan, apply_plan_in_memory, is_cross_file_move, plan, plan_in_snapshot,
    precheck_spec, translate_offsets,
};
pub use preview::preview;
pub use spec::{
    COMMAND_METHODS, PlacementParam, Spec, is_command_method, parse_spec, parse_spec_map,
};
pub use vault::Snapshot;

pub const MAX_BODY_BYTES: usize = 32 * 1024;
pub const MAX_PREVIEW_BYTES: usize = 256 * 1024;
pub const MAX_BATCH_ITEMS: usize = 64;
pub const HISTORY_MAX_ENTRIES: usize = 200;
pub const HISTORY_MAX_BYTES: usize = 20 * 1024 * 1024;

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum CommandError {
    InvalidParams(String),
    Conflict(String),
    Unavailable(String),
    Io(String),
}

impl CommandError {
    pub fn invalid_params(message: impl Into<String>) -> Self {
        Self::InvalidParams(message.into())
    }

    pub fn conflict(message: impl Into<String>) -> Self {
        Self::Conflict(message.into())
    }

    pub fn unavailable(message: impl Into<String>) -> Self {
        Self::Unavailable(message.into())
    }

    pub fn io(message: impl Into<String>) -> Self {
        Self::Io(message.into())
    }

    pub fn message(&self) -> &str {
        match self {
            Self::InvalidParams(message)
            | Self::Conflict(message)
            | Self::Unavailable(message)
            | Self::Io(message) => message,
        }
    }
}

impl fmt::Display for CommandError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(self.message())
    }
}

impl std::error::Error for CommandError {}

pub enum ApplyError {
    Rejected(CommandError),
    Uncertain,
}

impl From<CommandError> for ApplyError {
    fn from(error: CommandError) -> Self {
        Self::Rejected(error)
    }
}

pub(crate) fn edit_error(error: EditError) -> CommandError {
    match error {
        EditError::StaleRevision | EditError::Ambiguous(_) | EditError::Unsupported(_) => {
            CommandError::conflict(error.to_string())
        }
        EditError::TargetNotFound | EditError::Invalid(_) => {
            CommandError::invalid_params(error.to_string())
        }
    }
}

pub fn write_error(error: WriteError) -> ApplyError {
    match error {
        WriteError::StaleRevision { .. }
        | WriteError::PendingMove { .. }
        | WriteError::PendingTransaction { .. } => {
            ApplyError::Rejected(CommandError::conflict(error.to_string()))
        }
        WriteError::UnsafeLockFile { .. } => {
            ApplyError::Rejected(CommandError::conflict(error.to_string()))
        }
        WriteError::SymlinkRefused { .. }
        | WriteError::NotRegularFile { .. }
        | WriteError::InvalidPath { .. }
        | WriteError::InvalidJournal { .. }
        | WriteError::UnsupportedMetadata { .. } => {
            ApplyError::Rejected(CommandError::io(error.to_string()))
        }
        WriteError::Io { .. } => ApplyError::Uncertain,
    }
}

pub fn contains_control(value: &str) -> bool {
    value.chars().any(char::is_control)
}

pub fn is_full_revision(value: &str) -> bool {
    let Some((hex, rest)) = value.split_once(" (") else {
        return false;
    };
    let Some(bytes) = rest.strip_suffix(" bytes)") else {
        return false;
    };
    let valid_hex = hex.len() == 64
        && hex
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'));
    let valid_len = !bytes.is_empty()
        && bytes.bytes().all(|byte| byte.is_ascii_digit())
        && bytes
            .parse::<u64>()
            .is_ok_and(|parsed| parsed.to_string() == bytes);
    valid_hex && valid_len
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_journal_is_rejected_not_uncertain() {
        let error = write_error(WriteError::InvalidJournal {
            path: std::path::PathBuf::from("vault.org"),
            reason: "image exceeds 64 MiB limit",
        });
        match error {
            ApplyError::Rejected(CommandError::Io(message)) => {
                assert!(message.contains("invalid write journal"));
                assert!(message.contains("image exceeds 64 MiB limit"));
            }
            ApplyError::Rejected(other) => panic!("unexpected rejection: {}", other.message()),
            ApplyError::Uncertain => panic!("invalid journal encoding must not be uncertain"),
        }
    }
}
