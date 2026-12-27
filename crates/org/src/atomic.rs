use std::collections::BTreeSet;
use std::ffi::OsStr;
use std::fmt;
use std::fs::{self, File, OpenOptions};
use std::io::{self, Read, Write};
#[cfg(unix)]
use std::os::unix::ffi::OsStrExt;
#[cfg(unix)]
use std::os::unix::fs::{MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use sha2::{Digest, Sha256};

const MAX_TEMP_ATTEMPTS: usize = 64;
static NEXT_TEMP_ID: AtomicU64 = AtomicU64::new(0);

#[cfg(test)]
type StagingHook = Box<dyn FnMut(&Path)>;

#[cfg(test)]
thread_local! {
    pub(crate) static AFTER_STAGING: std::cell::RefCell<Option<StagingHook>> =
        std::cell::RefCell::new(None);
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub struct FileRevision {
    sha256: [u8; 32],
    len: u64,
}

impl FileRevision {
    pub fn from_bytes(bytes: &[u8]) -> Self {
        Self {
            sha256: Sha256::digest(bytes).into(),
            len: bytes.len() as u64,
        }
    }

    fn sha256_hex(&self) -> String {
        to_hex(&self.sha256)
    }
}

impl fmt::Display for FileRevision {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} ({} bytes)", self.sha256_hex(), self.len)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FileSnapshot {
    pub bytes: Vec<u8>,
    pub revision: FileRevision,
}

pub struct BatchWrite<'a> {
    pub path: &'a Path,
    pub expected: FileRevision,
    pub contents: &'a [u8],
}

#[derive(Debug)]
pub enum WriteError {
    UnsupportedMetadata {
        path: PathBuf,
        reason: &'static str,
    },
    PendingMove {
        path: PathBuf,
    },
    PendingTransaction {
        path: PathBuf,
    },
    StaleRevision {
        path: PathBuf,
        expected: FileRevision,
        actual: Option<FileRevision>,
    },
    SymlinkRefused {
        path: PathBuf,
    },
    NotRegularFile {
        path: PathBuf,
    },
    InvalidPath {
        path: PathBuf,
    },
    InvalidJournal {
        path: PathBuf,
        reason: &'static str,
    },
    UnsafeLockFile {
        path: PathBuf,
    },
    Io {
        path: PathBuf,
        operation: &'static str,
        source: io::Error,
    },
}

impl fmt::Display for WriteError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnsupportedMetadata { path, reason } => {
                write!(f, "refusing to replace {}: {reason}", path.display())
            }
            Self::PendingMove { path } => write!(
                f,
                "pending move at {}; recover or reconcile and acknowledge it before writing",
                path.display()
            ),
            Self::PendingTransaction { path } => write!(
                f,
                "pending coordinated write at {}; recover or reconcile it before writing",
                path.display()
            ),
            Self::StaleRevision {
                path,
                expected,
                actual: Some(actual),
            } => write!(
                f,
                "{} changed externally: expected {expected}, found {actual}",
                path.display()
            ),
            Self::StaleRevision {
                path,
                expected,
                actual: None,
            } => write!(
                f,
                "{} disappeared before write: expected {expected}",
                path.display()
            ),
            Self::SymlinkRefused { path } => {
                write!(f, "refusing to access symlink {}", path.display())
            }
            Self::NotRegularFile { path } => {
                write!(f, "{} is not a regular file", path.display())
            }
            Self::InvalidPath { path } => {
                write!(f, "invalid target file path {}", path.display())
            }
            Self::InvalidJournal { path, reason } => {
                write!(f, "invalid write journal for {}: {reason}", path.display())
            }
            Self::UnsafeLockFile { path } => {
                write!(
                    f,
                    "refusing lock file with multiple hard links {}",
                    path.display()
                )
            }
            Self::Io {
                path,
                operation,
                source,
            } => write!(f, "cannot {operation} {}: {source}", path.display()),
        }
    }
}

impl std::error::Error for WriteError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Io { source, .. } => Some(source),
            Self::StaleRevision { .. }
            | Self::UnsupportedMetadata { .. }
            | Self::PendingMove { .. }
            | Self::PendingTransaction { .. }
            | Self::SymlinkRefused { .. }
            | Self::NotRegularFile { .. }
            | Self::InvalidPath { .. }
            | Self::InvalidJournal { .. }
            | Self::UnsafeLockFile { .. } => None,
        }
    }
}

pub fn read_revision(path: &Path) -> Result<FileSnapshot, WriteError> {
    let (bytes, _) = read_regular_file(path, path)?;
    let revision = FileRevision::from_bytes(&bytes);
    Ok(FileSnapshot { bytes, revision })
}

pub fn create_resolution(
    left: (&Path, FileRevision),
    right: (&Path, FileRevision),
    destination: &Path,
    contents: &[u8],
) -> Result<(), WriteError> {
    let (parent, name) = split_target(destination)?;
    let canonical_parent =
        fs::canonicalize(parent).map_err(|source| io_error(parent, "resolve", source))?;
    read_locked_target(left.0, left.0, left.1)?;
    read_locked_target(right.0, right.0, right.1)?;
    let (mut file, path) = create_temp_file(&canonical_parent, destination)?;
    let guard = TempFileGuard { path, armed: true };
    file.write_all(contents)
        .map_err(|source| io_error(&guard.path, "write temporary file", source))?;
    file.sync_all()
        .map_err(|source| io_error(&guard.path, "sync temporary file", source))?;
    drop(file);
    let canonical_destination = canonical_parent.join(name);
    publish_resolution(
        guard,
        left,
        right,
        &canonical_destination,
        &canonical_parent,
    )
}

fn publish_resolution(
    guard: TempFileGuard,
    left: (&Path, FileRevision),
    right: (&Path, FileRevision),
    destination: &Path,
    canonical_parent: &Path,
) -> Result<(), WriteError> {
    read_locked_target(left.0, left.0, left.1)?;
    read_locked_target(right.0, right.0, right.1)?;
    fs::hard_link(&guard.path, destination)
        .map_err(|source| io_error(destination, "create resolution without replacing", source))?;
    sync_parent_dir(canonical_parent);
    Ok(())
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WriteCoordinator {
    lock_dir: PathBuf,
    move_sync_dir: PathBuf,
    vault_root: Option<PathBuf>,
}

/// Exclusive coordinated-writer ownership held across a complete read-plan-write operation.
pub struct WriterGuard<'a> {
    coordinator: &'a WriteCoordinator,
    _lock: LockGuard,
}

impl WriterGuard<'_> {
    pub(crate) fn check(&self, coordinator: &WriteCoordinator) -> Result<(), WriteError> {
        if std::ptr::eq(self.coordinator, coordinator)
            || self.coordinator.lock_dir == coordinator.lock_dir
        {
            return Ok(());
        }
        Err(WriteError::Io {
            path: coordinator.lock_dir.clone(),
            operation: "verify writer ownership",
            source: io::Error::other("writer guard belongs to another coordination directory"),
        })
    }
}

impl WriteCoordinator {
    /// Creates a coordinator storing advisory lock files in `lock_dir`, which must stay outside synced vaults.
    pub fn new(lock_dir: impl Into<PathBuf>) -> Self {
        let lock_dir = lock_dir.into();
        Self {
            move_sync_dir: lock_dir.clone(),
            lock_dir,
            vault_root: None,
        }
    }

    /// Keeps `lock_dir` as the operational coordination identity while syncing
    /// move-journal publication ancestors through the supplied absolute path.
    pub fn with_move_sync_dir(mut self, path: impl Into<PathBuf>) -> Self {
        self.move_sync_dir = path.into();
        self
    }

    pub(crate) fn move_sync_dir(&self) -> &Path {
        &self.move_sync_dir
    }

    pub fn with_vault_root(mut self, vault_root: impl Into<PathBuf>) -> Self {
        self.vault_root = Some(vault_root.into());
        self
    }

    pub(crate) fn ensure_within_vault_root(&self, display: &Path) -> Result<(), WriteError> {
        let Some(vault_root) = &self.vault_root else {
            return Ok(());
        };
        let canonical_root = fs::canonicalize(vault_root)
            .map_err(|source| io_error(vault_root, "resolve vault root", source))?;
        reject_non_regular_if_present(display)?;
        let (parent, _name) = split_target(display)?;
        let canonical_parent =
            fs::canonicalize(parent).map_err(|source| io_error(parent, "resolve", source))?;
        if !canonical_parent.starts_with(&canonical_root) {
            return Err(WriteError::InvalidPath {
                path: display.to_path_buf(),
            });
        }
        Ok(())
    }

    /// Acquires exclusive writer ownership for a complete coordinated operation.
    /// Locked methods reuse this ownership without reacquiring the gate.
    pub fn lock_writer(&self) -> Result<WriterGuard<'_>, WriteError> {
        Ok(WriterGuard {
            coordinator: self,
            _lock: self.lock_gate()?,
        })
    }

    pub fn write_checked(
        &self,
        path: &Path,
        expected: FileRevision,
        contents: &[u8],
    ) -> Result<FileRevision, WriteError> {
        reject_non_regular_if_present(path)?;
        let _guard = self.lock_writer()?;
        self.recover_batch_locked()?;
        self.ensure_no_pending_move()?;
        self.write_checked_locked(path, expected, contents)
    }

    pub fn write_checked_with_metadata_guard(
        &self,
        path: &Path,
        expected: FileRevision,
        contents: &[u8],
    ) -> Result<FileRevision, WriteError> {
        self.write_guarded(path, expected, contents, false)
    }

    /// Requires a canonical parent and syncs the directory after replacement.
    /// An I/O error can occur after replacement. Do not retry without inspecting the source.
    pub fn write_durable_with_metadata_guard(
        &self,
        path: &Path,
        expected: FileRevision,
        contents: &[u8],
    ) -> Result<FileRevision, WriteError> {
        self.write_guarded(path, expected, contents, true)
    }

    pub fn write_durable_with_metadata_guard_locked(
        &self,
        guard: &WriterGuard<'_>,
        path: &Path,
        expected: FileRevision,
        contents: &[u8],
    ) -> Result<FileRevision, WriteError> {
        guard.check(self)?;
        self.write_guarded_locked(path, expected, contents, true)
    }

    pub fn write_batch_durable_with_metadata_guard(
        &self,
        writes: &[BatchWrite<'_>],
    ) -> Result<Vec<FileRevision>, WriteError> {
        let guard = self.lock_writer()?;
        self.write_batch_durable_with_metadata_guard_locked(&guard, writes)
    }

    pub fn write_batch_durable_with_metadata_guard_locked(
        &self,
        guard: &WriterGuard<'_>,
        writes: &[BatchWrite<'_>],
    ) -> Result<Vec<FileRevision>, WriteError> {
        guard.check(self)?;
        if writes.is_empty() {
            return Ok(Vec::new());
        }
        if writes.len() == 1 {
            let write = &writes[0];
            if self.vault_root.is_some() {
                self.validate_batch_target(write.path)?;
            }
            let revision =
                self.write_guarded_locked(write.path, write.expected, write.contents, true)?;
            return Ok(vec![revision]);
        }
        self.recover_batch_locked()?;
        self.ensure_no_pending_move()?;
        let mut target_paths = Vec::with_capacity(writes.len());
        let mut parents = BTreeSet::new();
        let mut seen = BTreeSet::new();
        for write in writes {
            let (parent, target) = self.validate_batch_target(write.path)?;
            if !seen.insert(target.clone()) {
                return Err(WriteError::InvalidPath {
                    path: write.path.to_path_buf(),
                });
            }
            parents.insert(parent);
            target_paths.push(target);
        }
        for parent in &parents {
            for directory in parent.ancestors() {
                if !directory.as_os_str().is_empty() {
                    sync_directory_required(directory)?;
                }
            }
        }
        let mut entries = Vec::with_capacity(writes.len());
        for (write, target) in writes.iter().zip(&target_paths) {
            let (before, _, _) = read_locked_target(target, write.path, write.expected)?;
            entries.push(BatchJournalEntry {
                path: target.clone(),
                before,
                after: write.contents.to_vec(),
            });
        }
        let journal_bytes = encode_batch_journal(&entries)?;
        let mut prepared = Vec::with_capacity(writes.len());
        for (write, target) in writes.iter().zip(&target_paths) {
            prepared.push(GuardedMoveReplacement::prepare(
                target,
                write.expected,
                write.contents,
            )?);
        }
        self.publish_batch_journal_bytes(&journal_bytes)?;
        for (index, staged) in prepared.into_iter().enumerate() {
            staged.commit().map_err(|error| {
                io_error(
                    &entries[index].path,
                    "commit batch write",
                    io::Error::other(error.to_string()),
                )
            })?;
        }
        sync_batch_result(&entries)?;
        for entry in &entries {
            let current = read_revision(&entry.path).map_err(|error| {
                io_error(
                    &entry.path,
                    "verify batch write",
                    io::Error::other(error.to_string()),
                )
            })?;
            if current.bytes != entry.after {
                return Err(io_error(
                    &entry.path,
                    "verify batch write",
                    io::Error::other("batch write verification failed"),
                ));
            }
        }
        let journal = self.batch_journal_path();
        fs::remove_file(&journal)
            .map_err(|source| io_error(&journal, "remove write journal", source))?;
        sync_batch_ancestors(&self.lock_dir)?;
        Ok(entries
            .iter()
            .map(|entry| FileRevision::from_bytes(&entry.after))
            .collect())
    }

    pub fn recover_pending_batch_write(&self) -> Result<(), WriteError> {
        let guard = self.lock_writer()?;
        self.recover_pending_batch_write_locked(&guard)
    }

    pub fn recover_pending_batch_write_locked(
        &self,
        guard: &WriterGuard<'_>,
    ) -> Result<(), WriteError> {
        guard.check(self)?;
        self.recover_batch_locked()
    }

    pub fn ensure_no_pending_move_locked(&self, guard: &WriterGuard<'_>) -> Result<(), WriteError> {
        guard.check(self)?;
        self.ensure_no_pending_move()
    }

    pub(crate) fn recover_batch_locked(&self) -> Result<(), WriteError> {
        let path = self.batch_journal_path();
        let snapshot = match read_revision(&path) {
            Ok(snapshot) => snapshot,
            Err(WriteError::Io { source, .. }) if source.kind() == io::ErrorKind::NotFound => {
                return Ok(());
            }
            Err(error) => return Err(error),
        };
        if self.vault_root.is_none() {
            return Err(WriteError::PendingTransaction { path });
        }
        self.ensure_no_move_journal()?;
        let entries = decode_batch_journal(&snapshot.bytes).map_err(|message| {
            io_error(&path, "decode write journal", io::Error::other(message))
        })?;
        let mut seen = BTreeSet::new();
        for entry in &entries {
            let (_, target) = self.validate_batch_target(&entry.path)?;
            if target != entry.path || !seen.insert(target) {
                return Err(WriteError::InvalidPath {
                    path: entry.path.clone(),
                });
            }
        }
        let mut pending = Vec::new();
        for (index, entry) in entries.iter().enumerate() {
            let before_revision = FileRevision::from_bytes(&entry.before);
            let current = match read_revision(&entry.path) {
                Ok(snapshot) => snapshot,
                Err(WriteError::Io { source, .. }) if source.kind() == io::ErrorKind::NotFound => {
                    return Err(WriteError::StaleRevision {
                        path: entry.path.clone(),
                        expected: before_revision,
                        actual: None,
                    });
                }
                Err(error) => return Err(error),
            };
            if current.bytes == entry.after {
                continue;
            }
            if current.bytes != entry.before {
                return Err(WriteError::StaleRevision {
                    path: entry.path.clone(),
                    expected: before_revision,
                    actual: Some(current.revision),
                });
            }
            let staged =
                GuardedMoveReplacement::prepare(&entry.path, before_revision, &entry.after)?;
            pending.push((index, staged));
        }
        for (_, staged) in pending {
            staged.commit()?;
        }
        sync_batch_result(&entries)?;
        for entry in &entries {
            let current = read_revision(&entry.path).map_err(|error| {
                io_error(
                    &entry.path,
                    "verify recovered batch write",
                    io::Error::other(error.to_string()),
                )
            })?;
            if current.bytes != entry.after {
                return Err(io_error(
                    &entry.path,
                    "verify recovered batch write",
                    io::Error::other("recovered batch write mismatch"),
                ));
            }
        }
        fs::remove_file(&path).map_err(|source| io_error(&path, "remove write journal", source))?;
        sync_batch_ancestors(&self.lock_dir)?;
        Ok(())
    }

    fn validate_batch_target(&self, display: &Path) -> Result<(PathBuf, PathBuf), WriteError> {
        let Some(vault_root) = &self.vault_root else {
            return Err(WriteError::InvalidPath {
                path: display.to_path_buf(),
            });
        };
        let canonical_root = fs::canonicalize(vault_root)
            .map_err(|source| io_error(vault_root, "resolve vault root", source))?;
        let (parent, name) = split_target(display)?;
        let canonical_parent =
            fs::canonicalize(parent).map_err(|source| io_error(parent, "resolve", source))?;
        if canonical_parent != parent {
            return Err(WriteError::SymlinkRefused {
                path: display.to_path_buf(),
            });
        }
        if !canonical_parent.starts_with(&canonical_root) {
            return Err(WriteError::InvalidPath {
                path: display.to_path_buf(),
            });
        }
        Ok((canonical_parent.clone(), canonical_parent.join(name)))
    }

    #[cfg(test)]
    fn publish_batch_journal(&self, entries: &[BatchJournalEntry]) -> Result<(), WriteError> {
        let bytes = encode_batch_journal(entries)?;
        self.publish_batch_journal_bytes(&bytes)
    }

    fn publish_batch_journal_bytes(&self, bytes: &[u8]) -> Result<(), WriteError> {
        let path = self.batch_journal_path();
        let (mut file, staging) = create_temp_file(&self.lock_dir, &path)?;
        let mut guard = TempFileGuard {
            path: staging,
            armed: true,
        };
        file.write_all(bytes)
            .map_err(|source| io_error(&guard.path, "write write journal", source))?;
        file.sync_all()
            .map_err(|source| io_error(&guard.path, "sync write journal", source))?;
        drop(file);
        fs::rename(&guard.path, &path)
            .map_err(|source| io_error(&path, "publish write journal", source))?;
        guard.disarm();
        sync_batch_ancestors(&self.lock_dir)?;
        Ok(())
    }

    fn write_guarded(
        &self,
        path: &Path,
        expected: FileRevision,
        contents: &[u8],
        require_directory_sync: bool,
    ) -> Result<FileRevision, WriteError> {
        let _guard = self.lock_writer()?;
        self.write_guarded_locked(path, expected, contents, require_directory_sync)
    }

    pub(crate) fn write_guarded_locked(
        &self,
        path: &Path,
        expected: FileRevision,
        contents: &[u8],
        require_directory_sync: bool,
    ) -> Result<FileRevision, WriteError> {
        reject_non_regular_if_present(path)?;
        self.recover_batch_locked()?;
        self.ensure_no_pending_move()?;
        self.with_target_lock(path, |parent, target| {
            if require_directory_sync && path.parent() != Some(parent) {
                return Err(WriteError::SymlinkRefused {
                    path: path.to_path_buf(),
                });
            }
            let (current, actual, metadata) = read_locked_target(&target, path, expected)?;
            if current == contents {
                return Ok(actual);
            }
            #[cfg(target_os = "macos")]
            {
                if require_directory_sync {
                    for directory in parent.ancestors() {
                        sync_directory_checked(directory)?;
                    }
                }
                let guard = stage_guarded_replacement(parent, path, contents, &metadata)?;
                commit_guarded_replacement(guard, &target, path, expected)?;
                if require_directory_sync {
                    sync_directory_checked(parent)?;
                } else {
                    sync_parent_dir(parent);
                }
                Ok(FileRevision::from_bytes(contents))
            }
            #[cfg(not(target_os = "macos"))]
            {
                let _ = (parent, metadata, require_directory_sync);
                Err(WriteError::UnsupportedMetadata {
                    path: path.to_path_buf(),
                    reason: "metadata-safe replacement is unavailable on this platform",
                })
            }
        })
    }

    pub(crate) fn ensure_no_move_journal(&self) -> Result<(), WriteError> {
        for path in [
            self.journal_path(),
            self.lock_dir.join("move.journal.staging"),
        ] {
            match fs::symlink_metadata(&path) {
                Ok(_) => return Err(WriteError::PendingMove { path }),
                Err(error) if error.kind() == io::ErrorKind::NotFound => {}
                Err(source) => return Err(io_error(&path, "inspect move journal", source)),
            }
        }
        Ok(())
    }

    pub(crate) fn ensure_no_pending_move(&self) -> Result<(), WriteError> {
        self.ensure_no_move_journal()?;
        let path = self.batch_journal_path();
        match fs::symlink_metadata(&path) {
            Ok(_) => Err(WriteError::PendingTransaction { path }),
            Err(error) if error.kind() == io::ErrorKind::NotFound => Ok(()),
            Err(source) => Err(io_error(&path, "inspect write journal", source)),
        }
    }

    fn batch_journal_path(&self) -> PathBuf {
        self.lock_dir.join("write.journal")
    }

    pub(crate) fn write_checked_locked(
        &self,
        path: &Path,
        expected: FileRevision,
        contents: &[u8],
    ) -> Result<FileRevision, WriteError> {
        self.with_target_lock(path, |canonical_parent, canonical_target| {
            let (current, actual, metadata) =
                read_locked_target(&canonical_target, path, expected)?;
            if current == contents {
                return Ok(actual);
            }
            replace_atomically(
                canonical_parent,
                &canonical_target,
                path,
                contents,
                metadata.permissions(),
                expected,
            )
        })
    }

    pub(crate) fn journal_path(&self) -> PathBuf {
        self.lock_dir.join("move.journal")
    }

    pub(crate) fn lock_gate(&self) -> Result<LockGuard, WriteError> {
        fs::create_dir_all(&self.lock_dir)
            .map_err(|source| io_error(&self.lock_dir, "create lock directory", source))?;
        let path = self.lock_dir.join("move-gate.lock");
        let file = open_lock_file(&path)?;
        file.lock()
            .map_err(|source| io_error(&path, "lock", source))?;
        Ok(LockGuard { file })
    }

    pub(crate) fn lock_existing_gate(&self) -> Result<LockGuard, WriteError> {
        let path = self.lock_dir.join("move-gate.lock");
        let file = open_existing_lock_file(&path)?;
        file.lock()
            .map_err(|source| io_error(&path, "lock", source))?;
        Ok(LockGuard { file })
    }

    pub(crate) fn check_existing_gate(&self) -> Result<(), WriteError> {
        let path = self.lock_dir.join("move-gate.lock");
        let file = open_existing_lock_file(&path)?;
        drop(file);
        Ok(())
    }

    fn with_target_lock<T, F>(&self, path: &Path, action: F) -> Result<T, WriteError>
    where
        F: FnOnce(&Path, PathBuf) -> Result<T, WriteError>,
    {
        let (parent, file_name) = split_target(path)?;
        reject_non_regular_if_present(path)?;
        let canonical_parent =
            fs::canonicalize(parent).map_err(|source| io_error(parent, "resolve", source))?;
        let _lock = self.acquire_lock(&canonical_parent, file_name)?;
        let canonical_target = canonical_parent.join(file_name);
        action(&canonical_parent, canonical_target)
    }

    fn acquire_lock(
        &self,
        canonical_parent: &Path,
        file_name: &OsStr,
    ) -> Result<LockGuard, WriteError> {
        fs::create_dir_all(&self.lock_dir)
            .map_err(|source| io_error(&self.lock_dir, "create lock directory", source))?;
        let key = lock_key_hex(canonical_parent, file_name);
        let lock_path = self.lock_dir.join(format!("{key}.lock"));
        let file = open_lock_file(&lock_path)?;
        file.lock()
            .map_err(|source| io_error(&lock_path, "lock", source))?;
        Ok(LockGuard { file })
    }
}

#[cfg(target_os = "macos")]
pub(crate) struct GuardedMoveReplacement {
    path: PathBuf,
    expected: FileRevision,
    staged: TempFileGuard,
}

#[cfg(not(target_os = "macos"))]
pub(crate) enum GuardedMoveReplacement {}

impl GuardedMoveReplacement {
    pub(crate) fn prepare(
        path: &Path,
        expected: FileRevision,
        contents: &[u8],
    ) -> Result<Self, WriteError> {
        #[cfg(target_os = "macos")]
        {
            let parent = require_canonical_parent(path)?;
            let (_, _, metadata) = read_locked_target(path, path, expected)?;
            let staged = stage_guarded_replacement(parent, path, contents, &metadata)?;
            ensure_simple_macos_metadata(path, &staged.path, path)?;
            Ok(Self {
                path: path.to_path_buf(),
                expected,
                staged,
            })
        }
        #[cfg(not(target_os = "macos"))]
        {
            let _ = (expected, contents);
            Err(WriteError::UnsupportedMetadata {
                path: path.to_path_buf(),
                reason: "metadata-safe replacement is unavailable on this platform",
            })
        }
    }

    pub(crate) fn commit(self) -> Result<(), WriteError> {
        #[cfg(target_os = "macos")]
        {
            require_canonical_parent(&self.path)?;
            commit_guarded_replacement(self.staged, &self.path, &self.path, self.expected)
        }
        #[cfg(not(target_os = "macos"))]
        match self {}
    }
}

#[cfg(target_os = "macos")]
fn require_canonical_parent(path: &Path) -> Result<&Path, WriteError> {
    let (parent, _) = split_target(path)?;
    let resolved = fs::canonicalize(parent).map_err(|error| io_error(parent, "resolve", error))?;
    if resolved != parent {
        return Err(WriteError::SymlinkRefused {
            path: path.to_path_buf(),
        });
    }
    Ok(parent)
}

#[cfg(target_os = "macos")]
fn stage_guarded_replacement(
    parent: &Path,
    display: &Path,
    contents: &[u8],
    metadata: &fs::Metadata,
) -> Result<TempFileGuard, WriteError> {
    let (file, guard) = stage_replacement_contents(parent, display, contents)?;
    preserve_creation_time(&file, metadata, display)?;
    file.set_permissions(metadata.permissions())
        .map_err(|error| io_error(display, "set permissions on", error))?;
    file.sync_all()
        .map_err(|error| io_error(display, "sync temporary file", error))?;
    Ok(guard)
}

#[cfg(target_os = "macos")]
fn commit_guarded_replacement(
    staged: TempFileGuard,
    target: &Path,
    display: &Path,
    expected: FileRevision,
) -> Result<(), WriteError> {
    #[cfg(test)]
    AFTER_STAGING.with(|hook| {
        if let Some(hook) = hook.borrow_mut().as_mut() {
            hook(display);
        }
    });
    ensure_simple_macos_metadata(target, &staged.path, display)?;
    commit_replacement(staged, target, display, expected)
}

#[cfg(target_os = "macos")]
fn preserve_creation_time(
    staged: &File,
    source: &fs::Metadata,
    display: &Path,
) -> Result<(), WriteError> {
    use std::os::darwin::fs::FileTimesExt as _;

    let created = source
        .created()
        .map_err(|error| io_error(display, "read file creation time", error))?;
    staged
        .set_times(std::fs::FileTimes::new().set_created(created))
        .map_err(|error| io_error(display, "preserve file creation time", error))?;
    staged
        .sync_all()
        .map_err(|error| io_error(display, "sync preserved creation time", error))?;
    let preserved = staged
        .metadata()
        .and_then(|metadata| metadata.created())
        .map_err(|error| io_error(display, "verify preserved creation time", error))?;
    if preserved != created {
        return Err(WriteError::UnsupportedMetadata {
            path: display.to_path_buf(),
            reason: "file creation time could not be preserved exactly",
        });
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn ensure_simple_macos_metadata(
    target: &Path,
    staged: &Path,
    display: &Path,
) -> Result<(), WriteError> {
    use std::os::macos::fs::MetadataExt as _;

    let inspect = |path: &Path| -> Result<fs::Metadata, WriteError> {
        let (file, metadata) = open_regular_file(path, display)?;
        if metadata.st_flags() != 0 {
            return Err(WriteError::UnsupportedMetadata {
                path: display.to_path_buf(),
                reason: "file flags are not supported",
            });
        }
        if metadata.nlink() != 1 {
            return Err(WriteError::UnsupportedMetadata {
                path: display.to_path_buf(),
                reason: "multiple hard links are not supported",
            });
        }
        let count = rustix::fs::flistxattr_query(&file)
            .map_err(|error| io_error(display, "inspect extended attributes", error.into()))?;
        if count != 0 {
            return Err(WriteError::UnsupportedMetadata {
                path: display.to_path_buf(),
                reason: "extended attributes are not supported",
            });
        }
        let acl =
            exacl::getfacl(path, None).map_err(|error| io_error(display, "inspect ACL", error))?;
        if !acl.is_empty() {
            return Err(WriteError::UnsupportedMetadata {
                path: display.to_path_buf(),
                reason: "ACL entries are not supported",
            });
        }
        let latest = fs::symlink_metadata(path)
            .map_err(|error| io_error(display, "recheck metadata", error))?;
        verify_same_regular_file(path, display, &metadata, &latest)?;
        if metadata.uid() != latest.uid()
            || metadata.gid() != latest.gid()
            || metadata.mode() != latest.mode()
            || metadata.nlink() != latest.nlink()
            || metadata.st_flags() != latest.st_flags()
        {
            return Err(WriteError::UnsupportedMetadata {
                path: display.to_path_buf(),
                reason: "file metadata changed during inspection",
            });
        }
        Ok(metadata)
    };
    let source = inspect(target)?;
    let replacement = inspect(staged)?;
    let created = |metadata: &fs::Metadata| {
        metadata
            .created()
            .map_err(|error| io_error(display, "verify file creation time", error))
    };
    if created(&source)? != created(&replacement)? {
        return Err(WriteError::UnsupportedMetadata {
            path: display.to_path_buf(),
            reason: "file creation time would change",
        });
    }
    if source.uid() != replacement.uid()
        || source.gid() != replacement.gid()
        || source.mode() != replacement.mode()
    {
        return Err(WriteError::UnsupportedMetadata {
            path: display.to_path_buf(),
            reason: "ownership, group or mode would change",
        });
    }
    Ok(())
}

pub(crate) struct LockGuard {
    file: File,
}

impl Drop for LockGuard {
    fn drop(&mut self) {
        let _ = self.file.unlock();
    }
}

struct TempFileGuard {
    path: PathBuf,
    armed: bool,
}

impl TempFileGuard {
    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if self.armed {
            let _ = fs::remove_file(&self.path);
        }
    }
}

fn split_target(path: &Path) -> Result<(&Path, &OsStr), WriteError> {
    let file_name = path.file_name().ok_or_else(|| WriteError::InvalidPath {
        path: path.to_path_buf(),
    })?;
    let parent = match path.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => parent,
        _ => Path::new("."),
    };
    Ok((parent, file_name))
}

fn reject_non_regular_if_present(path: &Path) -> Result<(), WriteError> {
    match fs::symlink_metadata(path) {
        Ok(meta) => ensure_regular(path, &meta),
        Err(source) if source.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(source) => Err(io_error(path, "inspect", source)),
    }
}

fn ensure_regular(path: &Path, metadata: &fs::Metadata) -> Result<(), WriteError> {
    let file_type = metadata.file_type();
    if file_type.is_symlink() {
        return Err(WriteError::SymlinkRefused {
            path: path.to_path_buf(),
        });
    }
    if !file_type.is_file() {
        return Err(WriteError::NotRegularFile {
            path: path.to_path_buf(),
        });
    }
    Ok(())
}

fn read_regular_file(
    fs_path: &Path,
    display_path: &Path,
) -> Result<(Vec<u8>, fs::Metadata), WriteError> {
    let (mut file, metadata) = open_regular_file(fs_path, display_path)?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)
        .map_err(|source| io_error(display_path, "read", source))?;
    Ok((bytes, metadata))
}

fn open_regular_file(
    fs_path: &Path,
    display_path: &Path,
) -> Result<(File, fs::Metadata), WriteError> {
    let pre = fs::symlink_metadata(fs_path)
        .map_err(|source| io_error(display_path, "inspect", source))?;
    ensure_regular(display_path, &pre)?;

    let file = File::open(fs_path).map_err(|source| io_error(display_path, "open", source))?;
    let post = file
        .metadata()
        .map_err(|source| io_error(display_path, "inspect", source))?;
    verify_same_regular_file(fs_path, display_path, &pre, &post)?;

    Ok((file, post))
}

pub(crate) fn sync_checked_revision(path: &Path, expected: FileRevision) -> Result<(), WriteError> {
    let (mut file, _) = open_regular_file(path, path)?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes)
        .map_err(|source| io_error(path, "read before sync", source))?;
    let actual = FileRevision::from_bytes(&bytes);
    if actual != expected {
        return Err(WriteError::StaleRevision {
            path: path.to_path_buf(),
            expected,
            actual: Some(actual),
        });
    }
    file.sync_all()
        .map_err(|source| io_error(path, "sync reconciled file", source))?;
    Ok(())
}

fn read_locked_target(
    canonical_target: &Path,
    display_path: &Path,
    expected: FileRevision,
) -> Result<(Vec<u8>, FileRevision, fs::Metadata), WriteError> {
    let (bytes, metadata) = match read_regular_file(canonical_target, display_path) {
        Ok(read) => read,
        Err(WriteError::Io { source, .. }) if source.kind() == io::ErrorKind::NotFound => {
            return Err(WriteError::StaleRevision {
                path: display_path.to_path_buf(),
                expected,
                actual: None,
            });
        }
        Err(error) => return Err(error),
    };
    let actual = FileRevision::from_bytes(&bytes);
    if actual != expected {
        return Err(WriteError::StaleRevision {
            path: display_path.to_path_buf(),
            expected,
            actual: Some(actual),
        });
    }
    Ok((bytes, actual, metadata))
}

fn verify_same_regular_file(
    fs_path: &Path,
    display_path: &Path,
    pre: &fs::Metadata,
    post: &fs::Metadata,
) -> Result<(), WriteError> {
    let same = post.file_type().is_file() && same_inode(pre, post);
    if same {
        return Ok(());
    }
    if let Ok(latest) = fs::symlink_metadata(fs_path)
        && latest.file_type().is_symlink()
    {
        return Err(WriteError::SymlinkRefused {
            path: display_path.to_path_buf(),
        });
    }
    Err(io_error(
        display_path,
        "open",
        io::Error::other("file was replaced while opening"),
    ))
}

#[cfg(unix)]
fn same_inode(pre: &fs::Metadata, post: &fs::Metadata) -> bool {
    pre.dev() == post.dev() && pre.ino() == post.ino()
}

#[cfg(not(unix))]
fn same_inode(_pre: &fs::Metadata, _post: &fs::Metadata) -> bool {
    true
}

fn open_lock_file(lock_path: &Path) -> Result<File, WriteError> {
    let mut create = OpenOptions::new();
    create.read(true).write(true).create_new(true);
    #[cfg(unix)]
    create.mode(0o600);
    match create.open(lock_path) {
        Ok(file) => {
            reject_multiply_linked_lock_file(lock_path, &file)?;
            Ok(file)
        }
        Err(source) if source.kind() == io::ErrorKind::AlreadyExists => {
            open_existing_lock_file(lock_path)
        }
        Err(source) => Err(io_error(lock_path, "create lock file", source)),
    }
}

fn open_existing_lock_file(lock_path: &Path) -> Result<File, WriteError> {
    let pre = fs::symlink_metadata(lock_path)
        .map_err(|err| io_error(lock_path, "inspect lock file", err))?;
    ensure_regular(lock_path, &pre)?;
    let file = OpenOptions::new()
        .read(true)
        .write(true)
        .open(lock_path)
        .map_err(|err| io_error(lock_path, "open lock file", err))?;
    let post = file
        .metadata()
        .map_err(|err| io_error(lock_path, "inspect lock file", err))?;
    verify_same_regular_file(lock_path, lock_path, &pre, &post)?;
    reject_multiply_linked_lock_file(lock_path, &file)?;
    Ok(file)
}

fn reject_multiply_linked_lock_file(lock_path: &Path, file: &File) -> Result<(), WriteError> {
    #[cfg(unix)]
    {
        let metadata = file
            .metadata()
            .map_err(|err| io_error(lock_path, "inspect lock file", err))?;
        if metadata.nlink() > 1 {
            return Err(WriteError::UnsafeLockFile {
                path: lock_path.to_path_buf(),
            });
        }
    }
    #[cfg(not(unix))]
    let _ = (lock_path, file);
    Ok(())
}

fn lock_key_hex(canonical_parent: &Path, file_name: &OsStr) -> String {
    let mut hasher = Sha256::new();
    hasher.update(os_bytes(canonical_parent.as_os_str()));
    hasher.update([0]);
    hasher.update(os_bytes(file_name));
    to_hex(&hasher.finalize())
}

fn to_hex(bytes: &[u8]) -> String {
    let mut hex = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        use std::fmt::Write as _;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

#[cfg(unix)]
fn os_bytes(value: &OsStr) -> &[u8] {
    value.as_bytes()
}

#[cfg(not(unix))]
fn os_bytes(value: &OsStr) -> &[u8] {
    value.as_encoded_bytes()
}

fn replace_atomically(
    canonical_parent: &Path,
    canonical_target: &Path,
    display_path: &Path,
    contents: &[u8],
    permissions: fs::Permissions,
    expected: FileRevision,
) -> Result<FileRevision, WriteError> {
    let guard = stage_replacement(canonical_parent, display_path, contents, permissions)?;
    #[cfg(test)]
    AFTER_STAGING.with(|hook| {
        if let Some(hook) = hook.borrow_mut().as_mut() {
            hook(display_path);
        }
    });
    commit_replacement(guard, canonical_target, display_path, expected)?;
    sync_parent_dir(canonical_parent);
    Ok(FileRevision::from_bytes(contents))
}

fn stage_replacement(
    canonical_parent: &Path,
    display_path: &Path,
    contents: &[u8],
    permissions: fs::Permissions,
) -> Result<TempFileGuard, WriteError> {
    let (file, guard) = stage_replacement_contents(canonical_parent, display_path, contents)?;
    file.set_permissions(permissions)
        .map_err(|source| io_error(&guard.path, "set permissions on", source))?;
    file.sync_all()
        .map_err(|source| io_error(&guard.path, "sync temporary file", source))?;
    drop(file);
    Ok(guard)
}

fn stage_replacement_contents(
    canonical_parent: &Path,
    display_path: &Path,
    contents: &[u8],
) -> Result<(File, TempFileGuard), WriteError> {
    let (mut file, tmp_path) = create_temp_file(canonical_parent, display_path)?;
    let guard = TempFileGuard {
        path: tmp_path,
        armed: true,
    };

    file.write_all(contents)
        .map_err(|source| io_error(&guard.path, "write temporary file", source))?;
    file.sync_all()
        .map_err(|source| io_error(&guard.path, "sync temporary file", source))?;
    Ok((file, guard))
}

fn commit_replacement(
    mut guard: TempFileGuard,
    canonical_target: &Path,
    display_path: &Path,
    expected: FileRevision,
) -> Result<(), WriteError> {
    read_locked_target(canonical_target, display_path, expected)?;
    fs::rename(&guard.path, canonical_target)
        .map_err(|source| io_error(display_path, "replace", source))?;
    guard.disarm();
    Ok(())
}

#[cfg(target_os = "macos")]
fn sync_directory_checked(path: &Path) -> Result<(), WriteError> {
    File::open(path)
        .and_then(|directory| directory.sync_all())
        .map_err(|source| io_error(path, "sync directory", source))
}

pub(crate) fn create_temp_file(
    parent: &Path,
    display_path: &Path,
) -> Result<(File, PathBuf), WriteError> {
    let pid = std::process::id();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_nanos();
    for _ in 0..MAX_TEMP_ATTEMPTS {
        let counter = NEXT_TEMP_ID.fetch_add(1, Ordering::Relaxed);
        let candidate = parent.join(format!(".exp-tmp-{pid}-{counter}-{nanos}"));
        let mut options = OpenOptions::new();
        options.write(true).create_new(true);
        #[cfg(unix)]
        options.mode(0o600);
        match options.open(&candidate) {
            Ok(file) => return Ok((file, candidate)),
            Err(source) if source.kind() == io::ErrorKind::AlreadyExists => continue,
            Err(source) => return Err(io_error(&candidate, "create temporary file", source)),
        }
    }
    Err(io_error(
        display_path,
        "create temporary file",
        io::Error::new(
            io::ErrorKind::AlreadyExists,
            "exhausted unique temporary filename attempts",
        ),
    ))
}

#[cfg(unix)]
fn sync_parent_dir(parent: &Path) {
    // Some filesystems reject fsync on directory descriptors after a successful rename.
    if let Ok(dir) = File::open(parent) {
        let _ = dir.sync_all();
    }
}

#[cfg(not(unix))]
fn sync_parent_dir(_parent: &Path) {}

fn io_error(path: &Path, operation: &'static str, source: io::Error) -> WriteError {
    WriteError::Io {
        path: path.to_path_buf(),
        operation,
        source,
    }
}

#[cfg(test)]
thread_local! {
    static BATCH_SYNC_FAIL: std::cell::Cell<bool> = const { std::cell::Cell::new(false) };
    static BATCH_SYNC_CALLS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

fn sync_batch_result(entries: &[BatchJournalEntry]) -> Result<(), WriteError> {
    #[cfg(test)]
    BATCH_SYNC_CALLS.with(|calls| calls.set(calls.get() + 1));
    #[cfg(test)]
    if BATCH_SYNC_FAIL.with(|fail| fail.get()) {
        return Err(io_error(
            &entries[0].path,
            "sync batch result",
            io::Error::other("simulated batch sync failure"),
        ));
    }
    let mut directories = BTreeSet::new();
    for entry in entries {
        let (file, _) = open_regular_file(&entry.path, &entry.path)?;
        file.sync_all()
            .map_err(|source| io_error(&entry.path, "sync resulting file", source))?;
        if let Some(parent) = entry.path.parent() {
            for ancestor in parent.ancestors() {
                if !ancestor.as_os_str().is_empty() {
                    directories.insert(ancestor.to_path_buf());
                }
            }
        }
    }
    for directory in directories {
        sync_directory_required(&directory)?;
    }
    Ok(())
}

struct BatchJournalEntry {
    path: PathBuf,
    before: Vec<u8>,
    after: Vec<u8>,
}

const BATCH_JOURNAL_MAGIC: &[u8] = b"EXPWRITE1\n";
const BATCH_JOURNAL_LIMIT: usize = 1024;
const BATCH_JOURNAL_PATH_LIMIT: usize = 4096;
const BATCH_IMAGE_LIMIT: usize = 64 * 1024 * 1024;

fn encode_batch_journal(entries: &[BatchJournalEntry]) -> Result<Vec<u8>, WriteError> {
    let count_error = || WriteError::InvalidJournal {
        path: entries.first().map_or_else(
            || PathBuf::from("write.journal"),
            |entry| entry.path.clone(),
        ),
        reason: "entry count must be between 1 and 1024",
    };
    if entries.is_empty() || entries.len() > BATCH_JOURNAL_LIMIT {
        return Err(count_error());
    }
    let count = u32::try_from(entries.len()).map_err(|_| count_error())?;
    let mut out = Vec::new();
    out.extend_from_slice(BATCH_JOURNAL_MAGIC);
    out.extend_from_slice(&count.to_be_bytes());
    for entry in entries {
        let invalid_path = || WriteError::InvalidPath {
            path: entry.path.clone(),
        };
        let path = entry.path.to_str().ok_or_else(invalid_path)?.as_bytes();
        if path.is_empty() || path.len() > BATCH_JOURNAL_PATH_LIMIT {
            return Err(invalid_path());
        }
        let path_len = u32::try_from(path.len()).map_err(|_| invalid_path())?;
        let image_error = || WriteError::InvalidJournal {
            path: entry.path.clone(),
            reason: "image exceeds 64 MiB limit",
        };
        if entry.before.len() > BATCH_IMAGE_LIMIT || entry.after.len() > BATCH_IMAGE_LIMIT {
            return Err(image_error());
        }
        let before_len = u32::try_from(entry.before.len()).map_err(|_| image_error())?;
        let after_len = u32::try_from(entry.after.len()).map_err(|_| image_error())?;
        out.extend_from_slice(&path_len.to_be_bytes());
        out.extend_from_slice(path);
        out.extend_from_slice(&before_len.to_be_bytes());
        out.extend_from_slice(&entry.before);
        out.extend_from_slice(&after_len.to_be_bytes());
        out.extend_from_slice(&entry.after);
    }
    Ok(out)
}

fn decode_batch_journal(bytes: &[u8]) -> Result<Vec<BatchJournalEntry>, &'static str> {
    let Some(rest) = bytes.strip_prefix(BATCH_JOURNAL_MAGIC) else {
        return Err("invalid write journal signature");
    };
    let (count, mut rest) = take_u32(rest)?;
    let count = count as usize;
    if count == 0 || count > BATCH_JOURNAL_LIMIT {
        return Err("invalid write journal entry count");
    }
    let mut entries = Vec::with_capacity(count);
    for _ in 0..count {
        let (path_len, next) = take_u32(rest)?;
        rest = next;
        let path_len = path_len as usize;
        if path_len == 0 || path_len > BATCH_JOURNAL_PATH_LIMIT || rest.len() < path_len {
            return Err("invalid write journal path");
        }
        let path = std::str::from_utf8(&rest[..path_len])
            .map_err(|_| "write journal path is not UTF-8")?;
        rest = &rest[path_len..];
        let (before_len, next) = take_u32(rest)?;
        rest = next;
        let before_len = before_len as usize;
        if rest.len() < before_len || before_len > BATCH_IMAGE_LIMIT {
            return Err("invalid write journal image");
        }
        let before = rest[..before_len].to_vec();
        rest = &rest[before_len..];
        let (after_len, next) = take_u32(rest)?;
        rest = next;
        let after_len = after_len as usize;
        if rest.len() < after_len || after_len > BATCH_IMAGE_LIMIT {
            return Err("invalid write journal image");
        }
        let after = rest[..after_len].to_vec();
        rest = &rest[after_len..];
        entries.push(BatchJournalEntry {
            path: PathBuf::from(path),
            before,
            after,
        });
    }
    if !rest.is_empty() {
        return Err("trailing bytes in write journal");
    }
    Ok(entries)
}

fn take_u32(bytes: &[u8]) -> Result<(u32, &[u8]), &'static str> {
    let Some((head, rest)) = bytes.split_first_chunk::<4>() else {
        return Err("truncated write journal");
    };
    Ok((u32::from_be_bytes(*head), rest))
}

fn sync_batch_ancestors(directory: &Path) -> Result<(), WriteError> {
    let absolute = std::path::absolute(directory)
        .map_err(|source| io_error(directory, "resolve directory", source))?;
    let mut pending = vec![absolute];
    let mut inspected = BTreeSet::new();
    let mut synced = BTreeSet::new();
    while let Some(directory) = pending.pop() {
        for path in directory.ancestors() {
            if !inspected.insert(path.to_path_buf()) {
                break;
            }
            let resolved = fs::canonicalize(path)
                .map_err(|source| io_error(path, "resolve directory", source))?;
            if fs::symlink_metadata(path)
                .map_err(|source| io_error(path, "inspect directory", source))?
                .is_symlink()
            {
                let target = fs::read_link(path)
                    .map_err(|source| io_error(path, "read directory link", source))?;
                let parent = match path.parent() {
                    Some(parent) if !parent.as_os_str().is_empty() => parent,
                    _ => Path::new("."),
                };
                pending.push(parent.join(target));
            }
            for ancestor in std::iter::once(path).chain(resolved.ancestors()) {
                if !ancestor.as_os_str().is_empty() && synced.insert(ancestor.to_path_buf()) {
                    sync_directory_required(ancestor)?;
                }
            }
        }
    }
    Ok(())
}

#[cfg(target_os = "macos")]
fn sync_directory_required(path: &Path) -> Result<(), WriteError> {
    sync_directory_checked(path)
}

#[cfg(not(target_os = "macos"))]
fn sync_directory_required(_path: &Path) -> Result<(), WriteError> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::{
        FileRevision, TempFileGuard, WriteError, commit_replacement, create_temp_file,
        lock_key_hex, publish_resolution, stage_replacement,
    };
    use std::ffi::OsStr;
    use std::fs;
    use std::io::Write;
    use std::path::Path;

    #[test]
    fn revision_and_lock_keys_keep_sha256_format() {
        assert_eq!(
            FileRevision::from_bytes(b"abc").sha256_hex(),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
        assert_eq!(
            lock_key_hex(Path::new("/vault"), OsStr::new("note.org")),
            "9c3f0061c4a17aef70ecad7f98be2c0a9fb01906569649dae4801db90fa8c92a"
        );
    }

    #[test]
    fn rechecks_after_staging_and_keeps_external_bytes() {
        let parent = std::env::temp_dir();
        let (mut file, target) = create_temp_file(&parent, &parent).unwrap();
        let _target_guard = TempFileGuard {
            path: target.clone(),
            armed: true,
        };
        file.write_all(b"original").unwrap();
        let permissions = file.metadata().unwrap().permissions();
        drop(file);
        let staged = stage_replacement(&parent, &target, b"updated", permissions).unwrap();
        let staged_path = staged.path.clone();
        fs::write(&target, b"external").unwrap();

        assert!(matches!(
            commit_replacement(
                staged,
                &target,
                &target,
                FileRevision::from_bytes(b"original")
            ),
            Err(WriteError::StaleRevision { .. })
        ));
        assert_eq!(fs::read(&target).unwrap(), b"external");
        assert!(!staged_path.exists());
    }

    #[test]
    fn resolution_rechecks_both_sources_after_staging() {
        let parent = std::env::temp_dir();
        let (mut left_file, left) = create_temp_file(&parent, &parent).unwrap();
        let _left_guard = TempFileGuard {
            path: left.clone(),
            armed: true,
        };
        left_file.write_all(b"left").unwrap();
        let (mut right_file, right) = create_temp_file(&parent, &parent).unwrap();
        let _right_guard = TempFileGuard {
            path: right.clone(),
            armed: true,
        };
        right_file.write_all(b"right").unwrap();
        let permissions = right_file.metadata().unwrap().permissions();
        drop(left_file);
        drop(right_file);
        let staged = stage_replacement(&parent, &left, b"resolution", permissions).unwrap();
        let staged_path = staged.path.clone();
        let (destination_file, destination) = create_temp_file(&parent, &parent).unwrap();
        drop(destination_file);
        fs::remove_file(&destination).unwrap();
        fs::write(&right, b"changed").unwrap();
        assert!(matches!(
            publish_resolution(
                staged,
                (&left, FileRevision::from_bytes(b"left")),
                (&right, FileRevision::from_bytes(b"right")),
                &destination,
                &parent
            ),
            Err(WriteError::StaleRevision { .. })
        ));
        assert_eq!(fs::read(&left).unwrap(), b"left");
        assert_eq!(fs::read(&right).unwrap(), b"changed");
        assert!(!destination.exists());
        assert!(!staged_path.exists());
    }
}

#[cfg(test)]
mod batch_write_tests {
    #[cfg(target_os = "macos")]
    use super::{BATCH_SYNC_CALLS, BATCH_SYNC_FAIL, BatchJournalEntry, encode_batch_journal};
    use super::{BatchWrite, FileRevision, WriteCoordinator, WriteError};
    use std::fs;
    use std::path::PathBuf;
    use std::time::{SystemTime, UNIX_EPOCH};

    fn fixture(name: &str) -> (PathBuf, PathBuf, PathBuf) {
        let root = std::env::temp_dir().join(format!(
            "exp-batch-{name}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(root.join("vault")).unwrap();
        fs::create_dir_all(root.join("state")).unwrap();
        let root = fs::canonicalize(root).unwrap();
        let vault = root.join("vault");
        let state = root.join("state");
        (root, vault, state)
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn batch_writes_preflight_bound_vault_and_recover_journals() {
        let (root, vault, state) = fixture("atomic");
        let coordinator = WriteCoordinator::new(&state).with_vault_root(&vault);
        let a = vault.join("a.org");
        let b = vault.join("b.org");
        fs::write(&a, b"old-a").unwrap();
        fs::write(&b, b"old-b").unwrap();
        let revisions = coordinator
            .write_batch_durable_with_metadata_guard(&[
                BatchWrite {
                    path: &a,
                    expected: FileRevision::from_bytes(b"old-a"),
                    contents: b"new-a",
                },
                BatchWrite {
                    path: &b,
                    expected: FileRevision::from_bytes(b"old-b"),
                    contents: b"new-b",
                },
            ])
            .unwrap();
        assert_eq!(fs::read(&a).unwrap(), b"new-a");
        assert_eq!(fs::read(&b).unwrap(), b"new-b");
        assert_eq!(revisions[0], FileRevision::from_bytes(b"new-a"));
        assert_eq!(revisions[1], FileRevision::from_bytes(b"new-b"));
        assert!(!state.join("write.journal").exists());

        let a = vault.join("hard-a.org");
        let b = vault.join("hard-b.org");
        fs::write(&a, b"old-a").unwrap();
        fs::write(&b, b"old-b").unwrap();
        fs::hard_link(&b, root.join("outside-hard-b.org")).unwrap();
        let error = coordinator
            .write_batch_durable_with_metadata_guard(&[
                BatchWrite {
                    path: &a,
                    expected: FileRevision::from_bytes(b"old-a"),
                    contents: b"new-a",
                },
                BatchWrite {
                    path: &b,
                    expected: FileRevision::from_bytes(b"old-b"),
                    contents: b"new-b",
                },
            ])
            .unwrap_err();
        assert!(matches!(error, WriteError::UnsupportedMetadata { .. }));
        assert!(error.to_string().contains("hard-b.org"));
        assert_eq!(fs::read(&a).unwrap(), b"old-a");
        assert_eq!(fs::read(&b).unwrap(), b"old-b");
        assert!(!state.join("write.journal").exists());

        let a = vault.join("recover-a.org");
        let b = vault.join("recover-b.org");
        fs::write(&a, b"before-a").unwrap();
        fs::write(&b, b"before-b").unwrap();
        let entries = [
            BatchJournalEntry {
                path: a.clone(),
                before: b"before-a".to_vec(),
                after: b"after-a".to_vec(),
            },
            BatchJournalEntry {
                path: b.clone(),
                before: b"before-b".to_vec(),
                after: b"after-b".to_vec(),
            },
        ];
        fs::write(
            state.join("write.journal"),
            encode_batch_journal(&entries).unwrap(),
        )
        .unwrap();
        fs::write(&a, b"after-a").unwrap();
        coordinator.recover_pending_batch_write().unwrap();
        assert_eq!(fs::read(&a).unwrap(), b"after-a");
        assert_eq!(fs::read(&b).unwrap(), b"after-b");
        assert!(!state.join("write.journal").exists());

        let a = vault.join("conflict-a.org");
        let b = vault.join("conflict-b.org");
        fs::write(&a, b"before-a").unwrap();
        fs::write(&b, b"before-b").unwrap();
        let entries = [
            BatchJournalEntry {
                path: a.clone(),
                before: b"before-a".to_vec(),
                after: b"after-a".to_vec(),
            },
            BatchJournalEntry {
                path: b.clone(),
                before: b"before-b".to_vec(),
                after: b"after-b".to_vec(),
            },
        ];
        fs::write(
            state.join("write.journal"),
            encode_batch_journal(&entries).unwrap(),
        )
        .unwrap();
        fs::write(&b, b"external-b").unwrap();
        assert!(matches!(
            coordinator.recover_pending_batch_write(),
            Err(WriteError::StaleRevision { .. })
        ));
        assert_eq!(fs::read(&a).unwrap(), b"before-a");
        assert_eq!(fs::read(&b).unwrap(), b"external-b");
        assert!(state.join("write.journal").exists());

        let outside = root.join("unrelated.txt");
        fs::write(&outside, b"sibling").unwrap();
        let entries = [
            BatchJournalEntry {
                path: outside.clone(),
                before: b"sibling".to_vec(),
                after: b"overwritten".to_vec(),
            },
            BatchJournalEntry {
                path: a.clone(),
                before: b"before-a".to_vec(),
                after: b"after-a".to_vec(),
            },
        ];
        fs::write(
            state.join("write.journal"),
            encode_batch_journal(&entries).unwrap(),
        )
        .unwrap();
        assert!(matches!(
            coordinator.recover_pending_batch_write(),
            Err(WriteError::InvalidPath { .. })
        ));
        assert_eq!(fs::read(&outside).unwrap(), b"sibling");
        assert_eq!(fs::read(&a).unwrap(), b"before-a");
        assert!(state.join("write.journal").exists());

        let duplicate = [
            BatchJournalEntry {
                path: a.clone(),
                before: b"before-a".to_vec(),
                after: b"after-a".to_vec(),
            },
            BatchJournalEntry {
                path: a.clone(),
                before: b"before-a".to_vec(),
                after: b"after-again".to_vec(),
            },
        ];
        fs::write(
            state.join("write.journal"),
            encode_batch_journal(&duplicate).unwrap(),
        )
        .unwrap();
        assert!(matches!(
            coordinator.recover_pending_batch_write(),
            Err(WriteError::InvalidPath { .. })
        ));
        assert_eq!(fs::read(&a).unwrap(), b"before-a");
        assert!(state.join("write.journal").exists());
        fs::remove_file(state.join("write.journal")).unwrap();
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn batch_recovery_syncs_all_results_before_removing_journal() {
        let (root, vault, state) = fixture("sync");
        let coordinator = WriteCoordinator::new(&state).with_vault_root(&vault);
        let a = vault.join("sync-a.org");
        let b = vault.join("sync-b.org");
        fs::write(&a, b"before-a").unwrap();
        fs::write(&b, b"before-b").unwrap();
        BATCH_SYNC_FAIL.with(|fail| fail.set(true));
        let result = coordinator.write_batch_durable_with_metadata_guard(&[
            BatchWrite {
                path: &a,
                expected: FileRevision::from_bytes(b"before-a"),
                contents: b"after-a",
            },
            BatchWrite {
                path: &b,
                expected: FileRevision::from_bytes(b"before-b"),
                contents: b"after-b",
            },
        ]);
        BATCH_SYNC_FAIL.with(|fail| fail.set(false));
        assert!(matches!(result, Err(WriteError::Io { .. })));
        assert_eq!(fs::read(&a).unwrap(), b"after-a");
        assert_eq!(fs::read(&b).unwrap(), b"after-b");
        assert!(state.join("write.journal").exists());
        BATCH_SYNC_CALLS.with(|calls| calls.set(0));
        coordinator.recover_pending_batch_write().unwrap();
        assert!(BATCH_SYNC_CALLS.with(|calls| calls.get()) >= 1);
        assert_eq!(fs::read(&a).unwrap(), b"after-a");
        assert_eq!(fs::read(&b).unwrap(), b"after-b");
        assert!(!state.join("write.journal").exists());

        let c = vault.join("sync-c.org");
        let d = vault.join("sync-d.org");
        fs::write(&c, b"before-c").unwrap();
        fs::write(&d, b"before-d").unwrap();
        let entries = [
            BatchJournalEntry {
                path: c.clone(),
                before: b"before-c".to_vec(),
                after: b"after-c".to_vec(),
            },
            BatchJournalEntry {
                path: d.clone(),
                before: b"before-d".to_vec(),
                after: b"after-d".to_vec(),
            },
        ];
        fs::write(
            state.join("write.journal"),
            encode_batch_journal(&entries).unwrap(),
        )
        .unwrap();
        fs::write(&c, b"after-c").unwrap();
        BATCH_SYNC_FAIL.with(|fail| fail.set(true));
        assert!(matches!(
            coordinator.recover_pending_batch_write(),
            Err(WriteError::Io { .. })
        ));
        BATCH_SYNC_FAIL.with(|fail| fail.set(false));
        assert_eq!(fs::read(&c).unwrap(), b"after-c");
        assert_eq!(fs::read(&d).unwrap(), b"after-d");
        assert!(state.join("write.journal").exists());
        BATCH_SYNC_CALLS.with(|calls| calls.set(0));
        coordinator.recover_pending_batch_write().unwrap();
        assert!(BATCH_SYNC_CALLS.with(|calls| calls.get()) >= 1);
        assert!(!state.join("write.journal").exists());
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn batch_write_refuses_without_metadata_guard() {
        let (root, vault, state) = fixture("non-mac");
        let coordinator = WriteCoordinator::new(&state).with_vault_root(&vault);
        let a = vault.join("a.org");
        let b = vault.join("b.org");
        fs::write(&a, b"old-a").unwrap();
        fs::write(&b, b"old-b").unwrap();
        let error = coordinator
            .write_batch_durable_with_metadata_guard(&[
                BatchWrite {
                    path: &a,
                    expected: FileRevision::from_bytes(b"old-a"),
                    contents: b"new-a",
                },
                BatchWrite {
                    path: &b,
                    expected: FileRevision::from_bytes(b"old-b"),
                    contents: b"new-b",
                },
            ])
            .unwrap_err();
        assert!(matches!(error, WriteError::UnsupportedMetadata { .. }));
        assert_eq!(fs::read(&a).unwrap(), b"old-a");
        assert_eq!(fs::read(&b).unwrap(), b"old-b");
        assert!(!state.join("write.journal").exists());
        let _ = fs::remove_dir_all(root);
    }

    fn entry_names(dir: &std::path::Path) -> Vec<std::ffi::OsString> {
        let mut names: Vec<_> = fs::read_dir(dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        names.sort();
        names
    }

    #[test]
    fn single_file_batch_refuses_target_outside_vault_root() {
        let (root, vault, state) = fixture("single-escape");
        let coordinator = WriteCoordinator::new(&state).with_vault_root(&vault);
        let outside = root.join("outside.org");
        fs::write(&outside, b"old-outside").unwrap();
        let vault_before = entry_names(&vault);
        let error = coordinator
            .write_batch_durable_with_metadata_guard(&[BatchWrite {
                path: &outside,
                expected: FileRevision::from_bytes(b"old-outside"),
                contents: b"new-outside",
            }])
            .unwrap_err();
        assert!(matches!(error, WriteError::InvalidPath { .. }));
        assert_eq!(fs::read(&outside).unwrap(), b"old-outside");
        assert_eq!(entry_names(&vault), vault_before);
        assert!(!state.join("write.journal").exists());
        assert!(
            entry_names(&state)
                .iter()
                .all(|name| !name.to_string_lossy().contains(".exp-tmp-"))
        );
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn single_file_batch_inside_vault_root_succeeds() {
        let (root, vault, state) = fixture("single-valid");
        let coordinator = WriteCoordinator::new(&state).with_vault_root(&vault);
        let target = vault.join("solo.org");
        fs::write(&target, b"old-solo").unwrap();
        let revisions = coordinator
            .write_batch_durable_with_metadata_guard(&[BatchWrite {
                path: &target,
                expected: FileRevision::from_bytes(b"old-solo"),
                contents: b"new-solo",
            }])
            .unwrap();
        assert_eq!(revisions, vec![FileRevision::from_bytes(b"new-solo")]);
        assert_eq!(fs::read(&target).unwrap(), b"new-solo");
        assert!(!state.join("write.journal").exists());
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn publish_refuses_unencodable_path_without_journal_damage() {
        use std::ffi::OsString;
        use std::os::unix::ffi::OsStringExt;

        let (root, _vault, state) = fixture("non-utf8");
        let coordinator = WriteCoordinator::new(&state);
        let error = coordinator
            .publish_batch_journal(&[super::BatchJournalEntry {
                path: PathBuf::from(OsString::from_vec(b"bad-\xff.org".to_vec())),
                before: b"old".to_vec(),
                after: b"new".to_vec(),
            }])
            .unwrap_err();
        assert!(matches!(error, WriteError::InvalidPath { .. }));
        assert!(!state.join("write.journal").exists());
        assert!(
            entry_names(&state)
                .iter()
                .all(|name| !name.to_string_lossy().contains(".exp-tmp-"))
        );
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn publish_refuses_invalid_journal_bounds_without_journal_damage() {
        let (root, _vault, state) = fixture("journal-bounds");
        let coordinator = WriteCoordinator::new(&state);
        let too_many: Vec<_> = (0..=super::BATCH_JOURNAL_LIMIT)
            .map(|index| super::BatchJournalEntry {
                path: PathBuf::from(format!("/vault/{index}.org")),
                before: Vec::new(),
                after: Vec::new(),
            })
            .collect();
        let count_error = coordinator.publish_batch_journal(&too_many).unwrap_err();
        assert!(matches!(count_error, WriteError::InvalidJournal { .. }));
        let oversized = [super::BatchJournalEntry {
            path: PathBuf::from("/vault/oversized.org"),
            before: vec![0; super::BATCH_IMAGE_LIMIT + 1],
            after: Vec::new(),
        }];
        let image_error = coordinator.publish_batch_journal(&oversized).unwrap_err();
        assert!(matches!(image_error, WriteError::InvalidJournal { .. }));
        assert!(!state.join("write.journal").exists());
        assert!(
            entry_names(&state)
                .iter()
                .all(|name| !name.to_string_lossy().contains(".exp-tmp-"))
        );
        let _ = fs::remove_dir_all(root);
    }
}

#[cfg(test)]
mod batch_journal_tests {
    use super::{
        BATCH_IMAGE_LIMIT, BATCH_JOURNAL_LIMIT, BATCH_JOURNAL_PATH_LIMIT, BatchJournalEntry,
        WriteError, decode_batch_journal, encode_batch_journal,
    };
    use std::path::PathBuf;

    fn entry(path: PathBuf) -> BatchJournalEntry {
        BatchJournalEntry {
            path,
            before: b"before".to_vec(),
            after: b"after".to_vec(),
        }
    }

    #[test]
    fn encode_roundtrips_valid_journal() {
        let entries = [
            entry(PathBuf::from("/vault/a.org")),
            BatchJournalEntry {
                path: PathBuf::from("/vault/b.org"),
                before: Vec::new(),
                after: b"after-b".to_vec(),
            },
        ];
        let encoded = encode_batch_journal(&entries).unwrap();
        let decoded = decode_batch_journal(&encoded).unwrap();
        assert_eq!(decoded.len(), entries.len());
        for (decoded, original) in decoded.iter().zip(&entries) {
            assert_eq!(decoded.path, original.path);
            assert_eq!(decoded.before, original.before);
            assert_eq!(decoded.after, original.after);
        }
    }

    #[test]
    fn encode_rejects_entries_decode_cannot_read() {
        assert!(matches!(
            encode_batch_journal(&[]),
            Err(WriteError::InvalidJournal { .. })
        ));
        let too_many: Vec<_> = (0..=BATCH_JOURNAL_LIMIT)
            .map(|index| entry(PathBuf::from(format!("/vault/{index}.org"))))
            .collect();
        assert!(matches!(
            encode_batch_journal(&too_many),
            Err(WriteError::InvalidJournal { .. })
        ));
        assert!(matches!(
            encode_batch_journal(&[entry(PathBuf::new())]),
            Err(WriteError::InvalidPath { .. })
        ));
        let too_long = format!("/{}", "p".repeat(BATCH_JOURNAL_PATH_LIMIT));
        assert!(matches!(
            encode_batch_journal(&[entry(PathBuf::from(too_long))]),
            Err(WriteError::InvalidPath { .. })
        ));
        #[cfg(unix)]
        {
            use std::ffi::OsString;
            use std::os::unix::ffi::OsStringExt;
            let non_utf8 = PathBuf::from(OsString::from_vec(b"/vault/\xff.org".to_vec()));
            assert!(matches!(
                encode_batch_journal(&[entry(non_utf8)]),
                Err(WriteError::InvalidPath { .. })
            ));
        }
        let oversized_before = BatchJournalEntry {
            path: PathBuf::from("/vault/a.org"),
            before: vec![0; BATCH_IMAGE_LIMIT + 1],
            after: Vec::new(),
        };
        assert!(matches!(
            encode_batch_journal(&[oversized_before]),
            Err(WriteError::InvalidJournal { .. })
        ));
        let oversized_after = BatchJournalEntry {
            path: PathBuf::from("/vault/a.org"),
            before: Vec::new(),
            after: vec![0; BATCH_IMAGE_LIMIT + 1],
        };
        assert!(matches!(
            encode_batch_journal(&[oversized_after]),
            Err(WriteError::InvalidJournal { .. })
        ));
    }
}
