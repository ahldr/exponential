use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Output},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use serde_json::Value;

const TODO_ORG_BYTES: &[u8] = include_bytes!("../../../TODO.org");
const SECOND_ORG: &str = "\
:PROPERTIES:
:ID: 01a28f40-cd26-7769-b37d-4fab00000001
:EXP_KEY: NOTE
:EXP_TYPE: project
:EXP_SCHEMA: 1
:END:
#+TITLE: Clean Checkout Notes
#+TODO: TODO | DONE

* TODO Offline note item :offline:
:PROPERTIES:
:ID: 01a28f40-cd26-7769-b37d-4fab00000002
:EXP_KEY: NOTE-1
:END:
Depends on: [[id:01a28f40-cd26-7769-b37d-4fa8f36b5966][CLI-2]]
";

static COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Eq, PartialEq)]
struct SnapshotEntry {
    path: PathBuf,
    bytes: Vec<u8>,
    #[cfg(unix)]
    mode: u32,
}

struct CleanSandbox {
    root: PathBuf,
    checkout: PathBuf,
    runner_cwd: PathBuf,
    nonexistent_home: PathBuf,
}

impl CleanSandbox {
    fn new() -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "exp-clean-checkout-{}-{nonce}-{seq}",
            std::process::id()
        ));
        let checkout = root.join("checkout");
        let runner_cwd = root.join("runner");
        let nonexistent_home = root.join("nonexistent-home");

        fs::create_dir_all(checkout.join("notes")).unwrap();
        fs::create_dir_all(&runner_cwd).unwrap();
        fs::write(checkout.join("TODO.org"), TODO_ORG_BYTES).unwrap();
        fs::write(checkout.join("notes/work.org"), SECOND_ORG).unwrap();
        fs::write(checkout.join("README.md"), b"Non-Org documentation\n").unwrap();
        set_read_only_tree(&checkout);

        Self {
            root,
            checkout,
            runner_cwd,
            nonexistent_home,
        }
    }

    fn snapshot_checkout(&self) -> Vec<SnapshotEntry> {
        let mut entries = Vec::new();
        collect_snapshot(&self.checkout, &self.checkout, &mut entries);
        entries.sort_by(|left, right| left.path.cmp(&right.path));
        entries
    }

    fn root_entries(&self) -> Vec<String> {
        let mut names: Vec<String> = fs::read_dir(&self.root)
            .unwrap()
            .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
            .collect();
        names.sort();
        names
    }
}

impl Drop for CleanSandbox {
    fn drop(&mut self) {
        restore_writable_tree(&self.checkout);
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[cfg(unix)]
fn set_read_only_tree(dir: &Path) {
    use std::os::unix::fs::PermissionsExt;

    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            set_read_only_tree(&path);
        } else {
            fs::set_permissions(&path, fs::Permissions::from_mode(0o444)).unwrap();
        }
    }
    fs::set_permissions(dir, fs::Permissions::from_mode(0o555)).unwrap();
}

#[cfg(not(unix))]
fn set_read_only_tree(_dir: &Path) {}

#[cfg(unix)]
fn restore_writable_tree(dir: &Path) {
    use std::os::unix::fs::PermissionsExt;

    let _ = fs::set_permissions(dir, fs::Permissions::from_mode(0o755));
    if let Ok(entries) = fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                restore_writable_tree(&path);
            } else {
                let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o644));
            }
        }
    }
}

#[cfg(not(unix))]
fn restore_writable_tree(_dir: &Path) {}

fn collect_snapshot(root: &Path, dir: &Path, entries: &mut Vec<SnapshotEntry>) {
    for entry in fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        let metadata = fs::symlink_metadata(&path).unwrap();
        if metadata.is_dir() {
            collect_snapshot(root, &path, entries);
        } else if metadata.is_file() {
            #[cfg(unix)]
            let mode = {
                use std::os::unix::fs::PermissionsExt;
                metadata.permissions().mode()
            };
            entries.push(SnapshotEntry {
                path: path.strip_prefix(root).unwrap().to_owned(),
                bytes: fs::read(&path).unwrap(),
                #[cfg(unix)]
                mode,
            });
        }
    }
}

#[derive(Clone, Copy)]
enum EnvMode {
    Scrubbed,
    NonexistentAccountDirs,
}

fn run_exp(sandbox: &CleanSandbox, cwd: &Path, args: &[&str], env_mode: EnvMode) -> Output {
    let mut cmd = Command::new(env!("CARGO_BIN_EXE_exp"));
    cmd.env_clear();
    cmd.current_dir(cwd);
    if let EnvMode::NonexistentAccountDirs = env_mode {
        cmd.env("HOME", &sandbox.nonexistent_home);
        cmd.env("XDG_CONFIG_HOME", sandbox.nonexistent_home.join("config"));
        cmd.env("XDG_DATA_HOME", sandbox.nonexistent_home.join("data"));
        cmd.env("XDG_CACHE_HOME", sandbox.nonexistent_home.join("cache"));
        cmd.env("XDG_STATE_HOME", sandbox.nonexistent_home.join("state"));
    }
    cmd.args(args);
    let output = cmd.output().unwrap();
    assert_eq!(
        output.status.code(),
        Some(0),
        "command {args:?} in {} failed: stdout={}, stderr={}",
        cwd.display(),
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(
        output.stderr.is_empty(),
        "unexpected stderr for {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    output
}

fn run_human(sandbox: &CleanSandbox, cwd: &Path, args: &[&str], env_mode: EnvMode) -> String {
    let output = run_exp(sandbox, cwd, args, env_mode);
    String::from_utf8(output.stdout).unwrap()
}

fn run_json(
    sandbox: &CleanSandbox,
    cwd: &Path,
    args: &[&str],
    expected_command: &str,
    env_mode: EnvMode,
) -> Value {
    let mut json_args = args.to_vec();
    json_args.push("--json");
    let output = run_exp(sandbox, cwd, &json_args, env_mode);
    let payload: Value = serde_json::from_slice(&output.stdout).unwrap_or_else(|error| {
        panic!(
            "invalid JSON for {json_args:?}: {error}: {}",
            String::from_utf8_lossy(&output.stdout)
        )
    });
    assert_eq!(payload["schema_version"], 1);
    assert_eq!(payload["command"], expected_command);
    assert_eq!(payload["ok"], true);
    payload
}

fn verify_vault_commands(
    sandbox: &CleanSandbox,
    cwd: &Path,
    vault_arg: Option<&str>,
    env_mode: EnvMode,
) {
    let with_vault = |base: &[&str]| -> Vec<String> {
        let mut out: Vec<String> = base.iter().map(|s| (*s).to_owned()).collect();
        if let Some(vault) = vault_arg {
            out.push("--vault".to_owned());
            out.push(vault.to_owned());
        }
        out
    };

    let run_h = |base: &[&str]| -> String {
        let owned = with_vault(base);
        let refs: Vec<&str> = owned.iter().map(String::as_str).collect();
        run_human(sandbox, cwd, &refs, env_mode)
    };
    let run_j = |base: &[&str], command: &str| -> Value {
        let owned = with_vault(base);
        let refs: Vec<&str> = owned.iter().map(String::as_str).collect();
        run_json(sandbox, cwd, &refs, command, env_mode)
    };

    let files_human = run_h(&["files"]);
    assert_eq!(files_human, "TODO.org\nnotes/work.org\n");
    let files_json = run_j(&["files"], "files");
    assert_eq!(
        files_json["data"]["files"],
        serde_json::json!(["TODO.org", "notes/work.org"])
    );

    let list_human = run_h(&["list"]);
    assert!(list_human.contains("CLI-2"));
    assert!(list_human.contains("NOTE-1"));
    let list_json = run_j(&["list"], "list");
    let list_nodes = list_json["data"]["nodes"].as_array().unwrap();
    assert_eq!(list_json["data"]["count"], list_nodes.len());
    assert!(list_nodes.iter().any(|n| n["exp_key"] == "CLI-2"));
    assert!(list_nodes.iter().any(|n| n["exp_key"] == "NOTE-1"));

    let show_human = run_h(&["show", "CLI-2"]);
    assert!(show_human.contains("Key: CLI-2"));
    assert!(show_human.contains("State: DONE"));
    let show_json = run_j(&["show", "CLI-2"], "show");
    assert_eq!(show_json["data"]["node"]["exp_key"], "CLI-2");
    assert_eq!(show_json["data"]["node"]["keyword"], "DONE");

    let search_human = run_h(&["search", "SQLite"]);
    assert!(search_human.contains("IDX-1"));
    let search_json = run_j(&["search", "SQLite"], "search");
    let search_nodes = search_json["data"]["nodes"].as_array().unwrap();
    assert!(search_nodes.iter().any(|n| n["exp_key"] == "IDX-1"));

    let query_human = run_h(&["query", "kind:task tag:offline"]);
    assert!(query_human.contains("NOTE-1"));
    assert!(query_human.contains("Offline note item"));
    let query_json = run_j(&["query", "kind:task tag:offline"], "query");
    assert_eq!(query_json["data"]["count"], 1);
    assert_eq!(query_json["data"]["nodes"][0]["exp_key"], "NOTE-1");

    let summary_human = run_h(&["summary"]);
    assert!(summary_human.contains("Exponential backlog"));
    assert!(summary_human.contains("Clean Checkout Notes"));
    let summary_json = run_j(&["summary"], "summary");
    assert_eq!(summary_json["data"]["files"], 2);
    let titles: Vec<&str> = summary_json["data"]["projects"]
        .as_array()
        .unwrap()
        .iter()
        .map(|project| project["title"].as_str().unwrap())
        .collect();
    assert!(titles.contains(&"Exponential backlog"));
    assert!(titles.contains(&"Clean Checkout Notes"));

    let context_human = run_h(&["context", "CLI-2"]);
    assert!(context_human.contains("Key: CLI-2"));
    assert!(context_human.contains("depends_on <- NOTE-1"));
    assert!(context_human.contains("depends_on <- FIX-1"));
    let context_json = run_j(&["context", "CLI-2"], "context");
    assert_eq!(context_json["data"]["node"]["exp_key"], "CLI-2");
    let backlinks = context_json["data"]["backlinks"].as_array().unwrap();
    assert!(
        backlinks
            .iter()
            .any(|link| link["relationship"] == "depends_on" && link["source_exp_key"] == "NOTE-1")
    );
    assert!(
        backlinks
            .iter()
            .any(|link| link["relationship"] == "depends_on" && link["source_exp_key"] == "FIX-1")
    );
}

fn verify_schema_command(sandbox: &CleanSandbox, cwd: &Path, env_mode: EnvMode) {
    let schema_human = run_human(sandbox, cwd, &["schema"], env_mode);
    assert!(schema_human.contains("CLI commands:"));
    assert!(schema_human.contains("Domain commands:"));

    let schema_json = run_json(sandbox, cwd, &["schema"], "schema", env_mode);
    assert_eq!(
        schema_json["data"]["cli_version"],
        env!("CARGO_PKG_VERSION")
    );
    let commands: Vec<&str> = schema_json["data"]["commands"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry["name"].as_str().unwrap())
        .collect();
    for expected in [
        "context", "files", "list", "query", "schema", "search", "show", "summary",
    ] {
        assert!(commands.contains(&expected), "missing {expected} in schema");
    }
}

#[test]
fn clean_readonly_checkout_runs_all_commands_without_env_account_network_or_db() {
    let sandbox = CleanSandbox::new();
    let before = sandbox.snapshot_checkout();

    verify_vault_commands(&sandbox, &sandbox.checkout, None, EnvMode::Scrubbed);
    verify_schema_command(&sandbox, &sandbox.checkout, EnvMode::Scrubbed);

    let vault_path = sandbox.checkout.to_string_lossy().into_owned();
    verify_vault_commands(
        &sandbox,
        &sandbox.runner_cwd,
        Some(&vault_path),
        EnvMode::NonexistentAccountDirs,
    );
    verify_schema_command(
        &sandbox,
        &sandbox.runner_cwd,
        EnvMode::NonexistentAccountDirs,
    );

    assert_eq!(sandbox.snapshot_checkout(), before);
    assert!(!sandbox.nonexistent_home.exists());
    assert_eq!(
        sandbox.root_entries(),
        vec!["checkout".to_owned(), "runner".to_owned()]
    );
    assert_eq!(fs::read_dir(&sandbox.runner_cwd).unwrap().count(), 0);
}
