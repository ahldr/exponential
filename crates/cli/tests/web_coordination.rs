#![cfg(target_os = "macos")]

use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::process::{Command, Output};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Barrier};
use std::thread;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use exponential_daemon::{ChangeFeed, MethodRegistry, VaultMutations, WebServer, WebToken};
use exponential_org::{FileRevision, WriteCoordinator};
use serde_json::{Value, json};

static NEXT: AtomicU64 = AtomicU64::new(0);

struct Fixture {
    root: PathBuf,
    vault: PathBuf,
    state: PathBuf,
}

impl Fixture {
    fn new(label: &str) -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let sequence = NEXT.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "exp-web-coord-{label}-{}-{nonce}-{sequence}",
            std::process::id()
        ));
        fs::create_dir_all(&root).unwrap();
        let root = fs::canonicalize(root).unwrap();
        fs::DirBuilder::new()
            .mode(0o700)
            .create(root.join("vault"))
            .unwrap();
        fs::DirBuilder::new()
            .mode(0o700)
            .create(root.join("state"))
            .unwrap();
        Self {
            vault: root.join("vault"),
            state: root.join("state"),
            root,
        }
    }

    fn write(&self, relative: &str, contents: &str) {
        let path = self.vault.join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, contents).unwrap();
    }

    fn read(&self, relative: &str) -> String {
        fs::read_to_string(self.vault.join(relative)).unwrap()
    }

    fn read_bytes(&self, relative: &str) -> Vec<u8> {
        fs::read(self.vault.join(relative)).unwrap()
    }

    fn revision(&self, relative: &str) -> String {
        FileRevision::from_bytes(&self.read_bytes(relative)).to_string()
    }

    fn run(&self, args: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_exp"))
            .args(args)
            .output()
            .unwrap()
    }

    fn run_json(&self, args: &[&str]) -> Output {
        let mut all: Vec<&str> = args.to_vec();
        all.push("--json");
        self.run(&all)
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn start_web(fixture: &Fixture) -> (WebServer, String) {
    let feed = ChangeFeed::new("rpc4-web").unwrap();
    let mut registry = MethodRegistry::new();
    VaultMutations::open(&fixture.vault, &fixture.state, feed)
        .unwrap()
        .register(&mut registry)
        .unwrap();
    let token = WebToken::generate().unwrap();
    let secret = token.expose().to_owned();
    let server = WebServer::bind("127.0.0.1:0".parse().unwrap(), token, registry).unwrap();
    (server, secret)
}

fn api(addr: SocketAddr, token: &str, method: &str, params: Value) -> Value {
    let body = json!({
        "jsonrpc": "2.0",
        "method": method,
        "params": params,
        "id": 1,
    })
    .to_string();
    let mut stream = TcpStream::connect(addr).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(10)))
        .unwrap();
    write!(
        stream,
        "POST /api HTTP/1.1\r\nHost: {addr}\r\nOrigin: http://{addr}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
    .unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    let (headers, body) = response.split_once("\r\n\r\n").unwrap();
    let status: u16 = headers.split_whitespace().nth(1).unwrap().parse().unwrap();
    assert_eq!(status, 200, "{response}");
    serde_json::from_str(body).unwrap()
}

fn retry_scope(addr: SocketAddr, token: &str) -> String {
    api(addr, token, "mutations.retry_scope", json!({}))["result"]["retry_scope"]
        .as_str()
        .unwrap()
        .to_owned()
}

fn inspect_tokens(fixture: &Fixture) -> (String, String, String) {
    let output = fixture.run(&["move-inspect", fixture.state.to_str().unwrap()]);
    assert!(
        output.status.success(),
        "{} {}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    let text = String::from_utf8(output.stdout).unwrap();
    let token = |label: &str| {
        text.lines()
            .find_map(|line| line.strip_prefix(label))
            .unwrap_or_else(|| panic!("missing {label} in {text}"))
            .trim()
            .to_owned()
    };
    (
        token("journal revision: "),
        token("source revision: "),
        token("destination revision: "),
    )
}

fn encode_write_journal(entries: &[(&Path, &[u8], &[u8])]) -> Vec<u8> {
    let mut out = b"EXPWRITE1\n".to_vec();
    out.extend_from_slice(&(entries.len() as u32).to_be_bytes());
    for (path, before, after) in entries {
        let path = path.to_str().unwrap().as_bytes();
        out.extend_from_slice(&(path.len() as u32).to_be_bytes());
        out.extend_from_slice(path);
        out.extend_from_slice(&(before.len() as u32).to_be_bytes());
        out.extend_from_slice(before);
        out.extend_from_slice(&(after.len() as u32).to_be_bytes());
        out.extend_from_slice(after);
    }
    out
}

const TITLE_BEFORE: &str = "#+TITLE: Tasks\r\n#+TODO: TODO | DONE\r\n* TODO Before\r\n:PROPERTIES:\r\n:ID: task-1\r\n:END:\r\n";

#[test]
fn concurrent_cli_and_web_title_edits_have_one_winner_and_exact_bytes() {
    let fixture = Fixture::new("concurrent-title");
    let (server, token) = start_web(&fixture);
    let addr = server.local_addr();
    let scope = retry_scope(addr, &token);
    let revision = FileRevision::from_bytes(TITLE_BEFORE.as_bytes()).to_string();
    let barrier = Arc::new(Barrier::new(2));
    for iteration in 0..6 {
        fixture.write("tasks.org", TITLE_BEFORE);
        let web = {
            let barrier = Arc::clone(&barrier);
            let token = token.clone();
            let scope = scope.clone();
            let revision = revision.clone();
            thread::spawn(move || {
                barrier.wait();
                let response = api(
                    addr,
                    &token,
                    "node.edit_title",
                    json!({
                        "retry_scope": scope,
                        "retry_key": format!("web-title-{iteration}"),
                        "id": "task-1",
                        "expected_revision": revision,
                        "title": format!("Web {iteration}"),
                    }),
                );
                (format!("Web {iteration}"), response)
            })
        };
        let cli = {
            let barrier = Arc::clone(&barrier);
            let vault = fixture.vault.clone();
            let state = fixture.state.clone();
            let revision = revision.clone();
            thread::spawn(move || {
                let title = format!("CLI {iteration}");
                barrier.wait();
                let output = Command::new(env!("CARGO_BIN_EXE_exp"))
                    .arg("edit-title")
                    .arg(&vault)
                    .arg(&state)
                    .args(["task-1", &revision, &title, "--json"])
                    .output()
                    .unwrap();
                (title, output)
            })
        };
        let (web_title, web_response) = web.join().unwrap();
        let (cli_title, cli_output) = cli.join().unwrap();
        let web_ok = web_response.get("result").is_some();
        let cli_ok = cli_output.status.success();
        assert!(
            web_ok ^ cli_ok,
            "iteration {iteration}: web={web_response} cli={} {}",
            String::from_utf8_lossy(&cli_output.stdout),
            String::from_utf8_lossy(&cli_output.stderr)
        );
        let winner = if web_ok {
            assert_eq!(web_response["result"]["changed"], true);
            web_title
        } else {
            let report: Value = serde_json::from_slice(&cli_output.stdout).unwrap();
            assert_eq!(report["ok"], true, "{report}");
            assert_eq!(web_response["error"]["code"], -32003, "{web_response}");
            cli_title
        };
        if cli_ok {
            assert_eq!(web_response["error"]["code"], -32003, "{web_response}");
        } else {
            assert_eq!(cli_output.status.code(), Some(5), "{cli_output:?}");
        }
        let expected = TITLE_BEFORE.replace("* TODO Before", &format!("* TODO {winner}"));
        assert_eq!(fixture.read("tasks.org"), expected, "iteration {iteration}");
        assert!(!fixture.state.join("write.journal").exists());
        assert!(!fixture.state.join("move.journal").exists());
    }
    server.shutdown();
}

#[test]
fn concurrent_cli_create_and_web_priority_edit_have_exact_bytes() {
    const BEFORE: &str = "#+TODO: TODO | DONE\n* TODO Task\n:PROPERTIES:\n:ID: task-1\n:END:\n";
    let fixture = Fixture::new("concurrent-create");
    let (server, token) = start_web(&fixture);
    let addr = server.local_addr();
    let scope = retry_scope(addr, &token);
    let revision = FileRevision::from_bytes(BEFORE.as_bytes()).to_string();
    let barrier = Arc::new(Barrier::new(2));
    for iteration in 0..4 {
        fixture.write("tasks.org", BEFORE);
        let state = fixture.state.clone();
        let vault = fixture.vault.clone();
        let web = {
            let barrier = Arc::clone(&barrier);
            let token = token.clone();
            let scope = scope.clone();
            let revision = revision.clone();
            thread::spawn(move || {
                barrier.wait();
                api(
                    addr,
                    &token,
                    "node.set_priority",
                    json!({
                        "retry_scope": scope,
                        "retry_key": format!("web-priority-{iteration}"),
                        "id": "task-1",
                        "expected_revisions": {"tasks.org": revision},
                        "priority": "high",
                    }),
                )
            })
        };
        let cli = {
            let barrier = Arc::clone(&barrier);
            let revision = revision.clone();
            thread::spawn(move || {
                barrier.wait();
                Command::new(env!("CARGO_BIN_EXE_exp"))
                    .arg("create-task")
                    .arg(&vault)
                    .arg(&state)
                    .args([
                        "tasks.org",
                        &revision,
                        "TODO",
                        &format!("CLI {iteration}"),
                        "--json",
                    ])
                    .output()
                    .unwrap()
            })
        };
        let web_response = web.join().unwrap();
        let cli_output = cli.join().unwrap();
        let web_ok = web_response.get("result").is_some();
        let cli_ok = cli_output.status.success();
        assert!(
            web_ok ^ cli_ok,
            "iteration {iteration}: web={web_response} cli={} {}",
            String::from_utf8_lossy(&cli_output.stdout),
            String::from_utf8_lossy(&cli_output.stderr)
        );
        if web_ok {
            assert_eq!(cli_output.status.code(), Some(5), "{cli_output:?}");
            assert_eq!(
                fixture.read("tasks.org"),
                BEFORE.replace("* TODO Task", "* TODO [#A] Task")
            );
        } else {
            assert_eq!(web_response["error"]["code"], -32003, "{web_response}");
            let report: Value = serde_json::from_slice(&cli_output.stdout).unwrap();
            let id = report["data"]["id"].as_str().unwrap();
            assert_eq!(
                fixture.read("tasks.org"),
                format!(
                    "{BEFORE}* TODO CLI {iteration}\n:PROPERTIES:\n:ID: {id}\n:EXP_TYPE: task\n:END:\n"
                )
            );
        }
        assert!(!fixture.state.join("write.journal").exists());
    }
    server.shutdown();
}

#[test]
fn web_move_journal_blocks_cli_and_web_until_cli_acknowledgement() {
    const SOURCE: &str = "* TODO Move\n:PROPERTIES:\n:ID: move\n:END:\n";
    const DEST: &str = "* TODO Dest\n:PROPERTIES:\n:ID: dest\n:END:\n";
    let fixture = Fixture::new("web-move-journal");
    fixture.write("source.org", SOURCE);
    fixture.write("dest.org", DEST);
    let (server, token) = start_web(&fixture);
    let addr = server.local_addr();
    let scope = retry_scope(addr, &token);
    let moved = api(
        addr,
        &token,
        "batch.apply",
        json!({
            "retry_scope": scope,
            "retry_key": "move-1",
            "items": [{
                "method": "node.set_parent",
                "params": {
                    "id": "move",
                    "parent": "dest",
                    "expected_revisions": {
                        "source.org": fixture.revision("source.org"),
                        "dest.org": fixture.revision("dest.org"),
                    },
                },
            }],
        }),
    );
    assert_eq!(moved["result"]["changed"], true, "{moved}");
    assert_eq!(moved["result"]["results"][0]["status"], "applied");
    assert!(fixture.state.join("move.journal").exists());
    let source_after = fixture.read("source.org");
    let dest_after = fixture.read("dest.org");
    let dest_revision = fixture.revision("dest.org");

    let cli_blocked = fixture.run_json(&[
        "edit-title",
        fixture.vault.to_str().unwrap(),
        fixture.state.to_str().unwrap(),
        "dest",
        &dest_revision,
        "Blocked CLI",
    ]);
    assert_eq!(cli_blocked.status.code(), Some(5), "{cli_blocked:?}");
    assert!(
        String::from_utf8_lossy(&cli_blocked.stdout).contains("pending move"),
        "{}",
        String::from_utf8_lossy(&cli_blocked.stdout)
    );
    let web_blocked = api(
        addr,
        &token,
        "node.edit_title",
        json!({
            "retry_scope": scope,
            "retry_key": "blocked-web",
            "id": "dest",
            "expected_revision": dest_revision,
            "title": "Blocked Web",
        }),
    );
    assert_eq!(web_blocked["error"]["code"], -32003, "{web_blocked}");
    assert_eq!(fixture.read("source.org"), source_after);
    assert_eq!(fixture.read("dest.org"), dest_after);
    assert!(fixture.state.join("move.journal").exists());

    let (journal_rev, source_rev, dest_rev) = inspect_tokens(&fixture);
    let ack = fixture.run(&[
        "move-ack",
        fixture.state.to_str().unwrap(),
        &journal_rev,
        &source_rev,
        &dest_rev,
    ]);
    assert!(ack.status.success(), "{ack:?}");
    assert!(!fixture.state.join("move.journal").exists());

    let applied = api(
        addr,
        &token,
        "node.edit_title",
        json!({
            "retry_scope": scope,
            "retry_key": "after-ack",
            "id": "dest",
            "expected_revision": dest_revision,
            "title": "Dest Renamed",
        }),
    );
    assert_eq!(applied["result"]["changed"], true, "{applied}");
    assert_eq!(
        fixture.read("dest.org"),
        dest_after.replacen("* TODO Dest", "* TODO Dest Renamed", 1)
    );
    assert_eq!(fixture.read("source.org"), source_after);
    server.shutdown();
}

#[test]
fn cli_move_journal_blocks_web_commands_until_cli_acknowledgement() {
    const SOURCE: &str = "* TODO Move\n:PROPERTIES:\n:ID: move\n:END:\n";
    const DEST: &str = "* TODO Dest\n:PROPERTIES:\n:ID: dest\n:END:\n";
    let fixture = Fixture::new("cli-move-journal");
    fixture.write("source.org", SOURCE);
    fixture.write("dest.org", DEST);
    let (server, token) = start_web(&fixture);
    let addr = server.local_addr();
    let scope = retry_scope(addr, &token);
    let moved = fixture.run_json(&[
        "move",
        fixture.vault.to_str().unwrap(),
        fixture.state.to_str().unwrap(),
        "move",
        &fixture.revision("source.org"),
        "dest",
        &fixture.revision("dest.org"),
    ]);
    assert!(
        moved.status.success(),
        "{} {}",
        String::from_utf8_lossy(&moved.stdout),
        String::from_utf8_lossy(&moved.stderr)
    );
    let report: Value = serde_json::from_slice(&moved.stdout).unwrap();
    assert_eq!(report["data"]["journal_retained"], true);
    assert!(fixture.state.join("move.journal").exists());
    let source_after = fixture.read("source.org");
    let dest_after = fixture.read("dest.org");

    let web_blocked = api(
        addr,
        &token,
        "node.set_priority",
        json!({
            "retry_scope": scope,
            "retry_key": "blocked-web-priority",
            "id": "dest",
            "expected_revisions": {"dest.org": fixture.revision("dest.org")},
            "priority": "high",
        }),
    );
    assert_eq!(web_blocked["error"]["code"], -32003, "{web_blocked}");
    let cli_blocked = fixture.run_json(&[
        "edit-title",
        fixture.vault.to_str().unwrap(),
        fixture.state.to_str().unwrap(),
        "dest",
        &fixture.revision("dest.org"),
        "Blocked CLI",
    ]);
    assert_eq!(cli_blocked.status.code(), Some(5), "{cli_blocked:?}");
    assert_eq!(fixture.read("source.org"), source_after);
    assert_eq!(fixture.read("dest.org"), dest_after);

    let (journal_rev, source_rev, dest_rev) = inspect_tokens(&fixture);
    let ack = fixture.run(&[
        "move-ack",
        fixture.state.to_str().unwrap(),
        &journal_rev,
        &source_rev,
        &dest_rev,
    ]);
    assert!(ack.status.success(), "{ack:?}");
    assert!(!fixture.state.join("move.journal").exists());

    let applied = api(
        addr,
        &token,
        "node.set_priority",
        json!({
            "retry_scope": scope,
            "retry_key": "after-ack-priority",
            "id": "dest",
            "expected_revisions": {"dest.org": fixture.revision("dest.org")},
            "priority": "high",
        }),
    );
    assert_eq!(applied["result"]["changed"], true, "{applied}");
    assert_eq!(
        fixture.read("dest.org"),
        dest_after.replacen("* TODO Dest", "* TODO [#A] Dest", 1)
    );
    server.shutdown();
}

#[test]
fn write_journal_recovery_and_invalid_targets_match_cli_and_web() {
    const A_BEFORE: &str = "* TODO A\n:PROPERTIES:\n:ID: a\n:END:\n";
    const A_AFTER: &str = "* TODO A recovered\n:PROPERTIES:\n:ID: a\n:END:\n";
    const B_BEFORE: &str = "* TODO B\n:PROPERTIES:\n:ID: b\n:END:\n";
    const B_AFTER: &str = "* TODO B recovered\n:PROPERTIES:\n:ID: b\n:END:\n";
    const C_BEFORE: &str = "* TODO C\n:PROPERTIES:\n:ID: c\n:END:\n";
    const C_AFTER: &str = "* TODO C edited\n:PROPERTIES:\n:ID: c\n:END:\n";

    // CLI recovers a pending journal before planning its own edit.
    let fixture = Fixture::new("cli-recover-write-journal");
    fixture.write("a.org", A_BEFORE);
    fixture.write("b.org", B_BEFORE);
    fixture.write("c.org", C_BEFORE);
    let journal = fixture.state.join("write.journal");
    fs::write(
        &journal,
        encode_write_journal(&[
            (
                &fixture.vault.join("a.org"),
                A_BEFORE.as_bytes(),
                A_AFTER.as_bytes(),
            ),
            (
                &fixture.vault.join("b.org"),
                B_BEFORE.as_bytes(),
                B_AFTER.as_bytes(),
            ),
        ]),
    )
    .unwrap();
    let edited = fixture.run_json(&[
        "edit-title",
        fixture.vault.to_str().unwrap(),
        fixture.state.to_str().unwrap(),
        "c",
        &fixture.revision("c.org"),
        "C edited",
    ]);
    assert!(
        edited.status.success(),
        "{} {}",
        String::from_utf8_lossy(&edited.stdout),
        String::from_utf8_lossy(&edited.stderr)
    );
    assert_eq!(fixture.read("a.org"), A_AFTER);
    assert_eq!(fixture.read("b.org"), B_AFTER);
    assert_eq!(fixture.read("c.org"), C_AFTER);
    assert!(!journal.exists());
    drop(fixture);

    // Invalid out-of-vault journal entries block CLI without touching outside files.
    let fixture = Fixture::new("invalid-write-journal");
    fixture.write("c.org", C_BEFORE);
    let outside = fixture.root.join("outside.txt");
    fs::write(&outside, b"outside before").unwrap();
    let journal = fixture.state.join("write.journal");
    let journal_bytes = encode_write_journal(&[(&outside, b"outside before", b"outside after")]);
    fs::write(&journal, &journal_bytes).unwrap();
    let blocked = fixture.run_json(&[
        "edit-title",
        fixture.vault.to_str().unwrap(),
        fixture.state.to_str().unwrap(),
        "c",
        &fixture.revision("c.org"),
        "Should fail",
    ]);
    assert_eq!(blocked.status.code(), Some(5), "{blocked:?}");
    assert_eq!(fs::read(&outside).unwrap(), b"outside before");
    assert_eq!(fixture.read("c.org"), C_BEFORE);
    assert_eq!(fs::read(&journal).unwrap(), journal_bytes);
    drop(fixture);

    // Web recovers the same vault-bound journal on its next coordinated write.
    let fixture = Fixture::new("web-recover-write-journal");
    fixture.write("a.org", A_BEFORE);
    fixture.write("b.org", B_BEFORE);
    fixture.write("c.org", C_BEFORE);
    let (server, token) = start_web(&fixture);
    let addr = server.local_addr();
    let scope = retry_scope(addr, &token);
    let journal = fixture.state.join("write.journal");
    fs::write(
        &journal,
        encode_write_journal(&[
            (
                &fixture.vault.join("a.org"),
                A_BEFORE.as_bytes(),
                A_AFTER.as_bytes(),
            ),
            (
                &fixture.vault.join("b.org"),
                B_BEFORE.as_bytes(),
                B_AFTER.as_bytes(),
            ),
        ]),
    )
    .unwrap();
    let applied = api(
        addr,
        &token,
        "node.edit_title",
        json!({
            "retry_scope": scope,
            "retry_key": "web-after-write-journal",
            "id": "c",
            "expected_revision": fixture.revision("c.org"),
            "title": "C edited",
        }),
    );
    assert_eq!(applied["result"]["changed"], true, "{applied}");
    assert_eq!(fixture.read("a.org"), A_AFTER);
    assert_eq!(fixture.read("b.org"), B_AFTER);
    assert_eq!(fixture.read("c.org"), C_AFTER);
    assert!(!journal.exists());

    // A conflicting journal returns a terminal conflict and preserves every byte.
    fixture.write("a.org", "external bytes\n");
    let conflicting = encode_write_journal(&[
        (
            &fixture.vault.join("a.org"),
            A_BEFORE.as_bytes(),
            A_AFTER.as_bytes(),
        ),
        (
            &fixture.vault.join("b.org"),
            B_AFTER.as_bytes(),
            "never\n".as_bytes(),
        ),
    ]);
    fs::write(&journal, &conflicting).unwrap();
    let blocked_revision = fixture.revision("c.org");
    let conflict = api(
        addr,
        &token,
        "node.edit_title",
        json!({
            "retry_scope": scope,
            "retry_key": "blocked-by-journal",
            "id": "c",
            "expected_revision": blocked_revision,
            "title": "Blocked",
        }),
    );
    assert_eq!(conflict["error"]["code"], -32003, "{conflict}");
    assert_eq!(fixture.read("a.org"), "external bytes\n");
    assert_eq!(fixture.read("c.org"), C_AFTER);
    assert_eq!(fs::read(&journal).unwrap(), conflicting);
    let replay = api(
        addr,
        &token,
        "node.edit_title",
        json!({
            "retry_scope": scope,
            "retry_key": "blocked-by-journal",
            "id": "c",
            "expected_revision": blocked_revision,
            "title": "Blocked",
        }),
    );
    assert_eq!(replay, conflict);
    fs::remove_file(&journal).unwrap();
    let recovered = api(
        addr,
        &token,
        "node.edit_title",
        json!({
            "retry_scope": scope,
            "retry_key": "unblocked",
            "id": "c",
            "expected_revision": blocked_revision,
            "title": "Unblocked",
        }),
    );
    assert_eq!(recovered["result"]["changed"], true, "{recovered}");
    assert_eq!(
        fixture.read("c.org"),
        C_AFTER.replace("C edited", "Unblocked")
    );
    server.shutdown();
}

#[test]
fn web_retry_receipts_and_retry_conflicts_survive_cli_competition() {
    const BEFORE: &str =
        "#+TITLE: Tasks\n#+TODO: TODO | DONE\n* TODO Task\n:PROPERTIES:\n:ID: task-1\n:END:\n";
    const AFTER_WEB: &str =
        "#+TITLE: Tasks\n#+TODO: TODO | DONE\n* TODO [#A] Task\n:PROPERTIES:\n:ID: task-1\n:END:\n";
    let fixture = Fixture::new("retry-cli-competition");
    fixture.write("tasks.org", BEFORE);
    let (server, token) = start_web(&fixture);
    let addr = server.local_addr();
    let scope = retry_scope(addr, &token);
    let before_revision = FileRevision::from_bytes(BEFORE.as_bytes()).to_string();
    let params = json!({
        "retry_scope": scope,
        "retry_key": "priority-1",
        "id": "task-1",
        "expected_revisions": {"tasks.org": before_revision},
        "priority": "high",
    });
    let first = api(addr, &token, "node.set_priority", params.clone());
    assert_eq!(first["result"]["changed"], true, "{first}");
    assert_eq!(fixture.read("tasks.org"), AFTER_WEB);

    let cli_edited = fixture.run_json(&[
        "edit-title",
        fixture.vault.to_str().unwrap(),
        fixture.state.to_str().unwrap(),
        "task-1",
        &fixture.revision("tasks.org"),
        "CLI title",
    ]);
    assert!(
        cli_edited.status.success(),
        "{} {}",
        String::from_utf8_lossy(&cli_edited.stdout),
        String::from_utf8_lossy(&cli_edited.stderr)
    );
    let after_cli = fixture.read("tasks.org");
    assert_eq!(
        after_cli,
        AFTER_WEB.replace("* TODO [#A] Task", "* TODO [#A] CLI title")
    );

    let replay = api(addr, &token, "node.set_priority", params.clone());
    assert_eq!(replay, first);
    assert_eq!(fixture.read("tasks.org"), after_cli);

    let mut different = params;
    different["priority"] = json!("low");
    let reused = api(addr, &token, "node.set_priority", different);
    assert_eq!(reused["error"]["code"], -32004, "{reused}");
    assert_eq!(fixture.read("tasks.org"), after_cli);

    let stale = api(
        addr,
        &token,
        "node.set_priority",
        json!({
            "retry_scope": scope,
            "retry_key": "priority-stale",
            "id": "task-1",
            "expected_revisions": {"tasks.org": before_revision},
            "priority": "low",
        }),
    );
    assert_eq!(stale["error"]["code"], -32003, "{stale}");
    assert_eq!(fixture.read("tasks.org"), after_cli);
    assert!(!fixture.state.join("write.journal").exists());
    server.shutdown();
}

#[test]
fn writer_guard_blocks_cli_and_recovers_after_release() {
    const BEFORE: &str = "* TODO Before\n:PROPERTIES:\n:ID: task\n:END:\n";
    let fixture = Fixture::new("guard-blocks-cli");
    fixture.write("tasks.org", BEFORE);
    let revision = fixture.revision("tasks.org");
    let coordinator = WriteCoordinator::new(&fixture.state).with_vault_root(&fixture.vault);
    let guard = coordinator.lock_writer().unwrap();
    let (done_tx, done_rx) = std::sync::mpsc::channel();
    let vault = fixture.vault.clone();
    let state = fixture.state.clone();
    let handle = thread::spawn(move || {
        let output = Command::new(env!("CARGO_BIN_EXE_exp"))
            .arg("edit-title")
            .arg(&vault)
            .arg(&state)
            .args(["task", &revision, "After", "--json"])
            .output()
            .unwrap();
        done_tx.send(output).unwrap();
    });
    assert!(
        done_rx.recv_timeout(Duration::from_millis(200)).is_err(),
        "CLI wrote while writer ownership was held"
    );
    assert_eq!(fixture.read("tasks.org"), BEFORE);
    drop(guard);
    let output = done_rx.recv_timeout(Duration::from_secs(10)).unwrap();
    assert!(
        output.status.success(),
        "{} {}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    handle.join().unwrap();
    assert_eq!(fixture.read("tasks.org"), BEFORE.replace("Before", "After"));
}
