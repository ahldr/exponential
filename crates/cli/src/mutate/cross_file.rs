use std::{
    ffi::OsString,
    fs,
    io::Write,
    path::{Path, PathBuf},
};

use exponential_org::{EditTarget, FileRevision, MoveEndpoint, MoveRevisions, WriteCoordinator};
use serde::Serialize;

use super::{
    check_revision,
    refile::{validate_graph, validate_pair},
    text_arg,
};
use crate::{
    exit::CliError,
    files::FilesRequest,
    history::{History, RecordedFile, RecordedMove},
    move_journal::move_error,
    output::{self, OutputFormat},
    vault::LoadedVault,
};

#[derive(Serialize)]
pub struct MoveReport {
    id: String,
    source_path: String,
    source_revision: String,
    destination_path: String,
    destination_revision: String,
    journal_retained: bool,
    actor: &'static str,
    actor_label: Option<&'static str>,
}

pub fn run_move(args: &[OsString], excludes: &[PathBuf]) -> Result<MoveReport, CliError> {
    let lock_dir = Path::new(&args[1]);
    let (root, canonical_locks) = crate::coord::resolve_write_dirs(Path::new(&args[0]), lock_dir)?;
    let supplied_sync = std::path::absolute(lock_dir).map_err(|error| {
        CliError::io(format!(
            "cannot resolve lock directory {}: {error}",
            lock_dir.display()
        ))
    })?;
    let coordinator = WriteCoordinator::new(&canonical_locks)
        .with_move_sync_dir(supplied_sync)
        .with_vault_root(&root);
    let writer = crate::coord::lock_writer(&coordinator, &root, &canonical_locks)?;
    let vault = LoadedVault::open_for_mutation(&FilesRequest {
        vault: root.clone(),
        excludes: excludes.to_vec(),
    })?;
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

    let mut history = History::open(&canonical_locks, &root)?;
    let revisions = coordinator
        .move_subtree_checked_with_metadata_guard_locked(
            &writer,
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
    let source_after = fs::read_to_string(root.join(&moving.path)).map_err(|error| {
        CliError::uncertain(format!(
            "move committed but source could not be read for history: {error}; inspect before retrying"
        ))
    })?;
    let destination_after = fs::read_to_string(root.join(&parent.path)).map_err(|error| {
        CliError::uncertain(format!(
            "move committed but destination could not be read for history: {error}; inspect before retrying"
        ))
    })?;
    let (files, move_operation) = recorded_move_files(
        moving.path.clone(),
        parent.path.clone(),
        source.to_owned(),
        destination.to_owned(),
        source_after,
        destination_after,
        source_revision,
        destination_revision,
        revisions,
    )
    .map_err(|message| {
        CliError::uncertain(format!(
            "move committed but history could not be recorded: {message}; inspect before retrying"
        ))
    })?;
    if let Err(error) = history.record(files, Some(move_operation)) {
        return Err(CliError::uncertain(format!(
            "move committed but history could not be saved: {}; inspect before retrying",
            error.message()
        )));
    }
    Ok(MoveReport {
        id,
        source_path: moving.path,
        source_revision: revisions.source.to_string(),
        destination_path: parent.path,
        destination_revision: revisions.destination.to_string(),
        journal_retained: true,
        actor: "exp-cli",
        actor_label: None,
    })
}

#[allow(clippy::too_many_arguments)]
fn recorded_move_files(
    moving_path: String,
    parent_path: String,
    source_before: String,
    destination_before: String,
    source_after: String,
    destination_after: String,
    source_revision: FileRevision,
    destination_revision: FileRevision,
    revisions: MoveRevisions,
) -> Result<(Vec<RecordedFile>, RecordedMove), String> {
    let read_source_revision = FileRevision::from_bytes(source_after.as_bytes());
    let read_destination_revision = FileRevision::from_bytes(destination_after.as_bytes());
    if read_source_revision != revisions.source {
        return Err(format!(
            "source read after move has revision {read_source_revision}, expected {}",
            revisions.source
        ));
    }
    if read_destination_revision != revisions.destination {
        return Err(format!(
            "destination read after move has revision {read_destination_revision}, expected {}",
            revisions.destination
        ));
    }
    let files = vec![
        RecordedFile::new(
            moving_path.clone(),
            source_before,
            source_after,
            source_revision,
            read_source_revision,
        ),
        RecordedFile::new(
            parent_path.clone(),
            destination_before,
            destination_after,
            destination_revision,
            read_destination_revision,
        ),
    ];
    Ok((
        files,
        RecordedMove {
            source: moving_path,
            destination: parent_path,
        },
    ))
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recorded_move_files_verify_read_revisions() {
        let source_before = "before-source";
        let destination_before = "before-destination";
        let source_after = "after-source";
        let destination_after = "after-destination";
        let source_revision = FileRevision::from_bytes(source_before.as_bytes());
        let destination_revision = FileRevision::from_bytes(destination_before.as_bytes());
        let moved_source = FileRevision::from_bytes(source_after.as_bytes());
        let moved_destination = FileRevision::from_bytes(destination_after.as_bytes());
        let (files, move_operation) = recorded_move_files(
            "source.org".into(),
            "destination.org".into(),
            source_before.into(),
            destination_before.into(),
            source_after.into(),
            destination_after.into(),
            source_revision,
            destination_revision,
            MoveRevisions {
                source: moved_source,
                destination: moved_destination,
            },
        )
        .unwrap();
        assert_eq!(files.len(), 2);
        assert_eq!(files[0].after_revision, moved_source.to_string());
        assert_eq!(files[1].after_revision, moved_destination.to_string());
        assert_eq!(move_operation.source, "source.org");
        assert_eq!(move_operation.destination, "destination.org");

        let error = recorded_move_files(
            "source.org".into(),
            "destination.org".into(),
            source_before.into(),
            destination_before.into(),
            source_after.into(),
            destination_after.into(),
            source_revision,
            destination_revision,
            MoveRevisions {
                source: FileRevision::from_bytes(b"external edit"),
                destination: moved_destination,
            },
        )
        .unwrap_err();
        assert!(error.contains("source read after move"), "{error}");
    }
}
