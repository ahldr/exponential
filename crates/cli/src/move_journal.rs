use std::{ffi::OsString, io::Write, path::Path};

use exponential_org::{
    FileRevision, MoveError, MoveRecovery, PendingMove, WriteCoordinator, WriteError, read_revision,
};

use crate::exit::CliError;

fn write_coordinator(path: &Path) -> Result<WriteCoordinator, CliError> {
    crate::coord::ensure_private_directory(path)?;
    let canonical = std::fs::canonicalize(path).map_err(|error| {
        CliError::io(format!(
            "cannot resolve coordination directory {}: {error}",
            path.display()
        ))
    })?;
    let supplied = std::path::absolute(path).map_err(|error| {
        CliError::io(format!(
            "cannot resolve coordination directory {}: {error}",
            path.display()
        ))
    })?;
    Ok(WriteCoordinator::new(canonical).with_move_sync_dir(supplied))
}

fn coordinator(path: &Path) -> Result<WriteCoordinator, CliError> {
    if !path.is_dir() {
        return Err(CliError::validation(format!(
            "coordination directory {} must already exist",
            path.display()
        )));
    }
    let coordinator = write_coordinator(path)?;
    coordinator.validate_move_directory().map_err(move_error)?;
    Ok(coordinator)
}

pub(crate) fn move_error(error: MoveError) -> CliError {
    let message = error.to_string();
    if error.outcome_uncertain() {
        return CliError::uncertain(message);
    }
    match error {
        MoveError::Conflict { .. }
        | MoveError::Write(WriteError::StaleRevision { .. })
        | MoveError::Write(WriteError::PendingMove { .. })
        | MoveError::Write(WriteError::PendingTransaction { .. })
        | MoveError::Write(WriteError::InvalidJournal { .. })
        | MoveError::Write(WriteError::UnsafeLockFile { .. }) => CliError::conflict(message),
        MoveError::Edit(_) | MoveError::InvalidInput(_) | MoveError::InvalidJournal => {
            CliError::validation(message)
        }
        MoveError::Write(WriteError::Io { .. }) | MoveError::Io { .. } => {
            CliError::uncertain(message)
        }
        MoveError::Uncertain(_) => CliError::uncertain(message),
        _ => CliError::io(message),
    }
}

fn write_hex(writer: &mut impl Write, label: &str, bytes: &[u8]) -> Result<(), CliError> {
    write!(writer, "{label}: ").map_err(output_error)?;
    for byte in bytes {
        write!(writer, "{byte:02x}").map_err(output_error)?;
    }
    writeln!(writer).map_err(output_error)
}

fn output_error(error: std::io::Error) -> CliError {
    CliError::io(format!("cannot display move journal: {error}"))
}

pub fn inspect(args: &[OsString], writer: &mut impl Write) -> Result<(), CliError> {
    let coordinator = coordinator(Path::new(&args[0]))?;
    let Some(pending) = coordinator.pending_move_snapshot().map_err(move_error)? else {
        return writeln!(writer, "No pending move").map_err(output_error);
    };
    display_pending(pending, writer)
}

pub fn inspect_legacy(args: &[OsString], writer: &mut impl Write) -> Result<(), CliError> {
    let coordinator = write_coordinator(Path::new(&args[0]))?;
    let pending = coordinator
        .inspect_move_for_adoption()
        .map_err(move_error)?;
    display_pending(pending, writer)
}

fn display_pending(pending: PendingMove, writer: &mut impl Write) -> Result<(), CliError> {
    writeln!(writer, "journal revision: {}", pending.revision).map_err(output_error)?;
    let journal = pending.journal;
    for (label, path, before, after) in [
        (
            "source",
            &journal.source,
            &journal.source_before,
            &journal.source_after,
        ),
        (
            "destination",
            &journal.destination,
            &journal.destination_before,
            &journal.destination_after,
        ),
    ] {
        writeln!(writer, "{label} path: {path:?}").map_err(output_error)?;
        match read_revision(path) {
            Ok(snapshot) => writeln!(writer, "{label} revision: {}", snapshot.revision),
            Err(error) => writeln!(writer, "{label} revision unavailable: {error}"),
        }
        .map_err(output_error)?;
        write_hex(writer, &format!("{label} before hex"), before)?;
        write_hex(writer, &format!("{label} after hex"), after)?;
    }
    Ok(())
}

pub fn adopt(args: &[OsString], writer: &mut impl Write) -> Result<(), CliError> {
    if args[4] != "--confirm" {
        return Err(CliError::usage("move-adopt requires --confirm"));
    }
    let coordinator = write_coordinator(Path::new(&args[0]))?;
    let pending = coordinator
        .inspect_move_for_adoption()
        .map_err(move_error)?;
    let token = args[1]
        .to_str()
        .ok_or_else(|| CliError::validation("revision must be UTF-8"))?;
    if pending.revision.to_string() != token {
        return Err(CliError::conflict("move journal changed; inspect again"));
    }
    coordinator
        .adopt_move_directory(pending.revision, Path::new(&args[2]), Path::new(&args[3]))
        .map_err(move_error)?;
    writeln!(
        writer,
        "Coordination directory adopted; journal and staging retained"
    )
    .map_err(output_error)
}

pub fn recover(args: &[OsString], writer: &mut impl Write) -> Result<(), CliError> {
    let coordinator = coordinator(Path::new(&args[0]))?;
    let recovered = coordinator.recover_established_move().map_err(move_error)?;
    writeln!(
        writer,
        "{}",
        match recovered {
            MoveRecovery::JournalReplayed =>
                "Move recovered; journal retained for explicit acknowledgement",
            MoveRecovery::StagingRemoved =>
                "Removed unpublished staging file; no published journal",
            MoveRecovery::Nothing => "No published move to recover",
        }
    )
    .map_err(output_error)
}

fn checked_revision(path: &Path, expected: &str) -> Result<FileRevision, CliError> {
    let snapshot = read_revision(path).map_err(|error| {
        CliError::conflict(format!("cannot recheck {}: {error}", path.display()))
    })?;
    if snapshot.revision.to_string() != expected {
        return Err(CliError::conflict(format!(
            "{} changed; inspect the move again",
            path.display()
        )));
    }
    Ok(snapshot.revision)
}

pub fn acknowledge(args: &[OsString], writer: &mut impl Write) -> Result<(), CliError> {
    let coordinator = coordinator(Path::new(&args[0]))?;
    let pending = coordinator
        .pending_move_snapshot()
        .map_err(move_error)?
        .ok_or_else(|| CliError::conflict("no pending move; inspect again"))?;
    let token = |index: usize| {
        args[index]
            .to_str()
            .ok_or_else(|| CliError::validation("revision must be UTF-8"))
    };
    if pending.revision.to_string() != token(1)? {
        return Err(CliError::conflict("move journal changed; inspect again"));
    }
    let journal = pending.journal;
    let source = checked_revision(&journal.source, token(2)?)?;
    let destination = checked_revision(&journal.destination, token(3)?)?;
    if !coordinator
        .acknowledge_established_move(&journal, pending.revision, source, destination)
        .map_err(move_error)?
    {
        return Err(CliError::conflict(
            "move journal disappeared; inspect again",
        ));
    }
    writeln!(writer, "Move journal acknowledged").map_err(output_error)
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::{
        fs,
        os::unix::fs::{PermissionsExt, symlink},
    };

    #[test]
    fn classifies_uncertain_move_failures_and_pre_write_conflicts() {
        let uncertain = move_error(MoveError::Uncertain(Box::new(MoveError::Conflict {
            path: std::path::PathBuf::from("destination.org"),
        })));
        assert_eq!(uncertain.status(), crate::exit::ExitStatus::Io);
        assert!(uncertain.outcome_uncertain());

        let conflict = move_error(MoveError::Conflict {
            path: std::path::PathBuf::from("destination.org"),
        });
        assert_eq!(conflict.status(), crate::exit::ExitStatus::Conflict);
        assert!(!conflict.outcome_uncertain());

        let pending = move_error(MoveError::Write(WriteError::PendingMove {
            path: std::path::PathBuf::from("move.journal"),
        }));
        assert_eq!(pending.status(), crate::exit::ExitStatus::Conflict);
        assert!(!pending.outcome_uncertain());

        let invalid_journal = move_error(MoveError::Write(WriteError::InvalidJournal {
            path: std::path::PathBuf::from("vault.org"),
            reason: "image exceeds 64 MiB limit",
        }));
        assert_eq!(invalid_journal.status(), crate::exit::ExitStatus::Conflict);
        assert!(!invalid_journal.outcome_uncertain());
    }

    #[test]
    fn keeps_symlink_components_in_coordinator_path() {
        let root =
            std::env::temp_dir().join(format!("exp-coordinator-path-{}", std::process::id()));
        fs::create_dir(&root).unwrap();
        let state = root.join("state");
        fs::create_dir(&state).unwrap();
        fs::set_permissions(&state, fs::Permissions::from_mode(0o700)).unwrap();
        fs::write(
            state.join("move-coordinator"),
            b"exponential move coordination v1\n",
        )
        .unwrap();
        let link = root.join("link");
        symlink(&state, &link).unwrap();
        assert_eq!(
            coordinator(&link).unwrap(),
            WriteCoordinator::new(fs::canonicalize(&state).unwrap())
                .with_move_sync_dir(std::path::absolute(&link).unwrap())
        );
        fs::remove_dir_all(&root).unwrap();
    }
}
