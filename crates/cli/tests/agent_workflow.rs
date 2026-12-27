#![cfg(target_os = "macos")]

use std::{
    collections::BTreeMap,
    fs,
    io::{BufRead, BufReader, Write},
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Command, Output, Stdio},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use exponential_org::FileRevision;
use serde_json::{Value, json};

static COUNTER: AtomicU64 = AtomicU64::new(0);

const TRIAGE_ID: &str = "0190f0f0-0000-7000-8000-000000000101";
const RELEASE_ID: &str = "0190f0f0-0000-7000-8000-000000000102";
const CHILD_A_ID: &str = "0190f0f0-0000-7000-8000-0000000000a1";
const CHILD_B_ID: &str = "0190f0f0-0000-7000-8000-0000000000b2";

const INITIAL_TASKS: &str = concat!(
    "#+TODO: INBOX TODO NEXT | DONE CANCELLED\r\n",
    "#+TITLE: Agent work\r\n",
    "\r\n",
    "* INBOX Triage release note :incoming:\r\n",
    ":PROPERTIES:\r\n",
    ":ID: 0190f0f0-0000-7000-8000-000000000101\r\n",
    ":NOTE: keep  spacing  \r\n",
    ":END:\r\n",
    "Body  with  spaces\r\n",
    "# an unrelated comment\r\n",
    "\r\n",
    "* TODO Ship release\r\n",
    ":PROPERTIES:\r\n",
    ":ID: 0190f0f0-0000-7000-8000-000000000102\r\n",
    ":EXP_KEY: REL-1\r\n",
    ":END:\r\n",
);

const UNRELATED_INBOX: &str = concat!(
    "#+TODO: INBOX TODO | DONE\r\n",
    "* TODO Unrelated\r\n",
    ":PROPERTIES:\r\n",
    ":ID: 0190f0f0-0000-7000-8000-000000000199\r\n",
    ":END:\r\n",
    "keep trailing  \r\n",
);

const TRIAGED_TASKS: &str = concat!(
    "#+TODO: INBOX TODO NEXT | DONE CANCELLED\r\n",
    "#+TITLE: Agent work\r\n",
    "\r\n",
    "* TODO [#A] Triage release note :work:urgent:\r\n",
    "SCHEDULED: <2026-12-30 Wed> DEADLINE: <2027-01-05 Tue>\r\n",
    ":PROPERTIES:\r\n",
    ":ID: 0190f0f0-0000-7000-8000-000000000101\r\n",
    ":NOTE: keep  spacing  \r\n",
    ":END:\r\n",
    "Body  with  spaces\r\n",
    "# an unrelated comment\r\n",
    "\r\n",
    "* TODO Ship release\r\n",
    ":PROPERTIES:\r\n",
    ":ID: 0190f0f0-0000-7000-8000-000000000102\r\n",
    ":EXP_KEY: REL-1\r\n",
    ":END:\r\n",
);

const SPLIT_CREATED_TASKS: &str = concat!(
    "#+TODO: INBOX TODO NEXT | DONE CANCELLED\r\n",
    "#+TITLE: Agent work\r\n",
    "\r\n",
    "* TODO [#A] Triage release note :work:urgent:\r\n",
    "SCHEDULED: <2026-12-30 Wed> DEADLINE: <2027-01-05 Tue>\r\n",
    ":PROPERTIES:\r\n",
    ":ID: 0190f0f0-0000-7000-8000-000000000101\r\n",
    ":NOTE: keep  spacing  \r\n",
    ":END:\r\n",
    "Body  with  spaces\r\n",
    "# an unrelated comment\r\n",
    "\r\n",
    "* TODO Ship release\r\n",
    ":PROPERTIES:\r\n",
    ":ID: 0190f0f0-0000-7000-8000-000000000102\r\n",
    ":EXP_KEY: REL-1\r\n",
    ":END:\r\n",
    "* TODO Draft notes\r\n",
    ":PROPERTIES:\r\n",
    ":ID: 0190f0f0-0000-7000-8000-0000000000a1\r\n",
    ":EXP_TYPE: task\r\n",
    ":END:\r\n",
    "* TODO Tag build\r\n",
    ":PROPERTIES:\r\n",
    ":ID: 0190f0f0-0000-7000-8000-0000000000b2\r\n",
    ":EXP_TYPE: task\r\n",
    ":END:\r\n",
);

const SPLIT_TASKS: &str = concat!(
    "#+TODO: INBOX TODO NEXT | DONE CANCELLED\r\n",
    "#+TITLE: Agent work\r\n",
    "\r\n",
    "* TODO [#A] Triage release note :work:urgent:\r\n",
    "SCHEDULED: <2026-12-30 Wed> DEADLINE: <2027-01-05 Tue>\r\n",
    ":PROPERTIES:\r\n",
    ":ID: 0190f0f0-0000-7000-8000-000000000101\r\n",
    ":NOTE: keep  spacing  \r\n",
    ":END:\r\n",
    "Body  with  spaces\r\n",
    "# an unrelated comment\r\n",
    "\r\n",
    "* TODO Ship release\r\n",
    ":PROPERTIES:\r\n",
    ":ID: 0190f0f0-0000-7000-8000-000000000102\r\n",
    ":EXP_KEY: REL-1\r\n",
    ":END:\r\n",
    "** TODO Draft notes\r\n",
    ":PROPERTIES:\r\n",
    ":ID: 0190f0f0-0000-7000-8000-0000000000a1\r\n",
    ":EXP_TYPE: task\r\n",
    ":END:\r\n",
    "** TODO Tag build\r\n",
    ":PROPERTIES:\r\n",
    ":ID: 0190f0f0-0000-7000-8000-0000000000b2\r\n",
    ":EXP_TYPE: task\r\n",
    ":END:\r\n",
);

const PARITY_TASKS: &str = concat!(
    "#+TODO: INBOX TODO NEXT | DONE CANCELLED\r\n",
    "* TODO Child\r\n",
    ":PROPERTIES:\r\n",
    ":ID: 0190f0f0-0000-7000-8000-000000000201\r\n",
    ":END:\r\n",
    "\r\n",
    "* TODO Parent\r\n",
    ":PROPERTIES:\r\n",
    ":ID: 0190f0f0-0000-7000-8000-000000000202\r\n",
    ":END:\r\n",
);

const CONFLICT_TASKS: &str = concat!(
    "#+TODO: INBOX TODO NEXT | DONE CANCELLED\r\n",
    "* INBOX Triage\r\n",
    ":PROPERTIES:\r\n",
    ":ID: 0190f0f0-0000-7000-8000-000000000301\r\n",
    ":END:\r\n",
    "* TODO Ship\r\n",
    ":PROPERTIES:\r\n",
    ":ID: 0190f0f0-0000-7000-8000-000000000302\r\n",
    ":END:\r\n",
);

const CLOSED_STAMP: &str = "[2026-12-27 Sun 12:00]";

fn log_entry(to: &str, from: &str) -> String {
    let to = format!("\"{to}\"");
    let from = format!("\"{from}\"");
    format!("- State {to:<12} from {from:<12} {CLOSED_STAMP}")
}

fn with_completion(
    source: &str,
    old_header: &str,
    new_header: &str,
    from: &str,
    to: &str,
) -> String {
    let mut out = source.replacen(
        &format!("{old_header}\r\n"),
        &format!("{new_header}\r\nCLOSED: {CLOSED_STAMP}\r\n"),
        1,
    );
    let header = format!("{new_header}\r\n");
    let start = out.find(&header).unwrap() + header.len();
    let rel = out[start..].find(":END:\r\n").unwrap() + start + ":END:\r\n".len();
    out.insert_str(
        rel,
        &format!(":LOGBOOK:\r\n{}\r\n:END:\r\n", log_entry(to, from)),
    );
    out
}

struct TempVault {
    root: PathBuf,
}

impl TempVault {
    fn new(label: &str) -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let sequence = COUNTER.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "exp-agent-{label}-{}-{nonce}-{sequence}",
            std::process::id()
        ));
        fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
        fs::DirBuilder::new()
            .mode(0o700)
            .create(root.join("vault"))
            .unwrap();
        fs::DirBuilder::new()
            .mode(0o700)
            .create(root.join("locks"))
            .unwrap();
        Self { root }
    }

    fn vault(&self) -> PathBuf {
        self.root.join("vault")
    }

    fn locks(&self) -> PathBuf {
        self.root.join("locks")
    }

    fn vault_arg(&self) -> String {
        self.vault().to_str().unwrap().to_owned()
    }

    fn locks_arg(&self) -> String {
        self.locks().to_str().unwrap().to_owned()
    }

    fn seed(&self) {
        self.write("tasks.org", INITIAL_TASKS.as_bytes());
        self.write("inbox.org", UNRELATED_INBOX.as_bytes());
    }

    fn write(&self, relative: &str, bytes: &[u8]) {
        let path = self.vault().join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, bytes).unwrap();
    }

    fn read(&self, relative: &str) -> Vec<u8> {
        fs::read(self.vault().join(relative)).unwrap()
    }

    fn snapshot(&self) -> BTreeMap<String, Vec<u8>> {
        fn walk(root: &Path, dir: &Path, files: &mut BTreeMap<String, Vec<u8>>) {
            for entry in fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
                let metadata = fs::symlink_metadata(&path).unwrap();
                if metadata.is_dir() {
                    walk(root, &path, files);
                } else if metadata.is_file() {
                    let relative = path
                        .strip_prefix(root)
                        .unwrap()
                        .to_string_lossy()
                        .replace('\\', "/");
                    files.insert(relative, fs::read(&path).unwrap());
                }
            }
        }
        let mut files = BTreeMap::new();
        walk(&self.vault(), &self.vault(), &mut files);
        files
    }

    fn exp(&self, args: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_exp"))
            .current_dir(&self.root)
            .args(args)
            .output()
            .unwrap()
    }

    fn json(&self, args: &[&str]) -> (Option<i32>, Value, Output) {
        let mut full = args.to_vec();
        full.push("--json");
        let output = self.exp(&full);
        let code = output.status.code();
        let value: Value = serde_json::from_slice(&output.stdout).unwrap_or_else(|error| {
            panic!(
                "invalid JSON for {full:?}: {error}; stdout={} stderr={}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            )
        });
        (code, value, output)
    }

    fn history_bytes(&self) -> Option<Vec<u8>> {
        fs::read(self.locks().join("cli-history.json")).ok()
    }
}

impl Drop for TempVault {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

struct McpClient {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    next_id: u64,
}

impl McpClient {
    fn spawn(vault: &TempVault) -> Self {
        let mut child = Command::new(env!("CARGO_BIN_EXE_exp"))
            .arg("mcp")
            .arg("--vault")
            .arg(vault.vault())
            .arg("--lock-dir")
            .arg(vault.locks())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();
        let stdin = child.stdin.take().unwrap();
        let stdout = BufReader::new(child.stdout.take().unwrap());
        Self {
            child,
            stdin,
            stdout,
            next_id: 1,
        }
    }

    fn call(&mut self, method: &str, params: Value) -> Value {
        let id = self.next_id;
        self.next_id += 1;
        let request = json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        writeln!(self.stdin, "{request}").unwrap();
        self.stdin.flush().unwrap();
        let mut response = String::new();
        self.stdout.read_line(&mut response).unwrap();
        let value: Value = serde_json::from_str(&response).unwrap_or_else(|error| {
            panic!("invalid response {response:?}: {error}");
        });
        assert_eq!(value["id"], json!(id), "{value}");
        value
    }

    fn initialize(&mut self) -> Vec<Value> {
        let initialize = self.call(
            "initialize",
            json!({
                "protocolVersion": "2025-11-25",
                "capabilities": {},
                "clientInfo": { "name": "agent-workflow-test", "version": "1" }
            }),
        );
        assert_eq!(initialize["result"]["protocolVersion"], "2025-11-25");
        let listed = self.call("tools/list", json!({}));
        assert!(listed.get("error").is_none(), "{listed}");
        listed["result"]["tools"].as_array().unwrap().clone()
    }

    fn tool(&mut self, name: &str, arguments: Value) -> Value {
        let response = self.call(
            "tools/call",
            json!({ "name": name, "arguments": arguments }),
        );
        assert!(response.get("error").is_none(), "{name}: {response}");
        assert_eq!(
            response["result"]["isError"], false,
            "{name} failed: {}",
            response["result"]
        );
        response["result"].clone()
    }

    fn tool_ok(&mut self, name: &str, arguments: Value) -> Value {
        self.tool(name, arguments)["structuredContent"].clone()
    }

    fn tool_error(&mut self, name: &str, arguments: Value) -> Value {
        let response = self.call(
            "tools/call",
            json!({ "name": name, "arguments": arguments }),
        );
        assert!(response.get("error").is_none(), "{name}: {response}");
        assert_eq!(response["result"]["isError"], true, "{name}: {response}");
        response["result"]["structuredContent"]["error"].clone()
    }

    fn retry_scope(&mut self) -> String {
        self.tool_ok("retry_scope", json!({}))["retry_scope"]
            .as_str()
            .unwrap()
            .to_owned()
    }

    fn file_revision(&mut self, file: &str) -> String {
        self.tool_ok("file_revision", json!({ "path": file }))["revision"]
            .as_str()
            .unwrap()
            .to_owned()
    }
}

impl Drop for McpClient {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn revision(bytes: &[u8]) -> String {
    FileRevision::from_bytes(bytes).to_string()
}

fn assert_no_assignment_or_team_fields(value: &Value, context: &str) {
    match value {
        Value::Object(fields) => {
            for (key, value) in fields {
                let lower = key.to_ascii_lowercase();
                for forbidden in ["assign", "owner", "team", "member", "role"] {
                    assert!(
                        !lower.contains(forbidden),
                        "{context}: forbidden assignment/team field {key:?} in {value}"
                    );
                }
                assert_no_assignment_or_team_fields(value, context);
            }
        }
        Value::Array(items) => {
            for item in items {
                assert_no_assignment_or_team_fields(item, context);
            }
        }
        _ => {}
    }
}

fn assert_no_assignment_org_properties(bytes: &[u8], context: &str) {
    let text = String::from_utf8(bytes.to_vec())
        .unwrap()
        .to_ascii_lowercase();
    for forbidden in [
        ":assignee:",
        ":assigned:",
        ":owner:",
        ":team:",
        ":member:",
        ":role:",
    ] {
        assert!(
            !text.contains(forbidden),
            "{context}: unexpected assignment/team property {forbidden}"
        );
    }
}

fn assert_cli_actor(value: &Value, context: &str) {
    assert_eq!(value["actor"], "exp-cli", "{context}: {value}");
    assert!(value["actor_label"].is_null(), "{context}: {value}");
}

fn assert_mcp_actor(value: &Value, label: &str, context: &str) {
    assert_eq!(value["actor"], "mcp-stdio", "{context}: {value}");
    assert_eq!(value["actor_label"], label, "{context}: {value}");
}

#[test]
fn cli_agent_triage_split_complete_and_undo_restores_exact_bytes() {
    let fixture = TempVault::new("cli-workflow");
    fixture.seed();
    let vault = fixture.vault_arg();
    let locks = fixture.locks_arg();
    let initial = fixture.snapshot();
    assert_eq!(
        fixture.read("tasks.org"),
        INITIAL_TASKS.as_bytes(),
        "seed fixture"
    );

    let triage_items = json!([
        {
            "method": "node.set_workflow_state",
            "params": {
                "id": TRIAGE_ID,
                "state": "TODO",
                "expected_revisions": {"tasks.org": revision(INITIAL_TASKS.as_bytes())},
            },
        },
        {
            "method": "node.set_priority",
            "params": {
                "id": TRIAGE_ID,
                "priority": "high",
                "expected_revisions": {"tasks.org": revision(INITIAL_TASKS.as_bytes())},
            },
        },
        {
            "method": "node.set_tags",
            "params": {
                "id": TRIAGE_ID,
                "tags": ["work", "urgent"],
                "expected_revisions": {"tasks.org": revision(INITIAL_TASKS.as_bytes())},
            },
        },
        {
            "method": "node.set_scheduled",
            "params": {
                "id": TRIAGE_ID,
                "timestamp": "<2026-12-30 Wed>",
                "expected_revisions": {"tasks.org": revision(INITIAL_TASKS.as_bytes())},
            },
        },
        {
            "method": "node.set_deadline",
            "params": {
                "id": TRIAGE_ID,
                "timestamp": "<2027-01-05 Tue>",
                "expected_revisions": {"tasks.org": revision(INITIAL_TASKS.as_bytes())},
            },
        },
    ])
    .to_string();
    let (code, triaged, output) = fixture.json(&["batch", &vault, &locks, &triage_items]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(triaged["command"], "batch");
    assert_eq!(triaged["ok"], true);
    assert_eq!(triaged["data"]["changed"], true);
    assert_eq!(triaged["data"]["stopped"], false);
    assert_cli_actor(&triaged["data"], "batch triage");
    assert!(
        triaged["data"]["undo_token"]
            .as_str()
            .unwrap()
            .starts_with("undo-")
    );
    let results = triaged["data"]["results"].as_array().unwrap();
    assert_eq!(results.len(), 5);
    for result in results {
        assert_eq!(result["status"], "applied", "{result}");
        assert_cli_actor(&result["result"], "batch triage item");
    }
    assert_eq!(results[0]["result"]["previous_state"], "INBOX");
    assert_eq!(results[0]["result"]["state"], "TODO");
    assert_eq!(results[1]["result"]["priority"], "high");
    assert_eq!(results[2]["result"]["tags"], json!(["work", "urgent"]));
    assert_eq!(results[3]["result"]["scheduled"], "<2026-12-30 Wed>");
    assert_eq!(results[4]["result"]["deadline"], "<2027-01-05 Tue>");
    assert_no_assignment_or_team_fields(&triaged, "batch triage");
    assert_eq!(fixture.read("tasks.org"), TRIAGED_TASKS.as_bytes());
    assert_eq!(fixture.read("inbox.org"), UNRELATED_INBOX.as_bytes());
    assert_no_assignment_org_properties(&fixture.read("tasks.org"), "triaged tasks");
    let triaged_snapshot = fixture.snapshot();

    let create_items = json!([
        {
            "method": "node.create",
            "params": {
                "path": "tasks.org",
                "state": "TODO",
                "title": "Draft notes",
                "id": CHILD_A_ID,
                "expected_revisions": {"tasks.org": revision(TRIAGED_TASKS.as_bytes())},
            },
        },
        {
            "method": "node.create",
            "params": {
                "path": "tasks.org",
                "state": "TODO",
                "title": "Tag build",
                "id": CHILD_B_ID,
                "expected_revisions": {"tasks.org": revision(TRIAGED_TASKS.as_bytes())},
            },
        },
    ])
    .to_string();
    let (code, created, output) = fixture.json(&["batch", &vault, &locks, &create_items]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(created["data"]["changed"], true);
    assert_cli_actor(&created["data"], "batch split create");
    for result in created["data"]["results"].as_array().unwrap() {
        assert_eq!(result["status"], "applied", "{result}");
    }
    assert_eq!(fixture.read("tasks.org"), SPLIT_CREATED_TASKS.as_bytes());
    let split_created_snapshot = fixture.snapshot();

    let parent_items = json!([
        {
            "method": "node.set_parent",
            "params": {
                "id": CHILD_A_ID,
                "parent": RELEASE_ID,
                "expected_revisions": {"tasks.org": revision(SPLIT_CREATED_TASKS.as_bytes())},
            },
        },
        {
            "method": "node.set_parent",
            "params": {
                "id": CHILD_B_ID,
                "parent": RELEASE_ID,
                "expected_revisions": {
                    "tasks.org": revision(SPLIT_CREATED_TASKS.as_bytes())
                },
            },
        },
    ])
    .to_string();
    let (code, split, output) = fixture.json(&["batch", &vault, &locks, &parent_items]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(split["data"]["changed"], true);
    assert_cli_actor(&split["data"], "batch split parent");
    for result in split["data"]["results"].as_array().unwrap() {
        assert_eq!(result["status"], "applied", "{result}");
    }
    assert_no_assignment_or_team_fields(&split, "batch split parent");
    assert_eq!(fixture.read("tasks.org"), SPLIT_TASKS.as_bytes());
    let split_snapshot = fixture.snapshot();

    let (code, completed, output) = fixture.json(&[
        "complete",
        &vault,
        &locks,
        CHILD_A_ID,
        &revision(SPLIT_TASKS.as_bytes()),
        "DONE",
        "--at",
        "2026-12-27 12:00",
    ]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(completed["command"], "complete");
    assert_eq!(completed["ok"], true);
    assert_cli_actor(&completed["data"], "named complete");
    assert_eq!(completed["data"]["path"], "tasks.org");
    assert_eq!(completed["data"]["id"], CHILD_A_ID);
    assert_eq!(completed["data"]["previous_state"], "TODO");
    assert_eq!(completed["data"]["state"], "DONE");
    let completed_tasks = with_completion(
        SPLIT_TASKS,
        "** TODO Draft notes",
        "** DONE Draft notes",
        "TODO",
        "DONE",
    );
    assert_eq!(fixture.read("tasks.org"), completed_tasks.as_bytes());
    assert_eq!(
        completed["data"]["revision"],
        revision(completed_tasks.as_bytes())
    );
    assert_no_assignment_or_team_fields(&completed, "named complete");
    let completed_snapshot = fixture.snapshot();

    let snapshots = [
        initial,
        triaged_snapshot,
        split_created_snapshot,
        split_snapshot,
        completed_snapshot,
    ];
    for index in (1..snapshots.len()).rev() {
        let (code, undone, output) = fixture.json(&["undo", &vault, &locks]);
        assert_eq!(code, Some(0), "{output:?}");
        assert_eq!(undone["command"], "undo");
        assert_eq!(undone["data"]["changed"], true);
        assert_cli_actor(&undone["data"], "undo");
        assert_no_assignment_or_team_fields(&undone, "undo");
        assert_eq!(
            fixture.snapshot(),
            snapshots[index - 1],
            "undo did not restore exact bytes before snapshot {index}"
        );
    }
    assert_eq!(
        fixture.read("tasks.org"),
        INITIAL_TASKS.as_bytes(),
        "all CLI workflow edits undone"
    );

    let (code, nothing, _) = fixture.json(&["undo", &vault, &locks]);
    assert_eq!(code, Some(3));
    assert_eq!(nothing["error"]["code"], "validation_error");
    assert!(
        nothing["error"]["message"]
            .as_str()
            .unwrap()
            .contains("nothing to undo")
    );
    assert_eq!(fixture.snapshot(), snapshots[0]);

    let (code, redone, output) = fixture.json(&["redo", &vault, &locks]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_cli_actor(&redone["data"], "redo");
    assert_eq!(fixture.snapshot(), snapshots[1]);
    let (code, undone, _) = fixture.json(&["undo", &vault, &locks]);
    assert_eq!(code, Some(0));
    assert_eq!(undone["data"]["changed"], true);
    assert_eq!(fixture.snapshot(), snapshots[0]);
}

#[test]
fn cli_capture_and_create_task_report_actor_and_undo_exact_bytes() {
    let fixture = TempVault::new("cli-capture-create");
    const BEFORE: &str = concat!(
        "#+TODO: INBOX TODO | DONE\r\n",
        "* TODO Existing\r\n",
        ":PROPERTIES:\r\n",
        ":ID: 0190f0f0-0000-7000-8000-000000000401\r\n",
        ":END:\r\n",
    );
    fixture.write("inbox.org", BEFORE.as_bytes());
    let vault = fixture.vault_arg();
    let locks = fixture.locks_arg();
    let initial = fixture.snapshot();

    let (code, captured, output) = fixture.json(&[
        "capture",
        &vault,
        &locks,
        "inbox.org",
        &revision(BEFORE.as_bytes()),
        "Captured item",
    ]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(captured["command"], "capture");
    assert_eq!(captured["data"]["state"], "INBOX");
    assert_eq!(captured["data"]["created"], true);
    assert_cli_actor(&captured["data"], "CLI capture");
    assert_no_assignment_or_team_fields(&captured, "CLI capture");
    let after_capture = format!("{BEFORE}* INBOX Captured item\r\n");
    assert_eq!(fixture.read("inbox.org"), after_capture.as_bytes());
    let captured_snapshot = fixture.snapshot();

    let (code, created, output) = fixture.json(&[
        "create-task",
        &vault,
        &locks,
        "inbox.org",
        &revision(after_capture.as_bytes()),
        "TODO",
        "Accepted item",
    ]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(created["command"], "create-task");
    assert_eq!(created["data"]["state"], "TODO");
    assert_cli_actor(&created["data"], "CLI create-task");
    assert_no_assignment_or_team_fields(&created, "CLI create-task");
    let created_id = created["data"]["id"].as_str().unwrap();
    assert_eq!(
        uuid::Uuid::parse_str(created_id).unwrap().get_version_num(),
        7
    );
    assert_eq!(
        fixture.read("inbox.org"),
        format!(
            "{after_capture}* TODO Accepted item\r\n:PROPERTIES:\r\n:ID: {created_id}\r\n:EXP_TYPE: task\r\n:END:\r\n"
        )
        .as_bytes()
    );
    for expected in [captured_snapshot, initial.clone()] {
        let (code, undone, output) = fixture.json(&["undo", &vault, &locks]);
        assert_eq!(code, Some(0), "{output:?}");
        assert_eq!(undone["data"]["changed"], true);
        assert_cli_actor(&undone["data"], "CLI capture/create-task undo");
        assert_eq!(fixture.snapshot(), expected);
    }
    assert_eq!(fixture.read("inbox.org"), BEFORE.as_bytes());
}

#[test]
fn mcp_agent_triage_split_complete_and_cli_undo_restore_exact_bytes() {
    let fixture = TempVault::new("mcp-workflow");
    fixture.seed();
    let vault = fixture.vault_arg();
    let locks = fixture.locks_arg();
    let initial = fixture.snapshot();
    let mut mcp = McpClient::spawn(&fixture);
    let tools = mcp.initialize();
    let tool_names: Vec<&str> = tools
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();
    for expected in [
        "capture",
        "create_task",
        "edit_title",
        "set_rank",
        "complete",
        "reopen",
        "refile",
        "move",
        "file_revision",
        "retry_scope",
    ] {
        assert!(
            tool_names.contains(&expected),
            "missing MCP tool {expected}"
        );
    }
    for absent in ["undo", "redo", "apply", "batch"] {
        assert!(
            !tool_names.contains(&absent),
            "MCP unexpectedly exposes {absent}"
        );
    }
    for tool in &tools {
        assert_no_assignment_or_team_fields(tool, "MCP tool schema");
        assert_eq!(tool["inputSchema"]["additionalProperties"], false);
    }
    let scope = mcp.retry_scope();
    assert_eq!(
        mcp.file_revision("tasks.org"),
        revision(INITIAL_TASKS.as_bytes())
    );

    let captured = mcp.tool_ok(
        "capture",
        json!({
            "retry_scope": scope,
            "retry_key": "capture-triage",
            "actor_label": "triage-agent",
            "file": "tasks.org",
            "expected_revision": revision(INITIAL_TASKS.as_bytes()),
            "title": "Inbox triage item",
        }),
    );
    assert_mcp_actor(&captured, "triage-agent", "MCP capture");
    assert_eq!(captured["path"], "tasks.org");
    assert_eq!(captured["state"], "INBOX");
    assert_eq!(captured["title"], "Inbox triage item");
    assert_eq!(captured["created"], true);
    assert_no_assignment_or_team_fields(&captured, "MCP capture");
    let captured_tasks = format!("{INITIAL_TASKS}* INBOX Inbox triage item\r\n");
    assert_eq!(fixture.read("tasks.org"), captured_tasks.as_bytes());
    let captured_snapshot = fixture.snapshot();
    assert_no_assignment_org_properties(&fixture.read("tasks.org"), "MCP capture");

    let accepted = mcp.tool_ok(
        "create_task",
        json!({
            "retry_scope": scope,
            "retry_key": "create-claimed",
            "actor_label": "triage-agent",
            "file": "tasks.org",
            "expected_revision": revision(captured_tasks.as_bytes()),
            "state": "TODO",
            "title": "Accepted request",
        }),
    );
    assert_mcp_actor(&accepted, "triage-agent", "MCP create_task");
    assert_eq!(accepted["path"], "tasks.org");
    assert_eq!(accepted["state"], "TODO");
    let accepted_id = accepted["id"].as_str().unwrap().to_owned();
    assert_eq!(
        uuid::Uuid::parse_str(&accepted_id)
            .unwrap()
            .get_version_num(),
        7
    );
    assert_no_assignment_or_team_fields(&accepted, "MCP create_task");
    let accepted_tasks = fixture.read("tasks.org");
    assert!(String::from_utf8_lossy(&accepted_tasks).ends_with(&format!(
        "* TODO Accepted request\r\n:PROPERTIES:\r\n:ID: {accepted_id}\r\n:EXP_TYPE: task\r\n:END:\r\n"
    )));
    let accepted_snapshot = fixture.snapshot();

    let child_a = mcp.tool_ok(
        "create_task",
        json!({
            "retry_scope": scope,
            "retry_key": "create-child-a",
            "actor_label": "triage-agent",
            "file": "tasks.org",
            "expected_revision": revision(&accepted_tasks),
            "state": "TODO",
            "title": "Draft notes",
        }),
    );
    assert_mcp_actor(&child_a, "triage-agent", "MCP child A");
    let child_a_id = child_a["id"].as_str().unwrap().to_owned();
    assert_eq!(
        uuid::Uuid::parse_str(&child_a_id)
            .unwrap()
            .get_version_num(),
        7
    );
    let child_a_snapshot = fixture.snapshot();

    let child_b = mcp.tool_ok(
        "create_task",
        json!({
            "retry_scope": scope,
            "retry_key": "create-child-b",
            "actor_label": "triage-agent",
            "file": "tasks.org",
            "expected_revision": revision(&fixture.read("tasks.org")),
            "state": "TODO",
            "title": "Tag build",
        }),
    );
    assert_mcp_actor(&child_b, "triage-agent", "MCP child B");
    let child_b_id = child_b["id"].as_str().unwrap().to_owned();
    let child_b_snapshot = fixture.snapshot();

    let refiled_a = mcp.tool_ok(
        "refile",
        json!({
            "retry_scope": scope,
            "retry_key": "refile-child-a",
            "actor_label": "triage-agent",
            "target": child_a_id,
            "expected_revision": revision(&fixture.read("tasks.org")),
            "parent": RELEASE_ID,
        }),
    );
    assert_mcp_actor(&refiled_a, "triage-agent", "MCP refile A");
    assert_eq!(refiled_a["id"], child_a_id);
    assert_eq!(refiled_a["path"], "tasks.org");
    assert_no_assignment_or_team_fields(&refiled_a, "MCP refile A");
    let refile_a_snapshot = fixture.snapshot();

    let refiled_b = mcp.tool_ok(
        "refile",
        json!({
            "retry_scope": scope,
            "retry_key": "refile-child-b",
            "actor_label": "triage-agent",
            "target": child_b_id,
            "expected_revision": revision(&fixture.read("tasks.org")),
            "parent": RELEASE_ID,
        }),
    );
    assert_mcp_actor(&refiled_b, "triage-agent", "MCP refile B");
    assert_eq!(refiled_b["id"], child_b_id);
    let refile_b_snapshot = fixture.snapshot();
    let split_text = String::from_utf8(fixture.read("tasks.org")).unwrap();
    assert!(split_text.contains(&format!(
        "** TODO Draft notes\r\n:PROPERTIES:\r\n:ID: {child_a_id}\r\n:EXP_TYPE: task\r\n:END:\r\n** TODO Tag build\r\n:PROPERTIES:\r\n:ID: {child_b_id}\r\n:EXP_TYPE: task\r\n:END:\r\n"
    )));
    assert_no_assignment_org_properties(&fixture.read("tasks.org"), "MCP split");

    let complete_arguments = json!({
        "retry_scope": scope,
        "retry_key": "complete-child-a",
        "actor_label": "triage-agent",
        "target": child_a_id,
        "expected_revision": revision(&fixture.read("tasks.org")),
        "state": "DONE",
        "completed_at": "2026-12-27 12:00",
    });
    let completed = mcp.tool_ok("complete", complete_arguments.clone());
    assert_mcp_actor(&completed, "triage-agent", "MCP complete");
    assert_eq!(completed["path"], "tasks.org");
    assert_eq!(completed["id"], child_a_id);
    assert_eq!(completed["previous_state"], "TODO");
    assert_eq!(completed["state"], "DONE");
    assert_no_assignment_or_team_fields(&completed, "MCP complete");
    let completed_text = with_completion(
        &split_text,
        "** TODO Draft notes",
        "** DONE Draft notes",
        "TODO",
        "DONE",
    );
    assert_eq!(fixture.read("tasks.org"), completed_text.as_bytes());
    assert_eq!(fixture.read("inbox.org"), UNRELATED_INBOX.as_bytes());
    let completed_snapshot = fixture.snapshot();

    let snapshots = [
        initial,
        captured_snapshot,
        accepted_snapshot,
        child_a_snapshot,
        child_b_snapshot,
        refile_a_snapshot,
        refile_b_snapshot,
        completed_snapshot,
    ];
    for index in (1..snapshots.len()).rev() {
        let (code, undone, output) = fixture.json(&["undo", &vault, &locks]);
        assert_eq!(code, Some(0), "{output:?}");
        assert_eq!(undone["command"], "undo");
        assert_eq!(undone["data"]["changed"], true);
        assert_cli_actor(&undone["data"], "CLI undo of MCP edit");
        assert_no_assignment_or_team_fields(&undone, "CLI undo of MCP edit");
        assert_eq!(
            fixture.snapshot(),
            snapshots[index - 1],
            "CLI undo did not restore exact bytes before MCP snapshot {index}"
        );
    }
    assert_eq!(fixture.read("tasks.org"), INITIAL_TASKS.as_bytes());
    assert_eq!(fixture.read("inbox.org"), UNRELATED_INBOX.as_bytes());
    assert_eq!(
        mcp.file_revision("tasks.org"),
        revision(INITIAL_TASKS.as_bytes())
    );

    let replay = mcp.tool("complete", complete_arguments);
    assert_eq!(replay["isError"], false);
    assert_eq!(replay["structuredContent"], completed);
    assert_eq!(fixture.snapshot(), snapshots[0]);
}

#[test]
fn cli_and_mcp_complete_refile_parity_and_undo_restoration() {
    let cli_fixture = TempVault::new("parity-cli");
    let mcp_fixture = TempVault::new("parity-mcp");
    for fixture in [&cli_fixture, &mcp_fixture] {
        fixture.write("tasks.org", PARITY_TASKS.as_bytes());
    }
    let cli_vault = cli_fixture.vault_arg();
    let cli_locks = cli_fixture.locks_arg();
    let initial_revision = revision(PARITY_TASKS.as_bytes());

    let (code, completed, output) = cli_fixture.json(&[
        "apply",
        &cli_vault,
        &cli_locks,
        "node.complete",
        &json!({
            "id": "0190f0f0-0000-7000-8000-000000000201",
            "state": "DONE",
            "expected_revisions": {"tasks.org": initial_revision},
            "completed_at": "2026-12-27 12:00",
        })
        .to_string(),
    ]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(completed["data"]["changed"], true);
    assert_cli_actor(&completed["data"], "CLI apply complete");
    assert_eq!(completed["data"]["previous_state"], "TODO");
    assert_eq!(completed["data"]["state"], "DONE");
    assert_no_assignment_or_team_fields(&completed, "CLI apply complete");
    let cli_completed = cli_fixture.read("tasks.org");
    assert_eq!(
        cli_completed,
        with_completion(PARITY_TASKS, "* TODO Child", "* DONE Child", "TODO", "DONE").as_bytes()
    );

    let mut mcp = McpClient::spawn(&mcp_fixture);
    mcp.initialize();
    let scope = mcp.retry_scope();
    let mcp_completed = mcp.tool_ok(
        "complete",
        json!({
            "retry_scope": scope,
            "retry_key": "parity-complete",
            "actor_label": "parity-agent",
            "target": "0190f0f0-0000-7000-8000-000000000201",
            "expected_revision": initial_revision,
            "state": "DONE",
            "completed_at": "2026-12-27 12:00",
        }),
    );
    assert_mcp_actor(&mcp_completed, "parity-agent", "MCP complete parity");
    assert_eq!(mcp_completed["previous_state"], "TODO");
    assert_eq!(mcp_completed["state"], "DONE");
    assert_no_assignment_or_team_fields(&mcp_completed, "MCP complete parity");
    assert_eq!(mcp_fixture.read("tasks.org"), cli_completed);

    let cli_rev = revision(&cli_completed);
    let (code, cli_refiled, output) = cli_fixture.json(&[
        "apply",
        &cli_vault,
        &cli_locks,
        "node.set_parent",
        &json!({
            "id": "0190f0f0-0000-7000-8000-000000000201",
            "parent": "0190f0f0-0000-7000-8000-000000000202",
            "expected_revisions": {"tasks.org": cli_rev},
        })
        .to_string(),
    ]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(cli_refiled["data"]["changed"], true);
    assert_cli_actor(&cli_refiled["data"], "CLI apply set_parent");
    assert_no_assignment_or_team_fields(&cli_refiled, "CLI apply set_parent");
    let cli_split = cli_fixture.read("tasks.org");
    let split_text = String::from_utf8(cli_split.clone()).unwrap();
    assert!(split_text.contains("** DONE Child\r\n"));
    assert!(split_text.find("* TODO Parent").unwrap() < split_text.find("** DONE Child").unwrap());

    let mcp_refiled = mcp.tool_ok(
        "refile",
        json!({
            "retry_scope": scope,
            "retry_key": "parity-refile",
            "actor_label": "parity-agent",
            "target": "0190f0f0-0000-7000-8000-000000000201",
            "expected_revision": revision(&cli_completed),
            "parent": "0190f0f0-0000-7000-8000-000000000202",
        }),
    );
    assert_mcp_actor(&mcp_refiled, "parity-agent", "MCP refile parity");
    assert_eq!(mcp_refiled["path"], "tasks.org");
    assert_no_assignment_or_team_fields(&mcp_refiled, "MCP refile parity");
    assert_eq!(mcp_fixture.read("tasks.org"), cli_split);

    for (fixture, label) in [(&cli_fixture, "CLI parity"), (&mcp_fixture, "MCP parity")] {
        let vault = fixture.vault_arg();
        let locks = fixture.locks_arg();
        let (code, undone, output) = fixture.json(&["undo", &vault, &locks]);
        assert_eq!(code, Some(0), "{label}: {output:?}");
        assert_eq!(undone["data"]["changed"], true);
        assert_cli_actor(&undone["data"], label);
        assert_eq!(
            fixture.read("tasks.org"),
            cli_completed,
            "{label}: first undo"
        );
        let (code, undone, output) = fixture.json(&["undo", &vault, &locks]);
        assert_eq!(code, Some(0), "{label}: {output:?}");
        assert_eq!(undone["data"]["changed"], true);
        assert_cli_actor(&undone["data"], label);
        assert_eq!(
            fixture.read("tasks.org"),
            PARITY_TASKS.as_bytes(),
            "{label}: second undo must restore exact initial bytes"
        );
        let (code, redone, output) = fixture.json(&["redo", &vault, &locks]);
        assert_eq!(code, Some(0), "{label}: {output:?}");
        assert_eq!(redone["data"]["changed"], true);
        assert_cli_actor(&redone["data"], label);
        assert_eq!(
            fixture.read("tasks.org"),
            cli_completed,
            "{label}: first redo must restore the completed task bytes"
        );
        let (code, redone, output) = fixture.json(&["redo", &vault, &locks]);
        assert_eq!(code, Some(0), "{label}: {output:?}");
        assert_eq!(redone["data"]["changed"], true);
        assert_cli_actor(&redone["data"], label);
        assert_eq!(
            fixture.read("tasks.org"),
            cli_split,
            "{label}: second redo must restore the split task bytes"
        );
    }
}

#[test]
fn stale_conflicts_and_external_edits_refuse_without_writes() {
    let fixture = TempVault::new("conflicts");
    fixture.write("tasks.org", CONFLICT_TASKS.as_bytes());
    let vault = fixture.vault_arg();
    let locks = fixture.locks_arg();
    let initial = fixture.snapshot();
    let initial_revision = revision(CONFLICT_TASKS.as_bytes());
    let mut mcp = McpClient::spawn(&fixture);
    mcp.initialize();
    let scope = mcp.retry_scope();

    let (code, missing_state, output) = fixture.json(&[
        "complete",
        &vault,
        &locks,
        "0190f0f0-0000-7000-8000-000000000301",
        &initial_revision,
        "--at",
        "2026-12-27 12:00",
    ]);
    assert_eq!(code, Some(3), "{output:?}");
    assert_eq!(missing_state["error"]["code"], "validation_error");
    assert_eq!(fixture.snapshot(), initial);

    let mcp_missing_state = mcp.tool_error(
        "complete",
        json!({
            "retry_scope": scope,
            "retry_key": "missing-state",
            "actor_label": "conflict-agent",
            "target": "0190f0f0-0000-7000-8000-000000000301",
            "expected_revision": initial_revision,
            "completed_at": "2026-12-27 12:00",
        }),
    );
    assert_eq!(mcp_missing_state["code"], "validation_error");
    assert_no_assignment_or_team_fields(&mcp_missing_state, "MCP missing state");
    assert_eq!(fixture.snapshot(), initial);

    let edited = mcp.tool_ok(
        "edit_title",
        json!({
            "retry_scope": scope,
            "retry_key": "edit-title-success",
            "actor_label": "conflict-agent",
            "target": "0190f0f0-0000-7000-8000-000000000301",
            "expected_revision": initial_revision,
            "title": "Triaged title",
        }),
    );
    assert_mcp_actor(&edited, "conflict-agent", "MCP edit_title");
    assert_eq!(edited["path"], "tasks.org");
    assert_eq!(edited["id"], "0190f0f0-0000-7000-8000-000000000301");
    assert_no_assignment_or_team_fields(&edited, "MCP edit_title");
    assert_eq!(
        fixture.read("tasks.org"),
        CONFLICT_TASKS
            .replacen("* INBOX Triage", "* INBOX Triaged title", 1)
            .as_bytes()
    );
    let edited_snapshot = fixture.snapshot();
    let history_before_cli_conflicts = fixture.history_bytes();
    assert!(history_before_cli_conflicts.is_some());

    let mcp_stale_complete = mcp.tool_error(
        "complete",
        json!({
            "retry_scope": scope,
            "retry_key": "stale-complete",
            "actor_label": "conflict-agent",
            "target": "0190f0f0-0000-7000-8000-000000000301",
            "expected_revision": initial_revision,
            "state": "DONE",
            "completed_at": "2026-12-27 12:00",
        }),
    );
    assert_eq!(mcp_stale_complete["code"], "conflict");
    assert_eq!(mcp_stale_complete["exit_code"], 5);
    assert_no_assignment_or_team_fields(&mcp_stale_complete, "MCP stale complete");
    assert_eq!(fixture.snapshot(), edited_snapshot);

    let mcp_stale_refile = mcp.tool_error(
        "refile",
        json!({
            "retry_scope": scope,
            "retry_key": "stale-refile",
            "actor_label": "conflict-agent",
            "target": "0190f0f0-0000-7000-8000-000000000302",
            "expected_revision": initial_revision,
            "parent": "0190f0f0-0000-7000-8000-000000000301",
        }),
    );
    assert_eq!(mcp_stale_refile["code"], "conflict");
    assert_eq!(fixture.snapshot(), edited_snapshot);

    let (code, cli_stale_apply, output) = fixture.json(&[
        "apply",
        &vault,
        &locks,
        "node.set_priority",
        &json!({
            "id": "0190f0f0-0000-7000-8000-000000000301",
            "priority": "high",
            "expected_revisions": {"tasks.org": initial_revision},
        })
        .to_string(),
    ]);
    assert_eq!(code, Some(5), "{output:?}");
    assert_eq!(cli_stale_apply["error"]["code"], "conflict");
    assert_eq!(cli_stale_apply["error"]["exit_code"], 5);
    assert_eq!(fixture.snapshot(), edited_snapshot);

    let (code, cli_stale_complete, output) = fixture.json(&[
        "complete",
        &vault,
        &locks,
        "0190f0f0-0000-7000-8000-000000000301",
        &initial_revision,
        "DONE",
        "--at",
        "2026-12-27 12:00",
    ]);
    assert_eq!(code, Some(5), "{output:?}");
    assert_eq!(cli_stale_complete["error"]["code"], "conflict");
    assert_eq!(fixture.snapshot(), edited_snapshot);

    let stale_batch = json!([
        {
            "method": "node.set_workflow_state",
            "params": {
                "id": "0190f0f0-0000-7000-8000-000000000301",
                "state": "TODO",
                "expected_revisions": {"tasks.org": initial_revision},
            },
        },
        {
            "method": "node.set_priority",
            "params": {
                "id": "0190f0f0-0000-7000-8000-000000000302",
                "priority": "high",
                "expected_revisions": {"tasks.org": initial_revision},
            },
        },
    ])
    .to_string();
    let (code, stale_batch, output) = fixture.json(&["batch", &vault, &locks, &stale_batch]);
    assert_eq!(code, Some(5), "{output:?}");
    assert_eq!(stale_batch["ok"], true);
    assert_eq!(stale_batch["data"]["changed"], false);
    assert_eq!(stale_batch["data"]["stopped"], true);
    assert!(stale_batch["data"]["undo_token"].is_null());
    assert_cli_actor(&stale_batch["data"], "stale batch");
    let batch_results = stale_batch["data"]["results"].as_array().unwrap();
    assert_eq!(batch_results[0]["status"], "rejected");
    assert_eq!(batch_results[0]["error"]["code"], "conflict");
    assert_eq!(batch_results[1]["status"], "skipped");
    assert_eq!(fixture.snapshot(), edited_snapshot);
    assert_eq!(fixture.history_bytes(), history_before_cli_conflicts);

    let (code, undone, output) = fixture.json(&["undo", &vault, &locks]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(undone["data"]["changed"], true);
    assert_cli_actor(&undone["data"], "undo MCP edit");
    assert_eq!(fixture.snapshot(), initial);

    let completed = mcp.tool_ok(
        "complete",
        json!({
            "retry_scope": scope,
            "retry_key": "complete-success",
            "actor_label": "conflict-agent",
            "target": "0190f0f0-0000-7000-8000-000000000301",
            "expected_revision": initial_revision,
            "state": "DONE",
            "completed_at": "2026-12-27 12:00",
        }),
    );
    assert_mcp_actor(&completed, "conflict-agent", "MCP complete");
    assert_eq!(completed["previous_state"], "INBOX");
    assert_eq!(completed["state"], "DONE");
    let completed_tasks = with_completion(
        CONFLICT_TASKS,
        "* INBOX Triage",
        "* DONE Triage",
        "INBOX",
        "DONE",
    )
    .into_bytes();
    assert_eq!(fixture.read("tasks.org"), completed_tasks);
    let completed_snapshot = fixture.snapshot();

    let external = [completed_tasks.as_slice(), b"# external edit\r\n"].concat();
    fixture.write("tasks.org", &external);
    let history_before_undo_conflict = fixture.history_bytes();
    let (code, conflict, output) = fixture.json(&["undo", &vault, &locks]);
    assert_eq!(code, Some(5), "{output:?}");
    assert_eq!(conflict["error"]["code"], "conflict");
    assert!(
        conflict["error"]["message"]
            .as_str()
            .unwrap()
            .contains("tasks.org")
    );
    assert_eq!(fixture.read("tasks.org"), external);
    assert_eq!(fixture.history_bytes(), history_before_undo_conflict);
    assert_no_assignment_or_team_fields(&conflict, "undo conflict");

    let mcp_stale_after_external = mcp.tool_error(
        "complete",
        json!({
            "retry_scope": scope,
            "retry_key": "after-external-complete",
            "actor_label": "conflict-agent",
            "target": "0190f0f0-0000-7000-8000-000000000302",
            "expected_revision": revision(&completed_tasks),
            "state": "DONE",
            "completed_at": "2026-12-27 12:00",
        }),
    );
    assert_eq!(mcp_stale_after_external["code"], "conflict");
    assert_eq!(fixture.read("tasks.org"), external);

    fixture.write("tasks.org", &completed_tasks);
    assert_eq!(fixture.snapshot(), completed_snapshot);
    let (code, undone, output) = fixture.json(&["undo", &vault, &locks]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(undone["data"]["changed"], true);
    assert_cli_actor(&undone["data"], "undo after restoring conflict");
    assert_eq!(fixture.snapshot(), initial);
    assert_eq!(fixture.read("tasks.org"), CONFLICT_TASKS.as_bytes());
    assert_no_assignment_org_properties(&fixture.read("tasks.org"), "final vault");
}
