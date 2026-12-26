use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::PathBuf;
use std::process;

use serde_json::{Value, json};

use super::*;

type Outcome = Result<Value, String>;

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
    let scope = first.scope.clone();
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
    assert_ne!(state.open().unwrap().scope, scope);
}

#[test]
fn restart_preserves_pending_keys_and_finished_receipts() {
    let state = StateDir::new("restart");
    let ledger = state.open().unwrap();
    let scope = ledger.scope.clone();
    assert!(matches!(
        ledger.claim::<Outcome>("edit-1", "title: A"),
        Ok(Claim::New)
    ));
    assert!(matches!(
        ledger.claim::<Outcome>("edit-2", "title: B"),
        Ok(Claim::New)
    ));
    let receipt: Outcome = Ok(json!({ "title": "B" }));
    assert!(ledger.finish("edit-2", &receipt));
    drop(ledger);

    let reopened = state.open().unwrap();
    assert_eq!(reopened.scope, scope);
    assert!(matches!(
        reopened.claim::<Outcome>("edit-1", "title: A"),
        Ok(Claim::Pending)
    ));
    assert!(matches!(
        reopened.claim::<Outcome>("edit-1", "title: B"),
        Ok(Claim::DifferentRequest)
    ));
    assert!(matches!(
        reopened.claim::<Outcome>("edit-2", "title: B"),
        Ok(Claim::Finished(outcome)) if outcome == receipt
    ));
}

#[test]
fn missing_ledger_with_recovery_files_is_refused_without_creating_one() {
    for suffix in SQLITE_SIDECAR_SUFFIXES {
        let state = StateDir::new(&format!("orphan{}", suffix.trim_start_matches('-')));
        let sidecar = state.0.join(format!("{LEDGER_NAME}{suffix}"));
        fs::write(&sidecar, b"retained sidecar").unwrap();
        assert!(matches!(
            state.open(),
            Err(error) if error.to_string().contains("retry ledger is missing but")
        ));
        assert!(!state.0.join(LEDGER_NAME).exists());
        assert_eq!(fs::read(&sidecar).unwrap(), b"retained sidecar");
    }
}

#[test]
fn rejects_loose_symlinked_or_corrupted_ledgers_without_replacing_them() {
    let state = StateDir::new("invalid");
    drop(state.open().unwrap());
    let database = state.0.join(LEDGER_NAME);

    fs::set_permissions(&database, fs::Permissions::from_mode(0o644)).unwrap();
    assert!(matches!(
        state.open(),
        Err(error) if error.to_string().contains("must not be group- or world-accessible")
    ));
    fs::set_permissions(&database, fs::Permissions::from_mode(0o600)).unwrap();
    assert!(matches!(
        RetryLedger::open(&state.0, "/other-vault"),
        Err(error) if error.to_string().contains("different vault or format")
    ));

    let retained = state.0.join("retained.sqlite");
    fs::rename(&database, &retained).unwrap();
    std::os::unix::fs::symlink(&retained, &database).unwrap();
    assert!(matches!(
        state.open(),
        Err(error) if error.to_string().contains("must be a regular file")
    ));
    fs::remove_file(&database).unwrap();

    fs::write(&database, b"not a ledger").unwrap();
    fs::set_permissions(&database, fs::Permissions::from_mode(0o600)).unwrap();
    assert!(state.open().is_err());
    assert_eq!(fs::read(&database).unwrap(), b"not a ledger");
}
