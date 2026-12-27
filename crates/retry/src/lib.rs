use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind};
use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process;
use std::sync::atomic::{AtomicU64, Ordering};

use rusqlite::{Connection, OpenFlags, params};
use serde::Serialize;
use serde::de::DeserializeOwned;

const LEDGER_NAME: &str = "rpc-retries.sqlite";
const SQLITE_SIDECAR_SUFFIXES: [&str; 3] = ["-journal", "-wal", "-shm"];
static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

/// Durable retry state. `T` is the adapter's recorded outcome type.
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Claim<T> {
    New,
    Pending,
    Finished(T),
    DifferentRequest,
}

pub struct RetryLedger {
    connection: Connection,
    _directory_lock: File,
    pub scope: String,
}

impl RetryLedger {
    pub fn open(directory: &Path, vault: &str) -> io::Result<Self> {
        let path = directory.join(LEDGER_NAME);
        Self::open_inner(&path, directory, vault).map_err(|error| {
            io::Error::other(format!("open retry ledger {}: {error}", path.display()))
        })
    }

    fn open_inner(
        path: &Path,
        directory: &Path,
        vault: &str,
    ) -> Result<Self, Box<dyn std::error::Error>> {
        let directory_lock = File::open(directory)?;
        directory_lock.try_lock().map_err(|error| {
            io::Error::other(format!(
                "exclusive retry ledger ownership in {}: {error}",
                directory.display()
            ))
        })?;
        prepare_database(path, directory, vault)?;
        let connection = open_configured_connection(path)?;
        let (version, stored_vault, scope): (i64, String, String) = connection.query_row(
            "SELECT version, vault, scope FROM server WHERE singleton = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        if version != 1 || stored_vault != vault || !is_hex_scope(&scope) {
            return Err("retry ledger belongs to a different vault or format".into());
        }
        connection.execute_batch("SELECT key, request, outcome FROM attempt LIMIT 0;")?;
        sync_ancestors(directory)?;
        Ok(Self {
            connection,
            _directory_lock: directory_lock,
            scope,
        })
    }

    pub fn claim<T: DeserializeOwned>(
        &self,
        key: &str,
        request: &str,
    ) -> rusqlite::Result<Claim<T>> {
        // An autocommitted insert must precede any attempt to write Org.
        let inserted = self.connection.execute(
            "INSERT INTO attempt (key, request) VALUES (?1, ?2) ON CONFLICT(key) DO NOTHING",
            params![key, request],
        )?;
        if inserted == 1 {
            return Ok(Claim::New);
        }
        self.connection.query_row(
            "SELECT request, outcome FROM attempt WHERE key = ?1",
            [key],
            |row| {
                let stored: String = row.get(0)?;
                let outcome: Option<String> = row.get(1)?;
                match (stored == request, outcome) {
                    (false, _) => Ok(Claim::DifferentRequest),
                    (true, None) => Ok(Claim::Pending),
                    (true, Some(outcome)) => serde_json::from_str(&outcome)
                        .map(Claim::Finished)
                        .map_err(|error| {
                            rusqlite::Error::FromSqlConversionFailure(
                                1,
                                rusqlite::types::Type::Text,
                                Box::new(error),
                            )
                        }),
                }
            },
        )
    }

    pub fn finish<T: Serialize>(&self, key: &str, outcome: &T) -> bool {
        let Ok(outcome) = serde_json::to_string(outcome) else {
            return false;
        };
        matches!(
            self.connection.execute(
                "UPDATE attempt SET outcome = ?2 WHERE key = ?1 AND outcome IS NULL",
                params![key, outcome],
            ),
            Ok(1)
        )
    }
}

struct TempLedgerGuard {
    path: PathBuf,
}

impl Drop for TempLedgerGuard {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.path);
        remove_sidecars(&self.path);
    }
}

fn remove_sidecars(path: &Path) {
    let Some(name) = path.file_name().and_then(|name| name.to_str()) else {
        return;
    };
    let Some(parent) = path.parent() else {
        return;
    };
    for suffix in SQLITE_SIDECAR_SUFFIXES {
        let _ = fs::remove_file(parent.join(format!("{name}{suffix}")));
    }
}

fn prepare_database(
    path: &Path,
    directory: &Path,
    vault: &str,
) -> Result<(), Box<dyn std::error::Error>> {
    match fs::symlink_metadata(path) {
        Ok(metadata) => {
            ensure_private_regular_file(&metadata, "retry ledger")?;
            Ok(())
        }
        Err(error) if error.kind() == ErrorKind::NotFound => {
            refuse_orphan_sidecars(directory)?;
            create_initialized_database(path, directory, vault, initialize)
        }
        Err(error) => Err(error.into()),
    }
}

type InitFn = fn(&Connection, &str) -> Result<(), Box<dyn std::error::Error>>;

fn create_initialized_database(
    path: &Path,
    directory: &Path,
    vault: &str,
    init_fn: InitFn,
) -> Result<(), Box<dyn std::error::Error>> {
    let id = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let temp_path = directory.join(format!(".{LEDGER_NAME}.init.{}.{id}.tmp", process::id()));
    OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(&temp_path)?;
    let _guard = TempLedgerGuard {
        path: temp_path.clone(),
    };
    {
        let connection = open_configured_connection(&temp_path)?;
        init_fn(&connection, vault)?;
    }
    File::open(&temp_path)?.sync_all()?;
    fs::hard_link(&temp_path, path)?;
    Ok(())
}

fn refuse_orphan_sidecars(directory: &Path) -> io::Result<()> {
    for suffix in SQLITE_SIDECAR_SUFFIXES {
        let sidecar = directory.join(format!("{LEDGER_NAME}{suffix}"));
        match fs::symlink_metadata(&sidecar) {
            Ok(_) => {
                return Err(io::Error::other(format!(
                    "retry ledger is missing but {} remains",
                    sidecar.display()
                )));
            }
            Err(error) if error.kind() == ErrorKind::NotFound => {}
            Err(error) => return Err(error),
        }
    }
    Ok(())
}

fn ensure_private_regular_file(metadata: &fs::Metadata, label: &str) -> io::Result<()> {
    if !metadata.file_type().is_file() {
        return Err(io::Error::other(format!("{label} must be a regular file")));
    }
    if metadata.permissions().mode() & 0o077 != 0 {
        return Err(io::Error::other(format!(
            "{label} must not be group- or world-accessible"
        )));
    }
    Ok(())
}

fn open_configured_connection(path: &Path) -> Result<Connection, Box<dyn std::error::Error>> {
    let connection = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
    )?;
    // Configure durability before reading the header so recovery uses full sync.
    connection.execute_batch(
        "PRAGMA busy_timeout = 5000; PRAGMA synchronous = EXTRA; PRAGMA fullfsync = ON;",
    )?;
    let journal_mode: String = connection.query_row("PRAGMA journal_mode", [], |row| row.get(0))?;
    if journal_mode != "delete" {
        return Err("rollback-journal mode is required".into());
    }
    Ok(connection)
}

fn is_hex_scope(scope: &str) -> bool {
    scope.len() == 32
        && scope
            .bytes()
            .all(|byte| matches!(byte, b'0'..=b'9' | b'a'..=b'f'))
}

fn sync_ancestors(directory: &Path) -> io::Result<()> {
    let target = if directory.as_os_str().is_empty() {
        Path::new(".")
    } else {
        directory
    };
    File::open(target)
        .and_then(|dir| dir.sync_all())
        .map_err(|error| {
            io::Error::other(format!("sync directory {}: {error}", target.display()))
        })?;
    for ancestor in target.ancestors().skip(1) {
        if ancestor.as_os_str().is_empty() {
            continue;
        }
        match File::open(ancestor).and_then(|dir| dir.sync_all()) {
            Ok(()) => {}
            Err(error)
                if matches!(
                    error.kind(),
                    ErrorKind::PermissionDenied | ErrorKind::ReadOnlyFilesystem
                ) => {}
            Err(error) => {
                return Err(io::Error::other(format!(
                    "sync directory {}: {error}",
                    ancestor.display()
                )));
            }
        }
    }
    Ok(())
}

fn initialize(connection: &Connection, vault: &str) -> Result<(), Box<dyn std::error::Error>> {
    let mut random = [0; 16];
    getrandom::fill(&mut random).map_err(|error| io::Error::other(error.to_string()))?;
    let scope: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
    let transaction = connection.unchecked_transaction()?;
    transaction.execute_batch(
        "CREATE TABLE server (
            singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
            version INTEGER NOT NULL,
            vault TEXT NOT NULL,
            scope TEXT NOT NULL
         );
         CREATE TABLE attempt (
            key TEXT PRIMARY KEY NOT NULL,
            request TEXT NOT NULL,
            outcome TEXT
         );",
    )?;
    transaction.execute(
        "INSERT INTO server VALUES (1, 1, ?1, ?2)",
        params![vault, scope],
    )?;
    transaction.commit()?;
    Ok(())
}

#[cfg(test)]
mod tests;
