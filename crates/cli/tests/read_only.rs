#![cfg(unix)]

use std::{
    fs,
    os::unix::fs::MetadataExt,
    path::{Path, PathBuf},
    process::Command,
    time::{SystemTime, UNIX_EPOCH},
};

struct Vault(PathBuf);

impl Vault {
    fn new() -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let path =
            std::env::temp_dir().join(format!("exp-read-only-{}-{nonce}", std::process::id()));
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
