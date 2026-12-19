use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Output},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use exponential_org::{EditTarget, MoveEndpoint, WriteCoordinator, read_revision};
use sha2::{Digest, Sha256};

static NEXT: AtomicU64 = AtomicU64::new(0);

struct Fixture {
    root: PathBuf,
    state: PathBuf,
    source: PathBuf,
    destination: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "exp-cli-move-{}-{nonce}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let state = root.join("state");
        let vault = root.join("vault");
        fs::create_dir_all(&state).unwrap();
        fs::create_dir_all(&vault).unwrap();
        let source = vault.join("source.org");
        let destination = vault.join("destination.org");
        fs::write(
            &source,
            b"* TODO Move\r\n:PROPERTIES:\r\n:ID: move\r\n:END:\r\n",
        )
        .unwrap();
        fs::write(&destination, b"* Target\r\n").unwrap();
        let coordinator = WriteCoordinator::new(&state);
        coordinator
            .move_subtree_checked(
                MoveEndpoint {
                    path: &source,
                    revision: read_revision(&source).unwrap().revision,
                    target: EditTarget::Id("move"),
                },
                MoveEndpoint {
                    path: &destination,
                    revision: read_revision(&destination).unwrap().revision,
                    target: EditTarget::HeadlineAt(0),
                },
            )
            .unwrap();
        Self {
            root,
            state,
            source,
            destination,
        }
    }

    fn run(&self, command: &str, tokens: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_exp"))
            .arg(command)
            .arg(&self.state)
            .args(tokens)
            .output()
            .unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.root).unwrap();
    }
}

fn token<'a>(text: &'a str, label: &str) -> &'a str {
    text.lines()
        .find_map(|line| line.strip_prefix(label))
        .unwrap()
}

fn snapshot(path: &Path) -> Vec<u8> {
    fs::read(path).unwrap()
}

#[test]
fn inspect_recover_and_explicitly_acknowledge_retained_move() {
    let f = Fixture::new();
    let before_source = snapshot(&f.source);
    let before_destination = snapshot(&f.destination);
    let output = f.run("move-inspect", &[]);
    assert!(output.status.success());
    let text = String::from_utf8(output.stdout).unwrap();
    assert!(text.contains("source before hex: 2a20544f444f204d6f76650d0a"));
    let journal = token(&text, "journal revision: ");
    let source = token(&text, "source revision: ");
    let destination = token(&text, "destination revision: ");
    assert!(f.run("move-recover", &[]).status.success());
    assert!(
        WriteCoordinator::new(&f.state)
            .pending_move()
            .unwrap()
            .is_some()
    );
    assert_eq!(snapshot(&f.source), before_source);
    assert_eq!(snapshot(&f.destination), before_destination);
    assert_eq!(
        f.run("move-ack", &["stale", source, destination])
            .status
            .code(),
        Some(5)
    );
    assert!(
        WriteCoordinator::new(&f.state)
            .pending_move()
            .unwrap()
            .is_some()
    );
    assert!(
        f.run("move-ack", &[journal, source, destination])
            .status
            .success()
    );
    assert!(
        WriteCoordinator::new(&f.state)
            .pending_move()
            .unwrap()
            .is_none()
    );
    assert_eq!(snapshot(&f.source), before_source);
    assert_eq!(snapshot(&f.destination), before_destination);
}

#[test]
fn changed_file_blocks_recovery_and_stale_acknowledgement() {
    let f = Fixture::new();
    let text = String::from_utf8(f.run("move-inspect", &[]).stdout).unwrap();
    let journal = token(&text, "journal revision: ");
    let source = token(&text, "source revision: ");
    let destination = token(&text, "destination revision: ");
    fs::write(&f.destination, b"external edit\n").unwrap();
    assert_eq!(f.run("move-recover", &[]).status.code(), Some(5));
    assert_eq!(
        f.run("move-ack", &[journal, source, destination])
            .status
            .code(),
        Some(5)
    );
    assert_eq!(snapshot(&f.destination), b"external edit\n");
    assert!(
        WriteCoordinator::new(&f.state)
            .pending_move()
            .unwrap()
            .is_some()
    );
}

#[test]
fn recovery_finishes_an_interrupted_move_without_removing_journal() {
    let f = Fixture::new();
    let coordinator = WriteCoordinator::new(&f.state);
    let journal = coordinator.pending_move().unwrap().unwrap();
    fs::write(&f.source, &journal.source_before).unwrap();
    assert!(f.run("move-recover", &[]).status.success());
    assert_eq!(snapshot(&f.source), journal.source_after);
    assert_eq!(snapshot(&f.destination), journal.destination_after);
    assert!(coordinator.pending_move().unwrap().is_some());
}

#[test]
fn unestablished_directories_are_never_modified() {
    let f = Fixture::new();
    let vault = f.source.parent().unwrap();
    let staging = vault.join("move.journal.staging");
    fs::write(&staging, b"unrelated user data").unwrap();
    let empty = f.root.join("wrong-state");
    fs::create_dir(&empty).unwrap();
    for path in [vault, empty.as_path()] {
        for (command, tokens) in [
            ("move-inspect", &[][..]),
            ("move-recover", &[][..]),
            ("move-ack", &["journal", "source", "destination"][..]),
        ] {
            let result = Command::new(env!("CARGO_BIN_EXE_exp"))
                .arg(command)
                .arg(path)
                .args(tokens)
                .output()
                .unwrap();
            assert!(!result.status.success());
        }
        assert!(!path.join("move-gate.lock").exists());
    }
    assert_eq!(snapshot(&staging), b"unrelated user data");
    assert_eq!(fs::read_dir(&empty).unwrap().count(), 0);
    fs::write(empty.join("move-coordinator"), b"not a marker").unwrap();
    fs::write(empty.join("move.journal.staging"), b"keep").unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_exp"))
        .arg("move-recover")
        .arg(&empty)
        .output()
        .unwrap();
    assert!(!output.status.success());
    assert_eq!(snapshot(&empty.join("move.journal.staging")), b"keep");
    assert!(!empty.join("move-gate.lock").exists());
}

#[test]
fn staging_cleanup_is_not_reported_as_journal_recovery() {
    let f = Fixture::new();
    let text = String::from_utf8(f.run("move-inspect", &[]).stdout).unwrap();
    let journal = token(&text, "journal revision: ");
    let source = token(&text, "source revision: ");
    let destination = token(&text, "destination revision: ");
    assert!(
        f.run("move-ack", &[journal, source, destination])
            .status
            .success()
    );
    let staging = f.state.join("move.journal.staging");
    fs::write(&staging, b"unpublished").unwrap();
    let output = f.run("move-recover", &[]);
    assert!(output.status.success());
    assert_eq!(
        String::from_utf8(output.stdout).unwrap(),
        "Removed unpublished staging file; no published journal\n"
    );
    assert!(!staging.exists());
    assert_eq!(
        String::from_utf8(f.run("move-recover", &[]).stdout).unwrap(),
        "No published move to recover\n"
    );
}

#[test]
fn legacy_journal_revision_matches_stored_bytes_and_upgrade_invalidates_token() {
    for upgrade in [false, true] {
        let f = Fixture::new();
        let path = f.state.join("move.journal");
        let mut bytes = fs::read(&path).unwrap();
        bytes[..8].copy_from_slice(b"EXPMOVE1");
        let body_len = bytes.len() - 32;
        let digest = Sha256::digest(&bytes[..body_len]);
        bytes[body_len..].copy_from_slice(&digest);
        fs::write(&path, &bytes).unwrap();
        let text = String::from_utf8(f.run("move-inspect", &[]).stdout).unwrap();
        let journal = token(&text, "journal revision: ");
        let source = token(&text, "source revision: ");
        let destination = token(&text, "destination revision: ");
        assert_eq!(journal, read_revision(&path).unwrap().revision.to_string());
        if upgrade {
            assert!(f.run("move-recover", &[]).status.success());
            assert_eq!(
                f.run("move-ack", &[journal, source, destination])
                    .status
                    .code(),
                Some(5)
            );
            let refreshed = String::from_utf8(f.run("move-inspect", &[]).stdout).unwrap();
            let new_journal = token(&refreshed, "journal revision: ");
            assert_ne!(journal, new_journal);
            assert!(
                f.run("move-ack", &[new_journal, source, destination])
                    .status
                    .success()
            );
        } else {
            assert!(
                f.run("move-ack", &[journal, source, destination])
                    .status
                    .success()
            );
        }
    }
}
