#![cfg(any(target_os = "macos", target_os = "linux"))]

use std::fs;
#[cfg(target_os = "macos")]
use std::io::{BufRead, BufReader};
use std::io::{Read, Write};
use std::net::TcpStream;
use std::os::unix::fs::PermissionsExt;
use std::os::unix::process::ExitStatusExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

#[cfg(target_os = "macos")]
use serde_json::{Value, json};

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

struct TempDir {
    path: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let id = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "exp-web-example-{label}-{}-{id}",
            std::process::id()
        ));
        fs::create_dir_all(&path).unwrap();
        Self { path }
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.path);
    }
}

struct Running {
    child: Child,
    stdout: Arc<Mutex<String>>,
    stderr: Arc<Mutex<String>>,
}

impl Running {
    fn start(binary: &Path, args: &[String], env: &[(String, String)]) -> Self {
        let mut command = Command::new(binary);
        command
            .args(args)
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        for (name, value) in env {
            command.env(name, value);
        }
        let mut child = command.spawn().expect("web example should start");
        let stdout = Arc::new(Mutex::new(String::new()));
        let stderr = Arc::new(Mutex::new(String::new()));
        let out_pipe = child.stdout.take().expect("stdout is piped");
        let err_pipe = child.stderr.take().expect("stderr is piped");
        let out_capture = Arc::clone(&stdout);
        let err_capture = Arc::clone(&stderr);
        thread::spawn(move || capture(out_pipe, out_capture));
        thread::spawn(move || capture(err_pipe, err_capture));
        Self {
            child,
            stdout,
            stderr,
        }
    }

    fn stdout(&self) -> String {
        self.stdout.lock().unwrap().clone()
    }

    fn stderr(&self) -> String {
        self.stderr.lock().unwrap().clone()
    }

    fn wait_for(
        &mut self,
        label: &str,
        predicate: impl Fn(&str, &str) -> bool,
    ) -> (String, String) {
        let deadline = Instant::now() + Duration::from_secs(10);
        loop {
            let stdout = self.stdout();
            let stderr = self.stderr();
            if predicate(&stdout, &stderr) {
                return (stdout, stderr);
            }
            if let Some(status) = self.child.try_wait().unwrap() {
                panic!(
                    "web example exited ({status}) while waiting for {label}:\n{stdout}\n{stderr}"
                );
            }
            if Instant::now() >= deadline {
                panic!("timed out waiting for {label}:\n{stdout}\n{stderr}");
            }
            thread::sleep(Duration::from_millis(20));
        }
    }

    fn assert_alive(&mut self, context: &str) {
        assert!(
            self.child.try_wait().unwrap().is_none(),
            "web example exited while {context}: {}",
            self.stderr()
        );
    }

    fn interrupt_and_wait(&mut self) {
        let status = Command::new("kill")
            .arg("-INT")
            .arg(self.child.id().to_string())
            .status()
            .expect("kill -INT should run");
        assert!(status.success(), "kill -INT failed");
        let deadline = Instant::now() + Duration::from_secs(5);
        loop {
            if let Some(status) = self.child.try_wait().unwrap() {
                assert_eq!(status.code(), None, "expected signal termination");
                assert_eq!(status.signal(), Some(2), "expected SIGINT termination");
                return;
            }
            assert!(Instant::now() < deadline, "web example ignored SIGINT");
            thread::sleep(Duration::from_millis(20));
        }
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        if self.child.try_wait().ok().flatten().is_none() {
            let _ = self.child.kill();
            let _ = self.child.wait();
        }
    }
}

fn capture(mut pipe: impl Read + Send + 'static, target: Arc<Mutex<String>>) {
    let mut buffer = [0_u8; 1024];
    while let Ok(count) = pipe.read(&mut buffer) {
        if count == 0 {
            break;
        }
        target
            .lock()
            .unwrap()
            .push_str(&String::from_utf8_lossy(&buffer[..count]));
    }
}

fn example_binary(name: &str) -> PathBuf {
    let mut path = std::env::current_exe().expect("test executable path");
    path.pop();
    path.pop();
    let profile = path
        .file_name()
        .and_then(|name| name.to_str())
        .expect("test target profile directory")
        .to_owned();
    path.push("examples");
    path.push(format!("{name}{}", std::env::consts::EXE_SUFFIX));
    if !path.is_file() {
        let manifest = Path::new(env!("CARGO_MANIFEST_DIR"));
        let workspace = manifest
            .parent()
            .and_then(Path::parent)
            .expect("workspace root");
        let cargo = std::env::var("CARGO").unwrap_or_else(|_| "cargo".to_owned());
        let mut command = Command::new(cargo);
        command.current_dir(workspace).args([
            "build",
            "--locked",
            "-p",
            "exponential-daemon",
            "--example",
            name,
        ]);
        if profile == "release" {
            command.arg("--release");
        } else if profile != "debug" {
            command.args(["--profile", &profile]);
        }
        let status = command.status().expect("build web example");
        assert!(status.success(), "building {name} example failed");
    }
    assert!(
        path.is_file(),
        "example binary not found at {}",
        path.display()
    );
    path
}

fn parse_server(output: &str) -> (String, String) {
    let base = output
        .lines()
        .find_map(|line| line.strip_prefix("Open "))
        .expect("printed loopback URL")
        .trim()
        .to_owned();
    let token = output
        .lines()
        .find_map(|line| line.strip_prefix("Web access token: "))
        .expect("printed web token")
        .trim()
        .to_owned();
    (base, token)
}

fn ping(base: &str, token: &str) {
    let addr = base.strip_prefix("http://").expect("http base URL");
    let body = r#"{"jsonrpc":"2.0","method":"system.ping","id":1}"#;
    let request = format!(
        "POST /api HTTP/1.1\r\nHost: {addr}\r\nOrigin: {base}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let mut stream = TcpStream::connect(addr).expect("connect to web example");
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    stream
        .set_write_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    stream.write_all(request.as_bytes()).unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    assert!(response.starts_with("HTTP/1.1 200"), "{response}");
    assert!(response.contains("\"result\""), "{response}");
    assert!(response.contains("\"ok\""), "{response}");
}

#[cfg(target_os = "macos")]
fn http_rpc(base: &str, token: &str, method: &str, params: Value) -> Value {
    let addr = base.strip_prefix("http://").expect("http base URL");
    let body = format!(
        "{{\"jsonrpc\":\"2.0\",\"method\":{},\"params\":{},\"id\":1}}",
        serde_json::to_string(method).unwrap(),
        params
    );
    let request = format!(
        "POST /api HTTP/1.1\r\nHost: {addr}\r\nOrigin: {base}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let mut stream = TcpStream::connect(addr).expect("connect to web example");
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    stream
        .set_write_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    stream.write_all(request.as_bytes()).unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    assert!(response.starts_with("HTTP/1.1 200"), "{response}");
    let (_, body) = response.split_once("\r\n\r\n").expect("HTTP body");
    serde_json::from_str(body).unwrap()
}

#[cfg(target_os = "macos")]
fn assert_editing_change_feed(base: &str, token: &str, file: &Path, before: &str) {
    use exponential_org::FileRevision;

    let capabilities = http_rpc(base, token, "system.capabilities", json!({}));
    let capabilities = &capabilities["result"];
    assert_eq!(capabilities["changeFeed"], true, "{capabilities}");
    let methods = capabilities["methods"].as_array().unwrap();
    for method in ["changes.subscribe", "changes.poll"] {
        assert!(
            methods.iter().any(|item| item == method),
            "missing {method}: {capabilities}"
        );
    }
    let cursor = http_rpc(base, token, "changes.subscribe", json!({}));
    assert_eq!(
        cursor["result"]["cursor"], 0,
        "unexpected cursor event: {cursor}"
    );
    let scope = http_rpc(base, token, "mutations.retry_scope", json!({}))["result"]["retry_scope"]
        .as_str()
        .unwrap()
        .to_owned();
    let revision = FileRevision::from_bytes(before.as_bytes()).to_string();
    let edited = http_rpc(
        base,
        token,
        "node.edit_title",
        json!({
            "retry_scope": scope,
            "retry_key": "example-change-feed",
            "id": "task",
            "expected_revision": revision,
            "title": "Changed",
            "actor_label": "example-test",
        }),
    );
    assert_eq!(edited["result"]["changed"], true, "{edited}");
    let poll = http_rpc(
        base,
        token,
        "changes.poll",
        json!({
            "stream": cursor["result"]["stream"],
            "cursor": cursor["result"]["cursor"],
        }),
    );
    let event = &poll["result"]["events"][0];
    assert_eq!(event["actor"], "shared-rpc-credential", "{poll}");
    assert_eq!(event["change"]["kind"], "vault.invalidated", "{poll}");
    assert_eq!(event["change"]["actor_label"], "example-test", "{poll}");
    let edited_bytes = fs::read_to_string(file).unwrap();
    assert!(edited_bytes.contains("* TODO Changed"), "{edited_bytes}");
}

fn opener_name() -> &'static str {
    if cfg!(target_os = "macos") {
        "open"
    } else {
        "xdg-open"
    }
}

fn write_open_script(bin_dir: &Path, exit_code: i32) {
    let script = bin_dir.join(opener_name());
    fs::write(
        &script,
        format!("#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$EXP_TEST_OPEN_LOG\"\nexit {exit_code}\n"),
    )
    .unwrap();
    fs::set_permissions(&script, fs::Permissions::from_mode(0o755)).unwrap();
}

fn server_env(bin_dir: &Path, log: &Path) -> Vec<(String, String)> {
    let path = format!(
        "{}:{}",
        bin_dir.display(),
        std::env::var("PATH").unwrap_or_default()
    );
    vec![
        ("PATH".to_owned(), path),
        ("EXP_TEST_OPEN_LOG".to_owned(), log.display().to_string()),
    ]
}

#[test]
fn web_example_stays_alive_without_stdin_and_handles_open_fallback() {
    let temp = TempDir::new("run");
    let vault = temp.path.join("vault");
    fs::create_dir_all(&vault).unwrap();
    fs::write(vault.join("TODO.org"), "* TODO Sample task\n").unwrap();
    let bin_dir = temp.path.join("bin");
    fs::create_dir_all(&bin_dir).unwrap();
    let open_log = temp.path.join("open.log");
    let binary = example_binary("web");
    let vault_arg = vault.display().to_string();
    let base_args = vec!["--vault".to_owned(), vault_arg.clone(), "--open".to_owned()];

    write_open_script(&bin_dir, 0);
    let env = server_env(&bin_dir, &open_log);
    let mut running = Running::start(&binary, &base_args, &env);
    let (stdout, _) = running.wait_for("open launch", |out, _| {
        out.contains("Press Ctrl-C to stop the service.")
    });
    let (base, token) = parse_server(&stdout);
    let opened = fs::read_to_string(&open_log).expect("fake open log");
    assert_eq!(
        opened.lines().collect::<Vec<_>>(),
        [format!("{base}/?token={token}")]
    );
    assert!(!stdout.contains("?token="), "{stdout}");
    running.assert_alive("started with closed stdin");
    ping(&base, &token);
    running.assert_alive("serving system.ping");
    running.interrupt_and_wait();

    write_open_script(&bin_dir, 1);
    let mut running = Running::start(&binary, &base_args, &env);
    let (stdout, stderr) = running.wait_for("open failure warning", |out, err| {
        out.contains("Press Ctrl-C to stop the service.")
            && err.contains("warning: could not open the browser")
    });
    let (base, token) = parse_server(&stdout);
    assert!(!stdout.contains("?token="), "{stdout}");
    assert!(!stderr.contains(&token), "{stderr}");
    assert!(!stderr.contains("?token="), "{stderr}");
    running.assert_alive("after browser launch failure");
    ping(&base, &token);
    running.assert_alive("serving system.ping after launch failure");
    running.interrupt_and_wait();
}

#[cfg(target_os = "macos")]
#[test]
fn editing_examples_register_change_feed_and_serve_events() {
    let before = "#+TODO: TODO | DONE\n* TODO Task\n:PROPERTIES:\n:ID: task\n:END:\n";

    let temp = TempDir::new("web-change-feed");
    let vault = temp.path.join("vault");
    let state = temp.path.join("state");
    fs::create_dir_all(&vault).unwrap();
    fs::create_dir_all(&state).unwrap();
    fs::set_permissions(&state, fs::Permissions::from_mode(0o700)).unwrap();
    let file = vault.join("tasks.org");
    fs::write(&file, before).unwrap();
    let args = vec![
        "--vault".to_owned(),
        vault.display().to_string(),
        "--lock-dir".to_owned(),
        state.display().to_string(),
    ];
    let mut running = Running::start(&example_binary("web"), &args, &[]);
    let (stdout, _) = running.wait_for("editing enabled", |out, _| {
        out.contains("Editing: revision-checked title edits enabled")
    });
    let (base, token) = parse_server(&stdout);
    assert_editing_change_feed(&base, &token, &file, before);
    running.interrupt_and_wait();

    let temp = TempDir::new("perf-change-feed");
    let vault = temp.path.join("vault");
    let state = temp.path.join("state");
    fs::create_dir_all(&vault).unwrap();
    fs::create_dir_all(&state).unwrap();
    fs::set_permissions(&state, fs::Permissions::from_mode(0o700)).unwrap();
    let file = vault.join("tasks.org");
    fs::write(&file, before).unwrap();
    let mut child = Command::new(example_binary("web_perf"))
        .args([
            "--service-child",
            "--vault",
            &vault.display().to_string(),
            "--lock-dir",
            &state.display().to_string(),
        ])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("web_perf service child should start");
    let mut reader = BufReader::new(child.stdout.take().unwrap());
    let mut line = String::new();
    reader.read_line(&mut line).unwrap();
    let mut parts = line.split_whitespace();
    assert_eq!(parts.next(), Some("READY"), "{line}");
    let base = parts.next().expect("service URL").to_owned();
    let token = parts.next().expect("service token").to_owned();
    assert_eq!(parts.next(), None, "{line}");
    assert_editing_change_feed(&base, &token, &file, before);
    drop(child.stdin.take());
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        if let Some(status) = child.try_wait().unwrap() {
            assert!(status.success(), "{status}");
            break;
        }
        assert!(
            Instant::now() < deadline,
            "web_perf child did not stop on stdin EOF"
        );
        thread::sleep(Duration::from_millis(20));
    }
}
