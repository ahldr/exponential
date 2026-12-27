#![cfg(target_os = "macos")]

use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Output, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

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

#[test]
fn gate_holder_child() {
    let Ok(state) = std::env::var("EXP_COORD_HOLDER_STATE") else {
        return;
    };
    let coordinator = WriteCoordinator::new(PathBuf::from(state));
    let _guard = coordinator.lock_writer().unwrap();
    println!("LOCKED");
    std::io::stdout().flush().unwrap();
    let mut line = String::new();
    let _ = std::io::stdin().read_line(&mut line);
    std::process::exit(0);
}

#[test]
fn lock_probe_child() {
    let Ok(path) = std::env::var("EXP_LOCK_PROBE_PATH") else {
        return;
    };
    let file = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(path)
        .unwrap();
    match file.try_lock() {
        Ok(()) => {
            let _ = file.unlock();
            std::process::exit(0);
        }
        Err(_) => std::process::exit(1),
    }
}

fn lock_is_free(path: &Path) -> bool {
    Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "lock_probe_child"])
        .env("EXP_LOCK_PROBE_PATH", path)
        .output()
        .unwrap()
        .status
        .code()
        == Some(0)
}

struct GateHolder {
    child: Child,
    stdin: Option<ChildStdin>,
}

impl GateHolder {
    fn start(state: &Path) -> Self {
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "gate_holder_child", "--nocapture"])
            .env("EXP_COORD_HOLDER_STATE", state)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit())
            .spawn()
            .unwrap();
        let mut reader = BufReader::new(child.stdout.take().unwrap());
        loop {
            let mut line = String::new();
            let read = reader.read_line(&mut line).unwrap();
            assert!(read > 0, "gate holder exited before locking");
            if line.trim() == "LOCKED" {
                break;
            }
        }
        let stdin = child.stdin.take();
        Self { child, stdin }
    }

    fn release(mut self) {
        if let Some(mut stdin) = self.stdin.take() {
            let _ = stdin.write_all(b"\n");
            let _ = stdin.flush();
        }
        let status = self.child.wait().unwrap();
        assert!(status.success(), "gate holder failed: {status}");
    }
}

impl Drop for GateHolder {
    fn drop(&mut self) {
        if self.child.try_wait().unwrap().is_none() {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

fn process_has_open_path(pid: u32, path: &Path) -> bool {
    let output = Command::new("/usr/sbin/lsof")
        .args(["-p", &pid.to_string(), "-Fn"])
        .output()
        .unwrap();
    let needle = path.to_string_lossy();
    String::from_utf8_lossy(&output.stdout)
        .lines()
        .filter_map(|line| line.strip_prefix('n'))
        .any(|open| open == needle)
}

fn wait_for_open_path(pid: u32, path: &Path) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while Instant::now() < deadline {
        if process_has_open_path(pid, path) {
            return;
        }
        thread::sleep(Duration::from_millis(10));
    }
    panic!("process {pid} never blocked with {} open", path.display());
}

fn spawn_cli(args: &[&str]) -> Child {
    Command::new(env!("CARGO_BIN_EXE_exp"))
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap()
}

fn start_web(fixture: &Fixture) -> (WebServer, String) {
    start_web_with_coordination(fixture, &fixture.state)
}

fn start_web_with_coordination(fixture: &Fixture, coordination_dir: &Path) -> (WebServer, String) {
    let feed = ChangeFeed::new("rpc4-web").unwrap();
    let mut registry = MethodRegistry::new();
    VaultMutations::open(&fixture.vault, coordination_dir, feed)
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
    let gate = fixture.state.join("move-gate.lock");
    for iteration in 0..4 {
        fixture.write("tasks.org", TITLE_BEFORE);
        let after = TITLE_BEFORE.replacen("* TODO Before", &format!("* TODO Base {iteration}"), 1);
        let after_revision = FileRevision::from_bytes(after.as_bytes()).to_string();
        let holder = GateHolder::start(&fixture.state);
        assert!(!lock_is_free(&gate));
        let web_title = format!("Web {iteration}");
        let web = {
            let token = token.clone();
            let scope = scope.clone();
            let revision = after_revision.clone();
            let title = web_title.clone();
            thread::spawn(move || {
                api(
                    addr,
                    &token,
                    "node.edit_title",
                    json!({
                        "retry_scope": scope,
                        "retry_key": format!("web-title-{iteration}"),
                        "id": "task-1",
                        "expected_revision": revision,
                        "title": title,
                    }),
                )
            })
        };
        let cli_title = format!("CLI {iteration}");
        let vault = fixture.vault.to_str().unwrap().to_owned();
        let state = fixture.state.to_str().unwrap().to_owned();
        let cli = spawn_cli(&[
            "edit-title",
            &vault,
            &state,
            "task-1",
            &after_revision,
            &cli_title,
            "--json",
        ]);
        wait_for_open_path(cli.id(), &gate);
        wait_for_open_path(std::process::id(), &gate);
        fixture.write("tasks.org", &after);
        assert!(!lock_is_free(&gate));
        holder.release();
        let cli_output = cli.wait_with_output().unwrap();
        let web_response = web.join().unwrap();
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
            assert_eq!(web_response["error"]["code"], -32003, "{web_response}");
            let report: Value = serde_json::from_slice(&cli_output.stdout).unwrap();
            assert_eq!(report["ok"], true, "{report}");
            cli_title
        };
        if cli_ok {
            assert_eq!(web_response["error"]["code"], -32003, "{web_response}");
        } else {
            assert_eq!(cli_output.status.code(), Some(5), "{cli_output:?}");
        }
        let expected = after.replacen(
            &format!("* TODO Base {iteration}"),
            &format!("* TODO {winner}"),
            1,
        );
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
    let gate = fixture.state.join("move-gate.lock");
    for iteration in 0..3 {
        fixture.write("tasks.org", BEFORE);
        let after = BEFORE.replacen("* TODO Task", &format!("* TODO Base {iteration}"), 1);
        let after_revision = FileRevision::from_bytes(after.as_bytes()).to_string();
        let holder = GateHolder::start(&fixture.state);
        assert!(!lock_is_free(&gate));
        let web = {
            let token = token.clone();
            let scope = scope.clone();
            let revision = after_revision.clone();
            thread::spawn(move || {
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
        let cli_title = format!("CLI {iteration}");
        let vault = fixture.vault.to_str().unwrap().to_owned();
        let state = fixture.state.to_str().unwrap().to_owned();
        let cli = spawn_cli(&[
            "create-task",
            &vault,
            &state,
            "tasks.org",
            &after_revision,
            "TODO",
            &cli_title,
            "--json",
        ]);
        wait_for_open_path(cli.id(), &gate);
        wait_for_open_path(std::process::id(), &gate);
        fixture.write("tasks.org", &after);
        assert!(!lock_is_free(&gate));
        holder.release();
        let cli_output = cli.wait_with_output().unwrap();
        let web_response = web.join().unwrap();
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
                after.replacen(
                    &format!("* TODO Base {iteration}"),
                    &format!("* TODO [#A] Base {iteration}"),
                    1
                )
            );
        } else {
            assert_eq!(web_response["error"]["code"], -32003, "{web_response}");
            let report: Value = serde_json::from_slice(&cli_output.stdout).unwrap();
            let id = report["data"]["id"].as_str().unwrap();
            assert_eq!(
                fixture.read("tasks.org"),
                format!(
                    "{after}* TODO {cli_title}\n:PROPERTIES:\n:ID: {id}\n:EXP_TYPE: task\n:END:\n"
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
    let move_params = json!({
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
    });
    let moved = api(addr, &token, "batch.apply", move_params.clone());
    assert_eq!(moved["result"]["changed"], true, "{moved}");
    assert_eq!(moved["result"]["results"][0]["status"], "applied");
    assert!(fixture.state.join("move.journal").exists());
    let source_after = fixture.read("source.org");
    let dest_after = fixture.read("dest.org");
    let dest_revision = fixture.revision("dest.org");

    let replay = api(addr, &token, "batch.apply", move_params);
    assert_eq!(replay, moved);
    assert_eq!(fixture.read("source.org"), source_after);
    assert_eq!(fixture.read("dest.org"), dest_after);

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
fn cli_waits_for_writer_ownership_before_planning_and_reloads_fixture() {
    const BEFORE: &str = "* TODO Before\n:PROPERTIES:\n:ID: task\n:END:\n";
    let fixture = Fixture::new("guard-blocks-cli");
    fixture.write("tasks.org", BEFORE);
    let after = BEFORE.replace("Before", "Base");
    let after_revision = FileRevision::from_bytes(after.as_bytes()).to_string();
    let gate = fixture.state.join("move-gate.lock");
    let holder = GateHolder::start(&fixture.state);
    assert!(!lock_is_free(&gate));
    let vault = fixture.vault.to_str().unwrap().to_owned();
    let state = fixture.state.to_str().unwrap().to_owned();
    let cli = spawn_cli(&[
        "edit-title",
        &vault,
        &state,
        "task",
        &after_revision,
        "After",
        "--json",
    ]);
    wait_for_open_path(cli.id(), &gate);
    assert!(!lock_is_free(&gate));
    assert_eq!(fixture.read("tasks.org"), BEFORE);
    fixture.write("tasks.org", &after);
    holder.release();
    let output = cli.wait_with_output().unwrap();
    assert!(
        output.status.success(),
        "{} {}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert_eq!(fixture.read("tasks.org"), after.replace("Base", "After"));
    assert!(lock_is_free(&gate));
}

#[test]
fn pending_move_blocks_cli_duplicate_resolution_and_web_noop_commands() {
    const DUPLICATE: &str = "* TODO Duplicate\n:PROPERTIES:\n:ID: dup\n:END:\n";
    let fixture = Fixture::new("pending-cli-duplicate");
    fixture.write("a.org", DUPLICATE);
    fixture.write("b.org", DUPLICATE);
    let journal = fixture.state.join("move.journal");
    fs::write(&journal, b"pending").unwrap();
    let blocked = fixture.run_json(&[
        "edit-title",
        fixture.vault.to_str().unwrap(),
        fixture.state.to_str().unwrap(),
        "dup",
        &fixture.revision("a.org"),
        "Changed",
    ]);
    assert_eq!(blocked.status.code(), Some(5), "{blocked:?}");
    assert!(
        String::from_utf8_lossy(&blocked.stdout).contains("pending move"),
        "{}",
        String::from_utf8_lossy(&blocked.stdout)
    );
    assert_eq!(fixture.read("a.org"), DUPLICATE);
    assert_eq!(fixture.read("b.org"), DUPLICATE);
    assert_eq!(fs::read(&journal).unwrap(), b"pending");
    fs::remove_file(&journal).unwrap();
    let duplicate = fixture.run_json(&[
        "edit-title",
        fixture.vault.to_str().unwrap(),
        fixture.state.to_str().unwrap(),
        "dup",
        &fixture.revision("a.org"),
        "Changed",
    ]);
    assert_eq!(duplicate.status.code(), Some(3), "{duplicate:?}");

    const NOOP: &str = "* TODO [#A] Task\n:PROPERTIES:\n:ID: task\n:END:\n";
    let fixture = Fixture::new("pending-web-noop");
    fixture.write("tasks.org", NOOP);
    let (server, token) = start_web(&fixture);
    let addr = server.local_addr();
    let scope = retry_scope(addr, &token);
    let journal = fixture.state.join("move.journal");
    fs::write(&journal, b"pending").unwrap();
    let response = api(
        addr,
        &token,
        "node.set_priority",
        json!({
            "retry_scope": scope.clone(),
            "retry_key": "noop-blocked",
            "id": "task",
            "expected_revisions": {"tasks.org": fixture.revision("tasks.org")},
            "priority": "high",
        }),
    );
    assert_eq!(response["error"]["code"], -32003, "{response}");
    assert!(
        response["error"]["message"]
            .as_str()
            .unwrap()
            .contains("pending move"),
        "{response}"
    );
    let undo = api(
        addr,
        &token,
        "history.undo",
        json!({"retry_scope": scope, "retry_key": "undo-blocked"}),
    );
    assert_eq!(undo["error"]["code"], -32003, "{undo}");
    assert_eq!(fixture.read("tasks.org"), NOOP);
    assert_eq!(fs::read(&journal).unwrap(), b"pending");
    server.shutdown();
}

#[test]
fn cross_file_move_uses_supplied_chained_symlink_for_publication_sync() {
    use std::os::unix::fs::symlink;

    const SOURCE: &str = "* TODO Move\n:PROPERTIES:\n:ID: move\n:END:\n";
    const DEST: &str = "* TODO Dest\n:PROPERTIES:\n:ID: dest\n:END:\n";
    let fixture = Fixture::new("chained-symlink-move");
    fixture.write("source.org", SOURCE);
    fixture.write("dest.org", DEST);
    fs::create_dir(fixture.root.join("links")).unwrap();
    symlink("../state", fixture.root.join("links/hop")).unwrap();
    let blocked = fixture.root.join("blocked");
    fs::create_dir(&blocked).unwrap();
    symlink("../links/hop", blocked.join("relay")).unwrap();
    let supplied = blocked.join("relay");
    assert_eq!(fs::canonicalize(&supplied).unwrap(), fixture.state);
    fs::set_permissions(&blocked, fs::Permissions::from_mode(0o111)).unwrap();
    let source_revision = fixture.revision("source.org");
    let dest_revision = fixture.revision("dest.org");
    let vault = fixture.vault.to_str().unwrap();
    let supplied_str = supplied.to_str().unwrap();
    let refused = fixture.run_json(&[
        "move",
        vault,
        supplied_str,
        "move",
        &source_revision,
        "dest",
        &dest_revision,
    ]);
    fs::set_permissions(&blocked, fs::Permissions::from_mode(0o700)).unwrap();
    assert!(!refused.status.success(), "{refused:?}");
    let combined = format!(
        "{}{}",
        String::from_utf8_lossy(&refused.stdout),
        String::from_utf8_lossy(&refused.stderr)
    );
    assert!(
        combined.contains("sync directory") || combined.contains("Permission denied"),
        "{combined}"
    );
    assert_eq!(fixture.read("source.org"), SOURCE);
    assert_eq!(fixture.read("dest.org"), DEST);
    assert!(!fixture.state.join("move.journal").exists());

    let moved = fixture.run_json(&[
        "move",
        vault,
        supplied_str,
        "move",
        &source_revision,
        "dest",
        &dest_revision,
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
    assert!(fixture.read("dest.org").contains("** TODO Move"));
}

#[test]
fn http_move_publication_uses_supplied_chained_symlink_and_refuses_inaccessible_ancestor() {
    use std::os::unix::fs::symlink;

    const SOURCE: &str = "* TODO Move\n:PROPERTIES:\n:ID: move\n:END:\n";
    const DEST: &str = "* TODO Dest\n:PROPERTIES:\n:ID: dest\n:END:\n";
    let fixture = Fixture::new("http-chained-symlink-move");
    fixture.write("source.org", SOURCE);
    fixture.write("dest.org", DEST);
    fs::create_dir(fixture.root.join("links")).unwrap();
    symlink("../state", fixture.root.join("links/hop")).unwrap();
    let blocked = fixture.root.join("blocked");
    fs::create_dir(&blocked).unwrap();
    symlink("../links/hop", blocked.join("relay")).unwrap();
    let supplied = blocked.join("relay");
    assert_eq!(fs::canonicalize(&supplied).unwrap(), fixture.state);
    let (server, token) = start_web_with_coordination(&fixture, &supplied);
    let addr = server.local_addr();
    let scope = retry_scope(addr, &token);
    let move_params = |key: &str| {
        json!({
            "retry_scope": scope,
            "retry_key": key,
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
        })
    };
    let source_revision = fixture.revision("source.org");
    let dest_revision = fixture.revision("dest.org");
    fs::set_permissions(&blocked, fs::Permissions::from_mode(0o111)).unwrap();
    let refused = api(
        addr,
        &token,
        "batch.apply",
        move_params("http-move-blocked"),
    );
    fs::set_permissions(&blocked, fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(refused["error"]["code"], -32007, "{refused}");
    assert_eq!(fixture.read("source.org"), SOURCE);
    assert_eq!(fixture.read("dest.org"), DEST);
    assert!(!fixture.state.join("move.journal").exists());
    assert_eq!(fixture.revision("source.org"), source_revision);
    assert_eq!(fixture.revision("dest.org"), dest_revision);

    let moved = api(
        addr,
        &token,
        "batch.apply",
        move_params("http-move-allowed"),
    );
    assert_eq!(moved["result"]["changed"], true, "{moved}");
    assert_eq!(moved["result"]["results"][0]["status"], "applied");
    assert!(fixture.state.join("move.journal").exists());
    assert!(fixture.read("dest.org").contains("** TODO Move"));
    assert!(
        VaultMutations::open(
            &fixture.vault,
            &fixture.state,
            ChangeFeed::new("duplicate-ledger").unwrap()
        )
        .is_err(),
        "canonical ledger identity must remain exclusive"
    );
    server.shutdown();
}

#[test]
fn http_history_move_replay_uses_supplied_chained_symlink_for_publication() {
    use std::os::unix::fs::symlink;

    const SOURCE: &str = "* TODO Move\n:PROPERTIES:\n:ID: move\n:END:\n";
    const DEST: &str = "* TODO Dest\n:PROPERTIES:\n:ID: dest\n:END:\n";
    let fixture = Fixture::new("http-chained-symlink-history");
    fixture.write("source.org", SOURCE);
    fixture.write("dest.org", DEST);
    fs::create_dir(fixture.root.join("links")).unwrap();
    symlink("../state", fixture.root.join("links/hop")).unwrap();
    let blocked = fixture.root.join("blocked");
    fs::create_dir(&blocked).unwrap();
    symlink("../links/hop", blocked.join("relay")).unwrap();
    let supplied = blocked.join("relay");
    let (server, token) = start_web_with_coordination(&fixture, &supplied);
    let addr = server.local_addr();
    let scope = retry_scope(addr, &token);
    let moved = api(
        addr,
        &token,
        "batch.apply",
        json!({
            "retry_scope": scope,
            "retry_key": "http-history-move",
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
    assert!(fixture.state.join("move.journal").exists());
    let source_after = fixture.read("source.org");
    let dest_after = fixture.read("dest.org");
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

    fs::set_permissions(&blocked, fs::Permissions::from_mode(0o111)).unwrap();
    let refused = api(
        addr,
        &token,
        "history.undo",
        json!({"retry_scope": scope, "retry_key": "http-undo-blocked"}),
    );
    fs::set_permissions(&blocked, fs::Permissions::from_mode(0o700)).unwrap();
    assert_eq!(refused["error"]["code"], -32007, "{refused}");
    assert_eq!(fixture.read("source.org"), source_after);
    assert_eq!(fixture.read("dest.org"), dest_after);
    assert!(!fixture.state.join("move.journal").exists());

    let undone = api(
        addr,
        &token,
        "history.undo",
        json!({"retry_scope": scope, "retry_key": "http-undo-allowed"}),
    );
    assert_eq!(undone["result"]["changed"], true, "{undone}");
    assert_eq!(undone["result"]["journal_retained"], true, "{undone}");
    assert_eq!(fixture.read("source.org"), SOURCE);
    assert_eq!(fixture.read("dest.org"), DEST);
    assert!(fixture.state.join("move.journal").exists());
    server.shutdown();
}

#[test]
fn cwd_relative_service_child() {
    let Ok(second) = std::env::var("EXP_SERVICE_CHILD_SECOND") else {
        return;
    };
    let revision = std::env::var("EXP_SERVICE_CHILD_REVISION").unwrap();
    let feed = ChangeFeed::new("cwd-child").unwrap();
    let mut registry = MethodRegistry::new();
    VaultMutations::open(Path::new("vault"), Path::new("state"), feed)
        .unwrap()
        .register(&mut registry)
        .unwrap();
    let token = WebToken::generate().unwrap();
    let secret = token.expose().to_owned();
    let server = WebServer::bind("127.0.0.1:0".parse().unwrap(), token, registry).unwrap();
    let addr = server.local_addr();
    println!("READY {addr} {secret}");
    std::io::stdout().flush().unwrap();
    std::env::set_current_dir(second).unwrap();
    println!("CWD_CHANGED");
    std::io::stdout().flush().unwrap();
    let mut line = String::new();
    let _ = std::io::stdin().read_line(&mut line);
    let scope = retry_scope(addr, &secret);
    let response = api(
        addr,
        &secret,
        "node.edit_title",
        json!({
            "retry_scope": scope,
            "retry_key": "cwd-child",
            "id": "task",
            "expected_revision": revision,
            "title": "Changed",
        }),
    );
    println!("RESPONSE {response}");
    std::io::stdout().flush().unwrap();
    std::process::exit(0);
}

#[test]
fn service_keeps_original_gate_and_journal_after_cwd_change() {
    const BEFORE: &str = "* TODO Before\n:PROPERTIES:\n:ID: task\n:END:\n";
    let fixture = Fixture::new("cwd-service");
    fixture.write("tasks.org", BEFORE);
    let second = fixture.root.join("second");
    fs::DirBuilder::new().mode(0o700).create(&second).unwrap();
    fs::DirBuilder::new()
        .mode(0o700)
        .create(second.join("state"))
        .unwrap();
    let journal = fixture.state.join("move.journal");
    fs::write(&journal, b"pending").unwrap();
    let gate = fixture.state.join("move-gate.lock");
    let revision = fixture.revision("tasks.org");
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "cwd_relative_service_child", "--nocapture"])
        .current_dir(&fixture.root)
        .env("EXP_SERVICE_CHILD_SECOND", &second)
        .env("EXP_SERVICE_CHILD_REVISION", &revision)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .spawn()
        .unwrap();
    let mut reader = BufReader::new(child.stdout.take().unwrap());
    let mut line = String::new();
    loop {
        line.clear();
        assert!(
            reader.read_line(&mut line).unwrap() > 0,
            "service child exited before becoming ready"
        );
        if line.trim().starts_with("READY ") {
            break;
        }
    }
    loop {
        line.clear();
        assert!(
            reader.read_line(&mut line).unwrap() > 0,
            "service child exited before changing cwd"
        );
        if line.trim() == "CWD_CHANGED" {
            break;
        }
    }
    let coordinator = WriteCoordinator::new(&fixture.state).with_vault_root(&fixture.vault);
    let guard = coordinator.lock_writer().unwrap();
    child
        .stdin
        .as_mut()
        .unwrap()
        .write_all(b"ATTEMPT\n")
        .unwrap();
    child.stdin.as_mut().unwrap().flush().unwrap();
    wait_for_open_path(child.id(), &gate);
    assert_eq!(fixture.read("tasks.org"), BEFORE);
    assert_eq!(fs::read(&journal).unwrap(), b"pending");
    drop(guard);
    loop {
        line.clear();
        assert!(
            reader.read_line(&mut line).unwrap() > 0,
            "service child exited without responding"
        );
        if let Some(payload) = line.trim().strip_prefix("RESPONSE ") {
            let response: Value = serde_json::from_str(payload).unwrap();
            assert_eq!(response["error"]["code"], -32003, "{response}");
            assert!(
                response["error"]["message"]
                    .as_str()
                    .unwrap()
                    .contains("pending move"),
                "{response}"
            );
            break;
        }
    }
    assert_eq!(fixture.read("tasks.org"), BEFORE);
    assert_eq!(fs::read(&journal).unwrap(), b"pending");
    assert!(!second.join("state/move.journal").exists());
    assert_eq!(child.wait().unwrap().code(), Some(0));
}

#[test]
fn web_title_edit_preview_and_apply_preserve_surrounding_vault_bytes() {
    const BEFORE: &str = "#+TITLE: Tasks\r\n#+TODO: TODO | DONE\r\n* TODO Café ☕\r\n:PROPERTIES:\r\n:ID: task-cafe\r\n:EFFORT: 0:30\r\n:END:\r\nBody line with emoji 🚀 and CRLF\r\n#+BEGIN_SRC text\r\nunsupported block bytes stay\r\n#+END_SRC\r\n# a comment line\r\n| col | value |\r\n|-----+-------|\r\n| one | two   |\r\n** TODO Child stays untouched\r\n:PROPERTIES:\r\n:ID: task-child\r\n:END:\r\n";
    const AFTER: &str = "#+TITLE: Tasks\r\n#+TODO: TODO | DONE\r\n* TODO Nouveau — 2026\r\n:PROPERTIES:\r\n:ID: task-cafe\r\n:EFFORT: 0:30\r\n:END:\r\nBody line with emoji 🚀 and CRLF\r\n#+BEGIN_SRC text\r\nunsupported block bytes stay\r\n#+END_SRC\r\n# a comment line\r\n| col | value |\r\n|-----+-------|\r\n| one | two   |\r\n** TODO Child stays untouched\r\n:PROPERTIES:\r\n:ID: task-child\r\n:END:\r\n";
    const OTHER: &str = "* TODO Other file\n:PROPERTIES:\n:ID: task-other\n:END:\n";
    let fixture = Fixture::new("vim3-title-bytes");
    fixture.write("tasks.org", BEFORE);
    fixture.write("other.org", OTHER);
    let (server, token) = start_web(&fixture);
    let addr = server.local_addr();
    let scope = retry_scope(addr, &token);
    let revision = fixture.revision("tasks.org");
    let other_revision = fixture.revision("other.org");

    let preview = api(
        addr,
        &token,
        "command.preview",
        json!({
            "command": "node.edit_title",
            "params": {
                "id": "task-cafe",
                "expected_revision": revision,
                "title": "Nouveau — 2026",
            },
        }),
    );
    assert_eq!(preview["result"]["command"], "node.edit_title", "{preview}");
    assert_eq!(preview["result"]["changed"], true, "{preview}");
    assert_eq!(fixture.read("tasks.org"), BEFORE);
    assert_eq!(fixture.read("other.org"), OTHER);

    let apply_params = json!({
        "retry_scope": scope,
        "retry_key": "vim3-title-exact-1",
        "id": "task-cafe",
        "expected_revision": revision,
        "title": "Nouveau — 2026",
        "actor_label": "browser-inline-title",
    });
    let applied = api(addr, &token, "node.edit_title", apply_params.clone());
    assert_eq!(applied["result"]["changed"], true, "{applied}");
    assert_eq!(applied["result"]["id"], "task-cafe", "{applied}");
    assert_eq!(applied["result"]["path"], "tasks.org", "{applied}");
    assert!(
        applied["result"]["revision"]
            .as_str()
            .unwrap()
            .starts_with(&FileRevision::from_bytes(AFTER.as_bytes()).to_string()),
        "{applied}"
    );
    assert_eq!(
        applied["result"]["files"][0]["path"], "tasks.org",
        "{applied}"
    );
    assert_eq!(
        applied["result"]["files"][0]["before_revision"], revision,
        "{applied}"
    );
    assert_eq!(
        applied["result"]["files"][0]["after_revision"], applied["result"]["revision"],
        "{applied}"
    );
    assert_eq!(applied["result"]["files"][0]["changed"], true, "{applied}");
    assert!(applied["result"]["undo_token"].is_string(), "{applied}");
    assert_eq!(
        fs::read(fixture.vault.join("tasks.org")).unwrap(),
        AFTER.as_bytes()
    );
    assert_eq!(fixture.read("other.org"), OTHER);
    assert_eq!(fixture.revision("other.org"), other_revision);

    let replay = api(addr, &token, "node.edit_title", apply_params);
    assert_eq!(replay, applied);
    assert_eq!(
        fs::read(fixture.vault.join("tasks.org")).unwrap(),
        AFTER.as_bytes()
    );
    assert_eq!(fixture.read("other.org"), OTHER);

    let stale = api(
        addr,
        &token,
        "node.edit_title",
        json!({
            "retry_scope": scope,
            "retry_key": "vim3-stale-title",
            "id": "task-cafe",
            "expected_revision": revision,
            "title": "Stale overwrite",
        }),
    );
    assert_eq!(stale["error"]["code"], -32003, "{stale}");
    assert_eq!(
        fs::read(fixture.vault.join("tasks.org")).unwrap(),
        AFTER.as_bytes()
    );
    assert_eq!(fixture.read("other.org"), OTHER);

    let undone = api(
        addr,
        &token,
        "history.undo",
        json!({
            "retry_scope": scope,
            "retry_key": "vim3-history-undo-1",
            "actor_label": "browser-history",
        }),
    );
    assert_eq!(undone["result"]["changed"], true, "{undone}");
    assert_eq!(
        undone["result"]["files"][0]["path"], "tasks.org",
        "{undone}"
    );
    assert_eq!(
        undone["result"]["files"][0]["before_revision"], applied["result"]["revision"],
        "{undone}"
    );
    assert_eq!(
        undone["result"]["files"][0]["after_revision"], revision,
        "{undone}"
    );
    assert_eq!(
        fs::read(fixture.vault.join("tasks.org")).unwrap(),
        BEFORE.as_bytes()
    );
    let redone = api(
        addr,
        &token,
        "history.redo",
        json!({
            "retry_scope": scope,
            "retry_key": "vim3-history-redo-1",
            "actor_label": "browser-history",
        }),
    );
    assert_eq!(redone["result"]["changed"], true, "{redone}");
    assert_eq!(
        redone["result"]["files"][0]["before_revision"], revision,
        "{redone}"
    );
    assert_eq!(
        redone["result"]["files"][0]["after_revision"], applied["result"]["revision"],
        "{redone}"
    );
    assert_eq!(
        fs::read(fixture.vault.join("tasks.org")).unwrap(),
        AFTER.as_bytes()
    );
    server.shutdown();
}
#[test]
fn web_structure_edits_preview_apply_undo_and_stale_refusal_preserve_exact_vault_bytes() {
    const BEFORE: &str = "#+TITLE: Structure\r\n#+TODO: TODO NEXT | DONE\r\n* TODO One\r\n:PROPERTIES:\r\n:ID: one\r\n:EXTRA: keep\r\n:END:\r\nUnicode café ☕ and emoji 🚀\r\n#+begin_src org\r\n* decoy\r\n#+end_src\r\n# comment\r\n| a | b |\r\n* NEXT Two\r\n:PROPERTIES:\r\n:ID: two\r\n:END:\r\n** TODO Child\r\n:PROPERTIES:\r\n:ID: child\r\n:END:\r\n* TODO Three\r\n:PROPERTIES:\r\n:ID: three\r\n:END:\r\n";
    const REORDERED: &str = "#+TITLE: Structure\r\n#+TODO: TODO NEXT | DONE\r\n* NEXT Two\r\n:PROPERTIES:\r\n:ID: two\r\n:END:\r\n** TODO Child\r\n:PROPERTIES:\r\n:ID: child\r\n:END:\r\n* TODO One\r\n:PROPERTIES:\r\n:ID: one\r\n:EXTRA: keep\r\n:END:\r\nUnicode café ☕ and emoji 🚀\r\n#+begin_src org\r\n* decoy\r\n#+end_src\r\n# comment\r\n| a | b |\r\n* TODO Three\r\n:PROPERTIES:\r\n:ID: three\r\n:END:\r\n";
    const PROMOTED: &str = "#+TITLE: Structure\r\n#+TODO: TODO NEXT | DONE\r\n* NEXT Two\r\n:PROPERTIES:\r\n:ID: two\r\n:END:\r\n* TODO Child\r\n:PROPERTIES:\r\n:ID: child\r\n:END:\r\n* TODO One\r\n:PROPERTIES:\r\n:ID: one\r\n:EXTRA: keep\r\n:END:\r\nUnicode café ☕ and emoji 🚀\r\n#+begin_src org\r\n* decoy\r\n#+end_src\r\n# comment\r\n| a | b |\r\n* TODO Three\r\n:PROPERTIES:\r\n:ID: three\r\n:END:\r\n";
    const OTHER: &str = "* TODO Other file\n:PROPERTIES:\n:ID: other\n:END:\n";
    let fixture = Fixture::new("vim4-structure-bytes");
    fixture.write("tasks.org", BEFORE);
    fixture.write("other.org", OTHER);
    let (server, token) = start_web(&fixture);
    let addr = server.local_addr();
    let scope = retry_scope(addr, &token);
    let rev0 = fixture.revision("tasks.org");
    let other_rev = fixture.revision("other.org");

    let preview = api(
        addr,
        &token,
        "command.preview",
        json!({
            "command": "node.reorder_subtree",
            "params": {
                "id": "one",
                "after": "two",
                "expected_revisions": {"tasks.org": rev0},
            },
        }),
    );
    assert_eq!(preview["result"]["changed"], true, "{preview}");
    let hunks = preview["result"]["files"][0]["hunks"].as_array().unwrap();
    let mut reconstructed = BEFORE.to_owned();
    for hunk in hunks.iter().rev() {
        let start = hunk["before_start"].as_u64().unwrap() as usize;
        let end = hunk["before_end"].as_u64().unwrap() as usize;
        assert_eq!(&reconstructed[start..end], hunk["before"].as_str().unwrap());
        reconstructed.replace_range(start..end, hunk["after"].as_str().unwrap());
    }
    assert_eq!(reconstructed, REORDERED);
    assert_eq!(
        preview["result"]["files"][0]["after_revision"],
        FileRevision::from_bytes(REORDERED.as_bytes()).to_string()
    );
    assert_eq!(fixture.read("tasks.org"), BEFORE);
    assert_eq!(fixture.read("other.org"), OTHER);

    let reordered = api(
        addr,
        &token,
        "node.reorder_subtree",
        json!({
            "retry_scope": scope,
            "retry_key": "vim4-reorder-1",
            "id": "one",
            "after": "two",
            "expected_revisions": {"tasks.org": rev0},
            "actor_label": "browser-structure",
        }),
    );
    assert_eq!(reordered["result"]["changed"], true, "{reordered}");
    assert_eq!(
        fs::read(fixture.vault.join("tasks.org")).unwrap(),
        REORDERED.as_bytes()
    );
    assert_eq!(fixture.read("other.org"), OTHER);
    assert_eq!(fixture.revision("other.org"), other_rev);
    let rev1 = fixture.revision("tasks.org");
    assert_eq!(reordered["result"]["files"][0]["before_revision"], rev0);
    assert_eq!(reordered["result"]["files"][0]["after_revision"], rev1);

    let preview_promote = api(
        addr,
        &token,
        "command.preview",
        json!({
            "command": "node.promote_subtree",
            "params": {
                "id": "child",
                "expected_revisions": {"tasks.org": rev1},
            },
        }),
    );
    assert_eq!(
        preview_promote["result"]["changed"], true,
        "{preview_promote}"
    );
    assert_eq!(fixture.read("tasks.org"), REORDERED);
    let promoted = api(
        addr,
        &token,
        "node.promote_subtree",
        json!({
            "retry_scope": scope,
            "retry_key": "vim4-promote-1",
            "id": "child",
            "expected_revisions": {"tasks.org": rev1},
            "actor_label": "browser-structure",
        }),
    );
    assert_eq!(promoted["result"]["changed"], true, "{promoted}");
    assert_eq!(
        fs::read(fixture.vault.join("tasks.org")).unwrap(),
        PROMOTED.as_bytes()
    );
    let rev2 = fixture.revision("tasks.org");

    let demoted = api(
        addr,
        &token,
        "node.demote_subtree",
        json!({
            "retry_scope": scope,
            "retry_key": "vim4-demote-1",
            "id": "child",
            "expected_revisions": {"tasks.org": rev2},
            "actor_label": "browser-structure",
        }),
    );
    assert_eq!(demoted["result"]["changed"], true, "{demoted}");
    let demoted_bytes = fixture.read("tasks.org");
    assert_eq!(
        demoted_bytes,
        PROMOTED.replace("* TODO Child\r\n", "** TODO Child\r\n")
    );
    let rev3 = fixture.revision("tasks.org");

    let moved = api(
        addr,
        &token,
        "node.reorder_subtree",
        json!({
            "retry_scope": scope,
            "retry_key": "vim4-move-1",
            "id": "three",
            "before": "one",
            "expected_revisions": {"tasks.org": rev3},
            "actor_label": "browser-structure",
        }),
    );
    assert_eq!(moved["result"]["changed"], true, "{moved}");
    let moved_bytes = fixture.read("tasks.org");
    assert!(
        moved_bytes
            .contains("* TODO Three\r\n:PROPERTIES:\r\n:ID: three\r\n:END:\r\n* TODO One\r\n")
    );
    let rev4 = fixture.revision("tasks.org");

    let parent_preview = api(
        addr,
        &token,
        "command.preview",
        json!({
            "command": "node.set_parent",
            "params": {
                "id": "three",
                "parent": "two",
                "expected_revisions": {"tasks.org": rev4},
            },
        }),
    );
    assert_eq!(
        parent_preview["result"]["changed"], true,
        "{parent_preview}"
    );
    assert_eq!(fixture.read("tasks.org"), moved_bytes);
    let parented = api(
        addr,
        &token,
        "node.set_parent",
        json!({
            "retry_scope": scope,
            "retry_key": "vim4-parent-1",
            "id": "three",
            "parent": "two",
            "expected_revisions": {"tasks.org": rev4},
            "actor_label": "browser-structure",
        }),
    );
    assert_eq!(parented["result"]["changed"], true, "{parented}");
    let parented_bytes = fixture.read("tasks.org");
    assert!(parented_bytes.contains("** TODO Three\r\n"));
    assert!(!fixture.state.join("move.journal").exists());

    let undo_parent = api(
        addr,
        &token,
        "history.undo",
        json!({
            "retry_scope": scope,
            "retry_key": "vim4-undo-parent",
            "actor_label": "browser-history",
        }),
    );
    assert_eq!(undo_parent["result"]["changed"], true, "{undo_parent}");
    assert_eq!(
        fs::read(fixture.vault.join("tasks.org")).unwrap(),
        moved_bytes.as_bytes()
    );
    let undo_move = api(
        addr,
        &token,
        "history.undo",
        json!({
            "retry_scope": scope,
            "retry_key": "vim4-undo-move",
            "actor_label": "browser-history",
        }),
    );
    assert_eq!(undo_move["result"]["changed"], true, "{undo_move}");
    assert_eq!(
        fs::read(fixture.vault.join("tasks.org")).unwrap(),
        demoted_bytes.as_bytes()
    );
    let redo_move = api(
        addr,
        &token,
        "history.redo",
        json!({
            "retry_scope": scope,
            "retry_key": "vim4-redo-move",
            "actor_label": "browser-history",
        }),
    );
    assert_eq!(redo_move["result"]["changed"], true, "{redo_move}");
    assert_eq!(
        fs::read(fixture.vault.join("tasks.org")).unwrap(),
        moved_bytes.as_bytes()
    );

    // A stale structural write changes zero bytes and leaves other files untouched.
    let stale = api(
        addr,
        &token,
        "node.reorder_subtree",
        json!({
            "retry_scope": scope,
            "retry_key": "vim4-stale-reorder",
            "id": "two",
            "after": "three",
            "expected_revisions": {"tasks.org": rev0},
            "actor_label": "browser-structure",
        }),
    );
    assert_eq!(stale["error"]["code"], -32003, "{stale}");
    assert_eq!(
        fs::read(fixture.vault.join("tasks.org")).unwrap(),
        moved_bytes.as_bytes()
    );
    assert_eq!(fixture.read("other.org"), OTHER);
    assert_eq!(fixture.revision("other.org"), other_rev);

    // A cross-file target for reorder is rejected before writing.
    let cross = api(
        addr,
        &token,
        "node.reorder_subtree",
        json!({
            "retry_scope": scope,
            "retry_key": "vim4-cross-reorder",
            "id": "two",
            "after": "other",
            "expected_revisions": {
                "tasks.org": fixture.revision("tasks.org"),
                "other.org": fixture.revision("other.org"),
            },
        }),
    );
    assert_eq!(cross["error"]["code"], -32602, "{cross}");
    assert_eq!(
        fs::read(fixture.vault.join("tasks.org")).unwrap(),
        moved_bytes.as_bytes()
    );
    assert_eq!(fixture.read("other.org"), OTHER);
    server.shutdown();
}

#[test]
fn web_inbox_capture_matches_cli_bytes_and_undo_restores() {
    const BEFORE: &str = "#+TODO: INBOX TODO | DONE\r\n* Inbox\r\n** TODO Existing\r\n";
    const AFTER: &str =
        "#+TODO: INBOX TODO | DONE\r\n* Inbox\r\n** TODO Existing\r\n* INBOX Buy milk\r\n";
    let cli_fixture = Fixture::new("cli-capture-parity");
    cli_fixture.write("inbox.org", BEFORE);
    let cli_revision = cli_fixture.revision("inbox.org");
    let cli_output = cli_fixture.run_json(&[
        "capture",
        cli_fixture.vault.to_str().unwrap(),
        cli_fixture.state.to_str().unwrap(),
        "inbox.org",
        &cli_revision,
        "Buy milk",
    ]);
    assert!(
        cli_output.status.success(),
        "{}",
        String::from_utf8_lossy(&cli_output.stderr)
    );
    let cli_bytes = cli_fixture.read_bytes("inbox.org");
    assert_eq!(cli_bytes, AFTER.as_bytes());

    let fixture = Fixture::new("web-capture-parity");
    fixture.write("inbox.org", BEFORE);
    let (server, token) = start_web(&fixture);
    let addr = server.local_addr();
    let scope = retry_scope(addr, &token);
    let revision = fixture.revision("inbox.org");
    let preview = api(
        addr,
        &token,
        "command.preview",
        json!({
            "command": "inbox.capture",
            "params": {
                "path": "inbox.org",
                "title": "Buy milk",
                "expected_revisions": {"inbox.org": revision},
            },
        }),
    );
    assert_eq!(preview["result"]["command"], "inbox.capture", "{preview}");
    assert_eq!(preview["result"]["changed"], true, "{preview}");
    assert_eq!(preview["result"]["state"], "INBOX", "{preview}");
    assert_eq!(fixture.read("inbox.org"), BEFORE);

    let applied = api(
        addr,
        &token,
        "inbox.capture",
        json!({
            "retry_scope": scope,
            "retry_key": "web-capture-parity-1",
            "actor_label": "browser-capture",
            "path": "inbox.org",
            "title": "Buy milk",
            "expected_revisions": {"inbox.org": revision},
        }),
    );
    assert_eq!(applied["result"]["changed"], true, "{applied}");
    assert_eq!(applied["result"]["state"], "INBOX", "{applied}");
    assert!(applied["result"]["undo_token"].is_string(), "{applied}");
    let web_bytes = fixture.read_bytes("inbox.org");
    assert_eq!(web_bytes, cli_bytes);
    let written = String::from_utf8(web_bytes).unwrap();
    assert_eq!(written.matches("* INBOX Buy milk").count(), 1);
    assert!(!written.contains(":PROPERTIES:"));
    assert!(!written.contains(":ID:"));

    let undone = api(
        addr,
        &token,
        "history.undo",
        json!({
            "retry_scope": scope,
            "retry_key": "web-capture-parity-undo",
            "actor_label": "browser-capture",
        }),
    );
    assert_eq!(undone["result"]["changed"], true, "{undone}");
    assert_eq!(fixture.read("inbox.org"), BEFORE);
    assert_eq!(fixture.read_bytes("inbox.org"), BEFORE.as_bytes());
    let redone = api(
        addr,
        &token,
        "history.redo",
        json!({
            "retry_scope": scope,
            "retry_key": "web-capture-parity-redo",
            "actor_label": "browser-capture",
        }),
    );
    assert_eq!(redone["result"]["changed"], true, "{redone}");
    assert_eq!(fixture.read_bytes("inbox.org"), cli_bytes);
    server.shutdown();
}

fn reconstruct_hunks(base: &str, preview: &Value) -> String {
    let hunks = preview["files"][0]["hunks"].as_array().unwrap();
    let mut text = base.to_owned();
    for hunk in hunks.iter().rev() {
        let start = hunk["before_start"].as_u64().unwrap() as usize;
        let end = hunk["before_end"].as_u64().unwrap() as usize;
        assert_eq!(&text[start..end], hunk["before"].as_str().unwrap());
        text.replace_range(start..end, hunk["after"].as_str().unwrap());
    }
    text
}

#[test]
fn web_bulk_preview_apply_receipts_undo_archive_delete_preserve_exact_bytes() {
    const BEFORE: &str = "#+TITLE: Bulk\r\n#+TODO: TODO NEXT | DONE\r\n* TODO Alpha :ops:\r\n:PROPERTIES:\r\n:ID: one\r\n:EXTRA: keep café ☕\r\n:END:\r\n#+begin_src org\r\n* decoy\r\n#+end_src\r\n* NEXT Beta\r\n:PROPERTIES:\r\n:ID: two\r\n:END:\r\n* TODO Gamma\r\n:PROPERTIES:\r\n:ID: three\r\n:END:\r\n";
    const PRIORITY_AND_STATE: &str = "#+TITLE: Bulk\r\n#+TODO: TODO NEXT | DONE\r\n* TODO [#A] Alpha :ops:\r\n:PROPERTIES:\r\n:ID: one\r\n:EXTRA: keep café ☕\r\n:END:\r\n#+begin_src org\r\n* decoy\r\n#+end_src\r\n* TODO Beta\r\n:PROPERTIES:\r\n:ID: two\r\n:END:\r\n* TODO Gamma\r\n:PROPERTIES:\r\n:ID: three\r\n:END:\r\n";
    const ARCHIVED: &str = "#+TITLE: Bulk\r\n#+TODO: TODO NEXT | DONE\r\n* TODO [#A] Alpha :ops:ARCHIVE:\r\n:PROPERTIES:\r\n:ID: one\r\n:EXTRA: keep café ☕\r\n:END:\r\n#+begin_src org\r\n* decoy\r\n#+end_src\r\n* TODO Beta\r\n:PROPERTIES:\r\n:ID: two\r\n:END:\r\n* TODO Gamma\r\n:PROPERTIES:\r\n:ID: three\r\n:END:\r\n";
    const WITHOUT_ALPHA: &str = "#+TITLE: Bulk\r\n#+TODO: TODO NEXT | DONE\r\n* TODO Beta\r\n:PROPERTIES:\r\n:ID: two\r\n:END:\r\n* TODO Gamma\r\n:PROPERTIES:\r\n:ID: three\r\n:END:\r\n";
    const OTHER: &str = "* TODO Other file\n:PROPERTIES:\n:ID: other\n:END:\n";
    let fixture = Fixture::new("view4-bulk-bytes");
    fixture.write("tasks.org", BEFORE);
    fixture.write("other.org", OTHER);
    let (server, token) = start_web(&fixture);
    let addr = server.local_addr();
    let scope = retry_scope(addr, &token);
    let rev0 = fixture.revision("tasks.org");
    let other_rev = fixture.revision("other.org");

    let priority_preview = api(
        addr,
        &token,
        "command.preview",
        json!({
            "command": "node.set_priority",
            "params": {
                "id": "one",
                "priority": "high",
                "expected_revisions": {"tasks.org": rev0},
            },
        }),
    );
    assert_eq!(
        priority_preview["result"]["changed"], true,
        "{priority_preview}"
    );
    let priority_only = BEFORE.replace("* TODO Alpha", "* TODO [#A] Alpha");
    assert_eq!(
        reconstruct_hunks(BEFORE, &priority_preview["result"]),
        priority_only
    );
    assert_eq!(fixture.read("tasks.org"), BEFORE);

    let state_preview = api(
        addr,
        &token,
        "command.preview",
        json!({
            "command": "node.set_workflow_state",
            "params": {
                "id": "two",
                "state": "TODO",
                "expected_revisions": {"tasks.org": rev0},
            },
        }),
    );
    assert_eq!(state_preview["result"]["changed"], true, "{state_preview}");
    let state_only = BEFORE.replace("* NEXT Beta", "* TODO Beta");
    assert_eq!(
        reconstruct_hunks(BEFORE, &state_preview["result"]),
        state_only
    );
    assert_eq!(fixture.read("tasks.org"), BEFORE);

    let applied = api(
        addr,
        &token,
        "batch.apply",
        json!({
            "retry_scope": scope,
            "retry_key": "view4-batch-field-state",
            "actor_label": "browser-bulk",
            "items": [
                {
                    "method": "node.set_priority",
                    "params": {
                        "id": "one",
                        "priority": "high",
                        "expected_revisions": {"tasks.org": rev0},
                    },
                },
                {
                    "method": "node.set_workflow_state",
                    "params": {
                        "id": "two",
                        "state": "TODO",
                        "expected_revisions": {"tasks.org": rev0},
                    },
                },
            ],
        }),
    );
    assert_eq!(applied["result"]["changed"], true, "{applied}");
    assert_eq!(applied["result"]["stopped"], false, "{applied}");
    assert!(applied["result"]["undo_token"].is_string(), "{applied}");
    let results = applied["result"]["results"].as_array().unwrap();
    assert_eq!(results.len(), 2);
    assert_eq!(results[0]["index"], 0);
    assert_eq!(results[0]["status"], "applied");
    assert_eq!(results[0]["changed"], true);
    assert_eq!(results[1]["status"], "applied");
    assert_eq!(
        fs::read(fixture.vault.join("tasks.org")).unwrap(),
        PRIORITY_AND_STATE.as_bytes()
    );
    assert_eq!(fixture.read("other.org"), OTHER);
    assert_eq!(fixture.revision("other.org"), other_rev);

    let rev1 = fixture.revision("tasks.org");
    let undone = api(
        addr,
        &token,
        "history.undo",
        json!({
            "retry_scope": scope,
            "retry_key": "view4-batch-undo-field-state",
            "actor_label": "browser-bulk",
        }),
    );
    assert_eq!(undone["result"]["changed"], true, "{undone}");
    assert_eq!(
        fs::read(fixture.vault.join("tasks.org")).unwrap(),
        BEFORE.as_bytes()
    );
    let redone = api(
        addr,
        &token,
        "history.redo",
        json!({
            "retry_scope": scope,
            "retry_key": "view4-batch-redo-field-state",
            "actor_label": "browser-bulk",
        }),
    );
    assert_eq!(redone["result"]["changed"], true, "{redone}");
    assert_eq!(
        fs::read(fixture.vault.join("tasks.org")).unwrap(),
        PRIORITY_AND_STATE.as_bytes()
    );
    assert_eq!(fixture.revision("tasks.org"), rev1);

    let archive_preview = api(
        addr,
        &token,
        "command.preview",
        json!({
            "command": "node.archive",
            "params": {
                "id": "one",
                "expected_revisions": {"tasks.org": rev1},
            },
        }),
    );
    assert_eq!(
        archive_preview["result"]["changed"], true,
        "{archive_preview}"
    );
    assert_eq!(
        reconstruct_hunks(PRIORITY_AND_STATE, &archive_preview["result"]),
        ARCHIVED
    );
    assert_eq!(fixture.read("tasks.org"), PRIORITY_AND_STATE);
    let archived = api(
        addr,
        &token,
        "batch.apply",
        json!({
            "retry_scope": scope,
            "retry_key": "view4-batch-archive",
            "items": [{
                "method": "node.archive",
                "params": {
                    "id": "one",
                    "expected_revisions": {"tasks.org": rev1},
                },
            }],
        }),
    );
    assert_eq!(
        archived["result"]["results"][0]["status"], "applied",
        "{archived}"
    );
    assert_eq!(
        fs::read(fixture.vault.join("tasks.org")).unwrap(),
        ARCHIVED.as_bytes()
    );
    let rev2 = fixture.revision("tasks.org");
    let undo_archive = api(
        addr,
        &token,
        "history.undo",
        json!({
            "retry_scope": scope,
            "retry_key": "view4-batch-undo-archive",
        }),
    );
    assert_eq!(undo_archive["result"]["changed"], true, "{undo_archive}");
    assert_eq!(
        fs::read(fixture.vault.join("tasks.org")).unwrap(),
        PRIORITY_AND_STATE.as_bytes()
    );
    let redo_archive = api(
        addr,
        &token,
        "history.redo",
        json!({
            "retry_scope": scope,
            "retry_key": "view4-batch-redo-archive",
        }),
    );
    assert_eq!(redo_archive["result"]["changed"], true, "{redo_archive}");
    assert_eq!(fixture.revision("tasks.org"), rev2);

    let delete_preview = api(
        addr,
        &token,
        "command.preview",
        json!({
            "command": "node.delete",
            "params": {
                "id": "one",
                "expected_revisions": {"tasks.org": rev2},
            },
        }),
    );
    assert_eq!(
        delete_preview["result"]["changed"], true,
        "{delete_preview}"
    );
    assert_eq!(
        reconstruct_hunks(ARCHIVED, &delete_preview["result"]),
        WITHOUT_ALPHA
    );
    assert_eq!(fixture.read("tasks.org"), ARCHIVED);
    let deleted = api(
        addr,
        &token,
        "batch.apply",
        json!({
            "retry_scope": scope,
            "retry_key": "view4-batch-delete",
            "items": [{
                "method": "node.delete",
                "params": {
                    "id": "one",
                    "expected_revisions": {"tasks.org": rev2},
                },
            }],
        }),
    );
    assert_eq!(
        deleted["result"]["results"][0]["status"], "applied",
        "{deleted}"
    );
    assert_eq!(
        fs::read(fixture.vault.join("tasks.org")).unwrap(),
        WITHOUT_ALPHA.as_bytes()
    );
    let undo_delete = api(
        addr,
        &token,
        "history.undo",
        json!({
            "retry_scope": scope,
            "retry_key": "view4-batch-undo-delete",
        }),
    );
    assert_eq!(undo_delete["result"]["changed"], true, "{undo_delete}");
    assert_eq!(
        fs::read(fixture.vault.join("tasks.org")).unwrap(),
        ARCHIVED.as_bytes()
    );
    assert_eq!(fixture.read("other.org"), OTHER);
    server.shutdown();
}

#[test]
fn web_bulk_stopped_batch_reports_receipts_and_undo_restores_applied_prefix() {
    const BEFORE: &str = "#+TITLE: Stopped\r\n#+TODO: TODO | DONE\r\n* TODO One\r\n:PROPERTIES:\r\n:ID: one\r\n:END:\r\n* TODO Two\r\n:PROPERTIES:\r\n:ID: two\r\n:END:\r\n* TODO Three\r\n:PROPERTIES:\r\n:ID: three\r\n:END:\r\n";
    const AFTER_ONE: &str = "#+TITLE: Stopped\r\n#+TODO: TODO | DONE\r\n* TODO [#A] One\r\n:PROPERTIES:\r\n:ID: one\r\n:END:\r\n* TODO Two\r\n:PROPERTIES:\r\n:ID: two\r\n:END:\r\n* TODO Three\r\n:PROPERTIES:\r\n:ID: three\r\n:END:\r\n";
    let fixture = Fixture::new("view4-stopped-batch");
    fixture.write("tasks.org", BEFORE);
    let (server, token) = start_web(&fixture);
    let addr = server.local_addr();
    let scope = retry_scope(addr, &token);
    let rev0 = fixture.revision("tasks.org");
    let stale_revision = format!("{} (1 bytes)", "0".repeat(64));
    let params = json!({
        "retry_scope": scope,
        "retry_key": "view4-stopped-batch-1",
        "actor_label": "browser-bulk",
        "items": [
            {
                "method": "node.set_priority",
                "params": {
                    "id": "one",
                    "priority": "high",
                    "expected_revisions": {"tasks.org": rev0},
                },
            },
            {
                "method": "node.set_priority",
                "params": {
                    "id": "two",
                    "priority": "high",
                    "expected_revisions": {"tasks.org": stale_revision},
                },
            },
            {
                "method": "node.set_priority",
                "params": {
                    "id": "three",
                    "priority": "high",
                    "expected_revisions": {"tasks.org": rev0},
                },
            },
        ],
    });
    let stopped = api(addr, &token, "batch.apply", params.clone());
    assert_eq!(stopped["result"]["changed"], true, "{stopped}");
    assert_eq!(stopped["result"]["stopped"], true, "{stopped}");
    assert!(stopped["result"]["undo_token"].is_string(), "{stopped}");
    let results = stopped["result"]["results"].as_array().unwrap();
    assert_eq!(results[0]["status"], "applied");
    assert_eq!(results[0]["changed"], true);
    assert_eq!(results[1]["status"], "rejected");
    assert_eq!(results[1]["error"]["code"], -32003);
    assert_eq!(results[2]["status"], "skipped");
    assert_eq!(results[2]["reason"], "stopped after revision conflict");
    assert_eq!(
        fs::read(fixture.vault.join("tasks.org")).unwrap(),
        AFTER_ONE.as_bytes()
    );

    let replay = api(addr, &token, "batch.apply", params);
    assert_eq!(replay["result"], stopped["result"]);
    assert_eq!(
        fs::read(fixture.vault.join("tasks.org")).unwrap(),
        AFTER_ONE.as_bytes()
    );

    let undone = api(
        addr,
        &token,
        "history.undo",
        json!({
            "retry_scope": scope,
            "retry_key": "view4-stopped-undo",
        }),
    );
    assert_eq!(undone["result"]["changed"], true, "{undone}");
    assert_eq!(
        fs::read(fixture.vault.join("tasks.org")).unwrap(),
        BEFORE.as_bytes()
    );
    let redone = api(
        addr,
        &token,
        "history.redo",
        json!({
            "retry_scope": scope,
            "retry_key": "view4-stopped-redo",
        }),
    );
    assert_eq!(redone["result"]["changed"], true, "{redone}");
    assert_eq!(
        fs::read(fixture.vault.join("tasks.org")).unwrap(),
        AFTER_ONE.as_bytes()
    );

    let stale_batch = api(
        addr,
        &token,
        "batch.apply",
        json!({
            "retry_scope": scope,
            "retry_key": "view4-stopped-stale-zero",
            "items": [
                {
                    "method": "node.set_priority",
                    "params": {
                        "id": "one",
                        "priority": "low",
                        "expected_revisions": {"tasks.org": stale_revision},
                    },
                },
                {
                    "method": "node.set_priority",
                    "params": {
                        "id": "two",
                        "priority": "low",
                        "expected_revisions": {"tasks.org": stale_revision},
                    },
                },
            ],
        }),
    );
    assert_eq!(stale_batch["result"]["changed"], false, "{stale_batch}");
    assert_eq!(stale_batch["result"]["stopped"], true, "{stale_batch}");
    assert!(
        stale_batch["result"]["undo_token"].is_null(),
        "{stale_batch}"
    );
    let stale_results = stale_batch["result"]["results"].as_array().unwrap();
    assert_eq!(stale_results[0]["status"], "rejected");
    assert_eq!(stale_results[0]["error"]["code"], -32003);
    assert_eq!(stale_results[1]["status"], "skipped");
    assert_eq!(
        fs::read(fixture.vault.join("tasks.org")).unwrap(),
        AFTER_ONE.as_bytes()
    );
    server.shutdown();
}
