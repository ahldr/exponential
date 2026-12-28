use std::{fs, process::Output};

use exponential_org::FileRevision;
use serde_json::Value;

mod support;

use support::Fixture;

fn run_create_json(
    fixture: &Fixture,
    file: &str,
    revision: &str,
    state: &str,
    title: &str,
) -> Output {
    fixture.run(|command| {
        command
            .args(["create-task", "--json"])
            .arg(fixture.vault())
            .arg(fixture.locks())
            .args([file, revision, state, title]);
    })
}

#[test]
fn create_task_rejects_local_variables_footer_without_writing() {
    let fixture = Fixture::new();
    let path = fixture.root().join("vault/tasks.org");
    let before = "* TODO Existing\n# Local Variables:\n# eval: (message \"hi\")\n# End:\n";
    fs::write(&path, before).unwrap();
    let revision = FileRevision::from_bytes(before.as_bytes()).to_string();

    let result = run_create_json(&fixture, "tasks.org", &revision, "TODO", "New task");
    assert_eq!(result.status.code(), Some(3));
    let report: Value = serde_json::from_slice(&result.stdout).unwrap();
    let message = report["error"]["message"].as_str().unwrap();
    assert!(
        message.contains("Local Variables"),
        "expected Local Variables error, got {message:?}"
    );
    assert_eq!(fs::read(&path).unwrap(), before.as_bytes());
}

#[test]
fn create_task_rejects_comment_and_priority_prefix_titles_without_writing() {
    let fixture = Fixture::new();
    let path = fixture.root().join("vault/tasks.org");
    let before = "* TODO Existing\n";
    fs::write(&path, before).unwrap();
    let revision = FileRevision::from_bytes(before.as_bytes()).to_string();

    for title in ["COMMENT", "COMMENT\tHidden", "COMMENT Hidden", "[#D] foo"] {
        let result = run_create_json(&fixture, "tasks.org", &revision, "TODO", title);
        assert_eq!(
            result.status.code(),
            Some(3),
            "expected validation error for {title:?}: {}",
            String::from_utf8_lossy(&result.stdout)
        );
        assert_eq!(fs::read(&path).unwrap(), before.as_bytes());
    }
}

#[test]
fn create_task_rejects_bom_and_lone_cr_without_writing() {
    for (before, expected) in [
        ("\u{feff}* TODO Existing\n", "BOM"),
        ("* TODO Existing\r* TODO Other\n", "lone CR"),
        ("* TODO Existing\r", "lone CR"),
    ] {
        let fixture = Fixture::new();
        let path = fixture.root().join("vault/tasks.org");
        fs::write(&path, before).unwrap();
        let revision = FileRevision::from_bytes(before.as_bytes()).to_string();

        let result = run_create_json(&fixture, "tasks.org", &revision, "TODO", "New task");
        assert_eq!(result.status.code(), Some(3));
        let report: Value = serde_json::from_slice(&result.stdout).unwrap();
        let message = report["error"]["message"].as_str().unwrap();
        assert!(
            message.contains(expected),
            "expected {expected:?} in {message:?} for {before:?}"
        );
        assert_eq!(fs::read(&path).unwrap(), before.as_bytes());
    }
}

#[test]
fn create_task_reports_stale_revision_before_diagnostics() {
    let fixture = Fixture::new();
    let path = fixture.root().join("vault/tasks.org");
    let conflicted = "* TODO Existing\n<<<<<<< HEAD\n";
    fs::write(&path, conflicted).unwrap();
    let stale = FileRevision::from_bytes(b"* TODO Existing\n").to_string();

    let result = run_create_json(&fixture, "tasks.org", &stale, "TODO", "New task");
    assert_eq!(result.status.code(), Some(5));
    assert_eq!(fs::read(&path).unwrap(), conflicted.as_bytes());
}

#[test]
#[cfg(target_os = "macos")]
fn create_task_accepts_literal_json_flag_as_title() {
    let fixture = Fixture::new();
    let path = fixture.root().join("vault/tasks.org");
    let before = "* TODO Existing\n";
    fs::write(&path, before).unwrap();
    let revision = FileRevision::from_bytes(before.as_bytes()).to_string();

    let result = fixture.run(|command| {
        command
            .arg("create-task")
            .arg(fixture.vault())
            .arg(fixture.locks())
            .args(["tasks.org", &revision, "TODO", "--json"]);
    });
    assert!(
        result.status.success(),
        "stdout={} stderr={}",
        String::from_utf8_lossy(&result.stdout),
        String::from_utf8_lossy(&result.stderr)
    );
    let after = fs::read_to_string(&path).unwrap();
    assert!(
        after.contains("* TODO --json\n"),
        "unexpected file:\n{after}"
    );
}
