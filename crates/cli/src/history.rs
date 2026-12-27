use std::{
    collections::HashSet,
    fs::{self, File, OpenOptions},
    io::{self, ErrorKind, Write as _},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use exponential_commands::{HISTORY_MAX_BYTES, HISTORY_MAX_ENTRIES};
use exponential_org::{FileRevision, read_revision};
use serde::{Deserialize, Serialize};

use crate::exit::CliError;

const HISTORY_FILE: &str = "cli-history.json";
const HISTORY_LOCK: &str = "cli-history.lock";
const HISTORY_SCHEMA_VERSION: u32 = 2;
const VAULT_KEY_PREFIX: &str = "os-bytes-v1:";
static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct RecordedFile {
    pub(crate) path: String,
    pub(crate) before_bytes: String,
    pub(crate) after_bytes: String,
    pub(crate) before_revision: String,
    pub(crate) after_revision: String,
}

impl RecordedFile {
    pub(crate) fn new(
        path: impl Into<String>,
        before: impl Into<String>,
        after: impl Into<String>,
        before_revision: FileRevision,
        after_revision: FileRevision,
    ) -> Self {
        Self {
            path: path.into(),
            before_bytes: before.into(),
            after_bytes: after.into(),
            before_revision: before_revision.to_string(),
            after_revision: after_revision.to_string(),
        }
    }

    fn bytes(&self) -> usize {
        self.before_bytes
            .len()
            .saturating_add(self.after_bytes.len())
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct RecordedMove {
    pub(crate) source: String,
    pub(crate) destination: String,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub(crate) struct HistoryEntry {
    pub(crate) token: String,
    pub(crate) files: Vec<RecordedFile>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub(crate) move_operation: Option<RecordedMove>,
}

#[derive(Serialize, Deserialize)]
struct HistoryDocument {
    schema_version: u32,
    vault: String,
    next_token: u64,
    #[serde(default)]
    undo: Vec<HistoryEntry>,
    #[serde(default)]
    redo: Vec<HistoryEntry>,
}

pub(crate) struct History {
    document: HistoryDocument,
    path: PathBuf,
    lock_dir: PathBuf,
    _lock: File,
}

impl History {
    pub(crate) fn open(lock_dir: &Path, vault: &Path) -> Result<Self, CliError> {
        let vault_key = vault_key(vault);
        let lock_path = lock_dir.join(HISTORY_LOCK);
        ensure_private_regular(&lock_path, "history lock")?;
        let lock = open_private_file(&lock_path, true).map_err(|error| {
            CliError::io(format!(
                "cannot lock history {}: {error}",
                lock_path.display()
            ))
        })?;
        lock.lock().map_err(|error| {
            CliError::io(format!(
                "cannot lock history {}: {error}",
                lock_path.display()
            ))
        })?;
        let path = lock_dir.join(HISTORY_FILE);
        let document = if ensure_private_regular(&path, "history file")? {
            let bytes = fs::read(&path).map_err(|error| {
                CliError::io(format!("cannot read history {}: {error}", path.display()))
            })?;
            let document: HistoryDocument = serde_json::from_slice(&bytes).map_err(|error| {
                CliError::validation(format!("invalid history file {}: {error}", path.display()))
            })?;
            validate_document(&document, &vault_key, &path)?;
            document
        } else {
            HistoryDocument {
                schema_version: HISTORY_SCHEMA_VERSION,
                vault: vault_key,
                next_token: 1,
                undo: Vec::new(),
                redo: Vec::new(),
            }
        };
        Ok(Self {
            document,
            path,
            lock_dir: lock_dir.to_path_buf(),
            _lock: lock,
        })
    }

    pub(crate) fn record(
        &mut self,
        files: Vec<RecordedFile>,
        move_operation: Option<RecordedMove>,
    ) -> Result<Option<String>, CliError> {
        if files.is_empty() {
            return Ok(None);
        }
        validate_entry_parts(&files, move_operation.as_ref()).map_err(CliError::validation)?;
        self.document.redo.clear();
        if entry_bytes(&files) > HISTORY_MAX_BYTES {
            self.save()?;
            return Ok(None);
        }
        let number = self.document.next_token;
        let token = format!("undo-{number}");
        self.document.next_token = number
            .checked_add(1)
            .ok_or_else(|| CliError::validation("history token counter is exhausted"))?;
        self.document.undo.push(HistoryEntry {
            token: token.clone(),
            files,
            move_operation,
        });
        enforce_history_limits(&mut self.document);
        self.save()?;
        Ok(Some(token))
    }

    pub(crate) fn last_undo(&self) -> Option<&HistoryEntry> {
        self.document.undo.last()
    }

    pub(crate) fn last_redo(&self) -> Option<&HistoryEntry> {
        self.document.redo.last()
    }

    pub(crate) fn finish_undo(&mut self) -> Result<(), CliError> {
        if let Some(entry) = self.document.undo.pop() {
            self.document.redo.push(entry);
            self.save()?;
        }
        Ok(())
    }

    pub(crate) fn finish_redo(&mut self) -> Result<(), CliError> {
        if let Some(entry) = self.document.redo.pop() {
            self.document.undo.push(entry);
            self.save()?;
        }
        Ok(())
    }

    /// Completes a history step whose vault write was recovered from a pending
    /// write journal after a crash before `finish_undo`/`finish_redo`.
    pub(crate) fn reconcile_recovered_step(&mut self, vault_root: &Path) -> Result<bool, CliError> {
        let undo_reverted = self
            .document
            .undo
            .last()
            .is_some_and(|entry| entry_matches(vault_root, &entry.files, false));
        if undo_reverted && let Some(entry) = self.document.undo.pop() {
            self.document.redo.push(entry);
            self.save()?;
            return Ok(true);
        }
        let redo_applied = self
            .document
            .redo
            .last()
            .is_some_and(|entry| entry_matches(vault_root, &entry.files, true));
        if redo_applied && let Some(entry) = self.document.redo.pop() {
            self.document.undo.push(entry);
            self.save()?;
            return Ok(true);
        }
        Ok(false)
    }

    fn save(&self) -> Result<(), CliError> {
        let mut bytes = serde_json::to_vec_pretty(&self.document)
            .map_err(|error| CliError::io(format!("cannot encode history: {error}")))?;
        bytes.push(b'\n');
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map(|duration| duration.as_nanos())
            .unwrap_or(0);
        let sequence = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
        let temp = self.lock_dir.join(format!(
            ".cli-history-{}-{nonce}-{sequence}.tmp",
            std::process::id()
        ));
        ensure_private_regular(&temp, "history temporary file")?;
        let result = (|| -> io::Result<()> {
            let mut file = open_private_file(&temp, true)?;
            file.write_all(&bytes)?;
            file.sync_all()?;
            drop(file);
            fs::rename(&temp, &self.path)?;
            #[cfg(unix)]
            File::open(&self.lock_dir)?.sync_all()?;
            Ok(())
        })();
        if let Err(error) = result {
            let _ = fs::remove_file(&temp);
            return Err(CliError::io(format!(
                "cannot save history {}: {error}",
                self.path.display()
            )));
        }
        Ok(())
    }
}

fn enforce_history_limits(document: &mut HistoryDocument) {
    while document.undo.len() + document.redo.len() > HISTORY_MAX_ENTRIES
        || document_total_bytes(document) > HISTORY_MAX_BYTES
    {
        if document.undo.is_empty() {
            break;
        }
        document.undo.remove(0);
    }
}

fn document_total_bytes(document: &HistoryDocument) -> usize {
    document
        .undo
        .iter()
        .chain(&document.redo)
        .map(|entry| entry_bytes(&entry.files))
        .fold(0usize, usize::saturating_add)
}

fn validate_document(
    document: &HistoryDocument,
    vault_key: &str,
    path: &Path,
) -> Result<(), CliError> {
    if document.schema_version != HISTORY_SCHEMA_VERSION {
        return Err(CliError::validation(format!(
            "unsupported history schema in {}",
            path.display()
        )));
    }
    if document.vault != vault_key {
        return Err(CliError::validation(format!(
            "history file {} belongs to another vault",
            path.display()
        )));
    }
    let mut tokens = HashSet::new();
    let mut max_token = 0u64;
    let mut entry_count = 0usize;
    let mut total_bytes = 0usize;
    for entry in document.undo.iter().chain(&document.redo) {
        entry_count = entry_count.saturating_add(1);
        if entry_count > HISTORY_MAX_ENTRIES {
            return Err(CliError::validation(format!(
                "history file {} exceeds {HISTORY_MAX_ENTRIES} entries",
                path.display()
            )));
        }
        let Some(number) = parse_history_token(&entry.token) else {
            return Err(CliError::validation(format!(
                "invalid history token {:?} in {}",
                entry.token,
                path.display()
            )));
        };
        if !tokens.insert(number) {
            return Err(CliError::validation(format!(
                "duplicate history token in {}",
                path.display()
            )));
        }
        max_token = max_token.max(number);
        total_bytes = total_bytes.saturating_add(entry_bytes(&entry.files));
        if total_bytes > HISTORY_MAX_BYTES {
            return Err(CliError::validation(format!(
                "history file {} exceeds {HISTORY_MAX_BYTES} bytes",
                path.display()
            )));
        }
        validate_entry_parts(&entry.files, entry.move_operation.as_ref()).map_err(|message| {
            CliError::validation(format!(
                "invalid history entry in {}: {message}",
                path.display()
            ))
        })?;
    }
    if document.next_token <= max_token {
        return Err(CliError::validation(format!(
            "history next_token must be ahead of existing tokens in {}",
            path.display()
        )));
    }
    Ok(())
}

fn validate_entry_parts(
    files: &[RecordedFile],
    move_operation: Option<&RecordedMove>,
) -> Result<(), String> {
    if files.is_empty() {
        return Err("history entry must name at least one file".to_owned());
    }
    let mut paths = HashSet::new();
    for file in files {
        validate_relative_path(&file.path)?;
        if !paths.insert(file.path.as_str()) {
            return Err(format!("duplicate history path: {}", file.path));
        }
        if FileRevision::from_bytes(file.before_bytes.as_bytes()).to_string()
            != file.before_revision
            || FileRevision::from_bytes(file.after_bytes.as_bytes()).to_string()
                != file.after_revision
        {
            return Err(format!("history revision mismatch for {}", file.path));
        }
    }
    if let Some(move_operation) = move_operation {
        if files.len() != 2 {
            return Err("history move entry must name two files".to_owned());
        }
        validate_relative_path(&move_operation.source)?;
        validate_relative_path(&move_operation.destination)?;
        if move_operation.source == move_operation.destination
            || !paths.contains(move_operation.source.as_str())
            || !paths.contains(move_operation.destination.as_str())
        {
            return Err("invalid history move files".to_owned());
        }
    }
    Ok(())
}

fn parse_history_token(token: &str) -> Option<u64> {
    let digits = token.strip_prefix("undo-")?;
    if digits.is_empty()
        || digits.starts_with('0')
        || !digits.bytes().all(|byte| byte.is_ascii_digit())
    {
        return None;
    }
    let value = digits.parse::<u64>().ok()?;
    (value > 0 && format!("undo-{value}") == token).then_some(value)
}

fn vault_key(vault: &Path) -> String {
    let bytes = vault.as_os_str().as_encoded_bytes();
    let mut key = String::with_capacity(VAULT_KEY_PREFIX.len() + bytes.len() * 2);
    key.push_str(VAULT_KEY_PREFIX);
    const HEX: &[u8; 16] = b"0123456789abcdef";
    for &byte in bytes {
        key.push(HEX[usize::from(byte >> 4)] as char);
        key.push(HEX[usize::from(byte & 0x0f)] as char);
    }
    key
}

fn entry_matches(vault_root: &Path, files: &[RecordedFile], use_after: bool) -> bool {
    if files.is_empty() {
        return false;
    }
    files.iter().all(|file| {
        let path = vault_root.join(&file.path);
        let Ok(snapshot) = read_revision(&path) else {
            return false;
        };
        let (bytes, revision) = if use_after {
            (&file.after_bytes, &file.after_revision)
        } else {
            (&file.before_bytes, &file.before_revision)
        };
        snapshot.bytes == bytes.as_bytes() && snapshot.revision.to_string() == *revision
    })
}

pub(crate) fn validate_relative_path(path: &str) -> Result<(), String> {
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
        return Err(format!("path must be a vault-relative Org path: {path:?}"));
    }
    Ok(())
}

fn entry_bytes(files: &[RecordedFile]) -> usize {
    files
        .iter()
        .map(RecordedFile::bytes)
        .fold(0usize, usize::saturating_add)
}

fn ensure_private_regular(path: &Path, label: &str) -> Result<bool, CliError> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => {
            if !metadata.file_type().is_file() {
                return Err(CliError::validation(format!(
                    "{label} must be a regular file: {}",
                    path.display()
                )));
            }
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if metadata.permissions().mode() & 0o077 != 0 {
                    return Err(CliError::validation(format!(
                        "{label} must not be group- or world-accessible: {}",
                        path.display()
                    )));
                }
            }
            Ok(true)
        }
        Err(error) if error.kind() == ErrorKind::NotFound => Ok(false),
        Err(error) => Err(CliError::io(format!(
            "cannot inspect {label} {}: {error}",
            path.display()
        ))),
    }
}

fn open_private_file(path: &Path, create: bool) -> io::Result<File> {
    let mut options = OpenOptions::new();
    options.read(true).write(true).create(create);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    options.open(path)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsString;

    static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

    fn temp_root(label: &str) -> PathBuf {
        let sequence = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "exp-history-{label}-{}-{sequence}",
            std::process::id()
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    fn recorded(path: &str, before: &str, after: &str) -> RecordedFile {
        RecordedFile::new(
            path,
            before,
            after,
            FileRevision::from_bytes(before.as_bytes()),
            FileRevision::from_bytes(after.as_bytes()),
        )
    }

    #[test]
    fn record_rejects_inconsistent_revisions_before_writing() {
        let root = temp_root("record-validation");
        let locks = root.join("locks");
        fs::create_dir(&locks).unwrap();
        let vault = root.join("vault");
        fs::create_dir(&vault).unwrap();
        let mut history = History::open(&locks, &vault).unwrap();
        let mut file = recorded("tasks.org", "before", "after");
        file.after_revision = FileRevision::from_bytes(b"other").to_string();
        let error = history.record(vec![file], None).unwrap_err();
        assert_eq!(error.status(), crate::exit::ExitStatus::Validation);
        assert!(!locks.join("cli-history.json").exists());
        assert!(history.last_undo().is_none());
        drop(history);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn eviction_enforces_entry_and_byte_limits() {
        let before = "x".repeat(3 * 1024 * 1024);
        let after = "y".repeat(3 * 1024 * 1024);
        let file = recorded("tasks.org", &before, &after);
        let mut document = HistoryDocument {
            schema_version: HISTORY_SCHEMA_VERSION,
            vault: "test".into(),
            next_token: 5,
            undo: (1..=4)
                .map(|index| HistoryEntry {
                    token: format!("undo-{index}"),
                    files: vec![file.clone()],
                    move_operation: None,
                })
                .collect(),
            redo: Vec::new(),
        };
        enforce_history_limits(&mut document);
        assert!(document_total_bytes(&document) <= HISTORY_MAX_BYTES);
        assert_eq!(document.undo.len(), 3);
        assert_eq!(document.undo[0].token, "undo-2");
        assert_eq!(document.undo[2].token, "undo-4");

        let small = recorded("tasks.org", "before", "after");
        let mut document = HistoryDocument {
            schema_version: HISTORY_SCHEMA_VERSION,
            vault: "test".into(),
            next_token: 202,
            undo: (1..=201)
                .map(|index| HistoryEntry {
                    token: format!("undo-{index}"),
                    files: vec![small.clone()],
                    move_operation: None,
                })
                .collect(),
            redo: Vec::new(),
        };
        enforce_history_limits(&mut document);
        assert_eq!(document.undo.len(), HISTORY_MAX_ENTRIES);
        assert_eq!(document.undo[0].token, "undo-2");
        assert_eq!(document.undo[199].token, "undo-201");
    }

    #[cfg(unix)]
    #[test]
    fn non_utf8_vault_paths_use_lossless_history_keys() {
        use std::os::unix::ffi::OsStringExt;

        let root = temp_root("non-utf8");
        let locks = root.join("locks");
        fs::create_dir(&locks).unwrap();
        let vault = root.join(OsString::from_vec(b"vault-\xff".to_vec()));
        let mut history = History::open(&locks, &vault).unwrap();
        assert!(
            history
                .record(vec![recorded("tasks.org", "before", "after")], None)
                .unwrap()
                .is_some()
        );
        drop(history);
        let reopened = History::open(&locks, &vault).unwrap();
        assert!(reopened.last_undo().is_some());
        drop(reopened);
        let other = History::open(&locks, &root.join("other-vault"));
        assert!(other.is_err());
        let _ = fs::remove_dir_all(root);
    }

    #[cfg(unix)]
    #[test]
    fn open_rejects_loose_permissions_and_symlinked_lock() {
        use std::os::unix::fs::{PermissionsExt, symlink};

        let root = temp_root("permissions");
        let locks = root.join("locks");
        fs::create_dir(&locks).unwrap();
        let vault = root.join("vault");
        fs::create_dir(&vault).unwrap();
        let lock_path = locks.join(HISTORY_LOCK);
        fs::write(&lock_path, b"").unwrap();
        fs::set_permissions(&lock_path, fs::Permissions::from_mode(0o644)).unwrap();
        let error = History::open(&locks, &vault).err().unwrap();
        assert_eq!(error.status(), crate::exit::ExitStatus::Validation);
        assert!(error.message().contains("group- or world-accessible"));

        fs::set_permissions(&lock_path, fs::Permissions::from_mode(0o600)).unwrap();
        let history_path = locks.join(HISTORY_FILE);
        fs::write(&history_path, b"{}").unwrap();
        fs::set_permissions(&history_path, fs::Permissions::from_mode(0o640)).unwrap();
        let error = History::open(&locks, &vault).err().unwrap();
        assert_eq!(error.status(), crate::exit::ExitStatus::Validation);
        assert!(error.message().contains("group- or world-accessible"));

        fs::remove_file(&history_path).unwrap();
        fs::remove_file(&lock_path).unwrap();
        let target = root.join("real-lock");
        fs::write(&target, b"").unwrap();
        symlink(&target, &lock_path).unwrap();
        let error = History::open(&locks, &vault).err().unwrap();
        assert_eq!(error.status(), crate::exit::ExitStatus::Validation);
        assert!(error.message().contains("regular file"));
        let _ = fs::remove_dir_all(root);
    }
}
