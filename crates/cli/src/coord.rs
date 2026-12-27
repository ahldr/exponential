use std::fs;
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};

use exponential_org::{WriteCoordinator, WriteError, WriterGuard};

use crate::{exit::CliError, history::History};

pub(crate) fn resolve_write_dirs(
    vault: &Path,
    lock_dir: &Path,
) -> Result<(PathBuf, PathBuf), CliError> {
    let canonical_vault = fs::canonicalize(vault).map_err(|error| {
        CliError::io(format!("cannot resolve vault {}: {error}", vault.display()))
    })?;
    let canonical_locks = fs::canonicalize(lock_dir).map_err(|error| {
        CliError::io(format!(
            "cannot resolve lock directory {}: {error}",
            lock_dir.display()
        ))
    })?;
    let metadata = fs::metadata(&canonical_locks).map_err(|error| {
        CliError::io(format!(
            "cannot inspect coordination directory {}: {error}",
            canonical_locks.display()
        ))
    })?;
    if !canonical_locks.is_dir()
        || canonical_locks.starts_with(&canonical_vault)
        || metadata.permissions().mode() & 0o077 != 0
    {
        return Err(CliError::validation(
            "coordination directory must be a private directory outside the vault",
        ));
    }
    Ok((canonical_vault, canonical_locks))
}

pub(crate) fn ensure_private_directory(path: &Path) -> Result<(), CliError> {
    let metadata = fs::metadata(path).map_err(|error| {
        CliError::io(format!(
            "cannot inspect coordination directory {}: {error}",
            path.display()
        ))
    })?;
    if !metadata.is_dir() || metadata.permissions().mode() & 0o077 != 0 {
        return Err(CliError::validation(
            "coordination directory must be private",
        ));
    }
    Ok(())
}

pub(crate) fn lock_writer<'a>(
    coordinator: &'a WriteCoordinator,
    vault_root: &Path,
    lock_dir: &Path,
) -> Result<WriterGuard<'a>, CliError> {
    let guard = coordinator.lock_writer().map_err(write_error)?;
    let journal = lock_dir.join("write.journal");
    let had_pending_write_journal = match fs::symlink_metadata(&journal) {
        Ok(_) => true,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => false,
        Err(error) => {
            return Err(CliError::io(format!(
                "cannot inspect write journal {}: {error}",
                journal.display()
            )));
        }
    };
    coordinator
        .recover_pending_batch_write_locked(&guard)
        .map_err(write_error)?;
    if had_pending_write_journal {
        let mut history = History::open(lock_dir, vault_root)?;
        history.reconcile_recovered_step(vault_root)?;
    }
    coordinator
        .ensure_no_pending_move_locked(&guard)
        .map_err(write_error)?;
    Ok(guard)
}

pub(crate) fn write_error(error: WriteError) -> CliError {
    match error {
        WriteError::StaleRevision { .. }
        | WriteError::PendingMove { .. }
        | WriteError::PendingTransaction { .. }
        | WriteError::InvalidPath { .. }
        | WriteError::InvalidJournal { .. }
        | WriteError::SymlinkRefused { .. }
        | WriteError::NotRegularFile { .. }
        | WriteError::UnsafeLockFile { .. } => CliError::conflict(error.to_string()),
        WriteError::Io { .. } => CliError::uncertain(error.to_string()),
        WriteError::UnsupportedMetadata { .. } => CliError::io(error.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    #[test]
    fn invalid_journal_is_conflict_not_uncertain() {
        let error = write_error(WriteError::InvalidJournal {
            path: PathBuf::from("/vault/a.org"),
            reason: "image exceeds 64 MiB limit",
        });
        assert_eq!(error.status(), crate::exit::ExitStatus::Conflict);
        assert!(!error.outcome_uncertain());
        assert!(error.message().contains("invalid write journal"));
        assert!(error.message().contains("image exceeds 64 MiB limit"));
    }
}
