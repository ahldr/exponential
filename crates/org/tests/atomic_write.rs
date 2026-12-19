use std::fs;
#[cfg(unix)]
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Barrier};
use std::thread;
use std::time::{SystemTime, UNIX_EPOCH};

use exponential_org::{
    Edit, EditError, EditTarget, FileRevision, WriteCoordinator, WriteError, edit, read_revision,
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
    assert_eq!(snapshot.revision.len(), 15);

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
    assert_eq!(lock_files.len(), 1);
    assert!(lock_files[0].ends_with(".lock"));
    assert!(!lock_files[0].contains("note"));

    let nested_alias = vault.join("sub").join("..").join("note.org");
    fs::create_dir_all(vault.join("sub")).unwrap();
    let noop = coordinator
        .write_checked(&nested_alias, written, updated)
        .unwrap();
    assert_eq!(noop, written);
    assert_eq!(dir_entries(&locks).len(), 1);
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
        coordinator.edit_file_checked(&link, outside_rev, |text| Ok(text.to_owned())),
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
fn edit_file_checked_preserves_crlf_and_guards_against_conflicts_and_bad_utf8() {
    let (_root, vault, locks) = setup_dirs("atomic-edit");
    let target = vault.join("backlog.org");
    let initial = concat!(
        "#+TITLE: Café\r\n",
        "* TODO Ship sync  :core:\r\n",
        ":PROPERTIES:\r\n",
        ":ID: t1\r\n",
        ":END:\r\n",
        ":CUSTOM:\r\n",
        "keep verbatim  \r\n",
        ":END:\r\n",
    );
    fs::write(&target, initial).unwrap();

    let snapshot = read_revision(&target).unwrap();
    let base_text = std::str::from_utf8(&snapshot.bytes).unwrap();
    let coordinator = WriteCoordinator::new(&locks);

    let updated_rev = coordinator
        .edit_file_checked(&target, snapshot.revision, |current| {
            edit(
                current,
                base_text,
                EditTarget::Id("t1"),
                Edit::Keyword("DONE"),
            )
        })
        .unwrap();
    assert_eq!(
        fs::read_to_string(&target).unwrap(),
        initial.replace("* TODO Ship sync", "* DONE Ship sync")
    );

    let mut called = false;
    let stale = coordinator
        .edit_file_checked(&target, snapshot.revision, |current| {
            called = true;
            Ok(current.to_owned())
        })
        .unwrap_err();
    assert!(matches!(stale, WriteError::StaleRevision { .. }));
    assert!(!called);

    let edit_err = coordinator
        .edit_file_checked(&target, updated_rev, |current| {
            edit(
                current,
                current,
                EditTarget::Id("missing"),
                Edit::Keyword("TODO"),
            )
        })
        .unwrap_err();
    assert!(matches!(
        edit_err,
        WriteError::Edit {
            source: EditError::TargetNotFound,
            ..
        }
    ));
    assert_eq!(
        fs::read_to_string(&target).unwrap(),
        initial.replace("* TODO Ship sync", "* DONE Ship sync")
    );

    let raw = [0xff, 0xfe, b'\n'];
    fs::write(&target, raw).unwrap();
    let raw_snapshot = read_revision(&target).unwrap();
    assert_eq!(raw_snapshot.bytes, raw);
    let utf8_err = coordinator
        .edit_file_checked(&target, raw_snapshot.revision, |text| Ok(text.to_owned()))
        .unwrap_err();
    assert!(matches!(utf8_err, WriteError::InvalidUtf8 { .. }));
    assert_eq!(dir_entries(&vault), vec!["backlog.org"]);
}

#[test]
fn external_edit_during_transform_is_not_overwritten() {
    let (_root, vault, locks) = setup_dirs("external-during-edit");
    let target = vault.join("note.org");
    fs::write(&target, b"* TODO Original\n").unwrap();
    let revision = read_revision(&target).unwrap().revision;
    let coordinator = WriteCoordinator::new(&locks);

    for changed in [true, false] {
        let error = coordinator
            .edit_file_checked(&target, revision, |current| {
                fs::write(&target, b"* TODO External\n").unwrap();
                Ok(if changed {
                    "* DONE Original\n".to_owned()
                } else {
                    current.to_owned()
                })
            })
            .unwrap_err();
        assert!(matches!(error, WriteError::StaleRevision { .. }));
        assert_eq!(fs::read(&target).unwrap(), b"* TODO External\n");
        assert_eq!(dir_entries(&vault), vec!["note.org"]);
        fs::write(&target, b"* TODO Original\n").unwrap();
    }
}

#[test]
fn checked_edit_preserves_all_other_bytes_in_backlog_copy() {
    let (_root, vault, locks) = setup_dirs("backlog-copy");
    let target = vault.join("TODO.org");
    let original = include_str!("../../../TODO.org");
    fs::write(&target, original).unwrap();
    let revision = read_revision(&target).unwrap().revision;

    WriteCoordinator::new(&locks)
        .edit_file_checked(&target, revision, |current| {
            edit(
                current,
                original,
                EditTarget::Id("01a28f40-cd26-7769-b37d-4faf43b222d8"),
                Edit::Keyword("TODO"),
            )
        })
        .unwrap();
    let expected = original.replacen(
        "** DONE Coordinate local writers and check source revisions before atomic replacement",
        "** TODO Coordinate local writers and check source revisions before atomic replacement",
        1,
    );
    assert_ne!(expected, original);
    assert_eq!(fs::read_to_string(&target).unwrap(), expected);
}
