#![cfg(unix)]

use std::{
    fs,
    os::unix::fs::{MetadataExt, PermissionsExt},
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

static COUNTER: AtomicU64 = AtomicU64::new(0);

struct Vault(PathBuf);

impl Vault {
    fn new() -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "exp-read-only-{}-{nonce}-{seq}",
            std::process::id()
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn snapshot(&self) -> Vec<(PathBuf, Vec<u8>, u64, SystemTime)> {
        fn walk(root: &Path, dir: &Path, files: &mut Vec<(PathBuf, Vec<u8>, u64, SystemTime)>) {
            for entry in fs::read_dir(dir).unwrap() {
                let entry = entry.unwrap();
                let path = entry.path();
                let metadata = fs::symlink_metadata(&path).unwrap();
                if metadata.is_dir() {
                    walk(root, &path, files);
                } else if metadata.is_file() {
                    files.push((
                        path.strip_prefix(root).unwrap().to_owned(),
                        fs::read(&path).unwrap(),
                        metadata.ino(),
                        metadata.modified().unwrap(),
                    ));
                }
            }
        }

        let mut files = Vec::new();
        walk(&self.0, &self.0, &mut files);
        files.sort_by(|left, right| left.0.cmp(&right.0));
        files
    }
}

impl Drop for Vault {
    fn drop(&mut self) {
        fs::remove_dir_all(&self.0).unwrap();
    }
}

#[test]
fn files_scan_preserves_vault_and_lists_only_unexcluded_org_files() {
    let vault = Vault::new();
    fs::create_dir(vault.0.join("notes")).unwrap();
    fs::create_dir(vault.0.join("excluded")).unwrap();
    fs::create_dir(vault.0.join(".git")).unwrap();

    fs::write(vault.0.join("notes/unmanaged.org"), "* TODO Café\r\n").unwrap();
    fs::write(
        vault.0.join("TODO.org"),
        include_bytes!("../../../TODO.org"),
    )
    .unwrap();
    fs::write(vault.0.join("excluded/skip.org"), b"* Excluded\r\n").unwrap();
    fs::write(vault.0.join(".git/hidden.org"), b"* Hidden\r\n").unwrap();
    fs::write(vault.0.join("notes/readme.txt"), b"not Org").unwrap();
    std::os::unix::fs::symlink(vault.0.join("notes"), vault.0.join("linked")).unwrap();
    let before = vault.snapshot();

    let output = Command::new(env!("CARGO_BIN_EXE_exp"))
        .arg("files")
        .arg("--vault")
        .arg(&vault.0)
        .arg("--exclude")
        .arg("./excluded")
        .output()
        .unwrap();

    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(
        String::from_utf8(output.stdout).unwrap(),
        "TODO.org\nnotes/unmanaged.org\n"
    );
    assert_eq!(vault.snapshot(), before);
}

#[test]
fn diagnose_reports_conflicts_across_a_read_only_vault_without_changing_files() {
    let vault = Vault::new();
    fs::create_dir(vault.0.join("excluded")).unwrap();
    fs::create_dir(vault.0.join(".git")).unwrap();
    let first = "* First\r\n:PROPERTIES:\r\n:ID: shared\r\n:END:\r\n<<<<<<< HEAD\r\n=======\r\n>>>>>>> branch\r\n";
    let second = "* Second\n:PROPERTIES:\n:ID: shared\n:END:\n";
    fs::write(vault.0.join("a.org"), first).unwrap();
    fs::write(vault.0.join("b.org"), second).unwrap();
    fs::write(
        vault
            .0
            .join("note.sync-conflict-20261219-120001-ABC123.org"),
        "* Copy\n",
    )
    .unwrap();
    fs::write(
        vault
            .0
            .join("photo.sync-conflict-20261219-120001-ABC123.jpg"),
        [0xff, 0x00],
    )
    .unwrap();
    fs::write(vault.0.join("excluded/hidden.org"), "<<<<<<< HEAD\n").unwrap();
    fs::write(vault.0.join(".git/hidden.org"), "<<<<<<< HEAD\n").unwrap();
    std::os::unix::fs::symlink(vault.0.join("a.org"), vault.0.join("linked.org")).unwrap();
    let before = vault.snapshot();
    fs::set_permissions(&vault.0, fs::Permissions::from_mode(0o555)).unwrap();

    let output = Command::new(env!("CARGO_BIN_EXE_exp"))
        .args(["diagnose", "--vault"])
        .arg(&vault.0)
        .args(["--exclude", "excluded", "--json"])
        .output()
        .unwrap();
    assert!(output.status.success());
    assert!(output.stderr.is_empty());
    let payload: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(payload["command"], "diagnose");
    let diagnostics = payload["data"]["diagnostics"].as_array().unwrap();
    assert_eq!(diagnostics.len(), 7);
    assert_eq!(payload["data"]["count"], 7);
    assert!(diagnostics.iter().any(|d| d["path"] == "a.org"
        && d["line"] == 5
        && d["message"] == "Git conflict marker"
        && &first[d["byte_start"].as_u64().unwrap() as usize
            ..d["byte_end"].as_u64().unwrap() as usize]
            == "<<<<<<< HEAD"));
    for path in ["a.org", "b.org"] {
        assert!(diagnostics.iter().any(|d| d["path"] == path
            && d["line"] == 3
            && d["message"] == "duplicate ID \"shared\" (2 locations)"));
    }
    for path in [
        "note.sync-conflict-20261219-120001-ABC123.org",
        "photo.sync-conflict-20261219-120001-ABC123.jpg",
    ] {
        assert!(diagnostics.iter().any(|d| d["path"] == path
            && d["line"].is_null()
            && d["message"] == "Syncthing conflict copy"));
    }
    let human = Command::new(env!("CARGO_BIN_EXE_exp"))
        .args(["diagnose", "--vault"])
        .arg(&vault.0)
        .args(["--exclude", "excluded"])
        .output()
        .unwrap();
    assert!(human.status.success());
    assert!(
        String::from_utf8(human.stdout)
            .unwrap()
            .contains("a.org:5: Git conflict marker\n")
    );
    assert_eq!(vault.snapshot(), before);
    fs::set_permissions(&vault.0, fs::Permissions::from_mode(0o755)).unwrap();
}

#[test]
fn diagnose_distinguishes_a_clean_scan_from_unreadable_org() {
    let vault = Vault::new();
    fs::write(vault.0.join("clean.org"), "* TODO Clean\n").unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_exp"))
        .args(["diagnose", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert!(output.status.success());
    let payload: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(payload["data"]["count"], 0);
    assert_eq!(payload["data"]["diagnostics"], serde_json::json!([]));

    fs::write(vault.0.join("invalid.org"), [0xff]).unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_exp"))
        .args(["diagnose", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(4));
    let payload: serde_json::Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(payload["error"]["code"], "io_error");
    assert!(
        payload["error"]["message"]
            .as_str()
            .unwrap()
            .contains("invalid.org")
    );
}
