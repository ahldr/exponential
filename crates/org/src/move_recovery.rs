use std::fmt;
#[cfg(unix)]
use std::fs::File;
use std::fs::{self, OpenOptions};
use std::io::{self, Write};
#[cfg(unix)]
use std::os::unix::fs::OpenOptionsExt;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::atomic::{GuardedMoveReplacement, create_temp_file, sync_checked_revision};
use crate::edit::refile_subtree_to_with_context_guard;
use crate::{
    EditError, EditTarget, FileRevision, WriteCoordinator, WriteError, WriterGuard, read_revision,
    refile_subtree_to,
};

const GUARDED_MAGIC: &[u8] = b"EXPMOVE3";
const MAGIC: &[u8] = b"EXPMOVE2";
const LEGACY_MAGIC: &[u8] = b"EXPMOVE1";
const COORDINATOR_MARKER: &[u8] = b"exponential move coordination v1\n";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum MoveRecovery {
    Nothing,
    StagingRemoved,
    JournalReplayed,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Stage {
    MarkerCreated,
    MarkerPartWritten,
    MarkerSynced,
    MarkerPublished,
    MarkerDirectorySynced,
    Staged,
    Published,
    JournalSynced,
    DestinationWritten,
    DestinationSynced,
    SourceWritten,
    SourceSynced,
    AckSourceFileSynced,
    AckSourceDirectorySynced,
    AckDestinationFileSynced,
    AckDestinationDirectorySynced,
    JournalRemoved,
}

#[cfg(test)]
thread_local! {
    static INTERRUPT_AT: std::cell::Cell<Option<Stage>> = const { std::cell::Cell::new(None) };
    static FAIL_ACK_SYNC: std::cell::Cell<Option<Stage>> = const { std::cell::Cell::new(None) };
    static OBSERVED_STAGES: std::cell::RefCell<Vec<Stage>> = const { std::cell::RefCell::new(Vec::new()) };
    static FAIL_SYNC_DIRECTORY: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
    static INTERRUPT_SYNC_DIRECTORY: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
    static OBSERVED_DIRECTORIES: std::cell::RefCell<Vec<PathBuf>> = const { std::cell::RefCell::new(Vec::new()) };
    static AFTER_FINAL_CHECK: std::cell::RefCell<Option<Box<dyn FnOnce()>>> = std::cell::RefCell::new(None);
    static AFTER_ADOPTION_PREFLIGHT: std::cell::RefCell<Option<Box<dyn FnOnce()>>> = std::cell::RefCell::new(None);
}

fn check_ack_sync_failure(stage: Stage, path: &Path) -> Result<(), MoveError> {
    #[cfg(test)]
    if FAIL_ACK_SYNC.get() == Some(stage) {
        return Err(io_error(
            path,
            "sync reconciled state",
            io::Error::other("simulated sync failure"),
        ));
    }
    let _ = (stage, path);
    Ok(())
}

fn checkpoint(stage: Stage) -> Result<(), MoveError> {
    #[cfg(test)]
    OBSERVED_STAGES.with(|stages| stages.borrow_mut().push(stage));
    #[cfg(test)]
    if INTERRUPT_AT.get() == Some(stage) {
        return Err(MoveError::InvalidInput("simulated interruption"));
    }
    let _ = stage;
    Ok(())
}

pub struct MoveEndpoint<'a> {
    pub path: &'a Path,
    pub revision: FileRevision,
    pub target: EditTarget<'a>,
}

#[derive(Debug)]
pub enum MoveError {
    Write(WriteError),
    Edit(EditError),
    Io {
        path: PathBuf,
        operation: &'static str,
        source: io::Error,
    },
    Conflict {
        path: PathBuf,
    },
    InvalidJournal,
    InvalidInput(&'static str),
    /// The move may already have published its journal or replaced files.
    Uncertain(Box<MoveError>),
}

impl MoveError {
    pub fn outcome_uncertain(&self) -> bool {
        matches!(self, Self::Uncertain(_))
    }

    fn after_publication(self) -> Self {
        match self {
            Self::Uncertain(_) => self,
            other => Self::Uncertain(Box::new(other)),
        }
    }
}

impl fmt::Display for MoveError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Write(error) => error.fmt(f),
            Self::Edit(error) => error.fmt(f),
            Self::Io {
                path,
                operation,
                source,
            } => write!(f, "cannot {operation} {}: {source}", path.display()),
            Self::Conflict { path } => write!(
                f,
                "move recovery conflict at {}; retain the journal and resolve manually",
                path.display()
            ),
            Self::InvalidJournal => {
                f.write_str("invalid move journal; retain it and resolve manually")
            }
            Self::InvalidInput(message) => f.write_str(message),
            Self::Uncertain(error) => error.fmt(f),
        }
    }
}

impl std::error::Error for MoveError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Uncertain(error) => Some(error.as_ref()),
            _ => None,
        }
    }
}
impl From<WriteError> for MoveError {
    fn from(value: WriteError) -> Self {
        Self::Write(value)
    }
}
impl From<EditError> for MoveError {
    fn from(value: EditError) -> Self {
        Self::Edit(value)
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct MoveRevisions {
    pub source: FileRevision,
    pub destination: FileRevision,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum MoveFormat {
    Legacy,
    Retained,
    Guarded,
}

impl MoveFormat {
    const fn magic(self) -> &'static [u8] {
        match self {
            Self::Legacy => LEGACY_MAGIC,
            Self::Retained => MAGIC,
            Self::Guarded => GUARDED_MAGIC,
        }
    }

    fn from_bytes(bytes: &[u8]) -> Result<Self, MoveError> {
        [Self::Legacy, Self::Retained, Self::Guarded]
            .into_iter()
            .find(|format| bytes.starts_with(format.magic()))
            .ok_or(MoveError::InvalidJournal)
    }
}

enum MoveReplacement {
    Current,
    Legacy(FileRevision),
    Guarded(GuardedMoveReplacement),
}

impl MoveReplacement {
    fn prepare(
        path: &Path,
        expected: FileRevision,
        after: &[u8],
        needed: bool,
        format: MoveFormat,
    ) -> Result<Self, MoveError> {
        if !needed {
            return Ok(Self::Current);
        }
        let replacement = match format {
            MoveFormat::Guarded => {
                Self::Guarded(GuardedMoveReplacement::prepare(path, expected, after)?)
            }
            MoveFormat::Legacy | MoveFormat::Retained => Self::Legacy(expected),
        };
        Ok(replacement)
    }

    fn install(
        self,
        coordinator: &WriteCoordinator,
        path: &Path,
        after: &[u8],
        stage: Stage,
    ) -> Result<(), MoveError> {
        match self {
            Self::Current => return Ok(()),
            Self::Legacy(expected) => {
                coordinator.write_checked_locked(path, expected, after)?;
            }
            Self::Guarded(replacement) => replacement.commit()?,
        }
        checkpoint(stage)
    }
}

struct PreparedMove {
    source: MoveReplacement,
    destination: MoveReplacement,
}

impl PreparedMove {
    fn new(journal: &MoveJournal, format: MoveFormat) -> Result<Self, MoveError> {
        let source = read_revision(&journal.source)?;
        let destination = read_revision(&journal.destination)?;
        let source_old = source.bytes == journal.source_before;
        let source_new = source.bytes == journal.source_after;
        let destination_old = destination.bytes == journal.destination_before;
        let destination_new = destination.bytes == journal.destination_after;
        if (!source_old && !source_new) || (source_new && destination_old) {
            return Err(MoveError::Conflict {
                path: journal.source.clone(),
            });
        }
        if !destination_old && !destination_new {
            return Err(MoveError::Conflict {
                path: journal.destination.clone(),
            });
        }
        Ok(Self {
            source: MoveReplacement::prepare(
                &journal.source,
                source.revision,
                &journal.source_after,
                source_old,
                format,
            )?,
            destination: MoveReplacement::prepare(
                &journal.destination,
                destination.revision,
                &journal.destination_after,
                destination_old,
                format,
            )?,
        })
    }
}

#[derive(PartialEq, Eq)]
pub struct MoveJournal {
    pub source: PathBuf,
    pub destination: PathBuf,
    pub source_before: Vec<u8>,
    pub source_after: Vec<u8>,
    pub destination_before: Vec<u8>,
    pub destination_after: Vec<u8>,
}

pub struct PendingMove {
    pub journal: MoveJournal,
    pub revision: FileRevision,
}

pub struct RecordedMove<'a> {
    pub source: &'a Path,
    pub destination: &'a Path,
    pub source_before: &'a [u8],
    pub source_after: &'a [u8],
    pub destination_before: &'a [u8],
    pub destination_after: &'a [u8],
}

struct MarkerStaging(PathBuf);

impl Drop for MarkerStaging {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}

impl WriteCoordinator {
    pub fn inspect_move_for_adoption(&self) -> Result<PendingMove, MoveError> {
        self.check_existing_gate()?;
        self.read_move_for_adoption()
    }

    fn read_move_for_adoption(&self) -> Result<PendingMove, MoveError> {
        let marker = self.journal_path().with_file_name("move-coordinator");
        match fs::symlink_metadata(&marker) {
            Ok(_) => self.validate_move_directory()?,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {}
            Err(source) => return Err(io_error(&marker, "inspect coordination marker", source)),
        }
        let snapshot = read_revision(&self.journal_path())?;
        Ok(PendingMove {
            journal: MoveJournal::decode(&snapshot.bytes)?,
            revision: snapshot.revision,
        })
    }

    pub fn adopt_move_directory(
        &self,
        expected: FileRevision,
        source: &Path,
        destination: &Path,
    ) -> Result<(), MoveError> {
        self.check_existing_gate()?;
        self.check_adoption_identity(expected, source, destination)?;
        #[cfg(test)]
        AFTER_ADOPTION_PREFLIGHT.with(|hook| {
            if let Some(hook) = hook.borrow_mut().take() {
                hook();
            }
        });
        let _gate = self.lock_existing_gate()?;
        self.check_adoption_identity(expected, source, destination)?;
        self.establish_move_directory()
    }

    fn check_adoption_identity(
        &self,
        expected: FileRevision,
        source: &Path,
        destination: &Path,
    ) -> Result<(), MoveError> {
        let pending = self.read_move_for_adoption()?;
        if pending.revision != expected
            || pending.journal.source != source
            || pending.journal.destination != destination
        {
            return Err(MoveError::Conflict {
                path: self.journal_path(),
            });
        }
        Ok(())
    }

    pub fn validate_move_directory(&self) -> Result<(), MoveError> {
        let marker = self.journal_path().with_file_name("move-coordinator");
        match read_revision(&marker) {
            Ok(snapshot) if snapshot.bytes == COORDINATOR_MARKER => Ok(()),
            Ok(_) => Err(MoveError::InvalidInput(
                "invalid move coordination directory marker",
            )),
            Err(WriteError::Io { source, .. }) if source.kind() == io::ErrorKind::NotFound => Err(
                MoveError::InvalidInput("unestablished move coordination directory"),
            ),
            Err(error) => Err(error.into()),
        }
    }

    pub fn pending_move(&self) -> Result<Option<MoveJournal>, MoveError> {
        Ok(self.pending_move_snapshot()?.map(|pending| pending.journal))
    }

    pub fn pending_move_snapshot(&self) -> Result<Option<PendingMove>, MoveError> {
        let _gate = self.lock_gate()?;
        let path = self.journal_path();
        match read_revision(&path) {
            Ok(snapshot) => Ok(Some(PendingMove {
                journal: MoveJournal::decode(&snapshot.bytes)?,
                revision: snapshot.revision,
            })),
            Err(WriteError::Io { source, .. }) if source.kind() == io::ErrorKind::NotFound => {
                self.ensure_no_pending_move()?;
                Ok(None)
            }
            Err(error) => Err(error.into()),
        }
    }

    pub fn move_subtree_checked(
        &self,
        source: MoveEndpoint<'_>,
        destination: MoveEndpoint<'_>,
    ) -> Result<(), MoveError> {
        let _guard = self.lock_writer()?;
        self.move_subtree(source, destination, MoveFormat::Retained)
            .map(|_| ())
    }

    pub fn move_subtree_checked_with_metadata_guard(
        &self,
        source: MoveEndpoint<'_>,
        destination: MoveEndpoint<'_>,
    ) -> Result<MoveRevisions, MoveError> {
        let guard = self.lock_writer()?;
        self.move_subtree_checked_with_metadata_guard_locked(&guard, source, destination)
    }

    pub fn move_subtree_checked_with_metadata_guard_locked(
        &self,
        guard: &WriterGuard<'_>,
        source: MoveEndpoint<'_>,
        destination: MoveEndpoint<'_>,
    ) -> Result<MoveRevisions, MoveError> {
        guard.check(self)?;
        self.move_subtree(source, destination, MoveFormat::Guarded)
    }

    pub fn replay_recorded_move(
        &self,
        request: RecordedMove<'_>,
    ) -> Result<MoveRevisions, MoveError> {
        let guard = self.lock_writer()?;
        self.replay_recorded_move_locked(&guard, request)
    }

    pub fn replay_recorded_move_locked(
        &self,
        guard: &WriterGuard<'_>,
        request: RecordedMove<'_>,
    ) -> Result<MoveRevisions, MoveError> {
        guard.check(self)?;
        let journal_path = self.journal_path();
        let journal_dir = parent(&journal_path)?;
        if !journal_dir.is_dir() {
            return Err(MoveError::InvalidInput(
                "move journal directory must already exist",
            ));
        }
        self.recover_batch_locked()?;
        self.ensure_no_pending_move()?;
        let source_path = canonical_target(request.source)?;
        let destination_path = canonical_target(request.destination)?;
        ensure_canonical_move_path(request.source, &source_path)?;
        ensure_canonical_move_path(request.destination, &destination_path)?;
        if source_path == destination_path {
            return Err(MoveError::InvalidInput(
                "cross-file move requires distinct files",
            ));
        }
        let journal = MoveJournal {
            source: source_path,
            destination: destination_path,
            source_before: request.source_before.to_vec(),
            source_after: request.source_after.to_vec(),
            destination_before: request.destination_before.to_vec(),
            destination_after: request.destination_after.to_vec(),
        };
        let source_expected = FileRevision::from_bytes(&journal.source_before);
        let destination_expected = FileRevision::from_bytes(&journal.destination_before);
        let source = GuardedMoveReplacement::prepare(
            &journal.source,
            source_expected,
            &journal.source_after,
        )?;
        let destination = GuardedMoveReplacement::prepare(
            &journal.destination,
            destination_expected,
            &journal.destination_after,
        )?;
        let prepared = PreparedMove {
            source: MoveReplacement::Guarded(source),
            destination: MoveReplacement::Guarded(destination),
        };
        for path in [&journal.source, &journal.destination] {
            sync_directory_ancestors(parent(path)?)?;
        }
        self.establish_move_directory()?;
        persist_journal_with_format(&journal_path, &journal, MoveFormat::Guarded)?;
        self.finish_move(&journal, prepared)
            .map_err(MoveError::after_publication)
    }

    fn move_subtree(
        &self,
        source: MoveEndpoint<'_>,
        destination: MoveEndpoint<'_>,
        format: MoveFormat,
    ) -> Result<MoveRevisions, MoveError> {
        let journal_path = self.journal_path();
        let journal_dir = parent(&journal_path)?;
        if !journal_dir.is_dir() {
            return Err(MoveError::InvalidInput(
                "move journal directory must already exist",
            ));
        }
        self.recover_batch_locked()?;
        self.ensure_no_pending_move()?;
        let source_path = canonical_target(source.path)?;
        let destination_path = canonical_target(destination.path)?;
        if format == MoveFormat::Guarded {
            ensure_canonical_move_path(source.path, &source_path)?;
            ensure_canonical_move_path(destination.path, &destination_path)?;
        }
        if source_path == destination_path {
            return Err(MoveError::InvalidInput(
                "cross-file move requires distinct files",
            ));
        }
        if format == MoveFormat::Retained {
            sync_directory_ancestors(self.move_sync_dir())?;
            sync_directory(parent(&source_path)?)?;
            sync_directory(parent(&destination_path)?)?;
        }
        let src = read_revision(&source_path)?;
        let dst = read_revision(&destination_path)?;
        if src.revision != source.revision {
            return Err(WriteError::StaleRevision {
                path: source_path,
                expected: source.revision,
                actual: Some(src.revision),
            }
            .into());
        }
        if dst.revision != destination.revision {
            return Err(WriteError::StaleRevision {
                path: destination_path,
                expected: destination.revision,
                actual: Some(dst.revision),
            }
            .into());
        }
        let src_text = std::str::from_utf8(&src.bytes)
            .map_err(|_| MoveError::InvalidInput("source is not UTF-8"))?;
        let dst_text = std::str::from_utf8(&dst.bytes)
            .map_err(|_| MoveError::InvalidInput("destination is not UTF-8"))?;
        let result = if format == MoveFormat::Guarded {
            refile_subtree_to_with_context_guard(
                src_text,
                source.target,
                dst_text,
                destination.target,
                source_path.parent() == destination_path.parent(),
            )
        } else {
            refile_subtree_to(
                src_text,
                src_text,
                source.target,
                dst_text,
                dst_text,
                destination.target,
            )
        }?;
        let journal = MoveJournal {
            source: source_path,
            destination: destination_path,
            source_before: src.bytes,
            source_after: result.source.into_bytes(),
            destination_before: dst.bytes,
            destination_after: result.destination.into_bytes(),
        };
        let prepared = if format == MoveFormat::Guarded {
            let prepared = PreparedMove {
                source: MoveReplacement::Guarded(GuardedMoveReplacement::prepare(
                    &journal.source,
                    source.revision,
                    &journal.source_after,
                )?),
                destination: MoveReplacement::Guarded(GuardedMoveReplacement::prepare(
                    &journal.destination,
                    destination.revision,
                    &journal.destination_after,
                )?),
            };
            for path in [&journal.source, &journal.destination] {
                sync_directory_ancestors(parent(path)?)?;
            }
            Some(prepared)
        } else {
            None
        };
        self.establish_move_directory()?;
        persist_journal_with_format(&journal_path, &journal, format)?;
        let prepared = match prepared {
            Some(prepared) => prepared,
            None => PreparedMove::new(&journal, format).map_err(MoveError::after_publication)?,
        };
        self.finish_move(&journal, prepared)
            .map_err(MoveError::after_publication)
    }

    pub fn recover_move(&self) -> Result<bool, MoveError> {
        Ok(self.recover_move_status()? != MoveRecovery::Nothing)
    }

    pub fn recover_move_status(&self) -> Result<MoveRecovery, MoveError> {
        self.recover_move_inner(false)
    }

    pub fn recover_established_move(&self) -> Result<MoveRecovery, MoveError> {
        self.validate_move_directory()?;
        self.recover_move_inner(true)
    }

    fn recover_move_inner(&self, require_marker: bool) -> Result<MoveRecovery, MoveError> {
        let _gate = self.lock_gate()?;
        self.recover_batch_locked()?;
        if require_marker {
            self.validate_move_directory()?;
        }
        let path = self.journal_path();
        let snapshot = match read_revision(&path) {
            Ok(snapshot) => snapshot,
            Err(WriteError::Io { source, .. }) if source.kind() == io::ErrorKind::NotFound => {
                return Ok(if remove_unpublished_staging(&path)? {
                    MoveRecovery::StagingRemoved
                } else {
                    MoveRecovery::Nothing
                });
            }
            Err(error) => return Err(error.into()),
        };
        let journal = MoveJournal::decode(&snapshot.bytes)?;
        for target in [&journal.source, &journal.destination] {
            self.ensure_within_vault_root(target)?;
        }
        sync_directory_ancestors(self.move_sync_dir())?;
        let format = MoveFormat::from_bytes(&snapshot.bytes)?;
        match format {
            MoveFormat::Legacy => {
                remove_unpublished_staging(&path)?;
                persist_journal_with_format(&path, &journal, MoveFormat::Retained)?;
            }
            MoveFormat::Guarded => {
                for path in [&journal.source, &journal.destination] {
                    ensure_canonical_move_path(path, &canonical_target(path)?)?;
                    sync_directory_ancestors(parent(path)?)?;
                }
            }
            MoveFormat::Retained => {}
        }
        let prepared = PreparedMove::new(&journal, format)?;
        self.finish_move(&journal, prepared)
            .map_err(MoveError::after_publication)?;
        Ok(MoveRecovery::JournalReplayed)
    }

    fn establish_move_directory(&self) -> Result<(), MoveError> {
        let path = self.journal_path().with_file_name("move-coordinator");
        match fs::symlink_metadata(&path) {
            Ok(_) => {
                self.validate_move_directory()?;
                return sync_directory_ancestors(self.move_sync_dir());
            }
            Err(source) if source.kind() == io::ErrorKind::NotFound => {}
            Err(source) => return Err(io_error(&path, "inspect coordination marker", source)),
        }
        let (mut file, staging) = create_temp_file(parent(&path)?, &path)?;
        let staging = MarkerStaging(staging);
        checkpoint(Stage::MarkerCreated)?;
        let (first, rest) = COORDINATOR_MARKER.split_at(COORDINATOR_MARKER.len() / 2);
        file.write_all(first)
            .map_err(|source| io_error(&staging.0, "write coordination marker", source))?;
        checkpoint(Stage::MarkerPartWritten)?;
        file.write_all(rest)
            .and_then(|()| file.sync_all())
            .map_err(|source| io_error(&staging.0, "persist coordination marker", source))?;
        checkpoint(Stage::MarkerSynced)?;
        match fs::hard_link(&staging.0, &path) {
            Ok(()) => {}
            Err(source) if source.kind() == io::ErrorKind::AlreadyExists => {
                self.validate_move_directory()?;
            }
            Err(source) => return Err(io_error(&path, "publish coordination marker", source)),
        }
        checkpoint(Stage::MarkerPublished)?;
        sync_directory_ancestors(self.move_sync_dir())?;
        checkpoint(Stage::MarkerDirectorySynced)
    }

    pub fn acknowledge_move(
        &self,
        inspected: &MoveJournal,
        source_expected: FileRevision,
        destination_expected: FileRevision,
    ) -> Result<bool, MoveError> {
        self.acknowledge_move_inner(
            inspected,
            None,
            source_expected,
            destination_expected,
            false,
        )
    }

    pub fn acknowledge_established_move(
        &self,
        inspected: &MoveJournal,
        journal_expected: FileRevision,
        source_expected: FileRevision,
        destination_expected: FileRevision,
    ) -> Result<bool, MoveError> {
        self.validate_move_directory()?;
        self.acknowledge_move_inner(
            inspected,
            Some(journal_expected),
            source_expected,
            destination_expected,
            true,
        )
    }

    fn acknowledge_move_inner(
        &self,
        inspected: &MoveJournal,
        journal_expected: Option<FileRevision>,
        source_expected: FileRevision,
        destination_expected: FileRevision,
        require_marker: bool,
    ) -> Result<bool, MoveError> {
        let _gate = self.lock_gate()?;
        if require_marker {
            self.validate_move_directory()?;
        }
        let path = self.journal_path();
        let snapshot = match read_revision(&path) {
            Ok(snapshot) => snapshot,
            Err(WriteError::Io { source, .. }) if source.kind() == io::ErrorKind::NotFound => {
                self.ensure_no_pending_move()?;
                return Ok(false);
            }
            Err(error) => return Err(error.into()),
        };
        let journal = MoveJournal::decode(&snapshot.bytes)?;
        if &journal != inspected
            || journal_expected.is_some_and(|expected| expected != snapshot.revision)
        {
            return Err(MoveError::Conflict { path });
        }
        for (target, expected, file_stage, directory_stage) in [
            (
                &journal.source,
                source_expected,
                Stage::AckSourceFileSynced,
                Stage::AckSourceDirectorySynced,
            ),
            (
                &journal.destination,
                destination_expected,
                Stage::AckDestinationFileSynced,
                Stage::AckDestinationDirectorySynced,
            ),
        ] {
            check_ack_sync_failure(file_stage, target)?;
            sync_checked_revision(target, expected)?;
            checkpoint(file_stage)?;
            let directory = parent(target)?;
            check_ack_sync_failure(directory_stage, directory)?;
            sync_directory_ancestors(directory)?;
            checkpoint(directory_stage)?;
        }
        for (target, expected) in [
            (&journal.source, source_expected),
            (&journal.destination, destination_expected),
        ] {
            let actual = read_revision(target)?.revision;
            if actual != expected {
                return Err(WriteError::StaleRevision {
                    path: target.clone(),
                    expected,
                    actual: Some(actual),
                }
                .into());
            }
        }
        fs::remove_file(&path)
            .map_err(|source| io_error(&path, "remove acknowledged move journal", source))?;
        checkpoint(Stage::JournalRemoved)?;
        sync_directory(parent(&path)?)?;
        Ok(true)
    }

    fn finish_move(
        &self,
        journal: &MoveJournal,
        prepared: PreparedMove,
    ) -> Result<MoveRevisions, MoveError> {
        prepared.destination.install(
            self,
            &journal.destination,
            &journal.destination_after,
            Stage::DestinationWritten,
        )?;
        sync_directory(parent(&journal.destination)?)?;
        checkpoint(Stage::DestinationSynced)?;
        if !matches!(prepared.source, MoveReplacement::Current) {
            if matches!(prepared.source, MoveReplacement::Guarded(_)) {
                ensure_canonical_move_path(
                    &journal.destination,
                    &canonical_target(&journal.destination)?,
                )?;
            }
            // Recheck the destination after the first replacement before removing the source.
            if read_revision(&journal.destination)?.bytes != journal.destination_after {
                return Err(MoveError::Conflict {
                    path: journal.destination.clone(),
                });
            }
            prepared.source.install(
                self,
                &journal.source,
                &journal.source_after,
                Stage::SourceWritten,
            )?;
        }
        sync_directory(parent(&journal.source)?)?;
        checkpoint(Stage::SourceSynced)?;
        for (path, expected) in [
            (&journal.source, &journal.source_after),
            (&journal.destination, &journal.destination_after),
        ] {
            if read_revision(path)?.bytes != *expected {
                return Err(MoveError::Conflict { path: path.clone() });
            }
        }
        #[cfg(test)]
        AFTER_FINAL_CHECK.with(|hook| {
            if let Some(hook) = hook.borrow_mut().take() {
                hook();
            }
        });
        Ok(MoveRevisions {
            source: FileRevision::from_bytes(&journal.source_after),
            destination: FileRevision::from_bytes(&journal.destination_after),
        })
    }
}

fn ensure_canonical_move_path(supplied: &Path, canonical: &Path) -> Result<(), WriteError> {
    if supplied != canonical {
        return Err(WriteError::SymlinkRefused {
            path: supplied.to_path_buf(),
        });
    }
    Ok(())
}

fn canonical_target(path: &Path) -> Result<PathBuf, MoveError> {
    read_revision(path)?;
    let name = path
        .file_name()
        .ok_or(MoveError::InvalidInput("invalid move target"))?;
    let parent = parent(path)?;
    let resolved = fs::canonicalize(parent)
        .map_err(|source| io_error(parent, "resolve directory", source))?
        .join(name);
    if resolved.to_str().is_none() {
        return Err(MoveError::InvalidInput("move paths must be UTF-8"));
    }
    Ok(resolved)
}

fn parent(path: &Path) -> Result<&Path, MoveError> {
    match path.parent() {
        Some(p) if p.as_os_str().is_empty() => Ok(Path::new(".")),
        Some(p) => Ok(p),
        None => Err(MoveError::InvalidInput("path has no parent")),
    }
}

fn io_error(path: &Path, operation: &'static str, source: io::Error) -> MoveError {
    MoveError::Io {
        path: path.to_path_buf(),
        operation,
        source,
    }
}

fn remove_unpublished_staging(journal: &Path) -> Result<bool, MoveError> {
    let staging = parent(journal)?.join("move.journal.staging");
    match fs::symlink_metadata(&staging) {
        Ok(metadata) if metadata.file_type().is_file() => {
            fs::remove_file(&staging)
                .map_err(|source| io_error(&staging, "remove unpublished journal", source))?;
            sync_directory(parent(&staging)?)?;
            Ok(true)
        }
        Ok(_) => Err(MoveError::InvalidJournal),
        Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(false),
        Err(source) => Err(io_error(&staging, "inspect unpublished journal", source)),
    }
}

fn sync_directory_ancestors(directory: &Path) -> Result<(), MoveError> {
    let absolute = std::path::absolute(directory)
        .map_err(|source| io_error(directory, "resolve directory", source))?;
    let mut pending = vec![absolute];
    let mut inspected = std::collections::HashSet::new();
    let mut synced = std::collections::HashSet::new();
    while let Some(directory) = pending.pop() {
        for path in directory.ancestors() {
            if !inspected.insert(path.to_path_buf()) {
                break;
            }
            let resolved = fs::canonicalize(path)
                .map_err(|source| io_error(path, "resolve directory", source))?;
            // Canonicalization skips links reached only through another link's payload.
            if fs::symlink_metadata(path)
                .map_err(|source| io_error(path, "inspect directory", source))?
                .is_symlink()
            {
                let target = fs::read_link(path)
                    .map_err(|source| io_error(path, "read directory link", source))?;
                pending.push(parent(path)?.join(target));
            }
            for ancestor in std::iter::once(path).chain(resolved.ancestors()) {
                if synced.insert(ancestor.to_path_buf()) {
                    sync_directory(ancestor)?;
                }
            }
        }
    }
    Ok(())
}

#[cfg(unix)]
fn sync_directory(path: &Path) -> Result<(), MoveError> {
    #[cfg(test)]
    if FAIL_SYNC_DIRECTORY.with(|target| target.borrow().as_deref() == Some(path)) {
        return Err(io_error(
            path,
            "sync directory",
            io::Error::other("simulated sync failure"),
        ));
    }
    File::open(path)
        .and_then(|dir| dir.sync_all())
        .map_err(|source| io_error(path, "sync directory", source))?;
    #[cfg(test)]
    OBSERVED_DIRECTORIES.with(|paths| paths.borrow_mut().push(path.to_path_buf()));
    #[cfg(test)]
    if INTERRUPT_SYNC_DIRECTORY.with(|target| target.borrow().as_deref() == Some(path)) {
        return Err(io_error(
            path,
            "sync directory",
            io::Error::other("simulated interruption"),
        ));
    }
    Ok(())
}
#[cfg(not(unix))]
fn sync_directory(path: &Path) -> Result<(), MoveError> {
    Err(io_error(
        path,
        "sync directory",
        io::Error::new(
            io::ErrorKind::Unsupported,
            "durable move recovery requires directory sync",
        ),
    ))
}

fn persist_journal_with_format(
    path: &Path,
    journal: &MoveJournal,
    format: MoveFormat,
) -> Result<(), MoveError> {
    let dir = parent(path)?;
    // The staging file is never interpreted as a journal after an interruption.
    let staging = dir.join("move.journal.staging");
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    options.mode(0o600);
    let mut file = options
        .open(&staging)
        .map_err(|source| io_error(&staging, "create journal staging file", source))?;
    file.write_all(&journal.encode(format)?)
        .and_then(|()| file.sync_all())
        .map_err(|source| io_error(&staging, "persist journal staging file", source))?;
    drop(file);
    checkpoint(Stage::Staged)?;
    fs::rename(&staging, path).map_err(|source| io_error(path, "publish move journal", source))?;
    checkpoint(Stage::Published).map_err(MoveError::after_publication)?;
    sync_directory(dir).map_err(MoveError::after_publication)?;
    checkpoint(Stage::JournalSynced).map_err(MoveError::after_publication)?;
    Ok(())
}

impl MoveJournal {
    fn encode(&self, format: MoveFormat) -> Result<Vec<u8>, MoveError> {
        let source = self
            .source
            .to_str()
            .ok_or(MoveError::InvalidInput("move paths must be UTF-8"))?;
        let destination = self
            .destination
            .to_str()
            .ok_or(MoveError::InvalidInput("move paths must be UTF-8"))?;
        let mut bytes = format.magic().to_vec();
        for field in [
            source.as_bytes(),
            destination.as_bytes(),
            &self.source_before,
            &self.source_after,
            &self.destination_before,
            &self.destination_after,
        ] {
            bytes.extend_from_slice(&(field.len() as u64).to_le_bytes());
            bytes.extend_from_slice(field);
        }
        bytes.extend_from_slice(&Sha256::digest(&bytes));
        Ok(bytes)
    }

    fn decode(bytes: &[u8]) -> Result<Self, MoveError> {
        let body = bytes
            .get(
                ..bytes
                    .len()
                    .checked_sub(32)
                    .ok_or(MoveError::InvalidJournal)?,
            )
            .ok_or(MoveError::InvalidJournal)?;
        let format = MoveFormat::from_bytes(body)?;
        if Sha256::digest(body).as_slice() != &bytes[body.len()..] {
            return Err(MoveError::InvalidJournal);
        }
        let mut rest = &body[format.magic().len()..];
        let mut next = || -> Result<Vec<u8>, MoveError> {
            let len = u64::from_le_bytes(
                rest.get(..8)
                    .ok_or(MoveError::InvalidJournal)?
                    .try_into()
                    .map_err(|_| MoveError::InvalidJournal)?,
            );
            let len = usize::try_from(len).map_err(|_| MoveError::InvalidJournal)?;
            rest = &rest[8..];
            let value = rest.get(..len).ok_or(MoveError::InvalidJournal)?.to_vec();
            rest = &rest[len..];
            Ok(value)
        };
        let source =
            PathBuf::from(String::from_utf8(next()?).map_err(|_| MoveError::InvalidJournal)?);
        let destination =
            PathBuf::from(String::from_utf8(next()?).map_err(|_| MoveError::InvalidJournal)?);
        let journal = Self {
            source,
            destination,
            source_before: next()?,
            source_after: next()?,
            destination_before: next()?,
            destination_after: next()?,
        };
        if !rest.is_empty()
            || !journal.source.is_absolute()
            || !journal.destination.is_absolute()
            || journal.source == journal.destination
        {
            return Err(MoveError::InvalidJournal);
        }
        Ok(journal)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    fn persist_journal(path: &Path, journal: &MoveJournal) -> Result<(), MoveError> {
        persist_journal_with_format(path, journal, MoveFormat::Retained)
    }

    static NEXT: AtomicU64 = AtomicU64::new(0);
    const SOURCE_OLD: &[u8] = b"# comment\r\n* Parent\r\n** TODO Move\r\n:PROPERTIES:\r\n:ID: move-id\r\n:END:\r\n#+begin_example\r\nbytes\r\n#+end_example\r\n* Keep\r\n";
    const SOURCE_NEW: &[u8] = b"# comment\r\n* Parent\r\n* Keep\r\n";
    const DEST_OLD: &[u8] = b"# destination\r\n* Target\r\n";
    const DEST_NEW: &[u8] = b"# destination\r\n* Target\r\n** TODO Move\r\n:PROPERTIES:\r\n:ID: move-id\r\n:END:\r\n#+begin_example\r\nbytes\r\n#+end_example\r\n";

    struct Fixture {
        root: PathBuf,
        journal: MoveJournal,
        coordinator: WriteCoordinator,
    }
    impl Fixture {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!(
                "exp-move-{}-{}",
                std::process::id(),
                NEXT.fetch_add(1, Ordering::Relaxed)
            ));
            let vault = root.join("vault");
            let state = root.join("state");
            fs::create_dir_all(&vault).unwrap();
            fs::create_dir_all(&state).unwrap();
            let source = vault.join("source.org");
            let destination = vault.join("destination.org");
            fs::write(&source, SOURCE_OLD).unwrap();
            fs::write(&destination, DEST_OLD).unwrap();
            Self {
                root,
                journal: MoveJournal {
                    source,
                    destination,
                    source_before: SOURCE_OLD.to_vec(),
                    source_after: SOURCE_NEW.to_vec(),
                    destination_before: DEST_OLD.to_vec(),
                    destination_after: DEST_NEW.to_vec(),
                },
                coordinator: WriteCoordinator::new(state),
            }
        }
        fn assert_original(&self) {
            assert_eq!(fs::read(&self.journal.source).unwrap(), SOURCE_OLD);
            assert_eq!(fs::read(&self.journal.destination).unwrap(), DEST_OLD);
        }
        fn assert_moved(&self) {
            assert_eq!(fs::read(&self.journal.source).unwrap(), SOURCE_NEW);
            assert_eq!(fs::read(&self.journal.destination).unwrap(), DEST_NEW);
        }
    }
    impl Drop for Fixture {
        fn drop(&mut self) {
            fs::remove_dir_all(&self.root).unwrap();
        }
    }

    #[test]
    fn marker_publication_survives_each_interruption_without_partial_marker() {
        for stage in [
            Stage::MarkerCreated,
            Stage::MarkerPartWritten,
            Stage::MarkerSynced,
            Stage::MarkerPublished,
            Stage::MarkerDirectorySynced,
        ] {
            let fixture = Fixture::new();
            let marker = fixture.root.join("state/move-coordinator");
            let run = || {
                fixture.coordinator.move_subtree_checked(
                    MoveEndpoint {
                        path: &fixture.journal.source,
                        revision: FileRevision::from_bytes(SOURCE_OLD),
                        target: EditTarget::Id("move-id"),
                    },
                    MoveEndpoint {
                        path: &fixture.journal.destination,
                        revision: FileRevision::from_bytes(DEST_OLD),
                        target: EditTarget::HeadlineAt(b"# destination\r\n".len()),
                    },
                )
            };
            INTERRUPT_AT.set(Some(stage));
            assert!(run().is_err());
            INTERRUPT_AT.set(None);
            fixture.assert_original();
            if marker.exists() {
                assert_eq!(fs::read(&marker).unwrap(), COORDINATOR_MARKER);
            }
            let orphan = fixture.root.join("state/.exp-tmp-abandoned");
            fs::write(&orphan, b"partial marker").unwrap();
            run().unwrap();
            fixture.assert_moved();
            assert_eq!(fs::read(marker).unwrap(), COORDINATOR_MARKER);
            assert_eq!(fs::read(orphan).unwrap(), b"partial marker");
        }
    }

    #[test]
    fn interrupted_adoption_preserves_legacy_journal_and_staging() {
        for stage in [
            Stage::MarkerCreated,
            Stage::MarkerPartWritten,
            Stage::MarkerSynced,
            Stage::MarkerPublished,
            Stage::MarkerDirectorySynced,
        ] {
            let fixture = Fixture::new();
            let path = fixture.coordinator.journal_path();
            let bytes = fixture.journal.encode(MoveFormat::Retained).unwrap();
            fs::write(&path, &bytes).unwrap();
            drop(fixture.coordinator.lock_gate().unwrap());
            let staging = fixture.root.join("state/move.journal.staging");
            fs::write(&staging, b"preserve unpublished bytes").unwrap();
            let revision = FileRevision::from_bytes(&bytes);
            let adopt = || {
                fixture.coordinator.adopt_move_directory(
                    revision,
                    &fixture.journal.source,
                    &fixture.journal.destination,
                )
            };
            INTERRUPT_AT.set(Some(stage));
            assert!(adopt().is_err());
            INTERRUPT_AT.set(None);
            assert_eq!(fs::read(&path).unwrap(), bytes);
            assert_eq!(fs::read(&staging).unwrap(), b"preserve unpublished bytes");
            fixture.assert_original();
            let marker = fixture.root.join("state/move-coordinator");
            if marker.exists() {
                assert_eq!(fs::read(&marker).unwrap(), COORDINATOR_MARKER);
            }
            adopt().unwrap();
            adopt().unwrap();
            assert_eq!(fs::read(&path).unwrap(), bytes);
            assert_eq!(fs::read(&staging).unwrap(), b"preserve unpublished bytes");
            fixture.assert_original();
        }
    }

    #[test]
    fn adoption_rechecks_inspected_journal_after_acquiring_gate() {
        let fixture = Fixture::new();
        let path = fixture.coordinator.journal_path();
        let bytes = fixture.journal.encode(MoveFormat::Retained).unwrap();
        fs::write(&path, &bytes).unwrap();
        drop(fixture.coordinator.lock_gate().unwrap());
        let mut replacement = bytes.clone();
        replacement[..MAGIC.len()].copy_from_slice(LEGACY_MAGIC);
        let end = replacement.len() - 32;
        let digest = Sha256::digest(&replacement[..end]);
        replacement[end..].copy_from_slice(&digest);
        let changed_path = path.clone();
        let changed_bytes = replacement.clone();
        AFTER_ADOPTION_PREFLIGHT.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move || {
                fs::write(changed_path, changed_bytes).unwrap();
            }));
        });
        assert!(matches!(
            fixture.coordinator.adopt_move_directory(
                FileRevision::from_bytes(&bytes),
                &fixture.journal.source,
                &fixture.journal.destination,
            ),
            Err(MoveError::Conflict { .. })
        ));
        assert_eq!(fs::read(path).unwrap(), replacement);
        assert!(!fixture.root.join("state/move-coordinator").exists());
        fixture.assert_original();
    }

    #[test]
    fn acknowledgement_rechecks_exact_inspected_journal_bytes_under_gate() {
        let fixture = Fixture::new();
        fixture
            .coordinator
            .move_subtree_checked(
                MoveEndpoint {
                    path: &fixture.journal.source,
                    revision: FileRevision::from_bytes(SOURCE_OLD),
                    target: EditTarget::Id("move-id"),
                },
                MoveEndpoint {
                    path: &fixture.journal.destination,
                    revision: FileRevision::from_bytes(DEST_OLD),
                    target: EditTarget::HeadlineAt(b"# destination\r\n".len()),
                },
            )
            .unwrap();
        let path = fixture.coordinator.journal_path();
        let mut bytes = fs::read(&path).unwrap();
        bytes[..MAGIC.len()].copy_from_slice(LEGACY_MAGIC);
        let end = bytes.len() - 32;
        let digest = Sha256::digest(&bytes[..end]);
        bytes[end..].copy_from_slice(&digest);
        fs::write(&path, &bytes).unwrap();
        let pending = fixture
            .coordinator
            .pending_move_snapshot()
            .unwrap()
            .unwrap();
        assert_eq!(pending.revision, FileRevision::from_bytes(&bytes));
        fixture.coordinator.recover_established_move().unwrap();
        assert!(matches!(
            fixture.coordinator.acknowledge_established_move(
                &pending.journal,
                pending.revision,
                FileRevision::from_bytes(SOURCE_NEW),
                FileRevision::from_bytes(DEST_NEW),
            ),
            Err(MoveError::Conflict { .. })
        ));
        assert!(fixture.coordinator.pending_move().unwrap().is_some());
    }

    #[test]
    fn move_preserves_exact_bytes_and_id() {
        let fixture = Fixture::new();
        fixture
            .coordinator
            .move_subtree_checked(
                MoveEndpoint {
                    path: &fixture.journal.source,
                    revision: FileRevision::from_bytes(SOURCE_OLD),
                    target: EditTarget::Id("move-id"),
                },
                MoveEndpoint {
                    path: &fixture.journal.destination,
                    revision: FileRevision::from_bytes(DEST_OLD),
                    target: EditTarget::HeadlineAt(b"# destination\r\n".len()),
                },
            )
            .unwrap();
        fixture.assert_moved();
        assert!(fixture.coordinator.recover_move().unwrap());
        assert!(
            fixture
                .coordinator
                .acknowledge_move(
                    &fixture.coordinator.pending_move().unwrap().unwrap(),
                    FileRevision::from_bytes(SOURCE_NEW),
                    FileRevision::from_bytes(DEST_NEW),
                )
                .unwrap()
        );
        assert!(!fixture.coordinator.recover_move().unwrap());
    }

    #[test]
    fn incomplete_staging_file_is_discarded_without_touching_files() {
        let fixture = Fixture::new();
        let staging = parent(&fixture.coordinator.journal_path())
            .unwrap()
            .join("move.journal.staging");
        fs::write(&staging, b"partial journal").unwrap();
        assert!(fixture.coordinator.recover_move().unwrap());
        fixture.assert_original();
        assert!(!staging.exists());
        assert!(!fixture.coordinator.recover_move().unwrap());
    }

    #[test]
    fn interrupted_move_at_each_persistence_step_recovers() {
        for stage in [
            Stage::Staged,
            Stage::Published,
            Stage::JournalSynced,
            Stage::DestinationWritten,
            Stage::DestinationSynced,
            Stage::SourceWritten,
            Stage::SourceSynced,
        ] {
            let fixture = Fixture::new();
            INTERRUPT_AT.set(Some(stage));
            let result = fixture.coordinator.move_subtree_checked(
                MoveEndpoint {
                    path: &fixture.journal.source,
                    revision: FileRevision::from_bytes(SOURCE_OLD),
                    target: EditTarget::Id("move-id"),
                },
                MoveEndpoint {
                    path: &fixture.journal.destination,
                    revision: FileRevision::from_bytes(DEST_OLD),
                    target: EditTarget::HeadlineAt(b"# destination\r\n".len()),
                },
            );
            INTERRUPT_AT.set(None);
            let error = result.unwrap_err();
            assert_eq!(
                error.outcome_uncertain(),
                stage != Stage::Staged,
                "stage {stage:?}: {error}"
            );
            assert!(fixture.coordinator.recover_move().unwrap());
            if stage == Stage::Staged {
                fixture.assert_original();
                assert!(!fixture.coordinator.recover_move().unwrap());
            } else {
                fixture.assert_moved();
                assert!(fixture.coordinator.recover_move().unwrap());
                assert!(fixture.coordinator.pending_move().unwrap().is_some());
            }
        }
    }

    #[test]
    fn journal_ancestor_failure_blocks_publication_and_replay() {
        let fixture = Fixture::new();
        let ancestor = fixture.root.join("private");
        let state = ancestor.join("nested/state");
        fs::create_dir_all(&state).unwrap();
        let coordinator = WriteCoordinator::new(&state);
        let start = || {
            coordinator.move_subtree_checked(
                MoveEndpoint {
                    path: &fixture.journal.source,
                    revision: FileRevision::from_bytes(SOURCE_OLD),
                    target: EditTarget::Id("move-id"),
                },
                MoveEndpoint {
                    path: &fixture.journal.destination,
                    revision: FileRevision::from_bytes(DEST_OLD),
                    target: EditTarget::File,
                },
            )
        };
        FAIL_SYNC_DIRECTORY.with(|target| *target.borrow_mut() = Some(ancestor.clone()));
        assert!(matches!(start(), Err(MoveError::Io { .. })));
        FAIL_SYNC_DIRECTORY.with(|target| *target.borrow_mut() = None);
        assert!(coordinator.pending_move().unwrap().is_none());
        fixture.assert_original();

        INTERRUPT_AT.set(Some(Stage::Published));
        assert!(start().is_err());
        INTERRUPT_AT.set(None);
        let restarted = WriteCoordinator::new(state);
        FAIL_SYNC_DIRECTORY.with(|target| *target.borrow_mut() = Some(ancestor));
        assert!(matches!(
            restarted.recover_move(),
            Err(MoveError::Io { .. })
        ));
        FAIL_SYNC_DIRECTORY.with(|target| *target.borrow_mut() = None);
        fixture.assert_original();
        assert!(restarted.pending_move().unwrap().is_some());
        assert!(restarted.recover_move().unwrap());
        assert_eq!(fs::read(&fixture.journal.source).unwrap(), SOURCE_NEW);
    }

    #[test]
    fn recovery_itself_can_be_interrupted_and_retried() {
        for stage in [
            Stage::DestinationWritten,
            Stage::DestinationSynced,
            Stage::SourceWritten,
            Stage::SourceSynced,
        ] {
            let fixture = Fixture::new();
            persist_journal(&fixture.coordinator.journal_path(), &fixture.journal).unwrap();
            INTERRUPT_AT.set(Some(stage));
            let result = fixture.coordinator.recover_move();
            INTERRUPT_AT.set(None);
            assert!(result.is_err());
            assert!(fixture.coordinator.recover_move().unwrap());
            fixture.assert_moved();
            assert!(fixture.coordinator.recover_move().unwrap());
        }
    }

    #[test]
    fn destination_edit_during_source_staging_retains_recovery_data() {
        for recovering in [false, true] {
            let fixture = Fixture::new();
            if recovering {
                persist_journal(&fixture.coordinator.journal_path(), &fixture.journal).unwrap();
                fs::write(&fixture.journal.destination, DEST_NEW).unwrap();
            }
            let source = fs::canonicalize(&fixture.journal.source).unwrap();
            let destination = fixture.journal.destination.clone();
            let edited_destination = b"# external edit\r\n* Target\r\n";
            let called = std::rc::Rc::new(std::cell::Cell::new(false));
            let observed = called.clone();
            crate::atomic::AFTER_STAGING.with(|hook| {
                *hook.borrow_mut() = Some(Box::new(move |path| {
                    if fs::canonicalize(path).unwrap() == source {
                        fs::write(&destination, edited_destination).unwrap();
                        observed.set(true);
                    }
                }));
            });
            let result = if recovering {
                fixture.coordinator.recover_move().map(|_| ())
            } else {
                fixture.coordinator.move_subtree_checked(
                    MoveEndpoint {
                        path: &fixture.journal.source,
                        revision: FileRevision::from_bytes(SOURCE_OLD),
                        target: EditTarget::Id("move-id"),
                    },
                    MoveEndpoint {
                        path: &fixture.journal.destination,
                        revision: FileRevision::from_bytes(DEST_OLD),
                        target: EditTarget::HeadlineAt(b"# destination\r\n".len()),
                    },
                )
            };
            crate::atomic::AFTER_STAGING.with(|hook| *hook.borrow_mut() = None);
            assert!(called.get());
            assert!(matches!(
                result,
                Err(MoveError::Uncertain(error)) if matches!(*error, MoveError::Conflict { .. })
            ));
            assert_eq!(fs::read(&fixture.journal.source).unwrap(), SOURCE_NEW);
            assert_eq!(
                fs::read(&fixture.journal.destination).unwrap(),
                edited_destination
            );
            let saved = fs::read(fixture.coordinator.journal_path()).unwrap();
            let journal = MoveJournal::decode(&saved).unwrap();
            assert_eq!(journal.source_before, SOURCE_OLD);
            assert_eq!(journal.destination_after, DEST_NEW);
            assert!(fixture.coordinator.recover_move().is_err());
            assert_eq!(fs::read(fixture.coordinator.journal_path()).unwrap(), saved);
            assert!(matches!(
                fixture.coordinator.write_checked(
                    &fixture.journal.source,
                    FileRevision::from_bytes(SOURCE_NEW),
                    SOURCE_NEW,
                ),
                Err(WriteError::PendingMove { .. })
            ));
        }
    }

    #[test]
    fn stale_save_after_final_check_retains_subtree_for_reconciliation() {
        for recovering in [false, true] {
            let fixture = Fixture::new();
            if recovering {
                persist_journal(&fixture.coordinator.journal_path(), &fixture.journal).unwrap();
            }
            let destination = fixture.journal.destination.clone();
            AFTER_FINAL_CHECK.with(|hook| {
                *hook.borrow_mut() = Some(Box::new(move || {
                    fs::write(destination, DEST_OLD).unwrap();
                }));
            });
            if recovering {
                assert!(fixture.coordinator.recover_move().unwrap());
            } else {
                fixture
                    .coordinator
                    .move_subtree_checked(
                        MoveEndpoint {
                            path: &fixture.journal.source,
                            revision: FileRevision::from_bytes(SOURCE_OLD),
                            target: EditTarget::Id("move-id"),
                        },
                        MoveEndpoint {
                            path: &fixture.journal.destination,
                            revision: FileRevision::from_bytes(DEST_OLD),
                            target: EditTarget::HeadlineAt(b"# destination\r\n".len()),
                        },
                    )
                    .unwrap();
            }
            assert_eq!(fs::read(&fixture.journal.source).unwrap(), SOURCE_NEW);
            assert_eq!(fs::read(&fixture.journal.destination).unwrap(), DEST_OLD);
            let saved = fs::read(fixture.coordinator.journal_path()).unwrap();
            let journal = MoveJournal::decode(&saved).unwrap();
            assert_eq!(journal.source_before, SOURCE_OLD);
            assert_eq!(journal.destination_after, DEST_NEW);
            assert!(fixture.coordinator.recover_move().is_err());
            assert_eq!(fs::read(fixture.coordinator.journal_path()).unwrap(), saved);
            assert!(matches!(
                fixture.coordinator.write_checked(
                    &fixture.journal.source,
                    FileRevision::from_bytes(SOURCE_NEW),
                    SOURCE_NEW,
                ),
                Err(WriteError::PendingMove { .. })
            ));
        }
    }

    #[test]
    fn delayed_acknowledgement_cannot_discard_a_different_subtree() {
        let fixture = Fixture::new();
        let path = fixture.coordinator.journal_path();
        persist_journal(&path, &fixture.journal).unwrap();
        let inspected = fixture.coordinator.pending_move().unwrap().unwrap();
        let source = FileRevision::from_bytes(SOURCE_NEW);
        let destination = FileRevision::from_bytes(DEST_OLD);
        fs::write(&fixture.journal.source, SOURCE_NEW).unwrap();
        fixture
            .coordinator
            .acknowledge_move(&inspected, source, destination)
            .unwrap();

        let next = [SOURCE_NEW, b"* Another subtree\r\n"].concat();
        fs::write(&fixture.journal.source, &next).unwrap();
        fixture
            .coordinator
            .move_subtree_checked(
                MoveEndpoint {
                    path: &fixture.journal.source,
                    revision: FileRevision::from_bytes(&next),
                    target: EditTarget::HeadlineAt(SOURCE_NEW.len()),
                },
                MoveEndpoint {
                    path: &fixture.journal.destination,
                    revision: destination,
                    target: EditTarget::File,
                },
            )
            .unwrap();
        fs::write(&fixture.journal.destination, DEST_OLD).unwrap();
        assert_eq!(fs::read(&fixture.journal.source).unwrap(), SOURCE_NEW);
        let saved = fs::read(&path).unwrap();
        let delayed = WriteCoordinator::new(fixture.root.join("state"));
        assert!(matches!(
            delayed.acknowledge_move(&inspected, source, destination),
            Err(MoveError::Conflict { .. })
        ));
        assert_eq!(fs::read(path).unwrap(), saved);
    }

    #[test]
    fn acknowledgement_requires_inspected_revisions_and_unblocks_writes() {
        let fixture = Fixture::new();
        persist_journal(&fixture.coordinator.journal_path(), &fixture.journal).unwrap();
        fs::write(&fixture.journal.source, SOURCE_NEW).unwrap();
        fs::write(&fixture.journal.destination, DEST_NEW).unwrap();
        let pending = fixture.coordinator.pending_move().unwrap().unwrap();
        assert_eq!(pending.source_before, SOURCE_OLD);
        assert_eq!(pending.destination_after, DEST_NEW);
        let reconciled = [DEST_NEW, b"# reconciled\r\n"].concat();
        fs::write(&fixture.journal.destination, &reconciled).unwrap();
        assert!(matches!(
            fixture.coordinator.acknowledge_move(
                &pending,
                FileRevision::from_bytes(SOURCE_NEW),
                FileRevision::from_bytes(DEST_NEW)
            ),
            Err(MoveError::Write(WriteError::StaleRevision { .. }))
        ));
        assert!(matches!(
            fixture.coordinator.write_checked(
                &fixture.journal.source,
                FileRevision::from_bytes(SOURCE_NEW),
                SOURCE_NEW
            ),
            Err(WriteError::PendingMove { .. })
        ));
        assert!(
            fixture
                .coordinator
                .acknowledge_move(
                    &pending,
                    FileRevision::from_bytes(SOURCE_NEW),
                    FileRevision::from_bytes(&reconciled)
                )
                .unwrap()
        );
        assert!(fixture.coordinator.pending_move().unwrap().is_none());
        assert!(
            !fixture
                .coordinator
                .acknowledge_move(
                    &pending,
                    FileRevision::from_bytes(SOURCE_NEW),
                    FileRevision::from_bytes(&reconciled)
                )
                .unwrap()
        );
        assert_eq!(fs::read(&fixture.journal.destination).unwrap(), reconciled);
        fixture
            .coordinator
            .write_checked(
                &fixture.journal.source,
                FileRevision::from_bytes(SOURCE_NEW),
                SOURCE_NEW,
            )
            .unwrap();
    }

    #[test]
    fn acknowledgement_syncs_reconciled_files_and_directories_before_removal() {
        let fixture = Fixture::new();
        persist_journal(&fixture.coordinator.journal_path(), &fixture.journal).unwrap();
        let source = [SOURCE_NEW, b"# reconciled source\r\n"].concat();
        let destination = [DEST_NEW, b"# reconciled destination\r\n"].concat();
        fs::write(&fixture.journal.source, &source).unwrap();
        fs::write(&fixture.journal.destination, &destination).unwrap();
        OBSERVED_STAGES.with(|stages| stages.borrow_mut().clear());
        assert!(
            fixture
                .coordinator
                .acknowledge_move(
                    &fixture.journal,
                    FileRevision::from_bytes(&source),
                    FileRevision::from_bytes(&destination),
                )
                .unwrap()
        );
        OBSERVED_STAGES.with(|stages| {
            assert_eq!(
                *stages.borrow(),
                [
                    Stage::AckSourceFileSynced,
                    Stage::AckSourceDirectorySynced,
                    Stage::AckDestinationFileSynced,
                    Stage::AckDestinationDirectorySynced,
                    Stage::JournalRemoved,
                ]
            );
        });
        assert_eq!(fs::read(&fixture.journal.source).unwrap(), source);
        assert_eq!(fs::read(&fixture.journal.destination).unwrap(), destination);
    }

    #[test]
    fn sync_failures_and_interruptions_keep_reconciled_files_and_journal() {
        for stage in [
            Stage::AckSourceFileSynced,
            Stage::AckSourceDirectorySynced,
            Stage::AckDestinationFileSynced,
            Stage::AckDestinationDirectorySynced,
        ] {
            for fail_sync in [false, true] {
                let fixture = Fixture::new();
                persist_journal(&fixture.coordinator.journal_path(), &fixture.journal).unwrap();
                let journal = fs::read(fixture.coordinator.journal_path()).unwrap();
                let source = [SOURCE_NEW, b"# external source\r\n"].concat();
                let destination = [DEST_NEW, b"# external destination\r\n"].concat();
                fs::write(&fixture.journal.source, &source).unwrap();
                fs::write(&fixture.journal.destination, &destination).unwrap();
                if fail_sync {
                    FAIL_ACK_SYNC.set(Some(stage));
                } else {
                    INTERRUPT_AT.set(Some(stage));
                }
                let result = fixture.coordinator.acknowledge_move(
                    &fixture.journal,
                    FileRevision::from_bytes(&source),
                    FileRevision::from_bytes(&destination),
                );
                FAIL_ACK_SYNC.set(None);
                INTERRUPT_AT.set(None);
                if fail_sync {
                    assert!(matches!(result, Err(MoveError::Io { .. })));
                } else {
                    assert!(result.is_err());
                }
                assert_eq!(fs::read(&fixture.journal.source).unwrap(), source);
                assert_eq!(fs::read(&fixture.journal.destination).unwrap(), destination);
                assert_eq!(
                    fs::read(fixture.coordinator.journal_path()).unwrap(),
                    journal
                );
                let restarted = WriteCoordinator::new(fixture.root.join("state"));
                assert!(restarted.pending_move().unwrap().is_some());
                assert!(
                    restarted
                        .acknowledge_move(
                            &fixture.journal,
                            FileRevision::from_bytes(&source),
                            FileRevision::from_bytes(&destination),
                        )
                        .unwrap()
                );
            }
        }
    }

    #[test]
    fn recreated_parent_ancestors_are_synced_before_acknowledgement() {
        for move_source in [false, true] {
            let mut fixture = Fixture::new();
            let outer = fixture.root.join("vault/restored");
            let inner = outer.join("nested");
            fs::create_dir_all(&inner).unwrap();
            let restored = inner.join("restored.org");
            let (before, after) = if move_source {
                fixture.journal.source = restored.clone();
                (SOURCE_OLD, SOURCE_NEW)
            } else {
                fixture.journal.destination = restored.clone();
                (DEST_OLD, DEST_NEW)
            };
            fs::write(&restored, before).unwrap();
            persist_journal(&fixture.coordinator.journal_path(), &fixture.journal).unwrap();
            let journal = fs::read(fixture.coordinator.journal_path()).unwrap();

            fs::remove_file(&restored).unwrap();
            fs::remove_dir(&inner).unwrap();
            fs::remove_dir(&outer).unwrap();
            fs::create_dir_all(&inner).unwrap();
            fs::write(&restored, after).unwrap();
            fs::write(&fixture.journal.source, SOURCE_NEW).unwrap();
            fs::write(&fixture.journal.destination, DEST_NEW).unwrap();

            let canonical = fs::canonicalize(&inner).unwrap();
            let mut ancestors: Vec<PathBuf> = inner
                .ancestors()
                .chain(canonical.ancestors())
                .map(Path::to_path_buf)
                .collect();
            ancestors.sort();
            ancestors.dedup();
            for directory in &ancestors {
                for fail_sync in [false, true] {
                    if fail_sync {
                        FAIL_SYNC_DIRECTORY
                            .with(|target| *target.borrow_mut() = Some(directory.clone()));
                    } else {
                        INTERRUPT_SYNC_DIRECTORY
                            .with(|target| *target.borrow_mut() = Some(directory.clone()));
                    }
                    let result = fixture.coordinator.acknowledge_move(
                        &fixture.journal,
                        FileRevision::from_bytes(SOURCE_NEW),
                        FileRevision::from_bytes(DEST_NEW),
                    );
                    FAIL_SYNC_DIRECTORY.with(|target| *target.borrow_mut() = None);
                    INTERRUPT_SYNC_DIRECTORY.with(|target| *target.borrow_mut() = None);
                    assert!(result.is_err(), "directory {}", directory.display());
                    assert_eq!(
                        fs::read(fixture.coordinator.journal_path()).unwrap(),
                        journal
                    );
                    fixture.assert_moved();
                }
            }
            OBSERVED_DIRECTORIES.with(|paths| paths.borrow_mut().clear());
            assert!(
                fixture
                    .coordinator
                    .acknowledge_move(
                        &fixture.journal,
                        FileRevision::from_bytes(SOURCE_NEW),
                        FileRevision::from_bytes(DEST_NEW),
                    )
                    .unwrap()
            );
            OBSERVED_DIRECTORIES.with(|paths| {
                let paths = paths.borrow();
                for directory in &ancestors {
                    assert!(
                        paths.contains(directory),
                        "directory {}",
                        directory.display()
                    );
                }
                let inner_at = paths.iter().position(|path| path == &inner).unwrap();
                let outer_at = paths.iter().position(|path| path == &outer).unwrap();
                assert!(inner_at < outer_at);
            });
        }
    }

    #[cfg(unix)]
    #[test]
    fn acknowledgement_syncs_ancestors_of_intermediate_symlink_targets() {
        use std::os::unix::fs::symlink;

        let mut fixture = Fixture::new();
        let vault = fixture.root.join("vault");
        let intermediate = vault.join("left/middle");
        let destination = vault.join("right/target");
        fs::create_dir_all(&intermediate).unwrap();
        fs::create_dir_all(&destination).unwrap();
        let hidden = vault.join("hidden");
        fs::create_dir(&hidden).unwrap();
        symlink("../left/middle", hidden.join("hop")).unwrap();
        symlink("hidden/hop", vault.join("bridge")).unwrap();
        symlink(&destination, intermediate.join("link")).unwrap();
        fixture.journal.destination = vault.join("bridge/link/destination.org");
        fs::write(&fixture.journal.destination, DEST_NEW).unwrap();
        fs::write(&fixture.journal.source, SOURCE_NEW).unwrap();
        persist_journal(&fixture.coordinator.journal_path(), &fixture.journal).unwrap();
        FAIL_SYNC_DIRECTORY.with(|target| *target.borrow_mut() = Some(hidden));
        let result = fixture.coordinator.acknowledge_move(
            &fixture.journal,
            FileRevision::from_bytes(SOURCE_NEW),
            FileRevision::from_bytes(DEST_NEW),
        );
        FAIL_SYNC_DIRECTORY.with(|target| *target.borrow_mut() = None);
        assert!(result.is_err());
        assert!(fixture.coordinator.pending_move().unwrap().is_some());
        let intermediate_parent = fs::canonicalize(vault.join("left")).unwrap();
        FAIL_SYNC_DIRECTORY.with(|target| *target.borrow_mut() = Some(intermediate_parent.clone()));
        let result = fixture.coordinator.acknowledge_move(
            &fixture.journal,
            FileRevision::from_bytes(SOURCE_NEW),
            FileRevision::from_bytes(DEST_NEW),
        );
        FAIL_SYNC_DIRECTORY.with(|target| *target.borrow_mut() = None);
        assert!(result.is_err());
        assert!(fixture.coordinator.pending_move().unwrap().is_some());
        fixture.assert_moved();
        OBSERVED_DIRECTORIES.with(|paths| paths.borrow_mut().clear());
        assert!(
            fixture
                .coordinator
                .acknowledge_move(
                    &fixture.journal,
                    FileRevision::from_bytes(SOURCE_NEW),
                    FileRevision::from_bytes(DEST_NEW),
                )
                .unwrap()
        );
        OBSERVED_DIRECTORIES.with(|paths| {
            assert!(paths.borrow().contains(&intermediate_parent));
        });
    }

    #[cfg(all(unix, not(target_os = "macos")))]
    #[test]
    fn guarded_recovery_keeps_partial_move_on_unsupported_platform() {
        let fixture = Fixture::new();
        let path = fixture.coordinator.journal_path();
        persist_journal_with_format(&path, &fixture.journal, MoveFormat::Guarded).unwrap();
        fs::write(&fixture.journal.destination, DEST_NEW).unwrap();
        let saved_journal = fs::read(&path).unwrap();

        assert!(matches!(
            fixture.coordinator.recover_move(),
            Err(MoveError::Write(WriteError::UnsupportedMetadata { .. }))
        ));
        assert_eq!(fs::read(&fixture.journal.source).unwrap(), SOURCE_OLD);
        assert_eq!(fs::read(&fixture.journal.destination).unwrap(), DEST_NEW);
        assert_eq!(fs::read(path).unwrap(), saved_journal);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn guarded_recovery_rechecks_metadata_before_removing_source() {
        let fixture = Fixture::new();
        let mut journal =
            MoveJournal::decode(&fixture.journal.encode(MoveFormat::Guarded).unwrap()).unwrap();
        journal.source = fs::canonicalize(&journal.source).unwrap();
        journal.destination = fs::canonicalize(&journal.destination).unwrap();
        let path = fixture.coordinator.journal_path();
        persist_journal_with_format(&path, &journal, MoveFormat::Guarded).unwrap();
        fs::write(&journal.destination, DEST_NEW).unwrap();
        let hard_link = fixture.root.join("source-alias");
        fs::hard_link(&journal.source, &hard_link).unwrap();
        let saved_journal = fs::read(&path).unwrap();

        assert!(matches!(
            fixture.coordinator.recover_move(),
            Err(MoveError::Write(WriteError::UnsupportedMetadata { .. }))
        ));
        assert_eq!(fs::read(&journal.source).unwrap(), SOURCE_OLD);
        assert_eq!(fs::read(&journal.destination).unwrap(), DEST_NEW);
        assert_eq!(fs::read(&path).unwrap(), saved_journal);

        fs::remove_file(hard_link).unwrap();
        assert_eq!(
            fixture.coordinator.recover_move_status().unwrap(),
            MoveRecovery::JournalReplayed
        );
        assert_eq!(fs::read(&journal.source).unwrap(), SOURCE_NEW);
        assert_eq!(fs::read(&journal.destination).unwrap(), DEST_NEW);
        assert_eq!(fs::read(&path).unwrap(), saved_journal);
    }

    #[test]
    fn recovery_upgrades_legacy_journal_before_replacing_files() {
        for stage in [
            Stage::Staged,
            Stage::Published,
            Stage::JournalSynced,
            Stage::DestinationWritten,
        ] {
            let fixture = Fixture::new();
            let path = fixture.coordinator.journal_path();
            let mut bytes = fixture.journal.encode(MoveFormat::Retained).unwrap();
            bytes[..MAGIC.len()].copy_from_slice(LEGACY_MAGIC);
            let checksum_at = bytes.len() - 32;
            let checksum = Sha256::digest(&bytes[..checksum_at]);
            bytes[checksum_at..].copy_from_slice(&checksum);
            fs::write(&path, bytes).unwrap();
            INTERRUPT_AT.set(Some(stage));
            let result = fixture.coordinator.recover_move();
            INTERRUPT_AT.set(None);
            assert!(result.is_err());
            assert!(fixture.coordinator.recover_move().unwrap());
            assert!(fs::read(&path).unwrap().starts_with(MAGIC));
            fixture.assert_moved();
            assert!(fixture.coordinator.pending_move().unwrap().is_some());
        }
    }

    #[test]
    fn interrupted_acknowledgement_never_changes_files() {
        let fixture = Fixture::new();
        persist_journal(&fixture.coordinator.journal_path(), &fixture.journal).unwrap();
        fs::write(&fixture.journal.source, SOURCE_NEW).unwrap();
        fs::write(&fixture.journal.destination, DEST_NEW).unwrap();
        INTERRUPT_AT.set(Some(Stage::JournalRemoved));
        let result = fixture.coordinator.acknowledge_move(
            &fixture.journal,
            FileRevision::from_bytes(SOURCE_NEW),
            FileRevision::from_bytes(DEST_NEW),
        );
        INTERRUPT_AT.set(None);
        assert!(result.is_err());
        fixture.assert_moved();
        assert!(fixture.coordinator.pending_move().unwrap().is_none());
    }

    #[test]
    fn source_edit_during_destination_staging_is_not_overwritten() {
        let fixture = Fixture::new();
        let source = fixture.journal.source.clone();
        let destination = fs::canonicalize(&fixture.journal.destination).unwrap();
        let edited_source = [SOURCE_OLD, b"# external\r\n"].concat();
        let external_bytes = edited_source.clone();
        crate::atomic::AFTER_STAGING.with(|hook| {
            *hook.borrow_mut() = Some(Box::new(move |path| {
                if fs::canonicalize(path).unwrap() == destination {
                    fs::write(&source, &external_bytes).unwrap();
                }
            }));
        });
        let result = fixture.coordinator.move_subtree_checked(
            MoveEndpoint {
                path: &fixture.journal.source,
                revision: FileRevision::from_bytes(SOURCE_OLD),
                target: EditTarget::Id("move-id"),
            },
            MoveEndpoint {
                path: &fixture.journal.destination,
                revision: FileRevision::from_bytes(DEST_OLD),
                target: EditTarget::HeadlineAt(b"# destination\r\n".len()),
            },
        );
        crate::atomic::AFTER_STAGING.with(|hook| *hook.borrow_mut() = None);
        assert!(matches!(
            result,
            Err(MoveError::Uncertain(error))
                if matches!(*error, MoveError::Write(WriteError::StaleRevision { .. }))
        ));
        assert_eq!(fs::read(&fixture.journal.source).unwrap(), edited_source);
        assert_eq!(fs::read(&fixture.journal.destination).unwrap(), DEST_NEW);
        assert!(matches!(
            fixture.coordinator.recover_move(),
            Err(MoveError::Conflict { .. })
        ));
        assert!(fixture.coordinator.journal_path().exists());
    }

    #[test]
    fn external_edits_and_invalid_states_leave_every_byte_untouched() {
        for stage in 0..4 {
            let fixture = Fixture::new();
            let path = fixture.coordinator.journal_path();
            persist_journal(&path, &fixture.journal).unwrap();
            match stage {
                0 => fs::write(&fixture.journal.source, b"external source").unwrap(),
                1 => fs::write(&fixture.journal.destination, b"external destination").unwrap(),
                2 => {
                    fs::write(&fixture.journal.source, SOURCE_NEW).unwrap();
                }
                _ => {
                    fs::write(&fixture.journal.destination, DEST_NEW).unwrap();
                    fs::write(&fixture.journal.source, b"external source").unwrap();
                }
            }
            let src = fs::read(&fixture.journal.source).unwrap();
            let dst = fs::read(&fixture.journal.destination).unwrap();
            let journal = fs::read(&path).unwrap();
            assert!(matches!(
                fixture.coordinator.recover_move(),
                Err(MoveError::Conflict { .. })
            ));
            assert_eq!(fs::read(&fixture.journal.source).unwrap(), src);
            assert_eq!(fs::read(&fixture.journal.destination).unwrap(), dst);
            assert_eq!(fs::read(&path).unwrap(), journal);
            assert!(matches!(
                fixture.coordinator.write_checked(
                    &fixture.journal.source,
                    FileRevision::from_bytes(&src),
                    b"overwrite"
                ),
                Err(WriteError::PendingMove { .. })
            ));
        }
    }

    #[test]
    fn corrupt_journal_is_retained_and_blocks_writes() {
        let fixture = Fixture::new();
        let path = fixture.coordinator.journal_path();
        fs::write(&path, b"truncated").unwrap();
        assert!(matches!(
            fixture.coordinator.recover_move(),
            Err(MoveError::InvalidJournal)
        ));
        fixture.assert_original();
        assert_eq!(fs::read(&path).unwrap(), b"truncated");
        assert!(matches!(
            fixture.coordinator.write_checked(
                &fixture.journal.source,
                FileRevision::from_bytes(SOURCE_OLD),
                b"overwrite"
            ),
            Err(WriteError::PendingMove { .. })
        ));
    }

    #[test]
    fn stale_move_and_deleted_recovery_target_preserve_remaining_data() {
        let fixture = Fixture::new();
        fs::write(&fixture.journal.source, b"external source").unwrap();
        let stale = fixture
            .coordinator
            .move_subtree_checked(
                MoveEndpoint {
                    path: &fixture.journal.source,
                    revision: FileRevision::from_bytes(SOURCE_OLD),
                    target: EditTarget::Id("move-id"),
                },
                MoveEndpoint {
                    path: &fixture.journal.destination,
                    revision: FileRevision::from_bytes(DEST_OLD),
                    target: EditTarget::HeadlineAt(b"# destination\r\n".len()),
                },
            )
            .unwrap_err();
        assert!(!stale.outcome_uncertain());
        assert!(matches!(
            stale,
            MoveError::Write(WriteError::StaleRevision { .. })
        ));
        assert_eq!(
            fs::read(&fixture.journal.source).unwrap(),
            b"external source"
        );
        assert_eq!(fs::read(&fixture.journal.destination).unwrap(), DEST_OLD);
        assert!(!fixture.coordinator.journal_path().exists());

        fs::write(&fixture.journal.source, SOURCE_OLD).unwrap();
        persist_journal(&fixture.coordinator.journal_path(), &fixture.journal).unwrap();
        fs::remove_file(&fixture.journal.destination).unwrap();
        assert!(fixture.coordinator.recover_move().is_err());
        assert_eq!(fs::read(&fixture.journal.source).unwrap(), SOURCE_OLD);
        assert!(fixture.coordinator.journal_path().exists());
        assert!(!fixture.journal.destination.exists());
    }

    #[test]
    fn pending_move_and_pre_write_conflicts_remain_terminal() {
        let fixture = Fixture::new();
        fixture
            .coordinator
            .move_subtree_checked(
                MoveEndpoint {
                    path: &fixture.journal.source,
                    revision: FileRevision::from_bytes(SOURCE_OLD),
                    target: EditTarget::Id("move-id"),
                },
                MoveEndpoint {
                    path: &fixture.journal.destination,
                    revision: FileRevision::from_bytes(DEST_OLD),
                    target: EditTarget::HeadlineAt(b"# destination\r\n".len()),
                },
            )
            .unwrap();
        let updated = MoveEndpoint {
            path: &fixture.journal.source,
            revision: FileRevision::from_bytes(SOURCE_NEW),
            target: EditTarget::Id("move-id"),
        };
        let destination = MoveEndpoint {
            path: &fixture.journal.destination,
            revision: FileRevision::from_bytes(DEST_NEW),
            target: EditTarget::HeadlineAt(b"# destination\r\n".len()),
        };
        let pending = fixture
            .coordinator
            .move_subtree_checked(updated, destination)
            .unwrap_err();
        assert!(matches!(
            pending,
            MoveError::Write(WriteError::PendingMove { .. })
        ));
        assert!(!pending.outcome_uncertain());
        fixture.assert_moved();
    }

    #[test]
    fn moves_a_backlog_copy_without_changing_other_bytes() {
        let fixture = Fixture::new();
        let backlog = include_str!("../../../TODO.org");
        let subtree = "** DONE Coordinate local writers and check source revisions before atomic replacement\n\
:PROPERTIES:\n\
:ID: 01a28f40-cd26-7769-b37d-4faf43b222d8\n\
:EXP_KEY: SYNC-2\n\
:EXP_MODEL: openai/gpt-6.2-sol#high\n\
:END:\n\
Depends on: [[id:01a28f40-cd26-7769-b37d-4f99acb7a9d1][ORG-4]]\n";
        assert_eq!(backlog.matches(subtree).count(), 1);
        fs::write(&fixture.journal.source, backlog).unwrap();
        fs::write(&fixture.journal.destination, "* Destination\n").unwrap();
        fixture
            .coordinator
            .move_subtree_checked(
                MoveEndpoint {
                    path: &fixture.journal.source,
                    revision: FileRevision::from_bytes(backlog.as_bytes()),
                    target: EditTarget::Id("01a28f40-cd26-7769-b37d-4faf43b222d8"),
                },
                MoveEndpoint {
                    path: &fixture.journal.destination,
                    revision: FileRevision::from_bytes(b"* Destination\n"),
                    target: EditTarget::HeadlineAt(0),
                },
            )
            .unwrap();
        assert_eq!(
            fs::read(&fixture.journal.source).unwrap(),
            backlog.replacen(subtree, "", 1).as_bytes()
        );
        assert_eq!(
            fs::read(&fixture.journal.destination).unwrap(),
            format!("* Destination\n{subtree}").as_bytes()
        );
    }

    #[test]
    fn recover_move_refuses_journal_escaping_configured_vault_root() {
        let fixture = Fixture::new();
        let vault = fixture.root.join("vault");
        let outside_dir = fixture.root.join("outside");
        fs::create_dir_all(&outside_dir).unwrap();
        let outside = outside_dir.join("escape.org");
        fs::write(&outside, DEST_OLD).unwrap();
        let coordinator = fixture.coordinator.clone().with_vault_root(&vault);
        let journal_path = fixture.root.join("state/move.journal");

        // 1. Direct outside destination path.
        let escaped = MoveJournal {
            source: fixture.journal.source.clone(),
            destination: outside.clone(),
            source_before: SOURCE_OLD.to_vec(),
            source_after: SOURCE_NEW.to_vec(),
            destination_before: DEST_OLD.to_vec(),
            destination_after: DEST_NEW.to_vec(),
        };
        persist_journal(&journal_path, &escaped).unwrap();
        let raw_journal = fs::read(&journal_path).unwrap();
        let error = coordinator.recover_move_status().unwrap_err();
        assert!(matches!(
            error,
            MoveError::Write(WriteError::InvalidPath { .. })
        ));
        assert_eq!(fs::read(&fixture.journal.source).unwrap(), SOURCE_OLD);
        assert_eq!(fs::read(&outside).unwrap(), DEST_OLD);
        assert_eq!(fs::read(&journal_path).unwrap(), raw_journal);

        // 2. Symlinked directory inside vault pointing outside.
        #[cfg(unix)]
        {
            let link_dir = vault.join("escape-dir");
            std::os::unix::fs::symlink(&outside_dir, &link_dir).unwrap();
            let linked_outside = link_dir.join("escape.org");
            let via_symlink_dir = MoveJournal {
                source: fixture.journal.source.clone(),
                destination: linked_outside,
                source_before: SOURCE_OLD.to_vec(),
                source_after: SOURCE_NEW.to_vec(),
                destination_before: DEST_OLD.to_vec(),
                destination_after: DEST_NEW.to_vec(),
            };
            persist_journal(&journal_path, &via_symlink_dir).unwrap();
            let error = coordinator.recover_move_status().unwrap_err();
            assert!(matches!(
                error,
                MoveError::Write(WriteError::InvalidPath { .. })
            ));
            assert_eq!(fs::read(&outside).unwrap(), DEST_OLD);

            // 3. Leaf symlink inside vault pointing outside.
            let leaf_link = vault.join("leaf-escape.org");
            std::os::unix::fs::symlink(&outside, &leaf_link).unwrap();
            let via_leaf_symlink = MoveJournal {
                source: fixture.journal.source.clone(),
                destination: leaf_link,
                source_before: SOURCE_OLD.to_vec(),
                source_after: SOURCE_NEW.to_vec(),
                destination_before: DEST_OLD.to_vec(),
                destination_after: DEST_NEW.to_vec(),
            };
            persist_journal(&journal_path, &via_leaf_symlink).unwrap();
            let error = coordinator.recover_move_status().unwrap_err();
            assert!(matches!(
                error,
                MoveError::Write(WriteError::SymlinkRefused { .. })
            ));
            assert_eq!(fs::read(&outside).unwrap(), DEST_OLD);
        }
    }

    #[test]
    fn recover_move_replays_valid_in_vault_journal_with_configured_vault_root() {
        let fixture = Fixture::new();
        let vault = fixture.root.join("vault");
        let coordinator = fixture.coordinator.clone().with_vault_root(&vault);
        let journal_path = fixture.root.join("state/move.journal");
        persist_journal(&journal_path, &fixture.journal).unwrap();
        assert_eq!(
            coordinator.recover_move_status().unwrap(),
            MoveRecovery::JournalReplayed
        );
        fixture.assert_moved();
    }
}
