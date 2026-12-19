use std::{
    fs,
    path::PathBuf,
    process::Command,
    time::{SystemTime, UNIX_EPOCH},
};

use exponential_org::FileRevision;
use serde_json::Value;
use std::sync::atomic::{AtomicU64, Ordering};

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
            "exp-mutation-{}-{nonce}-{sequence}",
            std::process::id()
        ));
        fs::create_dir_all(root.join("vault")).unwrap();
        fs::create_dir(root.join("locks")).unwrap();
        Self { root }
    }

    fn run(&self, command: &str, revision: &str, value: &str) -> std::process::Output {
        Command::new(env!("CARGO_BIN_EXE_exp"))
            .arg(command)
            .arg(self.root.join("vault"))
            .arg(self.root.join("locks"))
            .args(["task", revision, value, "--json"])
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
fn title_and_rank_preserve_source_and_reject_stale_writes() {
    let fixture = Fixture::new();
    let path = fixture.root.join("vault/tasks.org");
    let before =
        "* TODO Old :tag:\r\n:PROPERTIES:\r\n:ID: task\r\n:EXTRA: keep\r\n:END:\r\nbody\r\n";
    fs::write(&path, before).unwrap();
    let revision = FileRevision::from_bytes(before.as_bytes()).to_string();
    let result = fixture.run("edit-title", &revision, "New");
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stdout)
    );
    let after_title =
        "* TODO New :tag:\r\n:PROPERTIES:\r\n:ID: task\r\n:EXTRA: keep\r\n:END:\r\nbody\r\n";
    assert_eq!(fs::read_to_string(&path).unwrap(), after_title);
    let stale = fixture.run("set-rank", &revision, "a1");
    assert_eq!(stale.status.code(), Some(5));
    assert_eq!(fs::read_to_string(&path).unwrap(), after_title);
    let revision = FileRevision::from_bytes(after_title.as_bytes()).to_string();
    let result = fixture.run("set-rank", &revision, "a1");
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stdout)
    );
    let report: Value = serde_json::from_slice(&result.stdout).unwrap();
    assert_eq!(report["data"]["id"], "task");
    assert_eq!(
        fs::read_to_string(&path).unwrap(),
        "* TODO New :tag:\r\n:PROPERTIES:\r\n:ID: task\r\n:EXTRA: keep\r\n:EXP_RANK: a1\r\n:END:\r\nbody\r\n"
    );
}

#[test]
fn invalid_ambiguous_and_pending_move_never_write() {
    let fixture = Fixture::new();
    let path = fixture.root.join("vault/tasks.org");
    let before = "* TODO Old\n:PROPERTIES:\n:ID: task\n:END:\n";
    fs::write(&path, before).unwrap();
    let revision = FileRevision::from_bytes(before.as_bytes()).to_string();
    assert_eq!(
        fixture.run("edit-title", &revision, " \t").status.code(),
        Some(3)
    );
    assert_eq!(
        fixture.run("set-rank", &revision, "bad rank").status.code(),
        Some(3)
    );
    fs::write(fixture.root.join("locks/move.journal"), b"pending").unwrap();
    assert_eq!(
        fixture.run("edit-title", &revision, "New").status.code(),
        Some(5)
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), before);
    fs::remove_file(fixture.root.join("locks/move.journal")).unwrap();
    fs::write(fixture.root.join("vault/other.org"), before).unwrap();
    assert_eq!(
        fixture.run("edit-title", &revision, "New").status.code(),
        Some(3)
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), before);
}

#[test]
fn rejects_internal_lock_directory_and_conflicted_source() {
    let fixture = Fixture::new();
    let path = fixture.root.join("vault/tasks.org");
    let before = "* TODO Old\n:PROPERTIES:\n:ID: task\n:END:\n<<<<<<< HEAD\n";
    fs::write(&path, before).unwrap();
    let revision = FileRevision::from_bytes(before.as_bytes()).to_string();
    assert_eq!(
        fixture.run("edit-title", &revision, "New").status.code(),
        Some(3)
    );
    let result = Command::new(env!("CARGO_BIN_EXE_exp"))
        .arg("edit-title")
        .arg(fixture.root.join("vault"))
        .arg(fixture.root.join("vault"))
        .args(["task", &revision, "New"])
        .output()
        .unwrap();
    assert_eq!(result.status.code(), Some(3));
    assert_eq!(fs::read_to_string(path).unwrap(), before);
}

#[test]
fn mutation_format_flags_and_help_are_consistent() {
    let fixture = Fixture::new();
    let path = fixture.root.join("vault/tasks.org");
    let before = "* TODO Old\n:PROPERTIES:\n:ID: task\n:END:\n";
    let revision = FileRevision::from_bytes(before.as_bytes()).to_string();
    for (before_command, before_args, after_args) in [
        (vec!["--json"], vec![], vec![]),
        (vec![], vec!["--json"], vec![]),
        (vec![], vec!["--format", "json"], vec![]),
        (vec![], vec![], vec!["--json"]),
        (vec![], vec![], vec!["--format", "json"]),
    ] {
        fs::write(&path, before).unwrap();
        let output = Command::new(env!("CARGO_BIN_EXE_exp"))
            .args(before_command)
            .arg("edit-title")
            .args(before_args)
            .arg(fixture.root.join("vault"))
            .arg(fixture.root.join("locks"))
            .args(["task", &revision, "New"])
            .args(after_args)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stdout)
        );
        let report: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(report["command"], "edit-title");
        assert_eq!(report["data"]["id"], "task");
    }

    for command in ["edit-title", "set-rank"] {
        let output = Command::new(env!("CARGO_BIN_EXE_exp"))
            .args([command, "--help"])
            .output()
            .unwrap();
        assert!(output.status.success());
        assert!(String::from_utf8_lossy(&output.stdout).contains("--format human|json"));
    }

    fs::write(&path, before).unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_exp"))
        .arg("edit-title")
        .arg(fixture.root.join("vault"))
        .arg(fixture.root.join("locks"))
        .args(["task", &revision, "--json"])
        .output()
        .unwrap();
    assert!(output.status.success());
    assert!(
        fs::read_to_string(&path)
            .unwrap()
            .starts_with("* TODO --json\n")
    );
    fs::write(&path, before).unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_exp"))
        .args(["--json", "edit-title", "--json"])
        .arg(fixture.root.join("vault"))
        .arg(fixture.root.join("locks"))
        .args(["task", &revision, "New"])
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(2));
    assert_eq!(fs::read_to_string(path).unwrap(), before);
}

#[cfg(unix)]
#[test]
fn committed_mutation_is_reported_to_stderr_when_stdout_fails() {
    use std::{
        os::{fd::OwnedFd, unix::net::UnixStream},
        process::Stdio,
    };

    let fixture = Fixture::new();
    let path = fixture.root.join("vault/tasks.org");
    let before = "* TODO Old\n:PROPERTIES:\n:ID: task\n:END:\n";
    let after = "* TODO New\n:PROPERTIES:\n:ID: task\n:END:\n";
    let before_revision = FileRevision::from_bytes(before.as_bytes()).to_string();
    let after_revision = FileRevision::from_bytes(after.as_bytes()).to_string();
    for flags in [&[][..], &["--json"][..]] {
        fs::write(&path, before).unwrap();
        let (writer, reader) = UnixStream::pair().unwrap();
        drop(reader);
        let output = Command::new(env!("CARGO_BIN_EXE_exp"))
            .arg("edit-title")
            .arg(fixture.root.join("vault"))
            .arg(fixture.root.join("locks"))
            .args(["task", &before_revision, "New"])
            .args(flags)
            .stdout(Stdio::from(OwnedFd::from(writer)))
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(4));
        assert_eq!(fs::read_to_string(&path).unwrap(), after);
        let stderr = String::from_utf8(output.stderr).unwrap();
        assert!(stderr.contains("mutation committed"));
        assert!(stderr.contains(path.to_str().unwrap()));
        assert!(stderr.contains(&after_revision));
        assert!(stderr.contains("inspect before retrying"));
    }
}
