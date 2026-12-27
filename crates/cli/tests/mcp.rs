use std::{
    fs,
    io::{BufRead, BufReader, Write},
    os::unix::fs::{DirBuilderExt, PermissionsExt},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use exponential_org::FileRevision;
use serde_json::{Value, json};

static COUNTER: AtomicU64 = AtomicU64::new(0);

struct Fixture {
    root: PathBuf,
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
    excludes: Vec<String>,
}

impl Fixture {
    fn new(file: &str, contents: &str) -> Self {
        Self::with_files(&[(file, contents)])
    }

    fn with_files(files: &[(&str, &str)]) -> Self {
        Self::with_files_and_excludes(files, &[])
    }

    fn with_files_and_excludes(files: &[(&str, &str)], excludes: &[&str]) -> Self {
        let root = Self::temp_root();
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(root.join("vault"))
            .unwrap();
        fs::DirBuilder::new()
            .mode(0o700)
            .create(root.join("locks"))
            .unwrap();
        for (file, contents) in files {
            let path = root.join("vault").join(file);
            if let Some(parent) = path.parent() {
                fs::create_dir_all(parent).unwrap();
            }
            fs::write(path, contents).unwrap();
        }
        let excludes: Vec<String> = excludes
            .iter()
            .map(|exclude| (*exclude).to_owned())
            .collect();
        let (child, stdin, stdout) = Self::spawn_at(&root, &root.join("vault"), &excludes);
        Self {
            root,
            child,
            stdin,
            stdout,
            excludes,
        }
    }

    fn with_symlinked_vault(file: &str, contents: &str) -> Self {
        let root = Self::temp_root();
        fs::DirBuilder::new()
            .recursive(true)
            .mode(0o700)
            .create(root.join("real-vault"))
            .unwrap();
        fs::DirBuilder::new()
            .mode(0o700)
            .create(root.join("locks"))
            .unwrap();
        fs::write(root.join("real-vault").join(file), contents).unwrap();
        std::os::unix::fs::symlink("real-vault", root.join("linked-vault")).unwrap();
        let linked = root.join("linked-vault");
        let (child, stdin, stdout) = Self::spawn_at(&root, &linked, &[]);
        Self {
            root,
            child,
            stdin,
            stdout,
            excludes: Vec::new(),
        }
    }

    fn temp_root() -> PathBuf {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let sequence = COUNTER.fetch_add(1, Ordering::Relaxed);
        std::env::temp_dir().join(format!("exp-mcp-{}-{nonce}-{sequence}", std::process::id()))
    }

    fn spawn_at(
        root: &Path,
        vault: &Path,
        excludes: &[String],
    ) -> (Child, ChildStdin, BufReader<ChildStdout>) {
        let mut command = Command::new(env!("CARGO_BIN_EXE_exp"));
        command
            .arg("mcp")
            .arg("--vault")
            .arg(vault)
            .arg("--lock-dir")
            .arg(root.join("locks"));
        for exclude in excludes {
            command.arg("--exclude").arg(exclude);
        }
        let mut child = command
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();
        let stdin = child.stdin.take().unwrap();
        let stdout = BufReader::new(child.stdout.take().unwrap());
        (child, stdin, stdout)
    }

    fn restart(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let (child, stdin, stdout) =
            Self::spawn_at(&self.root, &self.root.join("vault"), &self.excludes);
        self.child = child;
        self.stdin = stdin;
        self.stdout = stdout;
    }

    fn path(&self, relative: &str) -> PathBuf {
        self.root.join("vault").join(relative)
    }

    fn send_line(&mut self, line: &str) -> Value {
        self.stdin.write_all(line.as_bytes()).unwrap();
        self.stdin.write_all(b"\n").unwrap();
        self.stdin.flush().unwrap();
        let mut response = String::new();
        self.stdout.read_line(&mut response).unwrap();
        serde_json::from_str(&response).unwrap_or_else(|error| {
            panic!("invalid response {response:?}: {error}");
        })
    }

    fn call(&mut self, method: &str, params: Value) -> Value {
        self.send_line(
            &json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": method,
                "params": params
            })
            .to_string(),
        )
    }

    fn tool(&mut self, name: &str, arguments: Value) -> Value {
        let response = self.call(
            "tools/call",
            json!({ "name": name, "arguments": arguments }),
        );
        assert!(response.get("error").is_none(), "{response}");
        response["result"].clone()
    }

    fn retry_scope(&mut self) -> String {
        let result = self.tool("retry_scope", json!({}));
        result["structuredContent"]["retry_scope"]
            .as_str()
            .unwrap()
            .to_owned()
    }

    fn file_revision(&mut self, file: &str) -> String {
        let result = self.tool("file_revision", json!({ "path": file }));
        assert_eq!(result["isError"], false, "{result}");
        result["structuredContent"]["revision"]
            .as_str()
            .unwrap()
            .to_owned()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
        let _ = fs::remove_dir_all(&self.root);
    }
}

const INBOX_ID: &str = "0190f0f0-0000-7000-8000-000000000001";
const BEFORE: &str =
    "* TODO Existing\n:PROPERTIES:\n:ID: 0190f0f0-0000-7000-8000-000000000001\n:END:\n";

#[test]
fn exposes_shared_queries_and_tools_without_writing_vault() {
    let mut fixture = Fixture::new("inbox.org", BEFORE);
    let initialize = fixture.call(
        "initialize",
        json!({ "protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": { "name": "test", "version": "1" } }),
    );
    assert_eq!(initialize["result"]["protocolVersion"], "2025-11-25");
    let listed = fixture.call("tools/list", json!({}));
    let names: Vec<&str> = listed["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap())
        .collect();
    for name in [
        "files",
        "diagnose",
        "file_revision",
        "list",
        "show",
        "search",
        "query",
        "summary",
        "context",
        "retry_scope",
        "capture",
        "create_task",
        "edit_title",
        "set_rank",
        "complete",
        "reopen",
        "refile",
        "move",
        "template_validate",
        "template_preview",
        "template_instantiate",
    ] {
        assert!(names.contains(&name), "missing tool {name}");
    }
    let tools = listed["result"]["tools"].as_array().unwrap();
    for tool in tools {
        assert_eq!(tool["inputSchema"]["type"], "object", "{tool}");
        assert_eq!(tool["inputSchema"]["additionalProperties"], false, "{tool}");
        assert!(tool["annotations"]["readOnlyHint"].is_boolean(), "{tool}");
    }
    let edit_title = tools
        .iter()
        .find(|tool| tool["name"] == "edit_title")
        .unwrap();
    assert_eq!(edit_title["annotations"]["readOnlyHint"], false);
    assert_eq!(
        edit_title["inputSchema"]["properties"]["title"]["maxLength"],
        4096
    );
    assert_eq!(
        edit_title["inputSchema"]["properties"]["expected_revision"]["maxLength"],
        96
    );
    assert_eq!(
        edit_title["inputSchema"]["required"],
        json!([
            "retry_scope",
            "retry_key",
            "target",
            "expected_revision",
            "title"
        ])
    );

    let files = fixture.tool("files", json!({}));
    assert_eq!(files["isError"], false);
    assert_eq!(files["structuredContent"]["files"], json!(["inbox.org"]));

    let show = fixture.tool("show", json!({ "selector": INBOX_ID }));
    assert_eq!(show["structuredContent"]["node"]["title"], "Existing");
    let list = fixture.tool("list", json!({ "today": "2026-12-25" }));
    assert_eq!(list["structuredContent"]["count"], 1);
    let context = fixture.tool("context", json!({ "selector": INBOX_ID }));
    assert_eq!(context["structuredContent"]["node"]["title"], "Existing");
    let query = fixture.tool(
        "query",
        json!({ "query": "archived:false", "today": "2026-12-25" }),
    );
    assert_eq!(query["isError"], false);
    let summary = fixture.tool("summary", json!({}));
    assert_eq!(summary["isError"], false);

    let missing = fixture.tool("show", json!({ "selector": "missing-id" }));
    assert_eq!(missing["isError"], true);
    assert_eq!(
        missing["structuredContent"]["error"]["code"],
        "validation_error"
    );

    let unknown = fixture.call(
        "tools/call",
        json!({ "name": "no_such_tool", "arguments": {} }),
    );
    assert_eq!(unknown["error"]["code"], -32602);
    assert_eq!(
        fs::read(fixture.path("inbox.org")).unwrap(),
        BEFORE.as_bytes()
    );
}

#[test]
fn rejects_oversized_frames_and_supports_explicit_protocol_errors() {
    let mut fixture = Fixture::new("inbox.org", BEFORE);
    let oversized = "x".repeat(70_000);
    let response = fixture.send_line(&oversized);
    assert_eq!(response["error"]["code"], -32002);
    assert_eq!(response["id"], Value::Null);

    let invalid = fixture.send_line("<not json>");
    assert_eq!(invalid["error"]["code"], -32700);
    let batch = fixture.send_line(r#"[{"jsonrpc":"2.0","method":"ping","id":1}]"#);
    assert_eq!(batch["error"]["code"], -32600);
    let unknown = fixture.call("system.ping", json!({}));
    assert_eq!(unknown["error"]["code"], -32601);

    let bad_params = fixture.call(
        "tools/call",
        json!({ "name": "files", "arguments": { "extra": 1 } }),
    );
    assert_eq!(bad_params["error"]["code"], -32602);

    let ping = fixture.call("ping", json!({}));
    assert_eq!(ping["result"], json!({}));

    fixture
        .stdin
        .write_all(br#"{"jsonrpc":"2.0","method":"notifications/initialized"}"#)
        .unwrap();
    fixture.stdin.write_all(b"\n").unwrap();
    fixture.stdin.flush().unwrap();
    let after_notification = fixture.call("ping", json!({}));
    assert_eq!(after_notification["result"], json!({}));
    assert_eq!(after_notification["id"], 1);
}

#[test]
fn mutation_requires_scope_revision_and_replays_recorded_outcomes() {
    let mut fixture = Fixture::new("inbox.org", BEFORE);
    let scope = fixture.retry_scope();
    let revision = fixture.file_revision("inbox.org");
    assert_eq!(
        revision,
        FileRevision::from_bytes(BEFORE.as_bytes()).to_string()
    );

    let wrong_scope = fixture.tool(
        "edit_title",
        json!({
            "retry_scope": "00000000000000000000000000000000",
            "retry_key": "edit-1",
            "target": INBOX_ID,
            "expected_revision": revision,
            "title": "Renamed"
        }),
    );
    assert_eq!(wrong_scope["isError"], true);
    assert_eq!(
        wrong_scope["structuredContent"]["error"]["code"],
        "retry_conflict"
    );

    let invalid_title = fixture.call(
        "tools/call",
        json!({
            "name": "edit_title",
            "arguments": {
                "retry_scope": scope,
                "retry_key": "edit-1",
                "target": INBOX_ID,
                "expected_revision": revision,
                "title": " leading"
            }
        }),
    );
    assert_eq!(invalid_title["error"]["code"], -32602);

    let stale = fixture.tool(
        "edit_title",
        json!({
            "retry_scope": scope,
            "retry_key": "edit-1",
            "target": INBOX_ID,
            "expected_revision": format!("{} (2 bytes)", "0".repeat(64)),
            "title": "Renamed"
        }),
    );
    assert_eq!(stale["isError"], true);
    assert_eq!(stale["structuredContent"]["error"]["code"], "conflict");
    assert_eq!(
        fs::read(fixture.path("inbox.org")).unwrap(),
        BEFORE.as_bytes()
    );

    let replayed = fixture.tool(
        "edit_title",
        json!({
            "retry_scope": scope,
            "retry_key": "edit-1",
            "target": INBOX_ID,
            "expected_revision": format!("{} (2 bytes)", "0".repeat(64)),
            "title": "Renamed"
        }),
    );
    assert_eq!(replayed, stale);

    let reused = fixture.tool(
        "edit_title",
        json!({
            "retry_scope": scope,
            "retry_key": "edit-1",
            "target": INBOX_ID,
            "expected_revision": revision,
            "title": "Renamed"
        }),
    );
    assert_eq!(reused["isError"], true);
    assert_eq!(
        reused["structuredContent"]["error"]["code"],
        "retry_conflict"
    );

    #[cfg(target_os = "macos")]
    {
        let accepted = fixture.tool(
            "edit_title",
            json!({
                "retry_scope": scope,
                "retry_key": "edit-2",
                "actor_label": "test agent",
                "target": INBOX_ID,
                "expected_revision": revision,
                "title": "Renamed"
            }),
        );
        assert_eq!(accepted["isError"], false, "{accepted}");
        assert_eq!(accepted["structuredContent"]["path"], "inbox.org");
        assert_eq!(accepted["structuredContent"]["id"], INBOX_ID);
        assert_ne!(accepted["structuredContent"]["revision"], revision);
        assert_eq!(accepted["structuredContent"]["actor"], "mcp-stdio");
        assert_eq!(accepted["structuredContent"]["actor_label"], "test agent");
        let after = fs::read(fixture.path("inbox.org")).unwrap();
        assert_eq!(
            String::from_utf8(after.clone()).unwrap(),
            BEFORE.replace("Existing", "Renamed")
        );

        let replay = fixture.tool(
            "edit_title",
            json!({
                "retry_scope": scope,
                "retry_key": "edit-2",
                "actor_label": "test agent",
                "target": INBOX_ID,
                "expected_revision": revision,
                "title": "Renamed"
            }),
        );
        assert_eq!(replay, accepted);
        assert_eq!(fs::read(fixture.path("inbox.org")).unwrap(), after);
    }
}

#[test]
fn second_server_cannot_share_an_active_coordination_directory() {
    let mut fixture = Fixture::new("inbox.org", BEFORE);
    let _ = fixture.retry_scope();
    let second = Command::new(env!("CARGO_BIN_EXE_exp"))
        .arg("mcp")
        .arg("--vault")
        .arg(fixture.root.join("vault"))
        .arg("--lock-dir")
        .arg(fixture.root.join("locks"))
        .output()
        .unwrap();
    assert_eq!(second.status.code(), Some(4));
    assert!(
        String::from_utf8_lossy(&second.stderr).contains("exclusive retry ledger ownership"),
        "{}",
        String::from_utf8_lossy(&second.stderr)
    );
}

#[test]
fn bounds_oversized_results_and_recovers_for_later_requests() {
    let huge = format!(
        "* TODO {}\n:PROPERTIES:\n:ID: 0190f0f0-0000-7000-8000-000000000009\n:END:\n",
        "x".repeat(600_000)
    );
    let mut fixture = Fixture::new("huge.org", &huge);
    let response = fixture.call("tools/call", json!({ "name": "list", "arguments": {} }));
    assert_eq!(response["error"]["code"], -32008, "{response}");
    assert_eq!(response["id"], 1);
    assert!(response.get("result").is_none());
    assert_eq!(fs::read_to_string(fixture.path("huge.org")).unwrap(), huge);

    let ping = fixture.call("ping", json!({}));
    assert_eq!(ping["result"], json!({}));
}

#[test]
fn ledger_scope_and_recorded_errors_survive_restart_without_writing() {
    let mut fixture = Fixture::new("inbox.org", BEFORE);
    let scope = fixture.retry_scope();
    let params = json!({
        "retry_scope": scope,
        "retry_key": "edit-restart",
        "target": INBOX_ID,
        "expected_revision": format!("{} (2 bytes)", "0".repeat(64)),
        "title": "Renamed"
    });
    let first = fixture.tool("edit_title", params.clone());
    assert_eq!(first["isError"], true);
    assert_eq!(first["structuredContent"]["error"]["code"], "conflict");

    fixture.restart();
    assert_eq!(fixture.retry_scope(), scope);
    let replay = fixture.tool("edit_title", params.clone());
    assert_eq!(replay, first);

    let mut different = params;
    different["title"] = json!("Different");
    let reused = fixture.tool("edit_title", different);
    assert_eq!(reused["isError"], true);
    assert_eq!(
        reused["structuredContent"]["error"]["code"],
        "retry_conflict"
    );
    assert_eq!(
        fs::read(fixture.path("inbox.org")).unwrap(),
        BEFORE.as_bytes()
    );
}

#[test]
fn rejects_missing_or_unsafe_coordination_configuration() {
    let fixture = Fixture::new("inbox.org", BEFORE);
    let vault = fixture.path("");
    let exp = env!("CARGO_BIN_EXE_exp");

    let missing = Command::new(exp)
        .args(["mcp", "--vault"])
        .arg(&vault)
        .output()
        .unwrap();
    assert_eq!(missing.status.code(), Some(2));
    assert!(missing.stdout.is_empty());
    assert!(String::from_utf8_lossy(&missing.stderr).contains("--lock-dir"));

    let inside = vault.join("nested-locks");
    fs::DirBuilder::new().mode(0o700).create(&inside).unwrap();
    let inside_output = Command::new(exp)
        .args(["mcp", "--vault"])
        .arg(&vault)
        .arg("--lock-dir")
        .arg(&inside)
        .output()
        .unwrap();
    assert_eq!(inside_output.status.code(), Some(3));
    assert!(String::from_utf8_lossy(&inside_output.stderr).contains("outside the vault"));

    let shared = fixture.root.join("shared-locks");
    fs::DirBuilder::new().mode(0o755).create(&shared).unwrap();
    fs::set_permissions(&shared, fs::Permissions::from_mode(0o755)).unwrap();
    let shared_output = Command::new(exp)
        .args(["mcp", "--vault"])
        .arg(&vault)
        .arg("--lock-dir")
        .arg(&shared)
        .output()
        .unwrap();
    assert_eq!(shared_output.status.code(), Some(3));

    let with_format = Command::new(exp)
        .args(["mcp", "--vault"])
        .arg(&vault)
        .args([
            "--lock-dir",
            fixture.root.join("locks").to_str().unwrap(),
            "--json",
        ])
        .output()
        .unwrap();
    assert_eq!(with_format.status.code(), Some(2));
    let leading_format = Command::new(exp)
        .args(["--format", "json", "mcp", "--vault"])
        .arg(&vault)
        .arg("--lock-dir")
        .arg(fixture.root.join("locks"))
        .output()
        .unwrap();
    assert_eq!(leading_format.status.code(), Some(2));
}

#[cfg(target_os = "macos")]
#[test]
fn exposes_validated_mutations_and_coordinated_move_through_mcp() {
    const PARENT_ID: &str = "0190f0f0-0000-7000-8000-000000000001";
    const CHILD_ID: &str = "0190f0f0-0000-7000-8000-000000000002";
    const DEST_ID: &str = "0190f0f0-0000-7000-8000-000000000003";
    let tasks = format!(
        "#+TITLE: Tasks\n* TODO Parent\n:PROPERTIES:\n:ID: {PARENT_ID}\n:END:\n* TODO Child\n:PROPERTIES:\n:ID: {CHILD_ID}\n:END:\n"
    );
    let other =
        format!("#+TITLE: Other\n* TODO Destination\n:PROPERTIES:\n:ID: {DEST_ID}\n:END:\n");
    let mut fixture =
        Fixture::with_files(&[("tasks.org", tasks.as_str()), ("other.org", other.as_str())]);
    let scope = fixture.retry_scope();
    let revision = fixture.file_revision("tasks.org");

    let capture_params = json!({
        "retry_scope": scope,
        "retry_key": "capture-1",
        "actor_label": "agent",
        "file": "tasks.org",
        "expected_revision": revision,
        "title": "Captured",
    });
    let captured = fixture.tool("capture", capture_params.clone());
    assert_eq!(captured["isError"], false, "{captured}");
    let report = &captured["structuredContent"];
    assert_eq!(report["path"], "tasks.org");
    assert_eq!(report["state"], "TODO");
    assert_eq!(report["title"], "Captured");
    assert_eq!(report["created"], true);
    assert_eq!(report["actor"], "mcp-stdio");
    assert_eq!(report["actor_label"], "agent");
    let after_capture = fs::read_to_string(fixture.path("tasks.org")).unwrap();
    assert!(after_capture.contains("* TODO Captured\n"));
    let replayed_capture = fixture.tool("capture", capture_params);
    assert_eq!(replayed_capture, captured);
    assert_eq!(
        fs::read_to_string(fixture.path("tasks.org")).unwrap(),
        after_capture
    );

    let revision = fixture.file_revision("tasks.org");
    let create_params = json!({
        "retry_scope": scope,
        "retry_key": "create-1",
        "file": "tasks.org",
        "expected_revision": revision,
        "state": "TODO",
        "title": "Created",
    });
    let created = fixture.tool("create_task", create_params.clone());
    assert_eq!(created["isError"], false, "{created}");
    let created_report = &created["structuredContent"];
    assert_eq!(created_report["path"], "tasks.org");
    assert_eq!(created_report["state"], "TODO");
    assert_eq!(created_report["actor"], "mcp-stdio");
    assert!(created_report["actor_label"].is_null());
    let created_id = created_report["id"].as_str().unwrap().to_owned();
    assert!(created_report["revision"].as_str().is_some());
    assert_eq!(fixture.tool("create_task", create_params), created);
    assert!(
        fs::read_to_string(fixture.path("tasks.org"))
            .unwrap()
            .contains(&format!(":ID: {created_id}"))
    );

    let revision = fixture.file_revision("tasks.org");
    let edited = fixture.tool(
        "edit_title",
        json!({
            "retry_scope": scope,
            "retry_key": "edit-1",
            "target": created_id,
            "expected_revision": revision,
            "title": "Renamed",
        }),
    );
    assert_eq!(edited["isError"], false, "{edited}");
    assert_eq!(edited["structuredContent"]["path"], "tasks.org");
    assert_eq!(edited["structuredContent"]["id"], created_id);
    assert_eq!(edited["structuredContent"]["actor"], "mcp-stdio");
    assert!(
        fs::read_to_string(fixture.path("tasks.org"))
            .unwrap()
            .contains("* TODO Renamed")
    );

    let revision = fixture.file_revision("tasks.org");
    let ranked = fixture.tool(
        "set_rank",
        json!({
            "retry_scope": scope,
            "retry_key": "rank-1",
            "target": created_id,
            "expected_revision": revision,
            "rank": "A1",
        }),
    );
    assert_eq!(ranked["isError"], false, "{ranked}");
    assert_eq!(ranked["structuredContent"]["id"], created_id);
    assert!(
        fs::read_to_string(fixture.path("tasks.org"))
            .unwrap()
            .contains(":EXP_RANK: A1")
    );

    let revision = fixture.file_revision("tasks.org");
    let completed = fixture.tool(
        "complete",
        json!({
            "retry_scope": scope,
            "retry_key": "complete-1",
            "target": created_id,
            "expected_revision": revision,
            "completed_at": "2026-12-27 12:00",
        }),
    );
    assert_eq!(completed["isError"], false, "{completed}");
    assert_eq!(completed["structuredContent"]["previous_state"], "TODO");
    assert_eq!(completed["structuredContent"]["state"], "DONE");
    assert!(
        fs::read_to_string(fixture.path("tasks.org"))
            .unwrap()
            .contains("* DONE Renamed")
    );

    let revision = fixture.file_revision("tasks.org");
    let reopened = fixture.tool(
        "reopen",
        json!({
            "retry_scope": scope,
            "retry_key": "reopen-1",
            "target": created_id,
            "expected_revision": revision,
            "completed_at": "2026-12-27 12:00",
        }),
    );
    assert_eq!(reopened["isError"], false, "{reopened}");
    assert_eq!(reopened["structuredContent"]["previous_state"], "DONE");
    assert_eq!(reopened["structuredContent"]["state"], "TODO");
    assert!(
        fs::read_to_string(fixture.path("tasks.org"))
            .unwrap()
            .contains("* TODO Renamed")
    );

    let revision = fixture.file_revision("tasks.org");
    let refiled = fixture.tool(
        "refile",
        json!({
            "retry_scope": scope,
            "retry_key": "refile-1",
            "target": CHILD_ID,
            "expected_revision": revision,
            "parent": PARENT_ID,
        }),
    );
    assert_eq!(refiled["isError"], false, "{refiled}");
    assert_eq!(refiled["structuredContent"]["id"], CHILD_ID);
    assert_eq!(refiled["structuredContent"]["path"], "tasks.org");
    assert!(
        fs::read_to_string(fixture.path("tasks.org"))
            .unwrap()
            .contains("** TODO Child")
    );

    let move_params = json!({
        "retry_scope": scope,
        "retry_key": "move-1",
        "target": CHILD_ID,
        "source_revision": fixture.file_revision("tasks.org"),
        "parent": DEST_ID,
        "destination_revision": fixture.file_revision("other.org"),
    });
    let moved = fixture.tool("move", move_params.clone());
    assert_eq!(moved["isError"], false, "{moved}");
    let moved_report = &moved["structuredContent"];
    assert_eq!(moved_report["id"], CHILD_ID);
    assert_eq!(moved_report["source_path"], "tasks.org");
    assert_eq!(moved_report["destination_path"], "other.org");
    assert_eq!(moved_report["journal_retained"], true);
    assert_eq!(moved_report["actor"], "mcp-stdio");
    let tasks_after_move = fs::read(fixture.path("tasks.org")).unwrap();
    let other_after_move = fs::read(fixture.path("other.org")).unwrap();
    assert_eq!(fixture.tool("move", move_params), moved);
    assert_eq!(
        fs::read(fixture.path("tasks.org")).unwrap(),
        tasks_after_move
    );
    assert_eq!(
        fs::read(fixture.path("other.org")).unwrap(),
        other_after_move
    );

    let blocked = fixture.tool(
        "set_rank",
        json!({
            "retry_scope": scope,
            "retry_key": "rank-after-move",
            "target": DEST_ID,
            "expected_revision": moved_report["destination_revision"],
            "rank": "B2",
        }),
    );
    assert_eq!(blocked["isError"], true);
    assert_eq!(blocked["structuredContent"]["error"]["code"], "conflict");
    assert_eq!(
        fs::read(fixture.path("other.org")).unwrap(),
        other_after_move
    );
}

#[test]
fn rejects_invalid_read_tool_parameters_with_invalid_params() {
    let mut fixture = Fixture::new("inbox.org", BEFORE);
    let cases = vec![
        ("search", json!({ "text": "" })),
        ("query", json!({ "query": "" })),
        (
            "query",
            json!({ "query": "archived:false", "today": "2026-02-30" }),
        ),
        ("list", json!({ "today": "not-a-date" })),
        ("file_revision", json!({ "path": "../a.org" })),
        ("file_revision", json!({ "path": "/tmp/a.org" })),
        ("show", json!({ "selector": " padded" })),
        ("context", json!({ "selector": "" })),
        ("summary", json!({ "target": "x".repeat(257) })),
        ("search", json!({ "text": "x".repeat(4097) })),
    ];
    for (name, arguments) in cases {
        let response = fixture.call(
            "tools/call",
            json!({ "name": name, "arguments": arguments }),
        );
        assert_eq!(response["error"]["code"], -32602, "{name}: {response}");
        assert!(response.get("result").is_none(), "{name}: {response}");
        assert_eq!(response["id"], 1);
    }
    assert_eq!(
        fs::read(fixture.path("inbox.org")).unwrap(),
        BEFORE.as_bytes()
    );
}

#[test]
fn resolves_symlinked_vault_path_for_reads_and_mutations() {
    let mut fixture = Fixture::with_symlinked_vault("inbox.org", BEFORE);
    let files = fixture.tool("files", json!({}));
    assert_eq!(files["isError"], false, "{files}");
    assert_eq!(files["structuredContent"]["files"], json!(["inbox.org"]));

    let revision = fixture.file_revision("inbox.org");
    assert_eq!(
        revision,
        FileRevision::from_bytes(BEFORE.as_bytes()).to_string()
    );

    let list = fixture.tool("list", json!({ "today": "2026-12-25" }));
    assert_eq!(list["isError"], false, "{list}");
    assert_eq!(list["structuredContent"]["count"], 1);

    let show = fixture.tool("show", json!({ "selector": INBOX_ID }));
    assert_eq!(show["isError"], false, "{show}");
    assert_eq!(show["structuredContent"]["node"]["title"], "Existing");

    #[cfg(target_os = "macos")]
    {
        let scope = fixture.retry_scope();
        let edited = fixture.tool(
            "edit_title",
            json!({
                "retry_scope": scope,
                "retry_key": "symlink-edit",
                "target": INBOX_ID,
                "expected_revision": revision,
                "title": "Renamed",
            }),
        );
        assert_eq!(edited["isError"], false, "{edited}");
        assert_eq!(
            fs::read_to_string(fixture.root.join("real-vault/inbox.org")).unwrap(),
            BEFORE.replace("Existing", "Renamed")
        );
    }
}

#[cfg(target_os = "macos")]
#[test]
fn partially_applied_move_stays_pending_and_never_replays_terminal_receipt() {
    use std::{
        sync::{
            Arc,
            atomic::{AtomicBool, Ordering as AtomicOrdering},
        },
        thread,
    };

    const MOVE_ID: &str = "0190f0f0-0000-7000-8000-000000000011";
    const TARGET_ID: &str = "0190f0f0-0000-7000-8000-000000000012";
    let mut body = String::with_capacity(4 * 1024 * 1024);
    for line in 0..4096 {
        body.push_str("body line ");
        body.push_str(&line.to_string());
        body.push(' ');
        body.push_str(&"x".repeat(1000));
        body.push('\n');
    }
    let source = format!(
        "#+TITLE: Source\n* TODO Move\n:PROPERTIES:\n:ID: {MOVE_ID}\n:END:\n{body}* Keep\n"
    );
    let destination =
        format!("#+TITLE: Destination\n* TODO Target\n:PROPERTIES:\n:ID: {TARGET_ID}\n:END:\n");
    let mut fixture = Fixture::with_files(&[
        ("source.org", source.as_str()),
        ("destination.org", destination.as_str()),
    ]);
    let scope = fixture.retry_scope();
    let move_arguments = json!({
        "retry_scope": scope,
        "retry_key": "partial-move",
        "target": MOVE_ID,
        "source_revision": fixture.file_revision("source.org"),
        "parent": TARGET_ID,
        "destination_revision": fixture.file_revision("destination.org"),
    });
    let journal = fixture.root.join("locks/move.journal");
    let source_path = fixture.path("source.org");
    let destination_path = fixture.path("destination.org");
    let stop = Arc::new(AtomicBool::new(false));
    let stop_observer = Arc::clone(&stop);
    let journal_observer = journal.clone();
    let source_observer = source_path.clone();
    let observer = thread::spawn(move || {
        while !stop_observer.load(AtomicOrdering::Relaxed) {
            if fs::symlink_metadata(&journal_observer).is_ok() {
                fs::write(
                    &source_observer,
                    b"* TODO External edit\n:PROPERTIES:\n:ID: external\n:END:\n",
                )
                .unwrap();
                return true;
            }
            thread::yield_now();
        }
        false
    });
    let first = fixture.tool("move", move_arguments.clone());
    stop.store(true, AtomicOrdering::Relaxed);
    let observed = observer.join().unwrap();
    assert!(observed, "observer missed move journal publication");
    assert_eq!(first["isError"], true, "{first}");
    assert_eq!(
        first["structuredContent"]["error"]["code"], "uncertain_outcome",
        "{first}"
    );
    assert!(journal.exists());
    let destination_after = fs::read_to_string(&destination_path).unwrap();
    assert!(destination_after.contains("TODO Move"));
    assert!(destination_after.len() >= body.len());
    let source_after = fs::read(&source_path).unwrap();

    let replay = fixture.tool("move", move_arguments.clone());
    assert_eq!(replay["isError"], true, "{replay}");
    assert_eq!(
        replay["structuredContent"]["error"]["code"], "uncertain_outcome",
        "{replay}"
    );
    assert_eq!(fs::read(&source_path).unwrap(), source_after);
    assert_eq!(
        fs::read_to_string(&destination_path).unwrap(),
        destination_after
    );

    fixture.restart();
    let replay_after_restart = fixture.tool("move", move_arguments);
    assert_eq!(
        replay_after_restart["structuredContent"]["error"]["code"], "uncertain_outcome",
        "{replay_after_restart}"
    );
    assert_eq!(fs::read(&source_path).unwrap(), source_after);
    assert_eq!(
        fs::read_to_string(&destination_path).unwrap(),
        destination_after
    );
}

#[test]
fn template_tools_validate_preview_and_instantiate_with_fresh_ids() {
    let templates = concat!(
        "#+TITLE: Templates\n",
        "* Task template\n",
        ":PROPERTIES:\n",
        ":ID: tpl-mcp-task\n",
        ":EXP_TYPE: note\n",
        ":EXP_TEMPLATE: task\n",
        ":END:\n",
        "#+BEGIN_EXAMPLE\n",
        "* TODO Template body\n",
        ":PROPERTIES:\n",
        ":ID: tpl-mcp-root\n",
        ":END:\n",
        "- [ ] Check\n",
        "#+END_EXAMPLE\n",
        "\n",
        "* Custom flow template\n",
        ":PROPERTIES:\n",
        ":ID: tpl-mcp-flow\n",
        ":EXP_TYPE: note\n",
        ":EXP_TEMPLATE: task\n",
        ":END:\n",
        "#+BEGIN_EXAMPLE\n",
        "#+TODO: TODO NEXT | DONE\n",
        "* NEXT Flow task\n",
        ":PROPERTIES:\n",
        ":ID: tpl-mcp-flow-root\n",
        ":END:\n",
        "#+BEGIN_QUOTE\n",
        "Quote [[id:tpl-mcp-flow-root][self]]\n",
        "#+END_QUOTE\n",
        "#+END_EXAMPLE\n",
    );
    let flow = concat!(
        "#+TODO: TODO NEXT | DONE\n",
        "* NEXT Existing\n",
        ":PROPERTIES:\n",
        ":ID: mcp-flow-existing\n",
        ":END:\n",
    );
    let mut fixture = Fixture::with_files(&[
        ("templates.org", templates),
        ("tasks.org", BEFORE),
        ("flow.org", flow),
    ]);
    let initialize = fixture.call(
        "initialize",
        json!({ "protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": { "name": "test", "version": "1" } }),
    );
    assert_eq!(initialize["result"]["protocolVersion"], "2025-11-25");

    let validated = fixture.tool("template_validate", json!({}));
    assert_eq!(validated["isError"], false, "{validated}");
    assert_eq!(
        validated["structuredContent"]["templates"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    assert_eq!(
        validated["structuredContent"]["templates"][0]["id"],
        "tpl-mcp-task"
    );
    let validated_one = fixture.tool("template_validate", json!({ "selector": "tpl-mcp-task" }));
    assert_eq!(
        validated_one["structuredContent"]["templates"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    let missing = fixture.tool("template_validate", json!({ "selector": "missing" }));
    assert_eq!(missing["isError"], true);
    assert_eq!(
        missing["structuredContent"]["error"]["code"],
        "validation_error"
    );

    let preview = fixture.tool(
        "template_preview",
        json!({ "template": "tpl-mcp-task", "file": "tasks.org", "title": "From MCP" }),
    );
    assert_eq!(preview["isError"], false, "{preview}");
    let preview_created = preview["structuredContent"]["created"].as_array().unwrap();
    assert_eq!(preview_created.len(), 1);
    let preview_id = preview_created[0]["id"].as_str().unwrap();
    assert_eq!(
        uuid::Uuid::parse_str(preview_id).unwrap().get_version_num(),
        7
    );
    assert_eq!(
        fs::read(fixture.path("tasks.org")).unwrap(),
        BEFORE.as_bytes()
    );
    let flow_preview = fixture.tool(
        "template_preview",
        json!({ "template": "tpl-mcp-flow", "file": "flow.org", "title": "Flow" }),
    );
    assert_eq!(flow_preview["isError"], false, "{flow_preview}");
    let flow_created = flow_preview["structuredContent"]["created"][0]["id"]
        .as_str()
        .unwrap();
    let flow_inserted = flow_preview["structuredContent"]["edit"]["inserted"]
        .as_str()
        .unwrap();
    assert!(flow_inserted.starts_with("* NEXT Flow\n"));
    assert!(!flow_inserted.contains("#+TODO"));
    assert!(flow_inserted.contains(&format!("Quote [[id:{flow_created}][self]]")));
    assert_eq!(fs::read(fixture.path("flow.org")).unwrap(), flow.as_bytes());

    let scope = fixture.retry_scope();
    let revision = fixture.file_revision("tasks.org");
    let invalid_revision = fixture.call(
        "tools/call",
        json!({
            "name": "template_instantiate",
            "arguments": {
                "retry_scope": scope,
                "retry_key": "template-1",
                "template": "tpl-mcp-task",
                "file": "tasks.org",
                "expected_revision": "not-a-revision",
                "title": "From MCP"
            }
        }),
    );
    assert_eq!(
        invalid_revision["error"]["code"], -32602,
        "{invalid_revision}"
    );
    assert_eq!(
        fs::read(fixture.path("tasks.org")).unwrap(),
        BEFORE.as_bytes()
    );
    let instantiated = fixture.tool(
        "template_instantiate",
        json!({
            "retry_scope": scope,
            "retry_key": "template-1",
            "template": "tpl-mcp-task",
            "file": "tasks.org",
            "expected_revision": revision,
            "title": "From MCP"
        }),
    );
    if !cfg!(target_os = "macos") {
        assert_eq!(instantiated["isError"], true, "{instantiated}");
        let error = &instantiated["structuredContent"]["error"];
        assert_eq!(error["code"], "io_error");
        assert!(
            error["message"]
                .as_str()
                .unwrap()
                .contains("metadata-safe replacement is unavailable"),
            "{instantiated}"
        );
        assert_eq!(
            fs::read(fixture.path("tasks.org")).unwrap(),
            BEFORE.as_bytes()
        );
        assert_eq!(
            fs::read(fixture.path("templates.org")).unwrap(),
            templates.as_bytes()
        );
        return;
    }
    assert_eq!(instantiated["isError"], false, "{instantiated}");
    let created = instantiated["structuredContent"]["created"][0]["id"]
        .as_str()
        .unwrap();
    assert_eq!(uuid::Uuid::parse_str(created).unwrap().get_version_num(), 7);
    assert_ne!(created, preview_id);
    let after = fs::read_to_string(fixture.path("tasks.org")).unwrap();
    assert!(after.starts_with(BEFORE));
    assert!(after.contains("* TODO From MCP\n"));
    assert!(after.contains(&format!(":ID: {created}\n")));
    assert_eq!(
        fs::read(fixture.path("templates.org")).unwrap(),
        templates.as_bytes()
    );
    assert_eq!(instantiated["structuredContent"]["actor"], "mcp-stdio");
    let replay_scope = fixture.retry_scope();
    let replay_revision = fixture.file_revision("tasks.org");
    let replayed = fixture.tool(
        "template_instantiate",
        json!({
            "retry_scope": replay_scope,
            "retry_key": "template-1",
            "template": "tpl-mcp-task",
            "file": "tasks.org",
            "expected_revision": replay_revision,
            "title": "From MCP"
        }),
    );
    assert_eq!(replayed["isError"], true, "{replayed}");
    assert_eq!(
        replayed["structuredContent"]["error"]["code"],
        "retry_conflict"
    );
    assert_eq!(
        fs::read_to_string(fixture.path("tasks.org")).unwrap(),
        after
    );

    let flow_scope = fixture.retry_scope();
    let flow_revision = fixture.file_revision("flow.org");
    let flow_instantiated = fixture.tool(
        "template_instantiate",
        json!({
            "retry_scope": flow_scope,
            "retry_key": "template-flow",
            "template": "tpl-mcp-flow",
            "file": "flow.org",
            "expected_revision": flow_revision,
            "title": "Flow"
        }),
    );
    assert_eq!(flow_instantiated["isError"], false, "{flow_instantiated}");
    let flow_created = flow_instantiated["structuredContent"]["created"][0]["id"]
        .as_str()
        .unwrap();
    let flow_after = fs::read_to_string(fixture.path("flow.org")).unwrap();
    assert_eq!(flow_after.matches("#+TODO:").count(), 1);
    assert!(flow_after.contains(&format!("Quote [[id:{flow_created}][self]]")));
    assert_eq!(
        fs::read(fixture.path("templates.org")).unwrap(),
        templates.as_bytes()
    );
}

#[test]
fn excludes_hide_files_from_reads_and_mutations_through_mcp() {
    const PUBLIC_PARENT_ID: &str = "0190f0f0-0000-7000-8000-000000000001";
    const PUBLIC_CHILD_ID: &str = "0190f0f0-0000-7000-8000-000000000002";
    const PUBLIC_DEST_ID: &str = "0190f0f0-0000-7000-8000-000000000003";
    const SECRET_ID: &str = "0190f0f0-0000-7000-8000-000000000004";
    const SECRET_PARENT_ID: &str = "0190f0f0-0000-7000-8000-000000000005";
    const NEIGHBOR_ID: &str = "0190f0f0-0000-7000-8000-000000000006";

    let tasks = format!(
        "#+TITLE: Tasks\n* TODO Parent\n:PROPERTIES:\n:ID: {PUBLIC_PARENT_ID}\n:END:\n* TODO Child\n:PROPERTIES:\n:ID: {PUBLIC_CHILD_ID}\n:END:\n"
    );
    let other =
        format!("#+TITLE: Other\n* TODO Destination\n:PROPERTIES:\n:ID: {PUBLIC_DEST_ID}\n:END:\n");
    let templates = concat!(
        "#+TITLE: Templates\n",
        "* Task template\n",
        ":PROPERTIES:\n",
        ":ID: tpl-exclude-task\n",
        ":EXP_TYPE: note\n",
        ":EXP_TEMPLATE: task\n",
        ":END:\n",
        "#+BEGIN_EXAMPLE\n",
        "* TODO Template body\n",
        ":PROPERTIES:\n",
        ":ID: tpl-exclude-root\n",
        ":END:\n",
        "#+END_EXAMPLE\n",
    );
    let secret = format!(
        "#+TITLE: Secret\n* TODO Secret parent\n:PROPERTIES:\n:ID: {SECRET_PARENT_ID}\n:END:\n* TODO Secret child\n:PROPERTIES:\n:ID: {SECRET_ID}\n:END:\n* TODO Colliding child\n:PROPERTIES:\n:ID: {PUBLIC_CHILD_ID}\n:END:\n"
    );
    let neighbor =
        format!("#+TITLE: Neighbor\n* TODO Neighbor\n:PROPERTIES:\n:ID: {NEIGHBOR_ID}\n:END:\n");
    let tasks_revision = FileRevision::from_bytes(tasks.as_bytes()).to_string();
    let other_revision = FileRevision::from_bytes(other.as_bytes()).to_string();
    let secret_revision = FileRevision::from_bytes(secret.as_bytes()).to_string();
    let mut fixture = Fixture::with_files_and_excludes(
        &[
            ("templates.org", templates),
            ("tasks.org", tasks.as_str()),
            ("other.org", other.as_str()),
            ("secret/a.org", secret.as_str()),
            ("secret2/public.org", neighbor.as_str()),
        ],
        &["./secret"],
    );
    let scope = fixture.retry_scope();

    let files = fixture.tool("files", json!({}));
    assert_eq!(
        files["structuredContent"]["files"],
        json!([
            "other.org",
            "secret2/public.org",
            "tasks.org",
            "templates.org"
        ])
    );
    for tool in ["show", "context"] {
        let visible = fixture.tool(tool, json!({ "selector": PUBLIC_CHILD_ID }));
        assert_eq!(visible["isError"], false, "{tool}: {visible}");
        assert_eq!(
            visible["structuredContent"]["node"]["path"], "tasks.org",
            "{tool}: {visible}"
        );
        assert_eq!(
            visible["structuredContent"]["node"]["title"], "Child",
            "{tool}: {visible}"
        );
    }
    let secret_revision_read = fixture.tool("file_revision", json!({ "path": "secret/a.org" }));
    assert_eq!(
        secret_revision_read["isError"], true,
        "{secret_revision_read}"
    );
    assert_eq!(
        secret_revision_read["structuredContent"]["error"]["code"],
        "validation_error"
    );
    let secret_show = fixture.tool("show", json!({ "selector": SECRET_ID }));
    assert_eq!(secret_show["isError"], true, "{secret_show}");
    assert_eq!(
        secret_show["structuredContent"]["error"]["code"],
        "validation_error"
    );
    let list = fixture.tool("list", json!({ "today": "2026-12-25" }));
    assert_eq!(list["isError"], false, "{list}");
    assert!(!list.to_string().contains("Secret"));

    let preview_excluded = fixture.tool(
        "template_preview",
        json!({
            "template": "tpl-exclude-task",
            "file": "secret/a.org",
            "title": "Blocked"
        }),
    );
    assert_eq!(preview_excluded["isError"], true, "{preview_excluded}");
    assert_eq!(
        preview_excluded["structuredContent"]["error"]["code"],
        "validation_error"
    );
    let preview_error = preview_excluded["structuredContent"]["error"].clone();
    let missing_template_preview = fixture.tool(
        "template_preview",
        json!({
            "template": "missing-template",
            "file": "secret/a.org",
            "title": "Blocked"
        }),
    );
    assert_eq!(
        missing_template_preview["structuredContent"]["error"], preview_error,
        "{missing_template_preview}"
    );

    let rejected = vec![
        (
            "template_instantiate",
            json!({
                "retry_scope": scope.clone(),
                "retry_key": "rejected-template",
                "template": "tpl-exclude-task",
                "file": "secret/a.org",
                "expected_revision": secret_revision,
                "title": "Blocked"
            }),
        ),
        (
            "capture",
            json!({
                "retry_scope": scope.clone(),
                "retry_key": "rejected-capture",
                "file": "secret/a.org",
                "expected_revision": secret_revision,
                "title": "Blocked"
            }),
        ),
        (
            "create_task",
            json!({
                "retry_scope": scope.clone(),
                "retry_key": "rejected-create",
                "file": "secret/a.org",
                "expected_revision": secret_revision,
                "state": "TODO",
                "title": "Blocked"
            }),
        ),
        (
            "edit_title",
            json!({
                "retry_scope": scope.clone(),
                "retry_key": "rejected-edit",
                "target": SECRET_ID,
                "expected_revision": secret_revision,
                "title": "Blocked"
            }),
        ),
        (
            "set_rank",
            json!({
                "retry_scope": scope.clone(),
                "retry_key": "rejected-rank",
                "target": SECRET_ID,
                "expected_revision": secret_revision,
                "rank": "A1"
            }),
        ),
        (
            "complete",
            json!({
                "retry_scope": scope.clone(),
                "retry_key": "rejected-complete",
                "target": SECRET_ID,
                "expected_revision": secret_revision,
                "completed_at": "2026-12-27 12:00"
            }),
        ),
        (
            "reopen",
            json!({
                "retry_scope": scope.clone(),
                "retry_key": "rejected-reopen",
                "target": SECRET_ID,
                "expected_revision": secret_revision,
                "completed_at": "2026-12-27 12:00"
            }),
        ),
        (
            "refile",
            json!({
                "retry_scope": scope.clone(),
                "retry_key": "rejected-refile",
                "target": SECRET_ID,
                "expected_revision": secret_revision,
                "parent": SECRET_PARENT_ID
            }),
        ),
        (
            "move",
            json!({
                "retry_scope": scope.clone(),
                "retry_key": "rejected-move-source",
                "target": SECRET_ID,
                "source_revision": secret_revision,
                "parent": PUBLIC_DEST_ID,
                "destination_revision": other_revision
            }),
        ),
        (
            "move",
            json!({
                "retry_scope": scope.clone(),
                "retry_key": "rejected-move-parent",
                "target": PUBLIC_CHILD_ID,
                "source_revision": tasks_revision,
                "parent": SECRET_PARENT_ID,
                "destination_revision": secret_revision
            }),
        ),
        (
            "refile",
            json!({
                "retry_scope": scope.clone(),
                "retry_key": "rejected-refile-parent",
                "target": PUBLIC_CHILD_ID,
                "expected_revision": tasks_revision,
                "parent": SECRET_PARENT_ID
            }),
        ),
    ];
    for (tool, arguments) in rejected {
        let result = fixture.tool(tool, arguments);
        assert_eq!(result["isError"], true, "{tool}: {result}");
        assert_eq!(
            result["structuredContent"]["error"]["code"], "validation_error",
            "{tool}: {result}"
        );
        if tool == "template_instantiate" {
            assert_eq!(
                result["structuredContent"]["error"], preview_error,
                "{result}"
            );
        }
    }
    let stale_rejected = fixture.tool(
        "capture",
        json!({
            "retry_scope": scope,
            "retry_key": "rejected-capture-stale",
            "file": "secret/a.org",
            "expected_revision": secret_revision,
            "title": "Blocked"
        }),
    );
    assert_eq!(stale_rejected["isError"], true, "{stale_rejected}");
    assert_eq!(
        stale_rejected["structuredContent"]["error"]["code"],
        "validation_error"
    );
    let reused_after_rejection = fixture.tool(
        "capture",
        json!({
            "retry_scope": scope,
            "retry_key": "rejected-capture-stale",
            "file": "other.org",
            "expected_revision": FileRevision::from_bytes(b"stale").to_string(),
            "title": "Stale"
        }),
    );
    assert_eq!(
        reused_after_rejection["isError"], true,
        "{reused_after_rejection}"
    );
    assert_eq!(
        reused_after_rejection["structuredContent"]["error"]["code"], "conflict",
        "{reused_after_rejection}"
    );
    assert_eq!(
        fs::read_to_string(fixture.path("secret/a.org")).unwrap(),
        secret
    );
    assert_eq!(
        fs::read_to_string(fixture.path("tasks.org")).unwrap(),
        tasks
    );
    assert_eq!(
        fs::read_to_string(fixture.path("other.org")).unwrap(),
        other
    );
    assert_eq!(
        fs::read_to_string(fixture.path("templates.org")).unwrap(),
        templates
    );

    #[cfg(target_os = "macos")]
    {
        let templates_revision = fixture.file_revision("templates.org");
        assert_eq!(
            templates_revision,
            FileRevision::from_bytes(templates.as_bytes()).to_string()
        );
        let tasks_revision = fixture.file_revision("tasks.org");
        let instantiated = fixture.tool(
            "template_instantiate",
            json!({
                "retry_scope": scope,
                "retry_key": "rejected-template",
                "template": "tpl-exclude-task",
                "file": "tasks.org",
                "expected_revision": tasks_revision,
                "title": "From MCP"
            }),
        );
        assert_eq!(instantiated["isError"], false, "{instantiated}");
        assert!(
            fs::read_to_string(fixture.path("tasks.org"))
                .unwrap()
                .contains("* TODO From MCP\n")
        );

        let other_revision = fixture.file_revision("other.org");
        let captured = fixture.tool(
            "capture",
            json!({
                "retry_scope": scope,
                "retry_key": "rejected-capture",
                "file": "other.org",
                "expected_revision": other_revision,
                "title": "Captured"
            }),
        );
        assert_eq!(captured["isError"], false, "{captured}");
        assert_eq!(captured["structuredContent"]["path"], "other.org");

        let tasks_revision = fixture.file_revision("tasks.org");
        let created = fixture.tool(
            "create_task",
            json!({
                "retry_scope": scope,
                "retry_key": "rejected-create",
                "file": "tasks.org",
                "expected_revision": tasks_revision,
                "state": "TODO",
                "title": "Created"
            }),
        );
        assert_eq!(created["isError"], false, "{created}");
        let created_id = created["structuredContent"]["id"]
            .as_str()
            .unwrap()
            .to_owned();

        let tasks_revision = fixture.file_revision("tasks.org");
        let edited = fixture.tool(
            "edit_title",
            json!({
                "retry_scope": scope,
                "retry_key": "visible-edit",
                "target": created_id,
                "expected_revision": tasks_revision,
                "title": "Renamed"
            }),
        );
        assert_eq!(edited["isError"], false, "{edited}");
        assert!(edited["structuredContent"]["actor_label"].is_null());

        let tasks_revision = fixture.file_revision("tasks.org");
        let ranked = fixture.tool(
            "set_rank",
            json!({
                "retry_scope": scope,
                "retry_key": "visible-rank",
                "target": created_id,
                "expected_revision": tasks_revision,
                "rank": "A1"
            }),
        );
        assert_eq!(ranked["isError"], false, "{ranked}");

        let tasks_revision = fixture.file_revision("tasks.org");
        let completed = fixture.tool(
            "complete",
            json!({
                "retry_scope": scope,
                "retry_key": "visible-complete",
                "target": created_id,
                "expected_revision": tasks_revision,
                "completed_at": "2026-12-27 12:00"
            }),
        );
        assert_eq!(completed["isError"], false, "{completed}");

        let tasks_revision = fixture.file_revision("tasks.org");
        let reopened = fixture.tool(
            "reopen",
            json!({
                "retry_scope": scope,
                "retry_key": "visible-reopen",
                "target": created_id,
                "expected_revision": tasks_revision,
                "completed_at": "2026-12-27 12:00"
            }),
        );
        assert_eq!(reopened["isError"], false, "{reopened}");

        let tasks_revision = fixture.file_revision("tasks.org");
        let refiled = fixture.tool(
            "refile",
            json!({
                "retry_scope": scope,
                "retry_key": "visible-refile",
                "target": PUBLIC_CHILD_ID,
                "expected_revision": tasks_revision,
                "parent": PUBLIC_PARENT_ID
            }),
        );
        assert_eq!(refiled["isError"], false, "{refiled}");
        assert!(
            fs::read_to_string(fixture.path("tasks.org"))
                .unwrap()
                .contains("** TODO Child\n")
        );

        let source_revision = fixture.file_revision("tasks.org");
        let destination_revision = fixture.file_revision("other.org");
        let moved = fixture.tool(
            "move",
            json!({
                "retry_scope": scope,
                "retry_key": "visible-move",
                "target": PUBLIC_CHILD_ID,
                "source_revision": source_revision,
                "parent": PUBLIC_DEST_ID,
                "destination_revision": destination_revision
            }),
        );
        assert_eq!(moved["isError"], false, "{moved}");
        assert_eq!(moved["structuredContent"]["source_path"], "tasks.org");
        assert_eq!(moved["structuredContent"]["destination_path"], "other.org");
        assert_eq!(
            fs::read_to_string(fixture.path("secret/a.org")).unwrap(),
            secret
        );
        assert_eq!(
            fs::read_to_string(fixture.path("templates.org")).unwrap(),
            templates
        );
    }
}
