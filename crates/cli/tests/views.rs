#![cfg(unix)]

use std::{
    fs,
    os::unix::fs::PermissionsExt,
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
            "exp-views-{label}-{}-{nonce}-{seq}",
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
        let _ = fs::set_permissions(&self.0, fs::Permissions::from_mode(0o755));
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

fn definition(label: &str, id: &str) -> String {
    format!(
        "** {label}\n:PROPERTIES:\n:ID: {id}\n:EXP_TYPE: note\n:EXP_VIEW_SCOPE: tasks\n:EXP_VIEW_QUERY: kind:task archived:false\n:EXP_VIEW_LAYOUT: list\n:EXP_VIEW_GROUPING: none\n:EXP_VIEW_ORDERING: title\n:EXP_VIEW_DIRECTION: asc\n:EXP_VIEW_DISPLAY: priority,deadline\n:END:\n"
    )
}

#[test]
fn views_reads_valid_definitions_reports_malformed_locations_and_never_writes() {
    let vault = TempVault::new("list");
    let malformed = concat!(
        "** Broken\n",
        ":PROPERTIES:\n",
        ":ID: broken\n",
        ":EXP_VIEW_SCOPE: everything\n",
        ":EXP_VIEW_QUERY: kind:task\n",
        ":EXP_VIEW_LAYOUT: list\n",
        ":EXP_VIEW_GROUPING: none\n",
        ":EXP_VIEW_ORDERING: title\n",
        ":EXP_VIEW_DIRECTION: asc\n",
        ":EXP_VIEW_DISPLAY: priority\n",
        ":END:\n",
    );
    let valid_second = concat!(
        "** Projects roadmap\n",
        ":PROPERTIES:\n",
        ":ID: view-roadmap\n",
        ":EXP_VIEW_SCOPE: projects\n",
        ":EXP_VIEW_QUERY: kind:project archived:false\n",
        ":EXP_VIEW_LAYOUT: timeline\n",
        ":EXP_VIEW_GROUPING: goal\n",
        ":EXP_VIEW_ORDERING: manual\n",
        ":EXP_VIEW_DISPLAY: id,project,deadline\n",
        ":EXP_VIEW_ZOOM: quarter\n",
        ":END:\n",
    );
    let source = format!(
        "#+TITLE: Saved views\n* Views :exp-views:\n{}{malformed}{valid_second}",
        definition("This week", "view-this-week")
    );
    vault.write("views.org", &source);
    vault.write(
        "notes.org",
        "* TODO Task\n:PROPERTIES:\n:ID: task-1\n:END:\n",
    );
    let before = vault.snapshot();
    fs::set_permissions(&vault.0, fs::Permissions::from_mode(0o555)).unwrap();

    let output = exp()
        .args(["views", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert!(output.status.success());
    assert!(
        output.stderr.is_empty(),
        "{}",
        String::from_utf8_lossy(&output.stderr)
    );
    let payload = parse_json(&output.stdout);
    assert_eq!(payload["schema_version"], 1);
    assert_eq!(payload["command"], "views");
    assert_eq!(payload["ok"], true);
    assert_eq!(payload["data"]["vault"], vault.0.display().to_string());
    assert_eq!(payload["data"]["count"], 2);
    let views = payload["data"]["views"].as_array().unwrap();
    assert_eq!(views.len(), 2);
    assert_eq!(views[0]["path"], "views.org");
    assert_eq!(views[0]["id"], "view-this-week");
    assert_eq!(views[0]["label"], "This week");
    assert_eq!(views[0]["scope"], "tasks");
    assert_eq!(views[0]["query"], "kind:task archived:false");
    assert_eq!(views[0]["layout"], "list");
    assert_eq!(views[0]["grouping"], "none");
    assert_eq!(views[0]["subgrouping"], "none");
    assert_eq!(views[0]["ordering"], "title");
    assert_eq!(views[0]["direction"], "asc");
    assert_eq!(
        views[0]["display_properties"],
        serde_json::json!(["priority", "deadline"])
    );
    assert_eq!(views[0]["nested_subtasks"], false);
    assert_eq!(views[0]["show_empty"], false);
    assert_eq!(views[0]["completed_window"], "all");
    assert_eq!(views[0]["hidden_columns"], serde_json::json!([]));
    assert!(views[0].get("timeline_zoom").is_none());
    assert_eq!(views[1]["id"], "view-roadmap");
    assert_eq!(views[1]["scope"], "projects");
    assert_eq!(views[1]["layout"], "timeline");
    assert_eq!(views[1]["ordering"], "manual");
    assert_eq!(views[1]["direction"], "asc");
    assert_eq!(views[1]["timeline_zoom"], "quarter");

    let diagnostics = payload["data"]["diagnostics"].as_array().unwrap();
    assert_eq!(diagnostics.len(), 1);
    let broken_line = source[..source.find("everything").unwrap()]
        .bytes()
        .filter(|&byte| byte == b'\n')
        .count()
        + 1;
    assert_eq!(diagnostics[0]["path"], "views.org");
    assert_eq!(diagnostics[0]["line"], broken_line);
    assert_eq!(
        diagnostics[0]["message"],
        "invalid EXP_VIEW_SCOPE value \"everything\" (expected tasks or projects)"
    );
    let byte_start = diagnostics[0]["byte_start"].as_u64().unwrap() as usize;
    let byte_end = diagnostics[0]["byte_end"].as_u64().unwrap() as usize;
    assert_eq!(&source[byte_start..byte_end], "everything");

    let human = exp()
        .args(["views", "--vault"])
        .arg(&vault.0)
        .output()
        .unwrap();
    assert!(human.status.success());
    let human = String::from_utf8(human.stdout).unwrap();
    assert!(human.contains(&format!(
        "views.org:{}: This week [view-this-week] (tasks, list) kind:task archived:false\n",
        views[0]["line"].as_u64().unwrap()
    )));
    assert!(human.contains(&format!(
        "views.org:{broken_line}: invalid EXP_VIEW_SCOPE value \"everything\""
    )));

    let diagnose = exp()
        .args(["diagnose", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert!(diagnose.status.success());
    let diagnose = parse_json(&diagnose.stdout);
    let reported = diagnose["data"]["diagnostics"].as_array().unwrap();
    assert!(
        reported
            .iter()
            .any(|diagnostic| diagnostic["path"] == "views.org"
                && diagnostic["line"] == broken_line
                && diagnostic["message"]
                    == "invalid EXP_VIEW_SCOPE value \"everything\" (expected tasks or projects)")
    );

    assert_eq!(vault.snapshot(), before);
}

#[test]
fn views_reports_malformed_property_drawer_lines_without_missing_drawer_noise() {
    let vault = TempVault::new("malformed-drawer");
    let source = format!(
        "#+TITLE: Saved views\n* Views :exp-views:\n{}** Broken drawer\n:PROPERTIES:\n:ID: broken\n:EXP_VIEW_SCOPE tasks\n:END:\n",
        definition("Good", "good")
    );
    vault.write("views.org", &source);
    let before = vault.snapshot();

    let output = exp()
        .args(["views", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert!(output.status.success());
    let payload = parse_json(&output.stdout);
    assert_eq!(payload["data"]["count"], 1);
    assert_eq!(payload["data"]["views"][0]["id"], "good");
    let diagnostics = payload["data"]["diagnostics"].as_array().unwrap();
    assert_eq!(diagnostics.len(), 1, "{diagnostics:?}");
    let malformed_line = source[..source.find(":EXP_VIEW_SCOPE tasks").unwrap()]
        .bytes()
        .filter(|&byte| byte == b'\n')
        .count()
        + 1;
    assert_eq!(diagnostics[0]["path"], "views.org");
    assert_eq!(diagnostics[0]["line"], malformed_line);
    assert_eq!(
        diagnostics[0]["message"],
        "malformed managed property syntax"
    );
    let byte_start = diagnostics[0]["byte_start"].as_u64().unwrap() as usize;
    let byte_end = diagnostics[0]["byte_end"].as_u64().unwrap() as usize;
    assert_eq!(&source[byte_start..byte_end], ":EXP_VIEW_SCOPE tasks");

    let diagnose = exp()
        .args(["diagnose", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert!(diagnose.status.success());
    let diagnose = parse_json(&diagnose.stdout);
    let reported = diagnose["data"]["diagnostics"].as_array().unwrap();
    assert_eq!(
        reported
            .iter()
            .filter(|diagnostic| diagnostic["message"] == "malformed managed property syntax")
            .count(),
        1
    );
    assert!(!reported.iter().any(|diagnostic| {
        diagnostic["message"]
            .as_str()
            .is_some_and(|message| message.contains("requires a property drawer"))
    }));
    assert_eq!(vault.snapshot(), before);
}

#[test]
fn views_excludes_ids_that_collide_with_non_view_vault_nodes() {
    let vault = TempVault::new("collision");
    vault.write(
        "views.org",
        format!(
            "#+TITLE: Saved views\n* Views :exp-views:\n{}{}",
            definition("Colliding", "shared"),
            definition("Unique", "view-only")
        ),
    );
    vault.write(
        "tasks.org",
        "#+TODO: TODO | DONE\n* TODO Task\n:PROPERTIES:\n:ID: shared\n:END:\n",
    );
    let before = vault.snapshot();

    let output = exp()
        .args(["views", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert!(output.status.success());
    let payload = parse_json(&output.stdout);
    assert_eq!(payload["data"]["count"], 1);
    assert_eq!(payload["data"]["views"][0]["id"], "view-only");
    let diagnostics = payload["data"]["diagnostics"].as_array().unwrap();
    let duplicate_locations: Vec<_> = diagnostics
        .iter()
        .filter(|diagnostic| diagnostic["message"] == "duplicate ID \"shared\" (2 locations)")
        .map(|diagnostic| diagnostic["path"].as_str().unwrap())
        .collect();
    assert_eq!(duplicate_locations, ["tasks.org", "views.org"]);

    let diagnose = exp()
        .args(["diagnose", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert!(diagnose.status.success());
    let diagnose = parse_json(&diagnose.stdout);
    let reported = diagnose["data"]["diagnostics"].as_array().unwrap();
    assert_eq!(
        reported
            .iter()
            .filter(|diagnostic| diagnostic["message"] == "duplicate ID \"shared\" (2 locations)")
            .count(),
        2
    );
    assert_eq!(vault.snapshot(), before);
}

#[test]
fn views_excludes_duplicate_ids_and_labels_and_sorts_deterministically() {
    let vault = TempVault::new("duplicates");
    vault.write(
        "b.org",
        format!(
            "#+TITLE: More views\n* Views :exp-views:\n{}{}",
            definition("Same", "shared-id"),
            definition("Unique B", "b-only")
        ),
    );
    vault.write(
        "a.org",
        format!(
            "#+TITLE: Views\n* Views :exp-views:\n{}{}{}",
            definition("Other", "shared-id"),
            definition("Case", "case-1"),
            definition("case", "case-2")
        ),
    );
    let before = vault.snapshot();
    let output = exp()
        .args(["views", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert!(output.status.success());
    let payload = parse_json(&output.stdout);
    let views = payload["data"]["views"].as_array().unwrap();
    assert_eq!(views.len(), 1);
    assert_eq!(views[0]["path"], "b.org");
    assert_eq!(views[0]["id"], "b-only");
    assert_eq!(views[0]["label"], "Unique B");
    let diagnostics = payload["data"]["diagnostics"].as_array().unwrap();
    let duplicate_ids: Vec<_> = diagnostics
        .iter()
        .filter(|diagnostic| {
            diagnostic["message"]
                .as_str()
                .is_some_and(|message| message.starts_with("duplicate ID "))
        })
        .collect();
    assert_eq!(duplicate_ids.len(), 2);
    assert_eq!(duplicate_ids[0]["path"], "a.org");
    assert_eq!(duplicate_ids[1]["path"], "b.org");
    assert_eq!(
        duplicate_ids[0]["message"],
        "duplicate ID \"shared-id\" (2 locations)"
    );
    let duplicate_labels: Vec<_> = diagnostics
        .iter()
        .filter(|diagnostic| {
            diagnostic["message"]
                .as_str()
                .is_some_and(|message| message.starts_with("duplicate saved view label "))
        })
        .collect();
    assert_eq!(duplicate_labels.len(), 2);
    assert_eq!(duplicate_labels[0]["path"], "a.org");
    assert_eq!(
        duplicate_labels[0]["message"],
        "duplicate saved view label \"Case\" (2 locations)"
    );
    assert_eq!(vault.snapshot(), before);
}

#[test]
fn views_are_inert_notes_not_tasks_and_untagged_notes_are_ignored() {
    let vault = TempVault::new("inert");
    vault.write(
        "views.org",
        format!(
            "#+TITLE: Saved views\n* Views :exp-views:\n{}",
            definition("Portable", "portable")
        ),
    );
    vault.write(
        "plain.org",
        "#+TITLE: Notes\n* Plain note\n:PROPERTIES:\n:EXP_VIEW_SCOPE: tasks\n:END:\n",
    );
    let views = exp()
        .args(["views", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert!(views.status.success());
    let views = parse_json(&views.stdout);
    assert_eq!(views["data"]["count"], 1);
    assert_eq!(views["data"]["views"][0]["id"], "portable");

    let query = exp()
        .args(["query", "kind:task", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert!(query.status.success());
    let query = parse_json(&query.stdout);
    assert_eq!(query["data"]["count"], 0);

    let list = exp()
        .args(["list", "--vault"])
        .arg(&vault.0)
        .arg("--json")
        .output()
        .unwrap();
    assert!(list.status.success());
    let list = parse_json(&list.stdout);
    let kinds: Vec<&str> = list["data"]["nodes"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|node| node["id"] == "portable")
        .map(|node| node["kind"].as_str().unwrap())
        .collect();
    assert_eq!(kinds, ["note"]);
}
