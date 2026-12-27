use std::fs;
#[cfg(unix)]
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Barrier, mpsc};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use exponential_org::{
    Edit, EditTarget, FileRevision, WriteCoordinator, WriteError, edit, read_revision,
};

static NEXT_DIR_ID: AtomicU64 = AtomicU64::new(0);

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let pid = std::process::id();
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let id = NEXT_DIR_ID.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!("exp-org-{label}-{pid}-{id}-{nanos}"));
        fs::create_dir_all(&path).unwrap();
        Self { path }
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

fn dir_entries(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    names.sort();
    names
}

fn setup_dirs(label: &str) -> (TempDir, PathBuf, PathBuf) {
    let root = TempDir::new(label);
    let vault = root.path().join("vault");
    let locks = root.path().join("locks");
    fs::create_dir_all(&vault).unwrap();
    (root, vault, locks)
}

#[test]
fn checked_write_replaces_atomically_preserves_permissions_and_keeps_vault_clean() {
    let (_root, vault, locks) = setup_dirs("atomic-ok");
    let target = vault.join("note.org");
    fs::write(&target, b"* TODO Initial\n").unwrap();
    #[cfg(unix)]
    fs::set_permissions(&target, fs::Permissions::from_mode(0o640)).unwrap();

    let snapshot = read_revision(&target).unwrap();
    assert_eq!(snapshot.bytes, b"* TODO Initial\n");

    let coordinator = WriteCoordinator::new(&locks);
    let updated = b"* DONE Initial\n";
    let written = coordinator
        .write_checked(&target, snapshot.revision, updated)
        .unwrap();
    assert_eq!(written, FileRevision::from_bytes(updated));
    assert_eq!(fs::read(&target).unwrap(), updated);

    #[cfg(unix)]
    assert_eq!(
        fs::metadata(&target).unwrap().permissions().mode() & 0o777,
        0o640
    );

    assert_eq!(dir_entries(&vault), vec!["note.org"]);
    let lock_files = dir_entries(&locks);
    assert_eq!(lock_files.len(), 2);
    assert!(lock_files[0].ends_with(".lock"));
    assert!(!lock_files[0].contains("note"));
    assert_eq!(lock_files[1], "move-gate.lock");

    let nested_alias = vault.join("sub").join("..").join("note.org");
    fs::create_dir_all(vault.join("sub")).unwrap();
    let noop = coordinator
        .write_checked(&nested_alias, written, updated)
        .unwrap();
    assert_eq!(noop, written);
    assert_eq!(dir_entries(&locks).len(), 2);
}

#[test]
fn external_edit_and_deletion_return_stale_revision_without_overwriting() {
    let (_root, vault, locks) = setup_dirs("atomic-stale");
    let target = vault.join("tasks.org");
    fs::write(&target, b"* TODO Base\n").unwrap();

    let base = read_revision(&target).unwrap().revision;
    let external = b"* TODO Edited externally\n";
    fs::write(&target, external).unwrap();
    let external_rev = FileRevision::from_bytes(external);

    let coordinator = WriteCoordinator::new(&locks);
    let err = coordinator
        .write_checked(&target, base, b"* DONE Base\n")
        .unwrap_err();
    match err {
        WriteError::StaleRevision {
            path,
            expected,
            actual,
        } => {
            assert_eq!(path, target);
            assert_eq!(expected, base);
            assert_eq!(actual, Some(external_rev));
        }
        other => panic!("expected StaleRevision, got {other:?}"),
    }
    assert_eq!(fs::read(&target).unwrap(), external);
    assert_eq!(dir_entries(&vault), vec!["tasks.org"]);

    fs::remove_file(&target).unwrap();
    let missing = coordinator
        .write_checked(&target, external_rev, b"* DONE Recreated\n")
        .unwrap_err();
    assert!(matches!(
        missing,
        WriteError::StaleRevision {
            expected,
            actual: None,
            ..
        } if expected == external_rev
    ));
    assert!(!target.exists());
    assert!(dir_entries(&vault).is_empty());
}

#[test]
fn undo_write_cannot_overwrite_an_external_edit_after_the_original_write() {
    let (_root, vault, locks) = setup_dirs("undo-external");
    let target = vault.join("tasks.org");
    let original = b"* TODO Original\n:PROPERTIES:\n:ID: task\n:END:\n";
    let local = b"* DONE Original\n:PROPERTIES:\n:ID: task\n:END:\n";
    let external = b"* DONE External title\n:PROPERTIES:\n:ID: task\n:END:\n# external note\n";
    fs::write(&target, original).unwrap();
    let coordinator = WriteCoordinator::new(&locks);
    let initial = read_revision(&target).unwrap().revision;
    let local_revision = coordinator.write_checked(&target, initial, local).unwrap();
    fs::write(&target, external).unwrap();

    assert!(matches!(
        coordinator.write_checked(&target, local_revision, original),
        Err(WriteError::StaleRevision { expected, actual: Some(actual), .. })
            if expected == local_revision && actual == FileRevision::from_bytes(external)
    ));
    assert_eq!(fs::read(&target).unwrap(), external);
}

#[cfg(unix)]
#[test]
fn symlinks_and_directories_are_refused_without_modification() {
    let (root, vault, locks) = setup_dirs("atomic-symlink");
    let outside = root.path().join("outside.org");
    fs::write(&outside, b"* TODO Secret\n").unwrap();
    let outside_rev = read_revision(&outside).unwrap().revision;

    let link = vault.join("link.org");
    symlink(&outside, &link).unwrap();
    let dangling = vault.join("dangling.org");
    symlink(root.path().join("missing.org"), &dangling).unwrap();
    let subdir = vault.join("dir.org");
    fs::create_dir(&subdir).unwrap();

    let coordinator = WriteCoordinator::new(&locks);
    assert!(matches!(
        read_revision(&link),
        Err(WriteError::SymlinkRefused { .. })
    ));
    assert!(matches!(
        coordinator.write_checked(&link, outside_rev, b"hijacked"),
        Err(WriteError::SymlinkRefused { .. })
    ));
    assert!(matches!(
        coordinator.write_checked(&dangling, outside_rev, b"hijacked"),
        Err(WriteError::SymlinkRefused { .. })
    ));
    assert!(matches!(
        coordinator.write_checked(&subdir, outside_rev, b"hijacked"),
        Err(WriteError::NotRegularFile { .. })
    ));

    assert_eq!(fs::read(&outside).unwrap(), b"* TODO Secret\n");
    assert!(
        fs::symlink_metadata(&link)
            .unwrap()
            .file_type()
            .is_symlink()
    );
    assert_eq!(
        dir_entries(&vault),
        vec!["dangling.org", "dir.org", "link.org"]
    );
    assert!(!locks.exists());
}

#[test]
fn concurrent_writers_allow_one_winner_per_revision_and_converge_on_retry() {
    const THREADS: usize = 8;
    let (_root, vault, locks) = setup_dirs("atomic-race");
    let target = vault.join("shared.org");
    fs::write(&target, b"base\n").unwrap();
    let base = read_revision(&target).unwrap().revision;

    let barrier = Arc::new(Barrier::new(THREADS));
    let handles: Vec<_> = (0..THREADS)
        .map(|id| {
            let barrier = Arc::clone(&barrier);
            let target = target.clone();
            let locks = locks.clone();
            thread::spawn(move || {
                let payload = format!("winner-{id}\n");
                let coordinator = WriteCoordinator::new(&locks);
                barrier.wait();
                coordinator
                    .write_checked(&target, base, payload.as_bytes())
                    .map(|_| payload)
            })
        })
        .collect();

    let mut winners = Vec::new();
    let mut stale = 0usize;
    for handle in handles {
        match handle.join().unwrap() {
            Ok(payload) => winners.push(payload),
            Err(WriteError::StaleRevision { .. }) => stale += 1,
            Err(other) => panic!("unexpected error: {other:?}"),
        }
    }
    assert_eq!(winners.len(), 1);
    assert_eq!(stale, THREADS - 1);
    assert_eq!(fs::read_to_string(&target).unwrap(), winners[0]);
    assert_eq!(dir_entries(&vault), vec!["shared.org"]);

    fs::write(&target, b"").unwrap();
    let retry_barrier = Arc::new(Barrier::new(THREADS));
    let retry_handles: Vec<_> = (0..THREADS)
        .map(|id| {
            let barrier = Arc::clone(&retry_barrier);
            let target = target.clone();
            let locks = locks.clone();
            thread::spawn(move || {
                let line = format!("entry-{id}\n");
                let coordinator = WriteCoordinator::new(&locks);
                barrier.wait();
                loop {
                    let snapshot = read_revision(&target).unwrap();
                    let mut next = snapshot.bytes;
                    next.extend_from_slice(line.as_bytes());
                    match coordinator.write_checked(&target, snapshot.revision, &next) {
                        Ok(_) => break,
                        Err(WriteError::StaleRevision { .. }) => continue,
                        Err(other) => panic!("unexpected retry error: {other:?}"),
                    }
                }
            })
        })
        .collect();
    for handle in retry_handles {
        handle.join().unwrap();
    }

    let mut lines: Vec<String> = fs::read_to_string(&target)
        .unwrap()
        .lines()
        .map(str::to_owned)
        .collect();
    lines.sort();
    let expected: Vec<String> = (0..THREADS).map(|id| format!("entry-{id}")).collect();
    assert_eq!(lines, expected);
    assert_eq!(dir_entries(&vault), vec!["shared.org"]);
}

#[test]
fn writer_guard_serializes_other_operations_until_released() {
    let (_root, vault, locks) = setup_dirs("writer-guard");
    let target = vault.join("shared.org");
    fs::write(&target, b"before\n").unwrap();
    let before = read_revision(&target).unwrap().revision;
    let owner = WriteCoordinator::new(&locks);
    let guard = owner.lock_writer().unwrap();
    let (started_tx, started_rx) = mpsc::channel();
    let (done_tx, done_rx) = mpsc::channel();
    let worker = {
        let target = target.clone();
        let locks = locks.clone();
        thread::spawn(move || {
            started_tx.send(()).unwrap();
            let coordinator = WriteCoordinator::new(&locks);
            let result = coordinator.write_checked(&target, before, b"after\n");
            done_tx.send(result).unwrap();
        })
    };
    started_rx.recv_timeout(Duration::from_secs(5)).unwrap();
    assert!(
        done_rx.recv_timeout(Duration::from_millis(200)).is_err(),
        "writer ran while another operation held ownership"
    );
    assert_eq!(fs::read(&target).unwrap(), b"before\n");
    drop(guard);
    done_rx
        .recv_timeout(Duration::from_secs(5))
        .unwrap()
        .unwrap();
    worker.join().unwrap();
    assert_eq!(fs::read(&target).unwrap(), b"after\n");
    assert_eq!(dir_entries(&vault), vec!["shared.org"]);
}

#[test]
fn multiply_linked_lock_files_fail_within_bound_before_locking() {
    use sha2::{Digest, Sha256};

    fn target_lock_name(target: &Path) -> String {
        let canonical = fs::canonicalize(target.parent().unwrap()).unwrap();
        let mut hasher = Sha256::new();
        hasher.update(canonical.as_os_str().as_encoded_bytes());
        hasher.update([0]);
        hasher.update(target.file_name().unwrap().as_encoded_bytes());
        let mut name = String::new();
        for byte in hasher.finalize() {
            use std::fmt::Write as _;
            let _ = write!(&mut name, "{byte:02x}");
        }
        format!("{name}.lock")
    }

    for hardlink_gate in [true, false] {
        let (_root, vault, locks) = setup_dirs(if hardlink_gate {
            "hardlinked-gate"
        } else {
            "hardlinked-target"
        });
        let target = vault.join("note.org");
        fs::write(&target, b"before\n").unwrap();
        let before = read_revision(&target).unwrap().revision;
        let coordinator = WriteCoordinator::new(&locks);
        coordinator
            .write_checked(&target, before, b"initial\n")
            .unwrap();
        let gate = locks.join("move-gate.lock");
        let target_lock = locks.join(target_lock_name(&target));
        if hardlink_gate {
            fs::remove_file(&target_lock).unwrap();
            fs::hard_link(&gate, &target_lock).unwrap();
        } else {
            let alias = locks.join("alias.lock");
            fs::hard_link(&target_lock, &alias).unwrap();
        }
        let (done_tx, done_rx) = mpsc::channel();
        let worker = {
            let coordinator = coordinator.clone();
            let target = target.clone();
            thread::spawn(move || {
                let result = coordinator.write_checked(
                    &target,
                    FileRevision::from_bytes(b"initial\n"),
                    b"next\n",
                );
                done_tx.send(result).unwrap();
            })
        };
        let result = done_rx
            .recv_timeout(Duration::from_secs(1))
            .expect("lock acquisition blocked on a hard-linked lock file");
        assert!(
            matches!(result, Err(WriteError::UnsafeLockFile { .. })),
            "{result:?}"
        );
        worker.join().unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"initial\n");
    }
}

#[test]
fn prepared_edit_preserves_crlf_and_unrelated_bytes() {
    let (_root, vault, locks) = setup_dirs("crlf");
    let target = vault.join("note.org");
    let original =
        "* TODO Café\r\n:PROPERTIES:\r\n:ID: t1\r\n:END:\r\n:OTHER:\r\nkeep  \r\n:END:\r\n";
    fs::write(&target, original).unwrap();
    let snapshot = read_revision(&target).unwrap();
    let updated = edit(
        original,
        original,
        EditTarget::Id("t1"),
        Edit::Keyword("DONE"),
    )
    .unwrap();

    WriteCoordinator::new(&locks)
        .write_checked(&target, snapshot.revision, updated.as_bytes())
        .unwrap();
    assert_eq!(
        fs::read(&target).unwrap(),
        "* DONE Café\r\n:PROPERTIES:\r\n:ID: t1\r\n:END:\r\n:OTHER:\r\nkeep  \r\n:END:\r\n"
            .as_bytes()
    );
}

#[test]
fn checked_edit_preserves_all_other_bytes_in_backlog_copy() {
    let (_root, vault, locks) = setup_dirs("backlog-copy");
    let target = vault.join("TODO.org");
    let original = include_str!("../../../TODO.org");
    fs::write(&target, original).unwrap();
    let revision = read_revision(&target).unwrap().revision;

    let updated = edit(
        original,
        original,
        EditTarget::Id("01a28f40-cd26-7769-b37d-4faf43b222d8"),
        Edit::Keyword("TODO"),
    )
    .unwrap();
    WriteCoordinator::new(&locks)
        .write_checked(&target, revision, updated.as_bytes())
        .unwrap();
    let expected = original.replacen(
        "** DONE Coordinate local writers and check source revisions before atomic replacement",
        "** TODO Coordinate local writers and check source revisions before atomic replacement",
        1,
    );
    assert_ne!(expected, original);
    assert_eq!(fs::read_to_string(&target).unwrap(), expected);
}
