use std::{
    fs,
    path::PathBuf,
    process::Command,
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use exponential_core::CommandName;
use serde_json::Value;

static COUNTER: AtomicU64 = AtomicU64::new(0);

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
        let path =
            std::env::temp_dir().join(format!("exp-{label}-{}-{nonce}-{seq}", std::process::id()));
        fs::create_dir(&path).unwrap();
        Self(path)
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn exp() -> Command {
    Command::new(env!("CARGO_BIN_EXE_exp"))
}

#[test]
fn files_supports_human_and_stable_json_output() {
    let vault = TempDir::new("files-json");
    fs::create_dir(vault.0.join("notes")).unwrap();
    fs::create_dir(vault.0.join("excluded")).unwrap();
    fs::write(vault.0.join("TODO.org"), "* TODO Task\n").unwrap();
    fs::write(vault.0.join("notes/unmanaged.org"), "* Note\n").unwrap();
    fs::write(vault.0.join("excluded/skip.org"), "* Skip\n").unwrap();

    let human = exp()
        .args(["files", "--vault"])
        .arg(&vault.0)
        .args(["--exclude", "./excluded", "--format", "human"])
        .output()
        .unwrap();
    assert_eq!(human.status.code(), Some(0));
    assert!(human.stderr.is_empty());
    assert_eq!(
        String::from_utf8(human.stdout).unwrap(),
        "TODO.org\nnotes/unmanaged.org\n"
    );

    for args in [
        vec![
            "files".into(),
            "--vault".into(),
            vault.0.to_string_lossy().into_owned(),
            "--exclude".into(),
            "./excluded".into(),
            "--json".into(),
        ],
        vec![
            "--format".into(),
            "json".into(),
            "files".into(),
            "--vault".into(),
            vault.0.to_string_lossy().into_owned(),
            "--exclude".into(),
            "./excluded".into(),
        ],
    ] {
        let output = exp().args(&args).output().unwrap();
        assert_eq!(output.status.code(), Some(0));
        assert!(output.stderr.is_empty());

        let payload: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(payload["schema_version"], 1);
        assert_eq!(payload["command"], "files");
        assert_eq!(payload["ok"], true);
        assert!(payload.get("error").is_none());
        assert_eq!(payload["data"]["vault"], vault.0.display().to_string());
        assert_eq!(payload["data"]["excludes"], serde_json::json!(["excluded"]));
        assert_eq!(
            payload["data"]["files"],
            serde_json::json!(["TODO.org", "notes/unmanaged.org"])
        );
    }
}

#[test]
fn version_supports_human_and_json_output() {
    let human = exp().arg("--version").output().unwrap();
    assert_eq!(human.status.code(), Some(0));
    assert!(human.stderr.is_empty());
    assert_eq!(
        String::from_utf8(human.stdout).unwrap(),
        format!("exp {}\n", env!("CARGO_PKG_VERSION"))
    );

    for args in [["version", "--json"], ["--version", "--json"]] {
        let output = exp().args(args).output().unwrap();
        assert_eq!(output.status.code(), Some(0));
        assert!(output.stderr.is_empty());

        let payload: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(payload["schema_version"], 1);
        assert_eq!(payload["command"], "version");
        assert_eq!(payload["ok"], true);
        assert_eq!(payload["data"]["name"], "exp");
        assert_eq!(payload["data"]["version"], env!("CARGO_PKG_VERSION"));
        assert_eq!(payload["data"]["json_schema_version"], 1);
    }
}

#[test]
fn schema_discovers_cli_commands_exit_codes_and_core_domain_commands() {
    let json_output = exp().args(["schema", "--json"]).output().unwrap();
    assert_eq!(json_output.status.code(), Some(0));
    assert!(json_output.stderr.is_empty());

    let payload: Value = serde_json::from_slice(&json_output.stdout).unwrap();
    assert_eq!(payload["schema_version"], 1);
    assert_eq!(payload["command"], "schema");
    assert_eq!(payload["ok"], true);

    let data = &payload["data"];
    assert_eq!(data["cli_version"], env!("CARGO_PKG_VERSION"));
    assert_eq!(data["json_schema_version"], 1);
    assert_eq!(data["output_formats"], serde_json::json!(["human", "json"]));

    let cli_commands: Vec<&str> = data["commands"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry["name"].as_str().unwrap())
        .collect();
    assert_eq!(
        cli_commands,
        vec![
            "apply",
            "batch",
            "capture",
            "complete",
            "conflict-resolve",
            "conflict-sources",
            "context",
            "copy-branch",
            "create-task",
            "diagnose",
            "edit-title",
            "files",
            "git-links",
            "index-rebuild",
            "list",
            "mcp",
            "move",
            "move-ack",
            "move-adopt",
            "move-inspect",
            "move-legacy-inspect",
            "move-recover",
            "preview",
            "query",
            "redo",
            "refile",
            "reopen",
            "schema",
            "search",
            "set-rank",
            "show",
            "summary",
            "template-instantiate",
            "template-preview",
            "template-validate",
            "undo",
            "validate",
            "version",
            "views"
        ]
    );

    let domain_commands: Vec<&str> = data["domain_commands"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry["name"].as_str().unwrap())
        .collect();
    let expected_domain_commands: Vec<&str> =
        CommandName::ALL.iter().map(|name| name.as_str()).collect();
    assert_eq!(domain_commands, expected_domain_commands);

    let command_methods: Vec<&str> = data["command_methods"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry.as_str().unwrap())
        .collect();
    for expected in [
        "inbox.capture",
        "node.edit_title",
        "node.edit_body",
        "node.set_priority",
        "node.toggle_checklist",
        "relationship.remove",
    ] {
        assert!(
            command_methods.contains(&expected),
            "missing command method {expected}"
        );
    }
    let preview = data["commands"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["name"] == "preview")
        .unwrap();
    assert_eq!(preview["read_only"], true);
    let preview_flags: Vec<&str> = preview["flags"]
        .as_array()
        .unwrap()
        .iter()
        .map(|flag| flag["name"].as_str().unwrap())
        .collect();
    assert_eq!(preview_flags, vec!["--vault"]);
    let index = data["commands"]
        .as_array()
        .unwrap()
        .iter()
        .find(|entry| entry["name"] == "index-rebuild")
        .unwrap();
    assert!(
        index["flags"]
            .as_array()
            .unwrap()
            .iter()
            .any(|flag| flag["name"] == "--index")
    );

    let exit_codes: Vec<(u64, &str)> = data["exit_codes"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| {
            (
                entry["code"].as_u64().unwrap(),
                entry["name"].as_str().unwrap(),
            )
        })
        .collect();
    assert_eq!(
        exit_codes,
        vec![
            (0, "ok"),
            (2, "usage_error"),
            (3, "validation_error"),
            (4, "io_error"),
            (5, "conflict"),
        ]
    );

    let human_output = exp().arg("schema").output().unwrap();
    assert_eq!(human_output.status.code(), Some(0));
    assert!(human_output.stderr.is_empty());
    let text = String::from_utf8(human_output.stdout).unwrap();
    assert!(text.contains("CLI commands:"));
    assert!(text.contains("Domain commands:"));
    assert!(text.contains("node.create"));
    assert!(text.contains("Validated command methods:"));
    assert!(text.contains("node.set_priority"));
    assert!(text.contains("Exit codes:"));
    assert!(text.contains("4 (io_error)"));
}

#[test]
fn exit_codes_distinguish_usage_validation_and_vault_io_errors() {
    let usage_human = exp().arg("unknown").output().unwrap();
    assert_eq!(usage_human.status.code(), Some(2));
    assert!(usage_human.stdout.is_empty());
    assert!(String::from_utf8_lossy(&usage_human.stderr).starts_with("exp: "));

    let usage_json = exp().args(["--json", "unknown"]).output().unwrap();
    assert_eq!(usage_json.status.code(), Some(2));
    assert!(usage_json.stderr.is_empty());
    let payload: Value = serde_json::from_slice(&usage_json.stdout).unwrap();
    assert_eq!(payload["schema_version"], 1);
    assert_eq!(payload["command"], Value::Null);
    assert_eq!(payload["ok"], false);
    assert!(payload.get("data").is_none());
    assert_eq!(payload["error"]["code"], "usage_error");
    assert_eq!(payload["error"]["exit_code"], 2);

    let validation_json = exp()
        .args(["files", "--exclude", "../outside", "--json"])
        .output()
        .unwrap();
    assert_eq!(validation_json.status.code(), Some(3));
    assert!(validation_json.stderr.is_empty());
    let payload: Value = serde_json::from_slice(&validation_json.stdout).unwrap();
    assert_eq!(payload["command"], "files");
    assert_eq!(payload["ok"], false);
    assert_eq!(payload["error"]["code"], "validation_error");
    assert_eq!(payload["error"]["exit_code"], 3);

    let temp = TempDir::new("io-errors");
    let missing = temp.0.join("missing");
    let missing_json = exp()
        .args(["files", "--vault"])
        .arg(&missing)
        .arg("--json")
        .output()
        .unwrap();
    assert_eq!(missing_json.status.code(), Some(4));
    assert!(missing_json.stderr.is_empty());
    let payload: Value = serde_json::from_slice(&missing_json.stdout).unwrap();
    assert_eq!(payload["command"], "files");
    assert_eq!(payload["ok"], false);
    assert_eq!(payload["error"]["code"], "io_error");
    assert_eq!(payload["error"]["exit_code"], 4);

    let file_path = temp.0.join("not-a-dir.org");
    fs::write(&file_path, "* TODO Not a directory\n").unwrap();
    let non_dir_human = exp()
        .args(["files", "--vault"])
        .arg(&file_path)
        .output()
        .unwrap();
    assert_eq!(non_dir_human.status.code(), Some(4));
    assert!(non_dir_human.stdout.is_empty());
    assert!(String::from_utf8_lossy(&non_dir_human.stderr).contains("not a directory"));
}
