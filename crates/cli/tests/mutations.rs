use std::{
    fs,
    os::unix::fs::DirBuilderExt,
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
        fs::DirBuilder::new()
            .mode(0o700)
            .create(root.join("locks"))
            .unwrap();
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

    fn run_state(
        &self,
        command: &str,
        selector: &str,
        revision: &str,
        state: Option<&str>,
    ) -> std::process::Output {
        let mut cmd = Command::new(env!("CARGO_BIN_EXE_exp"));
        cmd.arg(command)
            .arg(self.root.join("vault"))
            .arg(self.root.join("locks"))
            .args([selector, revision]);
        if let Some(state) = state {
            cmd.arg(state);
        }
        cmd.args(["--at", "2026-12-27 12:00", "--json"])
            .output()
            .unwrap()
    }

    fn run_create(&self, revision: &str, state: &str, title: &str) -> std::process::Output {
        Command::new(env!("CARGO_BIN_EXE_exp"))
            .arg("create-task")
            .arg(self.root.join("vault"))
            .arg(self.root.join("locks"))
            .args(["tasks.org", revision, state, title, "--json"])
            .output()
            .unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

const CLOSED_STAMP: &str = "[2026-12-27 Sun 12:00]";

fn log_entry_at(to: &str, from: &str, stamp: &str) -> String {
    let to = format!("\"{to}\"");
    let from = format!("\"{from}\"");
    format!("- State {to:<12} from {from:<12} {stamp}")
}

fn log_entry(to: &str, from: &str) -> String {
    log_entry_at(to, from, CLOSED_STAMP)
}

#[test]
#[cfg(target_os = "macos")]
fn create_task_preserves_bytes_and_uses_declared_workflow() {
    let fixture = Fixture::new();
    let path = fixture.root.join("vault/tasks.org");
    let before = "#+TODO: OPEN NEXT | SHIPPED\r\n#+FILETAGS: :good_tag:work2:\r\n\r\n* OPEN Existing\r\n:PROPERTIES:\r\n:ID: old\r\n:END:\r\nbody  \r\n";
    fs::write(&path, before).unwrap();
    let revision = FileRevision::from_bytes(before.as_bytes()).to_string();
    let result = fixture.run_create(&revision, "NEXT", "New task");
    assert!(
        result.status.success(),
        "{}",
        String::from_utf8_lossy(&result.stdout)
    );
    let report: Value = serde_json::from_slice(&result.stdout).unwrap();
    let id = report["data"]["id"].as_str().unwrap();
    assert_eq!(uuid::Uuid::parse_str(id).unwrap().get_version_num(), 7);
    assert_eq!(report["data"]["path"], "tasks.org");
    assert_eq!(report["data"]["state"], "NEXT");
    assert_eq!(
        fs::read(&path).unwrap(),
        format!(
            "{before}* NEXT New task\r\n:PROPERTIES:\r\n:ID: {id}\r\n:EXP_TYPE: task\r\n:END:\r\n"
        )
        .as_bytes()
    );
}

#[test]
fn create_task_rejects_malformed_filetags_without_writing() {
    let fixture = Fixture::new();
    let path = fixture.root.join("vault/tasks.org");
    let before = "#+TODO: OPEN | SHIPPED\n#+FILETAGS: :bad-tag:\n";
    fs::write(&path, before).unwrap();
    let revision = FileRevision::from_bytes(before.as_bytes()).to_string();
    let result = fixture.run_create(&revision, "OPEN", "New task");
    assert_eq!(result.status.code(), Some(3));
    assert!(String::from_utf8_lossy(&result.stdout).contains("malformed #+FILETAGS directive"));
    assert_eq!(fs::read(&path).unwrap(), before.as_bytes());
}

#[test]
fn create_task_rejects_stale_revision_and_pending_journal_without_writing() {
    let fixture = Fixture::new();
    let path = fixture.root.join("vault/tasks.org");
    let before = "#+TODO: OPEN | SHIPPED\n* OPEN Existing\n";
    fs::write(&path, before).unwrap();
    let stale = FileRevision::from_bytes(b"old contents").to_string();
    assert_eq!(
        fixture.run_create(&stale, "OPEN", "New task").status.code(),
        Some(5)
    );
    let revision = FileRevision::from_bytes(before.as_bytes()).to_string();
    fs::write(fixture.root.join("locks/move.journal"), b"pending").unwrap();
    assert_eq!(
        fixture
            .run_create(&revision, "OPEN", "New task")
            .status
            .code(),
        Some(5)
    );
    assert_eq!(fs::read(&path).unwrap(), before.as_bytes());
    fs::remove_file(fixture.root.join("locks/move.journal")).unwrap();
    let ambiguous = "#+TODO: OPEN | DONE\n#+TODO: TODO | CLOSED\n";
    fs::write(&path, ambiguous).unwrap();
    let revision = FileRevision::from_bytes(ambiguous.as_bytes()).to_string();
    assert_eq!(
        fixture
            .run_create(&revision, "OPEN", "New task")
            .status
            .code(),
        Some(3)
    );
    assert_eq!(fs::read(&path).unwrap(), ambiguous.as_bytes());
    fs::write(&path, before).unwrap();
    let revision = FileRevision::from_bytes(before.as_bytes()).to_string();
    assert_eq!(
        fixture
            .run_create(&revision, "OPEN", "[#A] New task")
            .status
            .code(),
        Some(3)
    );
    assert_eq!(fs::read(&path).unwrap(), before.as_bytes());
}

#[test]
#[cfg(target_os = "macos")]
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
#[cfg(target_os = "macos")]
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

#[cfg(target_os = "macos")]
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

#[cfg(target_os = "macos")]
#[test]
fn metadata_bearing_files_are_not_replaced() {
    use std::os::{macos::fs::MetadataExt as _, unix::fs::MetadataExt as _};

    for kind in ["xattr", "acl", "flags", "hardlink"] {
        let fixture = Fixture::new();
        let path = fixture.root.join("vault/tasks.org");
        let before = "* TODO Old\n:PROPERTIES:\n:ID: task\n:END:\n";
        fs::write(&path, before).unwrap();
        let revision = FileRevision::from_bytes(before.as_bytes()).to_string();
        match kind {
            "xattr" => assert!(
                Command::new("/usr/bin/xattr")
                    .args(["-w", "org.exponential.test", "value"])
                    .arg(&path)
                    .status()
                    .unwrap()
                    .success()
            ),
            "acl" => assert!(
                Command::new("/bin/chmod")
                    .args(["+a", "everyone allow read"])
                    .arg(&path)
                    .status()
                    .unwrap()
                    .success()
            ),
            "flags" => assert!(
                Command::new("/usr/bin/chflags")
                    .arg("hidden")
                    .arg(&path)
                    .status()
                    .unwrap()
                    .success()
            ),
            "hardlink" => fs::hard_link(&path, fixture.root.join("linked.org")).unwrap(),
            _ => unreachable!(),
        }
        let before_metadata = fs::metadata(&path).unwrap();
        let before_listing = Command::new("/bin/ls")
            .args(["-lde@"])
            .arg(&path)
            .output()
            .unwrap()
            .stdout;
        let output = fixture.run("edit-title", &revision, "New");
        assert_eq!(
            output.status.code(),
            Some(4),
            "{kind}: {}",
            String::from_utf8_lossy(&output.stdout)
        );
        let report: Value = serde_json::from_slice(&output.stdout).unwrap();
        let message = report["error"]["message"].as_str().unwrap();
        let expected = match kind {
            "xattr" => "extended attributes",
            "acl" => "ACL entries",
            "flags" => "file flags",
            _ => "hard links",
        };
        assert!(message.contains(expected), "{message}");
        assert_eq!(fs::read_to_string(&path).unwrap(), before);
        assert_eq!(fs::metadata(&path).unwrap().ino(), before_metadata.ino());
        assert_eq!(
            fs::metadata(&path).unwrap().st_flags(),
            before_metadata.st_flags()
        );
        assert_eq!(
            Command::new("/bin/ls")
                .args(["-lde@"])
                .arg(&path)
                .output()
                .unwrap()
                .stdout,
            before_listing
        );
        if kind == "xattr" {
            let value = Command::new("/usr/bin/xattr")
                .args(["-p", "org.exponential.test"])
                .arg(&path)
                .output()
                .unwrap();
            assert!(value.status.success());
            assert_eq!(value.stdout, b"value\n");
        }
    }
}

#[cfg(target_os = "macos")]
#[test]
fn inherited_staging_acl_is_refused() {
    let fixture = Fixture::new();
    let vault = fixture.root.join("vault");
    let path = vault.join("tasks.org");
    let before = "* TODO Old\n:PROPERTIES:\n:ID: task\n:END:\n";
    fs::write(&path, before).unwrap();
    let revision = FileRevision::from_bytes(before.as_bytes()).to_string();
    assert!(
        Command::new("/bin/chmod")
            .args(["+a", "everyone allow read,file_inherit"])
            .arg(&vault)
            .status()
            .unwrap()
            .success()
    );
    let output = fixture.run("edit-title", &revision, "New");
    assert_eq!(
        output.status.code(),
        Some(4),
        "{}",
        String::from_utf8_lossy(&output.stdout)
    );
    let report: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert!(
        report["error"]["message"]
            .as_str()
            .unwrap()
            .contains("ACL entries")
    );
    assert_eq!(fs::read_to_string(path).unwrap(), before);
    assert_eq!(fs::read_dir(vault).unwrap().count(), 1);
}

#[cfg(target_os = "macos")]
#[test]
fn atomic_mutation_preserves_creation_time() {
    use std::os::{
        macos::fs::MetadataExt,
        unix::fs::{MetadataExt as _, PermissionsExt},
    };

    let fixture = Fixture::new();
    let path = fixture.root.join("vault/tasks.org");
    let before = "* TODO Old\n:PROPERTIES:\n:ID: task\n:END:\n";
    fs::write(&path, before).unwrap();
    fs::set_permissions(&path, fs::Permissions::from_mode(0o444)).unwrap();
    let metadata = fs::metadata(&path).unwrap();
    let birthtime = (metadata.st_birthtime(), metadata.st_birthtime_nsec());
    let mode = metadata.mode();
    let revision = FileRevision::from_bytes(before.as_bytes()).to_string();
    let output = fixture.run("edit-title", &revision, "New");
    assert!(output.status.success());
    let metadata = fs::metadata(&path).unwrap();
    assert_eq!(
        (metadata.st_birthtime(), metadata.st_birthtime_nsec()),
        birthtime
    );
    assert_eq!(metadata.mode(), mode);
    assert_eq!(
        fs::read_to_string(path).unwrap(),
        before.replace("Old", "New")
    );
}

#[cfg(not(target_os = "macos"))]
#[test]
fn mutations_fail_closed_when_metadata_safety_is_unavailable() {
    let fixture = Fixture::new();
    let path = fixture.root.join("vault/tasks.org");
    let before = "* TODO Old\n:PROPERTIES:\n:ID: task\n:END:\n";
    fs::write(&path, before).unwrap();
    let revision = FileRevision::from_bytes(before.as_bytes()).to_string();
    let output = fixture.run("edit-title", &revision, "New");
    assert_eq!(output.status.code(), Some(4));
    let report: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert!(
        report["error"]["message"]
            .as_str()
            .unwrap()
            .contains("metadata-safe replacement is unavailable")
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), before);
    let complete = fixture.run_state("complete", "task", &revision, None);
    assert_eq!(complete.status.code(), Some(4));
    assert_eq!(fs::read_to_string(path).unwrap(), before);
}

#[test]
#[cfg(target_os = "macos")]
fn complete_and_reopen_preserve_exact_bytes_and_support_key_lookup() {
    let fixture = Fixture::new();
    let path = fixture.root.join("vault/tasks.org");
    let before = concat!(
        "#+TITLE: 東京\r\n",
        "# comment\r\n",
        "*\tTODO  [#A] Café [1/2]   :rust:  \r\n",
        "SCHEDULED: <2026-12-21 Mon>\r\n",
        ":PROPERTIES:\r\n",
        ":ID: task-id\r\n",
        ":EXP_KEY: EXP-1\r\n",
        ":EXTRA: keep\r\n",
        ":END:\r\n",
        "| col | TODO |\r\n",
        "#+begin_src text\r\nTODO\r\n#+end_src\r\n",
        "Tail without newline café",
    );
    fs::write(&path, before).unwrap();
    let rev1 = FileRevision::from_bytes(before.as_bytes()).to_string();

    let completed = fixture.run_state("complete", "EXP-1", &rev1, None);
    assert!(
        completed.status.success(),
        "{}",
        String::from_utf8_lossy(&completed.stdout)
    );
    let report: Value = serde_json::from_slice(&completed.stdout).unwrap();
    assert_eq!(report["command"], "complete");
    assert_eq!(report["data"]["path"], "tasks.org");
    assert_eq!(report["data"]["id"], "task-id");
    assert_eq!(report["data"]["previous_state"], "TODO");
    assert_eq!(report["data"]["state"], "DONE");
    let after_complete = before
        .replacen("*\tTODO  ", "*\tDONE  ", 1)
        .replacen(
            "SCHEDULED: <2026-12-21 Mon>\r\n",
            &format!("SCHEDULED: <2026-12-21 Mon> CLOSED: {CLOSED_STAMP}\r\n"),
            1,
        )
        .replacen(
            ":EXTRA: keep\r\n:END:\r\n",
            &format!(
                ":EXTRA: keep\r\n:END:\r\n:LOGBOOK:\r\n{}\r\n:END:\r\n",
                log_entry("DONE", "TODO")
            ),
            1,
        );
    assert_eq!(fs::read_to_string(&path).unwrap(), after_complete);
    let rev2 = report["data"]["revision"].as_str().unwrap().to_owned();
    assert_eq!(
        rev2,
        FileRevision::from_bytes(after_complete.as_bytes()).to_string()
    );

    let stale = fixture.run_state("complete", "EXP-1", &rev1, None);
    assert_eq!(stale.status.code(), Some(5));
    assert_eq!(fs::read_to_string(&path).unwrap(), after_complete);

    let reopened = Command::new(env!("CARGO_BIN_EXE_exp"))
        .arg("reopen")
        .arg(fixture.root.join("vault"))
        .arg(fixture.root.join("locks"))
        .args(["task-id", &rev2, "--at", "2026-12-27 12:00"])
        .output()
        .unwrap();
    assert!(
        reopened.status.success(),
        "{}",
        String::from_utf8_lossy(&reopened.stderr)
    );
    let after_reopen = before.replacen(
        ":EXTRA: keep\r\n:END:\r\n",
        &format!(
            ":EXTRA: keep\r\n:END:\r\n:LOGBOOK:\r\n{}\r\n{}\r\n:END:\r\n",
            log_entry("TODO", "DONE"),
            log_entry("DONE", "TODO")
        ),
        1,
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), after_reopen);
    let human = String::from_utf8(reopened.stdout).unwrap();
    assert!(human.contains("tasks.org: task-id (DONE -> TODO, revision: "));
}

#[test]
#[cfg(target_os = "macos")]
fn complete_and_reopen_respect_custom_workflows_and_reject_ambiguous_defaults() {
    let fixture = Fixture::new();
    let path = fixture.root.join("vault/custom.org");

    let single_custom =
        "#+TODO: OPEN | SHIPPED\n* OPEN Ship release\n:PROPERTIES:\n:ID: task\n:END:\n";
    fs::write(&path, single_custom).unwrap();
    let rev = FileRevision::from_bytes(single_custom.as_bytes()).to_string();
    let out = fixture.run_state("complete", "task", &rev, None);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stdout)
    );
    let shipped = format!(
        "#+TODO: OPEN | SHIPPED\n* SHIPPED Ship release\nCLOSED: {CLOSED_STAMP}\n:PROPERTIES:\n:ID: task\n:END:\n:LOGBOOK:\n{}\n:END:\n",
        log_entry("SHIPPED", "OPEN")
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), shipped);
    let rev = FileRevision::from_bytes(shipped.as_bytes()).to_string();
    let out = fixture.run_state("reopen", "task", &rev, None);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stdout)
    );
    let reopened_single = format!(
        "#+TODO: OPEN | SHIPPED\n* OPEN Ship release\n:PROPERTIES:\n:ID: task\n:END:\n:LOGBOOK:\n{}\n{}\n:END:\n",
        log_entry("OPEN", "SHIPPED"),
        log_entry("SHIPPED", "OPEN")
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), reopened_single);

    let implicit_terminal =
        "#+TODO: BACKLOG DOING SHIPPED\n* DOING Build\n:PROPERTIES:\n:ID: task\n:END:\n";
    fs::write(&path, implicit_terminal).unwrap();
    let rev = FileRevision::from_bytes(implicit_terminal.as_bytes()).to_string();
    let out = fixture.run_state("complete", "task", &rev, None);
    assert!(
        out.status.success(),
        "{}",
        String::from_utf8_lossy(&out.stdout)
    );
    let shipped = format!(
        "#+TODO: BACKLOG DOING SHIPPED\n* SHIPPED Build\nCLOSED: {CLOSED_STAMP}\n:PROPERTIES:\n:ID: task\n:END:\n:LOGBOOK:\n{}\n:END:\n",
        log_entry("SHIPPED", "DOING")
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), shipped);
    let rev = FileRevision::from_bytes(shipped.as_bytes()).to_string();
    let ambiguous_reopen = fixture.run_state("reopen", "task", &rev, None);
    assert_eq!(ambiguous_reopen.status.code(), Some(3));
    assert_eq!(fs::read_to_string(&path).unwrap(), shipped);
    let explicit_reopen = fixture.run_state("reopen", "task", &rev, Some("DOING"));
    assert!(
        explicit_reopen.status.success(),
        "{}",
        String::from_utf8_lossy(&explicit_reopen.stdout)
    );
    let implicit_reopened = format!(
        "#+TODO: BACKLOG DOING SHIPPED\n* DOING Build\n:PROPERTIES:\n:ID: task\n:END:\n:LOGBOOK:\n{}\n{}\n:END:\n",
        log_entry("DOING", "SHIPPED"),
        log_entry("SHIPPED", "DOING")
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), implicit_reopened);

    let multi = concat!(
        "#+TODO: OPEN(o) WORKING(w) | SHIPPED(s!) DROPPED(d@)\n",
        "* WORKING Feature\n:PROPERTIES:\n:ID: task\n:END:\n",
    );
    fs::write(&path, multi).unwrap();
    let rev = FileRevision::from_bytes(multi.as_bytes()).to_string();
    let ambiguous_complete = fixture.run_state("complete", "task", &rev, None);
    assert_eq!(ambiguous_complete.status.code(), Some(3));
    let err: Value = serde_json::from_slice(&ambiguous_complete.stdout).unwrap();
    assert!(
        err["error"]["message"]
            .as_str()
            .unwrap()
            .contains("ambiguous completion state")
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), multi);

    let cancelled = fixture.run_state("complete", "task", &rev, Some("DROPPED"));
    assert!(
        cancelled.status.success(),
        "{}",
        String::from_utf8_lossy(&cancelled.stdout)
    );
    let dropped = format!(
        "#+TODO: OPEN(o) WORKING(w) | SHIPPED(s!) DROPPED(d@)\n* DROPPED Feature\nCLOSED: {CLOSED_STAMP}\n:PROPERTIES:\n:ID: task\n:END:\n:LOGBOOK:\n{}\n:END:\n",
        log_entry("DROPPED", "WORKING")
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), dropped);
    let rev = FileRevision::from_bytes(dropped.as_bytes()).to_string();
    let reopened = fixture.run_state("reopen", "task", &rev, Some("OPEN"));
    assert!(
        reopened.status.success(),
        "{}",
        String::from_utf8_lossy(&reopened.stdout)
    );
    let multi_reopened = format!(
        "#+TODO: OPEN(o) WORKING(w) | SHIPPED(s!) DROPPED(d@)\n* OPEN Feature\n:PROPERTIES:\n:ID: task\n:END:\n:LOGBOOK:\n{}\n{}\n:END:\n",
        log_entry("OPEN", "DROPPED"),
        log_entry("DROPPED", "WORKING")
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), multi_reopened);
}

#[test]
fn complete_and_reopen_reject_invalid_ambiguous_and_unsupported_cases_without_writing() {
    let cases: &[(&str, &str, Option<&str>, u8, &str)] = &[
        (
            "#+TODO: TODO | DONE CANCELLED\n* DONE Done\n:PROPERTIES:\n:ID: task\n:END:\n",
            "complete",
            None,
            3,
            "already in terminal state",
        ),
        (
            "#+TODO: TODO | DONE CANCELLED\n* DONE Done\n:PROPERTIES:\n:ID: task\n:END:\n",
            "complete",
            Some("CANCELLED"),
            3,
            "already in terminal state",
        ),
        (
            "#+TODO: TODO ACTIVE | DONE\n* ACTIVE Work\n:PROPERTIES:\n:ID: task\n:END:\n",
            "reopen",
            None,
            3,
            "already in active state",
        ),
        (
            "#+TODO: TODO ACTIVE | DONE\n* ACTIVE Work\n:PROPERTIES:\n:ID: task\n:END:\n",
            "reopen",
            Some("TODO"),
            3,
            "already in active state",
        ),
        (
            "#+TODO: OPEN | SHIPPED\n* OPEN Work\n:PROPERTIES:\n:ID: task\n:END:\n",
            "complete",
            Some("DONE"),
            3,
            "unknown workflow state",
        ),
        (
            "#+TODO: OPEN WORKING | SHIPPED\n* OPEN Work\n:PROPERTIES:\n:ID: task\n:END:\n",
            "complete",
            Some("WORKING"),
            3,
            "cannot complete with active state",
        ),
        (
            "#+TODO: OPEN | SHIPPED DROPPED\n* SHIPPED Work\n:PROPERTIES:\n:ID: task\n:END:\n",
            "reopen",
            Some("DROPPED"),
            3,
            "cannot reopen with terminal state",
        ),
        (
            "#+TODO: | DONE\n* DONE Work\n:PROPERTIES:\n:ID: task\n:END:\n",
            "reopen",
            None,
            3,
            "declares no active state",
        ),
        (
            "#+TODO: TODO | DONE\n#+TODO: OPEN | CLOSED\n* TODO Work\n:PROPERTIES:\n:ID: task\n:END:\n",
            "complete",
            Some("DONE"),
            3,
            "unsupported or ambiguous workflow",
        ),
        (
            "#+SEQ_TODO: TODO | DONE\n* TODO Work\n:PROPERTIES:\n:ID: task\n:END:\n",
            "complete",
            Some("DONE"),
            3,
            "unsupported or ambiguous workflow",
        ),
        (
            "* Plain note\n:PROPERTIES:\n:ID: task\n:END:\n",
            "complete",
            None,
            3,
            "no recognized workflow state",
        ),
        (
            ":PROPERTIES:\n:ID: task\n:END:\n#+TITLE: File node\n",
            "complete",
            None,
            3,
            "target must be a headline",
        ),
        (
            "#+TODO: OPEN | SHIPPED\n* TODO Unrecognized\n:PROPERTIES:\n:ID: task\n:END:\n",
            "complete",
            None,
            3,
            "no recognized workflow state",
        ),
        (
            "* TODO Repeat\nSCHEDULED: <2026-12-21 Mon +1w>\n:PROPERTIES:\n:ID: task\n:END:\n",
            "complete",
            None,
            3,
            "repeating tasks are not supported",
        ),
        (
            "* TODO Repeat deadline\nDEADLINE: <2026-12-24 Thu ++2d>\n:PROPERTIES:\n:ID: task\n:END:\n",
            "complete",
            None,
            3,
            "repeating tasks are not supported",
        ),
        (
            "* TODO Habit\n:PROPERTIES:\n:ID: task\n:STYLE: habit\n:END:\n",
            "complete",
            None,
            3,
            "habit tasks are not supported",
        ),
        (
            "* TODO Bad planning\nSCHEDULED: <bad>\n:PROPERTIES:\n:ID: task\n:END:\n",
            "complete",
            None,
            3,
            "node not found",
        ),
        (
            "* COMMENT Hidden\n** TODO Inside comment\n:PROPERTIES:\n:ID: task\n:END:\n",
            "complete",
            None,
            5,
            "COMMENT subtree",
        ),
        (
            ":PROPERTIES:\n:EXP_SCHEMA: 2\n:END:\n* TODO Future\n:PROPERTIES:\n:ID: task\n:END:\n",
            "complete",
            None,
            5,
            "schema marker",
        ),
        (
            "* TODO Conflicted\n:PROPERTIES:\n:ID: task\n:END:\n<<<<<<< HEAD\n",
            "complete",
            None,
            5,
            "conflict marker",
        ),
        (
            "* TODO Unknown kind\n:PROPERTIES:\n:ID: task\n:EXP_TYPE: bogus\n:END:\n",
            "complete",
            None,
            3,
            "unsupported EXP_TYPE",
        ),
    ];

    for (source, command, state, expected_code, expected_message) in cases {
        let fixture = Fixture::new();
        let path = fixture.root.join("vault/tasks.org");
        fs::write(&path, source).unwrap();
        let rev = FileRevision::from_bytes(source.as_bytes()).to_string();
        let out = fixture.run_state(command, "task", &rev, *state);
        assert_eq!(
            out.status.code(),
            Some(i32::from(*expected_code)),
            "{command} ({state:?}) on {source:?}: {}",
            String::from_utf8_lossy(&out.stdout)
        );
        let report: Value = serde_json::from_slice(&out.stdout).unwrap();
        let message = report["error"]["message"].as_str().unwrap();
        assert!(
            message.contains(expected_message),
            "expected {expected_message:?} in {message:?} for {source:?}"
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), *source);
    }
}

#[test]
fn complete_and_reopen_reject_stale_revision_and_pending_move_and_usage_errors() {
    let fixture = Fixture::new();
    let path = fixture.root.join("vault/tasks.org");
    let before = "* TODO Work\n:PROPERTIES:\n:ID: task\n:END:\n";
    fs::write(&path, before).unwrap();
    let rev = FileRevision::from_bytes(before.as_bytes()).to_string();

    fs::write(fixture.root.join("locks/move.journal"), b"pending").unwrap();
    let pending = fixture.run_state("complete", "task", &rev, None);
    assert_eq!(pending.status.code(), Some(5));
    assert_eq!(fs::read_to_string(&path).unwrap(), before);
    fs::remove_file(fixture.root.join("locks/move.journal")).unwrap();

    let stale = fixture.run_state("complete", "task", "stale-revision", None);
    assert_eq!(stale.status.code(), Some(5));
    assert_eq!(fs::read_to_string(&path).unwrap(), before);

    for command in ["complete", "reopen"] {
        let help = Command::new(env!("CARGO_BIN_EXE_exp"))
            .args([command, "--help"])
            .output()
            .unwrap();
        assert!(help.status.success());
        assert!(String::from_utf8_lossy(&help.stdout).contains(&format!("exp {command}")));

        let too_few = Command::new(env!("CARGO_BIN_EXE_exp"))
            .arg(command)
            .arg(fixture.root.join("vault"))
            .arg(fixture.root.join("locks"))
            .arg("task")
            .output()
            .unwrap();
        assert_eq!(too_few.status.code(), Some(2));

        let trailing_help = Command::new(env!("CARGO_BIN_EXE_exp"))
            .arg(command)
            .arg(fixture.root.join("vault"))
            .arg(fixture.root.join("locks"))
            .args(["task", "--help"])
            .output()
            .unwrap();
        assert!(trailing_help.status.success());
        assert!(String::from_utf8_lossy(&trailing_help.stdout).contains(&format!("exp {command}")));

        for trailing_usage in [
            vec!["task", "--json"],
            vec!["task", "--format", "json"],
            vec!["--format", "json"],
            vec!["task", &rev, "--json", "--json"],
            vec!["task", &rev, "--json", "--format", "json"],
            vec!["task", &rev, "--format", "human", "--json"],
        ] {
            let output = Command::new(env!("CARGO_BIN_EXE_exp"))
                .arg(command)
                .arg(fixture.root.join("vault"))
                .arg(fixture.root.join("locks"))
                .args(&trailing_usage)
                .output()
                .unwrap();
            assert_eq!(
                output.status.code(),
                Some(2),
                "{command} {trailing_usage:?}: stdout={} stderr={}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            );
            let report: Value = serde_json::from_slice(&output.stdout).unwrap();
            assert_eq!(report["command"], command);
            assert_eq!(report["error"]["code"], "usage_error");
        }

        let dup_format = Command::new(env!("CARGO_BIN_EXE_exp"))
            .args(["--json", command])
            .arg(fixture.root.join("vault"))
            .arg(fixture.root.join("locks"))
            .args(["task", &rev, "--json"])
            .output()
            .unwrap();
        assert_eq!(dup_format.status.code(), Some(2));
    }
    assert_eq!(fs::read_to_string(&path).unwrap(), before);
}

#[cfg(target_os = "macos")]
#[test]
fn complete_preserves_metadata_protection_and_accepts_format_flag_positions() {
    let fixture = Fixture::new();
    let path = fixture.root.join("vault/tasks.org");
    let before = "* TODO Work\n:PROPERTIES:\n:ID: task\n:END:\n";
    let rev = FileRevision::from_bytes(before.as_bytes()).to_string();

    for (before_command, before_args, after_args) in [
        (vec!["--json"], vec![], vec![]),
        (vec![], vec!["--json"], vec![]),
        (vec![], vec!["--format", "json"], vec![]),
        (vec![], vec![], vec!["--json"]),
        (vec![], vec![], vec!["--format", "json"]),
        (vec![], vec![], vec!["DONE", "--json"]),
        (vec![], vec![], vec!["DONE", "--format", "json"]),
    ] {
        fs::write(&path, before).unwrap();
        let output = Command::new(env!("CARGO_BIN_EXE_exp"))
            .args(before_command)
            .arg("complete")
            .args(before_args)
            .arg(fixture.root.join("vault"))
            .arg(fixture.root.join("locks"))
            .args(["task", &rev])
            .args(after_args)
            .args(["--at", "2026-12-27 12:00"])
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stdout)
        );
        let report: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(report["command"], "complete");
        assert_eq!(report["data"]["state"], "DONE");
    }

    fs::write(&path, before).unwrap();
    assert!(
        Command::new("/usr/bin/xattr")
            .args(["-w", "org.exponential.test", "value"])
            .arg(&path)
            .status()
            .unwrap()
            .success()
    );
    let refused = fixture.run_state("complete", "task", &rev, None);
    assert_eq!(refused.status.code(), Some(4));
    assert_eq!(fs::read_to_string(&path).unwrap(), before);
}

#[cfg(target_os = "macos")]
#[test]
fn noop_edit_title_and_set_rank_skip_durable_replacement() {
    use std::os::unix::fs::MetadataExt;

    let fixture = Fixture::new();
    let path = fixture.root.join("vault/tasks.org");
    let before = "* TODO Old\n:PROPERTIES:\n:ID: task\n:EXP_RANK: a1\n:END:\n";
    fs::write(&path, before).unwrap();
    let revision = FileRevision::from_bytes(before.as_bytes()).to_string();
    for (command, value) in [("edit-title", "Old"), ("set-rank", "a1")] {
        let metadata = fs::metadata(&path).unwrap();
        let result = fixture.run(command, &revision, value);
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stdout)
        );
        let report: Value = serde_json::from_slice(&result.stdout).unwrap();
        assert_eq!(report["data"]["revision"], revision, "{report}");
        let after = fs::metadata(&path).unwrap();
        assert_eq!(metadata.ino(), after.ino(), "{command} replaced the file");
        assert_eq!(metadata.mtime(), after.mtime());
        assert_eq!(metadata.mtime_nsec(), after.mtime_nsec());
        assert_eq!(fs::read_to_string(&path).unwrap(), before);
    }
}

#[cfg(target_os = "macos")]
#[test]
fn complete_and_reopen_preserve_existing_logbook_and_remove_closed() {
    let fixture = Fixture::new();
    let path = fixture.root.join("vault/tasks.org");
    let before = concat!(
        "#+TODO: TODO NEXT | DONE CANCELLED\n",
        "* NEXT With history\n",
        "SCHEDULED: <2026-12-30 Wed>\n",
        ":PROPERTIES:\n",
        ":ID: task\n",
        ":END:\n",
        ":LOGBOOK:\n",
        "- State \"NEXT\"       from \"TODO\"       [2026-12-20 Sun 08:00]\n",
        "- existing note\n",
        ":END:\n",
        "Body  keep\n",
    );
    fs::write(&path, before).unwrap();
    let rev = FileRevision::from_bytes(before.as_bytes()).to_string();
    let original_rev = rev.clone();
    let completed = fixture.run_state("complete", "task", &rev, Some("DONE"));
    assert!(
        completed.status.success(),
        "{}",
        String::from_utf8_lossy(&completed.stdout)
    );
    let after_complete = concat!(
        "#+TODO: TODO NEXT | DONE CANCELLED\n",
        "* DONE With history\n",
        "SCHEDULED: <2026-12-30 Wed> CLOSED: [2026-12-27 Sun 12:00]\n",
        ":PROPERTIES:\n",
        ":ID: task\n",
        ":END:\n",
        ":LOGBOOK:\n",
        "- State \"DONE\"       from \"NEXT\"       [2026-12-27 Sun 12:00]\n",
        "- State \"NEXT\"       from \"TODO\"       [2026-12-20 Sun 08:00]\n",
        "- existing note\n",
        ":END:\n",
        "Body  keep\n",
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), after_complete);
    let report: Value = serde_json::from_slice(&completed.stdout).unwrap();
    let rev = report["data"]["revision"].as_str().unwrap().to_owned();
    let reopened = fixture.run_state("reopen", "task", &rev, Some("NEXT"));
    assert!(
        reopened.status.success(),
        "{}",
        String::from_utf8_lossy(&reopened.stdout)
    );
    let after_reopen = concat!(
        "#+TODO: TODO NEXT | DONE CANCELLED\n",
        "* NEXT With history\n",
        "SCHEDULED: <2026-12-30 Wed>\n",
        ":PROPERTIES:\n",
        ":ID: task\n",
        ":END:\n",
        ":LOGBOOK:\n",
        "- State \"NEXT\"       from \"DONE\"       [2026-12-27 Sun 12:00]\n",
        "- State \"DONE\"       from \"NEXT\"       [2026-12-27 Sun 12:00]\n",
        "- State \"NEXT\"       from \"TODO\"       [2026-12-20 Sun 08:00]\n",
        "- existing note\n",
        ":END:\n",
        "Body  keep\n",
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), after_reopen);

    fs::write(&path, before).unwrap();
    let missing_at = Command::new(env!("CARGO_BIN_EXE_exp"))
        .arg("complete")
        .arg(fixture.root.join("vault"))
        .arg(fixture.root.join("locks"))
        .args(["task", &original_rev, "DONE"])
        .output()
        .unwrap();
    assert_eq!(missing_at.status.code(), Some(2));
    assert_eq!(fs::read_to_string(&path).unwrap(), before);

    let custom_time = Command::new(env!("CARGO_BIN_EXE_exp"))
        .arg("complete")
        .arg(fixture.root.join("vault"))
        .arg(fixture.root.join("locks"))
        .args([
            "task",
            &original_rev,
            "DONE",
            "--at",
            "2026-12-28 08:30",
            "--json",
        ])
        .output()
        .unwrap();
    assert!(
        custom_time.status.success(),
        "{}",
        String::from_utf8_lossy(&custom_time.stdout)
    );
    let custom_stamp = "[2026-12-28 Mon 08:30]";
    let custom_expected = format!(
        "#+TODO: TODO NEXT | DONE CANCELLED\n* DONE With history\nSCHEDULED: <2026-12-30 Wed> CLOSED: {custom_stamp}\n:PROPERTIES:\n:ID: task\n:END:\n:LOGBOOK:\n{}\n- State \"NEXT\"       from \"TODO\"       [2026-12-20 Sun 08:00]\n- existing note\n:END:\nBody  keep\n",
        log_entry_at("DONE", "NEXT", custom_stamp)
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), custom_expected);
}
