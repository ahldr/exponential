use std::{
    fs,
    os::unix::fs::DirBuilderExt,
    path::PathBuf,
    process::Command,
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use exponential_org::FileRevision;
use serde_json::Value;

static COUNTER: AtomicU64 = AtomicU64::new(0);

struct Fixture {
    root: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let sequence = COUNTER.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "exp-capture-{}-{nonce}-{sequence}",
            std::process::id()
        ));
        fs::create_dir_all(root.join("vault")).unwrap();
        fs::DirBuilder::new()
            .mode(0o700)
            .create(root.join("locks"))
            .unwrap();
        Self { root }
    }

    fn run(&self, revision: &str, title: &str) -> std::process::Output {
        self.run_file("inbox.org", revision, title)
    }

    fn run_file(&self, file: &str, revision: &str, title: &str) -> std::process::Output {
        Command::new(env!("CARGO_BIN_EXE_exp"))
            .args(["capture", "--json"])
            .arg(self.root.join("vault"))
            .arg(self.root.join("locks"))
            .args([file, revision, title])
            .output()
            .unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[test]
#[cfg(target_os = "macos")]
fn appends_revision_checked_capture_preserves_bytes_and_deduplicates() {
    use std::os::unix::fs::MetadataExt;

    let fixture = Fixture::new();
    let path = fixture.root.join("vault/inbox.org");
    let before = "#+TODO: INBOX TODO | DONE\r\n* Inbox\r\n** TODO Existing\r\n";
    fs::write(&path, before).unwrap();
    let revision = FileRevision::from_bytes(before.as_bytes()).to_string();

    let result = fixture.run(&revision, "Buy milk");
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stdout)
    );
    assert_eq!(
        fs::read(&path).unwrap(),
        b"#+TODO: INBOX TODO | DONE\r\n* Inbox\r\n** TODO Existing\r\n* INBOX Buy milk\r\n"
    );
    let report: Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(report["data"]["created"], true);
    assert_eq!(report["data"]["state"], "INBOX");

    let after = fs::read(&path).unwrap();
    let revision = FileRevision::from_bytes(&after).to_string();
    let metadata = fs::metadata(&path).unwrap();
    let duplicate = fixture.run(&revision, "Buy milk");
    assert!(duplicate.status.success());
    let report: Value = serde_json::from_slice(&duplicate.stdout).unwrap();
    assert_eq!(report["data"]["created"], false);
    assert_eq!(report["data"]["revision"], revision);
    assert_eq!(fs::read(&path).unwrap(), after);
    let after_metadata = fs::metadata(&path).unwrap();
    assert_eq!(metadata.ino(), after_metadata.ino());
    assert_eq!(metadata.mtime(), after_metadata.mtime());
    assert_eq!(metadata.mtime_nsec(), after_metadata.mtime_nsec());
}

#[test]
#[cfg(target_os = "macos")]
fn nested_matching_title_does_not_suppress_top_level_capture() {
    let fixture = Fixture::new();
    let path = fixture.root.join("vault/inbox.org");
    let before = "* Inbox\n** TODO Buy milk\n";
    fs::write(&path, before).unwrap();
    let revision = FileRevision::from_bytes(before.as_bytes()).to_string();

    let result = fixture.run(&revision, "Buy milk");
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stdout)
    );
    assert_eq!(
        fs::read(&path).unwrap(),
        b"* Inbox\n** TODO Buy milk\n* TODO Buy milk\n"
    );
    let report: Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(report["data"]["created"], true);
}

#[test]
fn rejects_stale_revision_invalid_title_and_unsupported_workflow_without_writes() {
    let fixture = Fixture::new();
    let path = fixture.root.join("vault/inbox.org");
    let before = "* TODO Existing\n";
    fs::write(&path, before).unwrap();
    let revision = FileRevision::from_bytes(before.as_bytes()).to_string();

    fs::write(&path, "* TODO Concurrent edit\n").unwrap();
    assert_eq!(fixture.run(&revision, "New task").status.code(), Some(5));

    let unsupported = "#+TODO: WAITING | DONE\n* WAITING Existing\n";
    fs::write(&path, unsupported).unwrap();
    let revision = FileRevision::from_bytes(unsupported.as_bytes()).to_string();
    assert_eq!(fixture.run(&revision, "New task").status.code(), Some(3));
    assert_eq!(fs::read(&path).unwrap(), unsupported.as_bytes());
    assert_eq!(
        fixture.run(&revision, "bad\n* TODO Injected").status.code(),
        Some(3)
    );
    assert_eq!(fs::read(&path).unwrap(), unsupported.as_bytes());

    let unsupported_schema = ":PROPERTIES:\n:EXP_SCHEMA: 2\n:END:\n* TODO Existing\n";
    fs::write(&path, unsupported_schema).unwrap();
    let revision = FileRevision::from_bytes(unsupported_schema.as_bytes()).to_string();
    assert_eq!(fixture.run(&revision, "New task").status.code(), Some(3));
    assert_eq!(fs::read(&path).unwrap(), unsupported_schema.as_bytes());

    let before = "* TODO Existing\n";
    fs::write(&path, before).unwrap();
    fs::write(fixture.root.join("locks/move.journal"), b"pending").unwrap();
    let revision = FileRevision::from_bytes(before.as_bytes()).to_string();
    assert_eq!(fixture.run(&revision, "New task").status.code(), Some(5));
    assert_eq!(fixture.run(&revision, "Existing").status.code(), Some(5));
    assert_eq!(fs::read(&path).unwrap(), before.as_bytes());
}

#[test]
#[cfg(unix)]
fn refuses_symlinked_capture_file_inside_vault() {
    let fixture = Fixture::new();
    let real = fixture.root.join("vault/real.org");
    let link = fixture.root.join("vault/link.org");
    let before = "* TODO Existing\n";
    fs::write(&real, before).unwrap();
    std::os::unix::fs::symlink(&real, &link).unwrap();
    let revision = FileRevision::from_bytes(before.as_bytes()).to_string();

    let result = fixture.run_file("link.org", &revision, "New task");
    assert_eq!(result.status.code(), Some(3));
    assert_eq!(fs::read(&real).unwrap(), before.as_bytes());
}

#[test]
fn rejects_ambiguous_headline_metadata_titles() {
    let fixture = Fixture::new();
    let path = fixture.root.join("vault/inbox.org");
    let before = "* TODO Existing\n";
    fs::write(&path, before).unwrap();
    let revision = FileRevision::from_bytes(before.as_bytes()).to_string();

    for title in ["COMMENT foo", "[#Z] foo", "[#A] foo", "Task :work:"] {
        let result = fixture.run(&revision, title);
        assert_eq!(
            result.status.code(),
            Some(3),
            "expected refusal for {title}"
        );
        assert_eq!(fs::read(&path).unwrap(), before.as_bytes());
    }
}

#[test]
fn rejects_local_variables_footer_bom_and_lone_cr() {
    let fixture = Fixture::new();
    let path = fixture.root.join("vault/inbox.org");

    let cases = [
        (
            "* TODO Existing\n# Local Variables:\n# fill-column: 80\n# End:\n",
            "Local Variables",
        ),
        ("\u{feff}* TODO Existing\n", "BOM"),
        ("* TODO Existing\r* TODO Second\n", "CR"),
    ];
    for (before, expected_message) in cases {
        fs::write(&path, before).unwrap();
        let revision = FileRevision::from_bytes(before.as_bytes()).to_string();
        let result = fixture.run(&revision, "New task");
        assert_eq!(result.status.code(), Some(3));
        let report: Value = serde_json::from_slice(&result.stdout).unwrap();
        assert!(
            report["error"]["message"]
                .as_str()
                .unwrap()
                .contains(expected_message),
            "unexpected error: {report}"
        );
        assert_eq!(fs::read(&path).unwrap(), before.as_bytes());
    }
}

#[test]
#[cfg(not(target_os = "macos"))]
fn refuses_capture_when_metadata_safe_replacement_is_unavailable() {
    let fixture = Fixture::new();
    let path = fixture.root.join("vault/inbox.org");
    let before = "* TODO Existing\n";
    fs::write(&path, before).unwrap();
    let revision = FileRevision::from_bytes(before.as_bytes()).to_string();

    let result = fixture.run(&revision, "New task");
    assert_eq!(result.status.code(), Some(4));
    let report: Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(report["ok"], false);
    assert_eq!(report["error"]["code"], "io_error");
    assert!(
        report["error"]["message"]
            .as_str()
            .unwrap()
            .contains("metadata-safe replacement is unavailable on this platform")
    );
    assert_eq!(fs::read(&path).unwrap(), before.as_bytes());
}
