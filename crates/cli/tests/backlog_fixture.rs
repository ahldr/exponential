use std::{
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use serde_json::Value;

const TODO_ORG_BYTES: &[u8] = include_bytes!("../../../TODO.org");
const PROJECT_ID: &str = "01a28f40-cd25-772e-888b-3074c4ccb98c";
const CORE_1_ID: &str = "01a28f40-cd26-7769-b37d-4f8fe6964db1";
const IDX_1_ID: &str = "01a28f40-cd26-7769-b37d-4f9fabad5cc3";
const CLI_2_ID: &str = "01a28f40-cd26-7769-b37d-4fa8f36b5966";
const FIX_1_ID: &str = "01a28f40-cd26-7769-b37d-4f8b6913302a";
const FIX_2_ID: &str = "01a28f40-cd26-7769-b37d-4f8cdc76359c";
const FIX_3_ID: &str = "01a28f40-cd26-7769-b37d-4f8d93f5eeea";
const DOGFOOD_EPIC_ID: &str = "01a28f40-cd26-7769-b37d-4f88fd963a78";

static COUNTER: AtomicU64 = AtomicU64::new(0);

struct TempBacklogVault(PathBuf);

impl TempBacklogVault {
    fn new() -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "exp-backlog-fixture-{}-{nonce}-{seq}",
            std::process::id()
        ));
        fs::create_dir(&path).unwrap();
        fs::write(path.join("TODO.org"), TODO_ORG_BYTES).unwrap();
        Self(path)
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

impl Drop for TempBacklogVault {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn run_exp_json(vault: &Path, args: &[&str], expected_command: &str) -> Value {
    let output = Command::new(env!("CARGO_BIN_EXE_exp"))
        .args(args)
        .arg("--vault")
        .arg(vault)
        .arg("--json")
        .output()
        .unwrap();
    assert_eq!(
        output.status.code(),
        Some(0),
        "command {args:?} failed: stdout={}, stderr={}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(
        output.stderr.is_empty(),
        "unexpected stderr for {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let payload: Value = serde_json::from_slice(&output.stdout).unwrap_or_else(|error| {
        panic!(
            "invalid JSON for {args:?}: {error}: {}",
            String::from_utf8_lossy(&output.stdout)
        )
    });
    assert_eq!(payload["schema_version"], 1);
    assert_eq!(payload["command"], expected_command);
    assert_eq!(payload["ok"], true);
    payload
}

fn assert_consistent_counts(counts: &Value) {
    let total = counts["total"].as_u64().unwrap();
    let open = counts["open"].as_u64().unwrap();
    let terminal = counts["terminal"].as_u64().unwrap();
    let without_state = counts["without_state"].as_u64().unwrap();
    assert_eq!(total, open + terminal + without_state);

    let kind_sum: u64 = counts["by_kind"]
        .as_object()
        .unwrap()
        .values()
        .map(|value| value.as_u64().unwrap())
        .sum();
    assert_eq!(kind_sum, total);

    let keyword_sum: u64 = counts["by_keyword"]
        .as_object()
        .unwrap()
        .values()
        .map(|value| value.as_u64().unwrap())
        .sum();
    assert_eq!(keyword_sum, open + terminal);
}

#[test]
fn backlog_fixture_end_to_end_cli_commands_preserve_copy() {
    let vault = TempBacklogVault::new();
    let before = vault.snapshot();
    assert_eq!(
        before,
        vec![(PathBuf::from("TODO.org"), TODO_ORG_BYTES.to_vec())]
    );

    let files_payload = run_exp_json(&vault.0, &["files"], "files");
    assert_eq!(
        files_payload["data"]["files"],
        serde_json::json!(["TODO.org"])
    );

    let summary_payload = run_exp_json(&vault.0, &["summary"], "summary");
    assert_eq!(summary_payload["data"]["files"], 1);
    assert_consistent_counts(&summary_payload["data"]["totals"]);
    let projects = summary_payload["data"]["projects"].as_array().unwrap();
    assert_eq!(projects.len(), 1);
    let project = &projects[0];
    assert_eq!(project["id"], PROJECT_ID);
    assert_eq!(project["title"], "Exponential backlog");
    assert_consistent_counts(&project["counts"]);
    assert_eq!(
        summary_payload["data"]["totals"]["total"].as_u64().unwrap(),
        project["counts"]["total"].as_u64().unwrap() + 1
    );

    let summary_epics = project["epics"].as_array().unwrap();
    assert!(!summary_epics.is_empty());
    let mut summary_epic_refs: Vec<(String, String)> = summary_epics
        .iter()
        .map(|epic| {
            assert_consistent_counts(&epic["counts"]);
            (
                epic["id"].as_str().unwrap().to_owned(),
                epic["title"].as_str().unwrap().to_owned(),
            )
        })
        .collect();
    summary_epic_refs.sort();

    for expected_epic in [
        "Determine the canonical Org-mode schema",
        "Dogfood the backlog",
        "Domain model and commands",
        "Org parsing and editing",
        "Local index and search",
        "Standalone CLI",
    ] {
        assert!(
            summary_epic_refs
                .iter()
                .any(|(_, title)| title == expected_epic),
            "missing expected epic {expected_epic:?} in summary"
        );
    }

    let show_by_key = run_exp_json(&vault.0, &["show", "CORE-1"], "show");
    let show_by_id = run_exp_json(&vault.0, &["show", CORE_1_ID], "show");
    assert_eq!(show_by_key["data"]["node"], show_by_id["data"]["node"]);
    assert_eq!(show_by_key["data"]["node"]["exp_key"], "CORE-1");
    assert_eq!(show_by_key["data"]["node"]["id"], CORE_1_ID);
    assert_eq!(show_by_key["data"]["node"]["kind"], "task");
    assert_eq!(show_by_key["data"]["node"]["keyword"], "DONE");
    assert_eq!(show_by_key["data"]["node"]["is_terminal"], true);

    let epic_query = run_exp_json(&vault.0, &["query", "kind:epic"], "query");
    assert_eq!(epic_query["data"]["grouped"], false);
    let queried_epics = epic_query["data"]["nodes"].as_array().unwrap();
    assert_eq!(epic_query["data"]["count"], queried_epics.len());
    let mut queried_epic_refs: Vec<(String, String)> = queried_epics
        .iter()
        .map(|node| {
            assert_eq!(node["kind"], "epic");
            (
                node["id"].as_str().unwrap().to_owned(),
                node["title"].as_str().unwrap().to_owned(),
            )
        })
        .collect();
    queried_epic_refs.sort();
    assert_eq!(queried_epic_refs, summary_epic_refs);

    let done_query = run_exp_json(&vault.0, &["query", "kind:task state:DONE"], "query");
    assert_eq!(done_query["data"]["grouped"], false);
    let done_tasks = done_query["data"]["nodes"].as_array().unwrap();
    assert_eq!(done_query["data"]["count"], done_tasks.len());
    assert!(!done_tasks.is_empty());
    for task in done_tasks {
        assert_eq!(task["kind"], "task");
        assert_eq!(task["keyword"], "DONE");
        assert_eq!(task["is_terminal"], true);
    }
    assert!(
        done_tasks
            .iter()
            .any(|task| task["exp_key"] == "CORE-1" && task["id"] == CORE_1_ID)
    );

    let search_payload = run_exp_json(&vault.0, &["search", "SQLite"], "search");
    let search_nodes = search_payload["data"]["nodes"].as_array().unwrap();
    assert_eq!(search_payload["data"]["count"], search_nodes.len());
    assert!(
        search_nodes
            .iter()
            .any(|node| node["exp_key"] == "IDX-1" && node["id"] == IDX_1_ID)
    );

    let context_payload = run_exp_json(&vault.0, &["context", "FIX-1"], "context");
    assert_eq!(context_payload["data"]["node"]["exp_key"], "FIX-1");
    assert_eq!(context_payload["data"]["node"]["id"], FIX_1_ID);

    let ancestors = context_payload["data"]["ancestors"].as_array().unwrap();
    assert_eq!(ancestors.len(), 2);
    assert_eq!(ancestors[0]["id"], DOGFOOD_EPIC_ID);
    assert_eq!(ancestors[0]["title"], "Dogfood the backlog");
    assert_eq!(ancestors[0]["kind"], "epic");
    assert_eq!(ancestors[1]["id"], PROJECT_ID);
    assert_eq!(ancestors[1]["title"], "Exponential backlog");
    assert_eq!(ancestors[1]["kind"], "project");

    let outgoing = context_payload["data"]["outgoing_links"]
        .as_array()
        .unwrap();
    assert!(outgoing.iter().any(|link| {
        link["relationship"] == "depends_on"
            && link["target_exp_key"] == "CLI-2"
            && link["target_id"] == CLI_2_ID
    }));

    let backlinks = context_payload["data"]["backlinks"].as_array().unwrap();
    for (expected_key, expected_id) in [("FIX-2", FIX_2_ID), ("FIX-3", FIX_3_ID)] {
        assert!(
            backlinks.iter().any(|link| {
                link["relationship"] == "depends_on"
                    && link["source_exp_key"] == expected_key
                    && link["source_node_id"] == expected_id
            }),
            "missing backlink from {expected_key}"
        );
    }

    assert_eq!(vault.snapshot(), before);
}
