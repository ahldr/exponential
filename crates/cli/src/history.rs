use std::{
    fs::{self, File, OpenOptions},
    io::{self, ErrorKind, Write as _},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use exponential_commands::{HISTORY_MAX_BYTES, HISTORY_MAX_ENTRIES};
use exponential_org::FileRevision;
use serde::{Deserialize, Serialize};

use crate::exit::CliError;

const HISTORY_FILE: &str = "cli-history.json";
const HISTORY_LOCK: &str = "cli-history.lock";
const HISTORY_SCHEMA_VERSION: u32 = 1;
static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Serialize, Deserialize)]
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

#[derive(Clone, Serialize, Deserialize)]
pub(crate) struct RecordedMove {
    pub(crate) source: String,
    pub(crate) destination: String,
}

#[derive(Clone, Serialize, Deserialize)]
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
        let vault_text = vault.to_str().ok_or_else(|| {
            CliError::validation("history requires an unambiguous UTF-8 vault path")
        })?;
        let lock_path = lock_dir.join(HISTORY_LOCK);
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
        let document = match fs::symlink_metadata(&path) {
            Ok(metadata) => {
                if !metadata.file_type().is_file() {
                    return Err(CliError::validation(format!(
                        "history path must be a regular file: {}",
                        path.display()
                    )));
                }
                let bytes = fs::read(&path).map_err(|error| {
                    CliError::io(format!("cannot read history {}: {error}", path.display()))
                })?;
                let document: HistoryDocument =
                    serde_json::from_slice(&bytes).map_err(|error| {
                        CliError::validation(format!(
                            "invalid history file {}: {error}",
                            path.display()
                        ))
                    })?;
                validate_document(&document, vault_text, &path)?;
                document
            }
            Err(error) if error.kind() == ErrorKind::NotFound => HistoryDocument {
                schema_version: HISTORY_SCHEMA_VERSION,
                vault: vault_text.to_owned(),
                next_token: 0,
                undo: Vec::new(),
                redo: Vec::new(),
            },
            Err(error) => {
                return Err(CliError::io(format!(
                    "cannot inspect history {}: {error}",
                    path.display()
                )));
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
        for file in &files {
            validate_relative_path(&file.path).map_err(CliError::validation)?;
        }
        if let Some(move_operation) = &move_operation {
            validate_relative_path(&move_operation.source).map_err(CliError::validation)?;
            validate_relative_path(&move_operation.destination).map_err(CliError::validation)?;
        }
        self.document.redo.clear();
        if entry_bytes(&files) > HISTORY_MAX_BYTES {
            self.save()?;
            return Ok(None);
        }
        self.document.next_token += 1;
        let token = format!("undo-{}", self.document.next_token);
        self.document.undo.push(HistoryEntry {
            token: token.clone(),
            files,
            move_operation,
        });
        while self.document.undo.len() + self.document.redo.len() > HISTORY_MAX_ENTRIES
            || self.total_bytes() > HISTORY_MAX_BYTES
        {
            if self.document.undo.is_empty() {
                break;
            }
            self.document.undo.remove(0);
        }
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

    fn total_bytes(&self) -> usize {
        self.document
            .undo
            .iter()
            .chain(&self.document.redo)
            .map(|entry| entry_bytes(&entry.files))
            .fold(0usize, usize::saturating_add)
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

pub(crate) fn record_single(
    lock_dir: &Path,
    vault: &Path,
    file: RecordedFile,
    move_operation: Option<RecordedMove>,
) -> Result<Option<String>, CliError> {
    let mut history = History::open(lock_dir, vault)?;
    history.record(vec![file], move_operation)
}

fn validate_document(document: &HistoryDocument, vault: &str, path: &Path) -> Result<(), CliError> {
    if document.schema_version != HISTORY_SCHEMA_VERSION {
        return Err(CliError::validation(format!(
            "unsupported history schema in {}",
            path.display()
        )));
    }
    if document.vault != vault {
        return Err(CliError::validation(format!(
            "history file {} belongs to another vault",
            path.display()
        )));
    }
    let mut tokens = std::collections::HashSet::new();
    for entry in document.undo.iter().chain(&document.redo) {
        if !tokens.insert(entry.token.as_str()) {
            return Err(CliError::validation(format!(
                "duplicate history token in {}",
                path.display()
            )));
        }
        let mut paths = std::collections::HashSet::new();
        for file in &entry.files {
            validate_relative_path(&file.path).map_err(|message| {
                CliError::validation(format!(
                    "invalid history entry in {}: {message}",
                    path.display()
                ))
            })?;
            if !paths.insert(file.path.as_str()) {
                return Err(CliError::validation(format!(
                    "duplicate history path in {}: {}",
                    path.display(),
                    file.path
                )));
            }
            if FileRevision::from_bytes(file.before_bytes.as_bytes()).to_string()
                != file.before_revision
                || FileRevision::from_bytes(file.after_bytes.as_bytes()).to_string()
                    != file.after_revision
            {
                return Err(CliError::validation(format!(
                    "history revision mismatch in {} for {}",
                    path.display(),
                    file.path
                )));
            }
        }
        if let Some(move_operation) = &entry.move_operation {
            if entry.files.len() != 2 {
                return Err(CliError::validation(format!(
                    "history move entry must name two files in {}",
                    path.display()
                )));
            }
            validate_relative_path(&move_operation.source).map_err(|message| {
                CliError::validation(format!(
                    "invalid history entry in {}: {message}",
                    path.display()
                ))
            })?;
            validate_relative_path(&move_operation.destination).map_err(|message| {
                CliError::validation(format!(
                    "invalid history entry in {}: {message}",
                    path.display()
                ))
            })?;
            if move_operation.source == move_operation.destination
                || !paths.contains(move_operation.source.as_str())
                || !paths.contains(move_operation.destination.as_str())
            {
                return Err(CliError::validation(format!(
                    "invalid history move files in {}",
                    path.display()
                )));
            }
        }
    }
    Ok(())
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
