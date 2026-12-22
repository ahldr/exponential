use std::fs::{File, OpenOptions};
use std::io;
use std::os::unix::fs::OpenOptionsExt;
use std::path::Path;

use rusqlite::{Connection, OpenFlags, params};
use serde_json::Value;

use crate::RpcError;

pub(crate) type Outcome = Result<Value, RpcError>;

pub(crate) enum Claim {
    New,
    Pending,
    Finished(Outcome),
    DifferentRequest,
}

pub(crate) struct RetryLedger {
    connection: Connection,
    pub(crate) scope: String,
}

impl RetryLedger {
    pub(crate) fn open(directory: &Path, vault: &str) -> io::Result<Self> {
        let path = directory.join("rpc-retries.sqlite");
        Self::open_inner(&path, directory, vault).map_err(|error| {
            io::Error::other(format!("open retry ledger {}: {error}", path.display()))
        })
    }

    fn open_inner(
        path: &Path,
        directory: &Path,
        vault: &str,
    ) -> Result<Self, Box<dyn std::error::Error>> {
        let new = match OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(path)
        {
            Ok(_) => true,
            Err(error) if error.kind() == io::ErrorKind::AlreadyExists => false,
            Err(error) => return Err(error.into()),
        };
        let connection = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NOFOLLOW,
        )?;
        connection.execute_batch("PRAGMA busy_timeout = 5000;")?;
        let journal_mode: String =
            connection.query_row("PRAGMA journal_mode", [], |row| row.get(0))?;
        if journal_mode != "delete" {
            return Err("rollback-journal mode is required".into());
        }
        connection.execute_batch("PRAGMA synchronous = EXTRA; PRAGMA fullfsync = ON;")?;
        if new {
            initialize(&connection, vault)?;
        }
        let (version, stored_vault, scope): (i64, String, String) = connection.query_row(
            "SELECT version, vault, scope FROM server WHERE singleton = 1",
            [],
            |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
        )?;
        if version != 1 || stored_vault != vault || scope.len() != 32 {
            return Err("retry ledger belongs to a different vault or format".into());
        }
        for ancestor in directory.ancestors() {
            File::open(ancestor)?.sync_all().map_err(|error| {
                io::Error::other(format!("sync directory {}: {error}", ancestor.display()))
            })?;
        }
        Ok(Self { connection, scope })
    }

    pub(crate) fn claim(&self, key: &str, request: &str) -> rusqlite::Result<Claim> {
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

    pub(crate) fn finish(&self, key: &str, outcome: &Outcome) -> bool {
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
