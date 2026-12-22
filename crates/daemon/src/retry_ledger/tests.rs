use std::os::unix::fs::DirBuilderExt;
use std::path::PathBuf;
use std::process;

use serde_json::json;

use super::*;

struct StateDir(PathBuf);

impl StateDir {
    fn new(name: &str) -> Self {
        let directory = std::env::temp_dir().join(format!("exp-retry-{}-{name}", process::id()));
        fs::DirBuilder::new()
            .mode(0o700)
            .create(&directory)
            .unwrap();
        Self(fs::canonicalize(directory).unwrap())
    }

    fn open(&self) -> io::Result<RetryLedger> {
        RetryLedger::open(&self.0, "/vault")
    }
}

impl Drop for StateDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn second_owner_cannot_open_an_active_ledger() {
    let state = StateDir::new("exclusive");
    let first = state.open().unwrap();
    let active_scope = first.scope.clone();
    assert!(matches!(
        state.open(),
        Err(error) if error.to_string().contains("exclusive retry ledger ownership")
    ));

    let database = state.0.join(LEDGER_NAME);
    fs::rename(&database, state.0.join("retained.sqlite")).unwrap();
    assert!(matches!(
        state.open(),
        Err(error) if error.to_string().contains("exclusive retry ledger ownership")
    ));
    assert!(!database.exists());

    drop(first);
    assert_ne!(state.open().unwrap().scope, active_scope);
}

#[test]
fn restart_preserves_pending_keys_as_well_as_finished_receipts() {
    let state = StateDir::new("restart");
    let ledger = state.open().unwrap();
    let scope = ledger.scope.clone();
    assert!(matches!(ledger.claim("edit-1", "title: A"), Ok(Claim::New)));
    assert!(matches!(ledger.claim("edit-2", "title: B"), Ok(Claim::New)));
    let receipt = Ok(json!({ "title": "B" }));
    assert!(ledger.finish("edit-2", &receipt));
    drop(ledger);

    let reopened = state.open().unwrap();
    assert_eq!(reopened.scope, scope);
    assert!(matches!(
        reopened.claim("edit-1", "title: A"),
        Ok(Claim::Pending)
    ));
    assert!(matches!(
        reopened.claim("edit-1", "title: B"),
        Ok(Claim::DifferentRequest)
    ));
    assert!(matches!(
        reopened.claim("edit-2", "title: B"),
        Ok(Claim::Finished(outcome)) if outcome == receipt
    ));
}

#[test]
fn missing_ledger_with_recovery_files_refuses_to_initialize() {
    let state = StateDir::new("orphan-journal");
    let journal = state.0.join("rpc-retries.sqlite-journal");
    fs::write(&journal, b"retained journal").unwrap();
    assert!(matches!(
        state.open(),
        Err(error) if error.to_string().contains("retry ledger is missing but")
    ));
    assert!(!state.0.join(LEDGER_NAME).exists());
    assert_eq!(fs::read(journal).unwrap(), b"retained journal");
}
