use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use serde_json::Value;

static COUNTER: AtomicU64 = AtomicU64::new(0);

struct TempVault(PathBuf);

impl TempVault {
    fn new(label: &str) -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "exp-read-{label}-{}-{nonce}-{seq}",
            std::process::id()
        ));
        fs::create_dir(&path).unwrap();
        Self(path)
    }

    fn write(&self, relative: &str, content: impl AsRef<[u8]>) {
        let path = self.0.join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, content).unwrap();
    }

    fn snapshot(&self) -> Vec<(PathBuf, Vec<u8>)> {
        fn walk(root: &Path, dir: &Path, files: &mut Vec<(PathBuf, Vec<u8>)>) {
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

impl Drop for TempVault {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn exp() -> Command {
    Command::new(env!("CARGO_BIN_EXE_exp"))
}

fn parse_json(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes).unwrap_or_else(|error| {
        panic!(
            "expected valid JSON, got error {error}: {}",
            String::from_utf8_lossy(bytes)
        )
    })
}

#[test]
fn context_reports_goals_blockers_and_timestamped_activity_without_modifying_sources() {
    let vault = TempVault::new("agent-context");
    vault.write(
        "project.org",
        "\
#+TODO: TODO | DONE CANCELLED
* Goal
:PROPERTIES:
:ID: goal
:EXP_TYPE: goal
:END:
** Project
:PROPERTIES:
:ID: project
:EXP_TYPE: project
:END:
Contributes to: [[id:linked-goal]]
*** TODO Work
:PROPERTIES:
:ID: work
:END:
Depends on: [[id:open]]
Depends on: [[id:done]]
Depends on: [[id:cancelled]]
Depends on: [[id:missing]]
Depends on: [[id:duplicate]]
Depends on: [[id:unknown]]
:LOGBOOK:
- State \"DONE\" from \"TODO\" [2026-01-03 Sat 09:00]
- State \"TODO\" from \"DONE\" [2026-01-03 Sat 15:00]
CLOCK: [2026-01-02 Fri 09:00]--[2026-01-02 Fri 10:00] => 1:00
#+begin_example
- State \"DONE\" [2099-01-01 Thu 00:00]
#+end_example
:END:
#+begin_src text
- State \"DONE\" [2099-01-01 Thu 00:00]
#+end_src
*** TODO Anonymous
:PROPERTIES:
:EXP_KEY: NO-ID
:END:
Depends on: [[id:open]]
Contributes to: [[id:linked-goal]]
",
    );
    vault.write(
        "other.org",
        "\
#+TODO: TODO | DONE CANCELLED
* Linked goal
:PROPERTIES:
:ID: linked-goal
:EXP_TYPE: goal
:END:
* TODO Open
:PROPERTIES:
:ID: open
:END:
* DONE Finished
:PROPERTIES:
:ID: done
:END:
* CANCELLED Cancelled
:PROPERTIES:
:ID: cancelled
:END:
* Unknown
:PROPERTIES:
:ID: unknown
:END:
* TODO Duplicate one
:PROPERTIES:
:ID: duplicate
:END:
* TODO Duplicate two
:PROPERTIES:
:ID: duplicate
:END:
",
    );
    let before = vault.snapshot();
    let output = exp()
        .args(["context", "work", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stdout)
    );
    let payload = parse_json(&output.stdout);
    let data = &payload["data"];
    assert_eq!(data["truncated"], false);
    let ids: Vec<_> = data["goals"]
        .as_array()
        .unwrap()
        .iter()
        .map(|goal| goal["id"].as_str().unwrap())
        .collect();
    assert_eq!(ids, ["linked-goal", "goal"]);
    let blockers: Vec<_> = data["blockers"]
        .as_array()
        .unwrap()
        .iter()
        .map(|blocker| {
            (
                blocker["link"]["target_id"].as_str().unwrap(),
                blocker["status"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        blockers,
        [
            ("open", "open"),
            ("cancelled", "cancelled"),
            ("missing", "missing"),
            ("duplicate", "ambiguous"),
            ("unknown", "unknown")
        ]
    );
    assert_eq!(data["blockers"][0]["node"]["title"], "Open");
    assert!(data["blockers"][3]["node"].is_null());
    let activity = data["recent_activity"].as_array().unwrap();
    assert_eq!(activity.len(), 3);
    assert!(activity[0]["text"].as_str().unwrap().contains("15:00"));
    assert!(activity[1]["text"].as_str().unwrap().contains("09:00"));
    assert!(activity[2]["text"].as_str().unwrap().starts_with("CLOCK:"));
    let anonymous = exp()
        .args(["context", "NO-ID", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert!(anonymous.status.success());
    let anonymous = parse_json(&anonymous.stdout);
    assert!(anonymous["data"]["node"]["id"].is_null());
    assert_eq!(
        anonymous["data"]["blockers"][0]["link"]["target_id"],
        "open"
    );
    assert_eq!(anonymous["data"]["goals"][0]["id"], "linked-goal");
    assert_eq!(
        anonymous["data"]["outgoing_links"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(vault.snapshot(), before);
}

#[test]
fn context_orders_date_only_activity_before_timed_entries_on_the_same_day() {
    let vault = TempVault::new("activity-order");
    vault.write(
        "work.org",
        "\
#+TODO: TODO | DONE
* TODO Work
:PROPERTIES:
:ID: work
:END:
:LOGBOOK:
- State \"DONE\" from \"TODO\" [2026-01-02 Fri 23:00]
- State \"DONE\" from \"TODO\" [2026-01-03 Sat]
- State \"DONE\" from \"TODO\" [2026-01-03 Sat 09:00]
- State \"DONE\" from \"TODO\" [2026-01-03 Sat 15:00]
:END:
",
    );
    let output = exp()
        .args(["context", "work", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "{}",
        String::from_utf8_lossy(&output.stdout)
    );
    let payload = parse_json(&output.stdout);
    let timestamps: Vec<_> = payload["data"]["recent_activity"]
        .as_array()
        .unwrap()
        .iter()
        .map(|activity| activity["timestamp"].as_str().unwrap())
        .collect();
    assert_eq!(
        timestamps,
        [
            "2026-01-03 Sat",
            "2026-01-03 Sat 15:00",
            "2026-01-03 Sat 09:00",
            "2026-01-02 Fri 23:00"
        ]
    );
}

#[test]
fn context_caps_collections_and_unicode_text_and_reports_truncation() {
    let vault = TempVault::new("bounded-context");
    let mut source = format!(
        "* TODO {}\n:PROPERTIES:\n:ID: root\n:END:\n",
        "é".repeat(600)
    );
    for i in 0..25 {
        source.push_str(&format!("Depends on: [[id:missing-{i}]]\n"));
    }
    source.push_str(":LOGBOOK:\n");
    for day in 1..=25 {
        source.push_str(&format!(
            "- State \"DONE\" from \"TODO\" [2026-01-{day:02} 09:00]\n"
        ));
    }
    source.push_str(":END:\n");
    for i in 0..25 {
        source.push_str(&format!(
            "** TODO Child {i}\n:PROPERTIES:\n:ID: child-{i}\n:END:\n"
        ));
    }
    vault.write("large.org", source);
    let output = exp()
        .args(["context", "root", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert!(output.status.success());
    let payload = parse_json(&output.stdout);
    assert_eq!(payload["data"]["truncated"], true);
    assert_eq!(payload["data"]["children"].as_array().unwrap().len(), 20);
    assert_eq!(
        payload["data"]["node"]["title"]
            .as_str()
            .unwrap()
            .chars()
            .count(),
        512
    );
    assert_eq!(payload["data"]["children"][19]["title"], "Child 19");
    assert_eq!(payload["data"]["blockers"].as_array().unwrap().len(), 20);
    assert_eq!(
        payload["data"]["outgoing_links"].as_array().unwrap().len(),
        20
    );
    assert_eq!(
        payload["data"]["recent_activity"].as_array().unwrap().len(),
        20
    );
    assert_eq!(
        payload["data"]["recent_activity"][0]["timestamp"],
        "2026-01-25 09:00"
    );
    assert_eq!(
        payload["data"]["recent_activity"][19]["timestamp"],
        "2026-01-06 09:00"
    );
    let human = exp()
        .args(["context", "root", "--vault"])
        .arg(&vault.0)
        .output()
        .unwrap();
    assert!(
        String::from_utf8(human.stdout)
            .unwrap()
            .contains("Context truncated")
    );
}

#[test]
fn list_and_show_read_vault_and_diagnose_missing_and_ambiguous_selectors() {
    let vault = TempVault::new("list-show");
    vault.write(
        "main.org",
        "\
:PROPERTIES:
:ID: proj-1
:EXP_TYPE: project
:EXP_SCHEMA: 1
:END:
#+TITLE: Alpha Project
#+TODO: TODO ACTIVE | DONE

* ACTIVE [#A] Build parser :rust:
DEADLINE: <2026-12-24 Thu>
:PROPERTIES:
:ID: task-1
:EXP_KEY: ALP-1
:END:
Implement parser spans.

* TODO Duplicate ID first
:PROPERTIES:
:ID: dup-id
:EXP_KEY: DUP-KEY
:END:
",
    );
    vault.write(
        "other.org",
        "\
* TODO Duplicate ID second
:PROPERTIES:
:ID: dup-id
:EXP_KEY: DUP-KEY
:END:
",
    );
    vault.write(
        "ignored/skip.org",
        "\
* TODO Excluded task
:PROPERTIES:
:ID: excluded-1
:EXP_KEY: SKIP-1
:END:
",
    );

    let list_json = exp()
        .args(["list", "--vault"])
        .arg(&vault.0)
        .args(["--exclude", "ignored", "--today", "2026-12-19", "--json"])
        .output()
        .unwrap();
    assert_eq!(list_json.status.code(), Some(0));
    assert!(list_json.stderr.is_empty());
    let payload = parse_json(&list_json.stdout);
    assert_eq!(payload["schema_version"], 1);
    assert_eq!(payload["command"], "list");
    assert_eq!(payload["ok"], true);
    assert_eq!(payload["data"]["today"], "2026-12-19");
    assert_eq!(payload["data"]["count"], 4);
    let ids: Vec<Option<&str>> = payload["data"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|node| node["id"].as_str())
        .collect();
    assert_eq!(
        ids,
        vec![
            Some("proj-1"),
            Some("task-1"),
            Some("dup-id"),
            Some("dup-id")
        ]
    );

    let list_human = exp()
        .args(["list", "--vault"])
        .arg(&vault.0)
        .args(["--exclude", "ignored"])
        .output()
        .unwrap();
    assert_eq!(list_human.status.code(), Some(0));
    let human_text = String::from_utf8(list_human.stdout).unwrap();
    assert!(human_text.contains("ALP-1  ACTIVE  task  Build parser  (main.org:9)"));
    assert!(!human_text.contains("SKIP-1"));

    for selector in ["task-1", "ALP-1"] {
        let show_json = exp()
            .args(["show", selector, "--vault"])
            .arg(&vault.0)
            .args(["--exclude", "ignored", "--json"])
            .output()
            .unwrap();
        assert_eq!(show_json.status.code(), Some(0));
        assert!(show_json.stderr.is_empty());
        let payload = parse_json(&show_json.stdout);
        assert_eq!(payload["command"], "show");
        assert_eq!(payload["ok"], true);
        assert_eq!(payload["data"]["node"]["id"], "task-1");
        assert_eq!(payload["data"]["node"]["exp_key"], "ALP-1");
        assert_eq!(payload["data"]["node"]["title"], "Build parser");
        assert_eq!(payload["data"]["node"]["keyword"], "ACTIVE");
        assert_eq!(payload["data"]["node"]["is_terminal"], false);
        assert_eq!(payload["data"]["node"]["priority"], "A");
        assert_eq!(payload["data"]["node"]["tags"], serde_json::json!(["rust"]));
    }

    let show_human = exp()
        .args(["show", "ALP-1", "--vault"])
        .arg(&vault.0)
        .output()
        .unwrap();
    assert_eq!(show_human.status.code(), Some(0));
    let show_text = String::from_utf8(show_human.stdout).unwrap();
    assert!(show_text.contains("Title: Build parser"));
    assert!(show_text.contains("State: ACTIVE (open)"));
    assert!(show_text.contains("Key: ALP-1"));
    assert!(show_text.contains("ID: task-1"));
    assert!(show_text.contains("Tags: rust"));

    let missing = exp()
        .args(["show", "NOPE-99", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert_eq!(missing.status.code(), Some(3));
    assert!(missing.stderr.is_empty());
    let payload = parse_json(&missing.stdout);
    assert_eq!(payload["command"], "show");
    assert_eq!(payload["ok"], false);
    assert_eq!(payload["error"]["code"], "validation_error");
    assert_eq!(payload["error"]["exit_code"], 3);

    for duplicate in ["dup-id", "DUP-KEY"] {
        let ambiguous = exp()
            .args(["show", duplicate, "--vault"])
            .arg(&vault.0)
            .arg("--json")
            .output()
            .unwrap();
        assert_eq!(ambiguous.status.code(), Some(3));
        assert!(ambiguous.stderr.is_empty());
        let payload = parse_json(&ambiguous.stdout);
        assert_eq!(payload["command"], "show");
        assert_eq!(payload["ok"], false);
        assert_eq!(payload["error"]["code"], "validation_error");
        let message = payload["error"]["message"].as_str().unwrap();
        assert!(message.contains("main.org:17"), "{message}");
        assert!(message.contains("other.org:1"), "{message}");
    }
}

#[test]
fn search_and_query_support_fts_filters_relative_dates_grouping_and_diagnostics() {
    let vault = TempVault::new("search-query");
    vault.write(
        "work.org",
        "\
#+TODO: TODO ACTIVE | DONE

* TODO [#A] Ship offline index :rust:cli:
DEADLINE: <2026-12-22 Tue>
:PROPERTIES:
:ID: n1
:EXP_KEY: Q-1
:END:
Full-text SQLite FTS5 search works offline.

* ACTIVE [#B] Polish board view :gui:
DEADLINE: <2026-12-28 Mon>
:PROPERTIES:
:ID: n2
:EXP_KEY: Q-2
:END:

* DONE Old migration :ARCHIVE:
:PROPERTIES:
:ID: n3
:EXP_KEY: Q-3
:END:

* Plain reference note
:PROPERTIES:
:ID: n4
:EXP_TYPE: note
:END:
",
    );

    let search_json = exp()
        .args(["search", "FTS5", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert_eq!(search_json.status.code(), Some(0));
    assert!(search_json.stderr.is_empty());
    let payload = parse_json(&search_json.stdout);
    assert_eq!(payload["command"], "search");
    assert_eq!(payload["ok"], true);
    assert_eq!(payload["data"]["count"], 1);
    assert_eq!(payload["data"]["nodes"][0]["exp_key"], "Q-1");

    let search_human = exp()
        .args(["search", "FTS5", "--vault"])
        .arg(&vault.0)
        .output()
        .unwrap();
    assert_eq!(search_human.status.code(), Some(0));
    assert!(
        String::from_utf8(search_human.stdout)
            .unwrap()
            .contains("Q-1  TODO  task  Ship offline index")
    );

    let query_due = exp()
        .args([
            "query",
            "kind:task deadline:+3d archived:false",
            "--today",
            "2026-12-20",
            "--vault",
        ])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert_eq!(query_due.status.code(), Some(0));
    assert!(query_due.stderr.is_empty());
    let payload = parse_json(&query_due.stdout);
    assert_eq!(payload["command"], "query");
    assert_eq!(payload["ok"], true);
    assert_eq!(payload["data"]["today"], "2026-12-20");
    assert_eq!(payload["data"]["grouped"], false);
    assert_eq!(payload["data"]["count"], 1);
    assert_eq!(payload["data"]["nodes"][0]["exp_key"], "Q-1");

    let query_grouped = exp()
        .args(["query", "archived:false group:state", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert_eq!(query_grouped.status.code(), Some(0));
    let payload = parse_json(&query_grouped.stdout);
    assert_eq!(payload["data"]["grouped"], true);
    assert_eq!(payload["data"]["count"], 3);
    let group_labels: Vec<&str> = payload["data"]["groups"]
        .as_array()
        .unwrap()
        .iter()
        .map(|group| group["label"].as_str().unwrap())
        .collect();
    assert_eq!(group_labels, vec!["ACTIVE", "TODO", "(none)"]);

    let query_grouped_human = exp()
        .args(["query", "archived:false group:state", "--vault"])
        .arg(&vault.0)
        .output()
        .unwrap();
    assert_eq!(query_grouped_human.status.code(), Some(0));
    let grouped_text = String::from_utf8(query_grouped_human.stdout).unwrap();
    assert!(grouped_text.contains("[ACTIVE] (1)"));
    assert!(grouped_text.contains("[TODO] (1)"));
    assert!(grouped_text.contains("[(none)] (1)"));

    let bad_query = exp()
        .args(["query", "bogus:value", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert_eq!(bad_query.status.code(), Some(3));
    assert!(bad_query.stderr.is_empty());
    let payload = parse_json(&bad_query.stdout);
    assert_eq!(payload["command"], "query");
    assert_eq!(payload["ok"], false);
    assert_eq!(payload["error"]["code"], "validation_error");
    assert_eq!(payload["error"]["exit_code"], 3);
    assert!(
        payload["error"]["message"]
            .as_str()
            .unwrap()
            .contains("unknown")
    );

    let bad_date = exp()
        .args(["query", "", "--today", "2026-02-29", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert_eq!(bad_date.status.code(), Some(3));
    let payload = parse_json(&bad_date.stdout);
    assert_eq!(payload["error"]["code"], "validation_error");
}

#[test]
fn query_supports_grouped_filters_closed_windows_and_clear_diagnostics() {
    let vault = TempVault::new("query-grouped");
    vault.write(
        "tasks.org",
        "\
#+TODO: TODO ACTIVE | DONE

* TODO Alpha :work:
CLOSED: [2026-12-19 Sat]
:PROPERTIES:
:ID: alpha
:END:

* ACTIVE Beta :work:
CLOSED: [2026-12-17 Thu]
:PROPERTIES:
:ID: beta
:END:

* DONE Gamma :home:
CLOSED: [2026-12-25 Fri]
:PROPERTIES:
:ID: gamma
:END:
",
    );

    let grouped = exp()
        .args([
            "query",
            "filter:(closed:today OR state:ACTIVE) archived:false sort:title",
            "--today",
            "2026-12-19",
            "--vault",
        ])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert_eq!(grouped.status.code(), Some(0));
    assert!(grouped.stderr.is_empty());
    let payload = parse_json(&grouped.stdout);
    assert_eq!(payload["data"]["count"], 2);
    assert_eq!(payload["data"]["nodes"][0]["title"], "Alpha");
    assert_eq!(payload["data"]["nodes"][1]["title"], "Beta");

    for (query, title) in [
        ("closed:-7d", "Beta"),
        ("closed:+7d", "Gamma"),
        ("filter:(NOT closed:today) archived:false tag:work", "Beta"),
    ] {
        let output = exp()
            .args(["query", query, "--today", "2026-12-19", "--vault"])
            .arg(&vault.0)
            .arg("--json")
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(0), "query: {query}");
        let payload = parse_json(&output.stdout);
        assert_eq!(payload["data"]["count"], 1, "query: {query}");
        assert_eq!(
            payload["data"]["nodes"][0]["title"], title,
            "query: {query}"
        );
    }

    for (query, expected_message) in [
        ("filter:(state:TODO OR)", "missing filter operand"),
        ("filter:(group:state)", "not allowed inside a filter group"),
        ("filter:state:TODO", "expected '('"),
        ("filter:(state:TODO", "unclosed filter group"),
    ] {
        let output = exp()
            .args(["query", query, "--vault"])
            .arg(&vault.0)
            .arg("--json")
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(3), "query: {query}");
        assert!(output.stderr.is_empty(), "query: {query}");
        let payload = parse_json(&output.stdout);
        assert_eq!(
            payload["error"]["code"], "validation_error",
            "query: {query}"
        );
        assert_eq!(payload["error"]["exit_code"], 3, "query: {query}");
        let message = payload["error"]["message"].as_str().unwrap();
        assert!(
            message.contains(expected_message),
            "query: {query}, message: {message}"
        );
    }
}

#[test]
fn summary_and_context_work_across_files_and_backlog_copy_without_modifying_vault() {
    let vault = TempVault::new("summary-context");
    vault.write(
        "project.org",
        "\
:PROPERTIES:
:ID: proj-demo
:EXP_KEY: DEMO
:EXP_TYPE: project
:EXP_SCHEMA: 1
:END:
#+TITLE: Demo Project
#+TODO: TODO ACTIVE | DONE

* Core Engine
:PROPERTIES:
:ID: epic-core
:EXP_KEY: DEMO-E1
:EXP_TYPE: epic
:END:

** DONE Design schema
:PROPERTIES:
:ID: task-a
:EXP_KEY: DEMO-1
:EXP_RANK: a1
:END:

** TODO Build runtime
:PROPERTIES:
:ID: task-b
:EXP_KEY: DEMO-2
:EXP_RANK: b2
:END:
Depends on: [[id:task-a][Design schema]]
Related to: [[id:task-ext][External task]]
",
    );
    vault.write(
        "external.org",
        "\
:PROPERTIES:
:EXP_SCHEMA: 1
:END:
#+TODO: TODO | DONE

* TODO External follow-up
:PROPERTIES:
:ID: task-ext
:EXP_KEY: DEMO-3
:EXP_PARENT: epic-core
:EXP_RANK: a0
:END:
Depends on: [[id:task-b][Build runtime]]
",
    );
    vault.write("TODO.org", include_bytes!("../../../TODO.org"));
    let before = vault.snapshot();

    let summary_all = exp()
        .args(["summary", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert_eq!(summary_all.status.code(), Some(0));
    assert!(summary_all.stderr.is_empty());
    let payload = parse_json(&summary_all.stdout);
    assert_eq!(payload["command"], "summary");
    assert_eq!(payload["ok"], true);
    assert_eq!(payload["data"]["files"], 3);
    let project_titles: Vec<&str> = payload["data"]["projects"]
        .as_array()
        .unwrap()
        .iter()
        .map(|project| project["title"].as_str().unwrap())
        .collect();
    assert_eq!(project_titles, vec!["Exponential backlog", "Demo Project"]);

    let summary_demo = exp()
        .args(["summary", "DEMO", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert_eq!(summary_demo.status.code(), Some(0));
    let payload = parse_json(&summary_demo.stdout);
    assert_eq!(payload["data"]["target"], "DEMO");
    assert_eq!(payload["data"]["totals"]["total"], 4);
    assert_eq!(payload["data"]["totals"]["open"], 2);
    assert_eq!(payload["data"]["totals"]["terminal"], 1);
    assert_eq!(payload["data"]["totals"]["without_state"], 1);
    assert_eq!(
        payload["data"]["totals"]["by_kind"],
        serde_json::json!({"epic": 1, "task": 3})
    );
    let epic = &payload["data"]["projects"][0]["epics"][0];
    assert_eq!(epic["exp_key"], "DEMO-E1");
    assert_eq!(epic["counts"]["total"], 3);
    assert_eq!(epic["counts"]["open"], 2);
    assert_eq!(epic["counts"]["terminal"], 1);

    let summary_human = exp()
        .args(["summary", "DEMO", "--vault"])
        .arg(&vault.0)
        .output()
        .unwrap();
    assert_eq!(summary_human.status.code(), Some(0));
    let summary_text = String::from_utf8(summary_human.stdout).unwrap();
    assert!(summary_text.contains("Project: Demo Project [DEMO]"));
    assert!(summary_text.contains("Core Engine (3 total: 2 open, 1 terminal)"));

    let non_project = exp()
        .args(["summary", "DEMO-1", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert_eq!(non_project.status.code(), Some(3));
    assert_eq!(
        parse_json(&non_project.stdout)["error"]["code"],
        "validation_error"
    );

    let epic_context = exp()
        .args(["context", "DEMO-E1", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert_eq!(epic_context.status.code(), Some(0));
    let payload = parse_json(&epic_context.stdout);
    assert_eq!(payload["command"], "context");
    assert_eq!(payload["ok"], true);
    assert_eq!(payload["data"]["ancestors"][0]["exp_key"], "DEMO");
    let child_keys: Vec<&str> = payload["data"]["children"]
        .as_array()
        .unwrap()
        .iter()
        .map(|node| node["exp_key"].as_str().unwrap())
        .collect();
    assert_eq!(child_keys, vec!["DEMO-3", "DEMO-1", "DEMO-2"]);

    let task_context = exp()
        .args(["context", "DEMO-2", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert_eq!(task_context.status.code(), Some(0));
    let payload = parse_json(&task_context.stdout);
    let ancestor_keys: Vec<&str> = payload["data"]["ancestors"]
        .as_array()
        .unwrap()
        .iter()
        .map(|node| node["exp_key"].as_str().unwrap())
        .collect();
    assert_eq!(ancestor_keys, vec!["DEMO-E1", "DEMO"]);
    assert_eq!(
        payload["data"]["outgoing_links"].as_array().unwrap().len(),
        2
    );
    assert_eq!(
        payload["data"]["outgoing_links"][0]["relationship"],
        "depends_on"
    );
    assert_eq!(
        payload["data"]["outgoing_links"][0]["target_exp_key"],
        "DEMO-1"
    );
    assert_eq!(
        payload["data"]["outgoing_links"][1]["relationship"],
        "related_to"
    );
    assert_eq!(
        payload["data"]["outgoing_links"][1]["target_exp_key"],
        "DEMO-3"
    );
    assert_eq!(payload["data"]["backlinks"].as_array().unwrap().len(), 1);
    assert_eq!(
        payload["data"]["backlinks"][0]["relationship"],
        "depends_on"
    );
    assert_eq!(payload["data"]["backlinks"][0]["source_exp_key"], "DEMO-3");

    let backlog_context_human = exp()
        .args(["context", "CLI-2", "--vault"])
        .arg(&vault.0)
        .output()
        .unwrap();
    assert_eq!(backlog_context_human.status.code(), Some(0));
    let context_text = String::from_utf8(backlog_context_human.stdout).unwrap();
    assert!(context_text.contains("Key: CLI-2"));
    assert!(context_text.contains("Standalone CLI"));
    assert!(context_text.contains("depends_on -> CLI-1"));
    assert!(context_text.contains("depends_on <- FIX-1"));

    assert_eq!(vault.snapshot(), before);
}
