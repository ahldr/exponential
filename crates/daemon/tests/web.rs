use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::PathBuf;
use std::sync::Arc;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use exponential_core::LocalDate;
use exponential_daemon::{MethodRegistry, ServerError, VaultViews, WebServer, WebToken};
use serde_json::{Value, json};

fn web_server(registry: MethodRegistry) -> (WebServer, String) {
    let token = WebToken::generate().unwrap();
    let secret = token.expose().to_owned();
    let server = WebServer::bind("127.0.0.1:0".parse().unwrap(), token, registry).unwrap();
    (server, secret)
}

fn server() -> (WebServer, String, Arc<AtomicUsize>) {
    let calls = Arc::new(AtomicUsize::new(0));
    let handler_calls = Arc::clone(&calls);
    let mut registry = MethodRegistry::with_builtins();
    registry
        .register("test.mutate", move |_| {
            handler_calls.fetch_add(1, Ordering::SeqCst);
            Ok(json!({"ok": true}))
        })
        .unwrap();
    registry
        .register("test.large", |_| Ok(json!("x".repeat(1_048_576))))
        .unwrap();
    let (server, secret) = web_server(registry);
    (server, secret, calls)
}

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

struct TempVault {
    root: PathBuf,
}

impl TempVault {
    fn new(label: &str) -> Self {
        let id = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let root =
            std::env::temp_dir().join(format!("exp-web-{label}-{}-{id}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        Self { root }
    }

    fn write(&self, relative: &str, contents: &str) {
        self.write_bytes(relative, contents.as_bytes());
    }

    fn write_bytes(&self, relative: &str, contents: &[u8]) {
        let path = self.root.join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, contents).unwrap();
    }
}

impl Drop for TempVault {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn api_request(addr: SocketAddr, token: &str, method: &str, params: Option<Value>) -> String {
    let body = match params {
        Some(params) => json!({"jsonrpc":"2.0","method":method,"params":params,"id":1}),
        None => json!({"jsonrpc":"2.0","method":method,"id":1}),
    };
    request(
        addr,
        "POST",
        "/api",
        &headers(addr, token),
        &body.to_string(),
    )
}

fn request(addr: SocketAddr, method: &str, path: &str, headers: &str, body: &str) -> String {
    let mut stream = TcpStream::connect(addr).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    write!(
        stream,
        "{method} {path} HTTP/1.1\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    )
    .unwrap();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    response
}

fn status(response: &str) -> u16 {
    response.split_whitespace().nth(1).unwrap().parse().unwrap()
}

fn json_body(response: &str) -> Value {
    serde_json::from_str(response.split_once("\r\n\r\n").unwrap().1).unwrap()
}

fn headers(addr: SocketAddr, token: &str) -> String {
    format!(
        "Host: {addr}\r\nOrigin: http://{addr}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\n"
    )
}

const MUTATION: &str = r#"{"jsonrpc":"2.0","method":"test.mutate","id":1}"#;

#[test]
fn refuses_non_loopback_and_generates_distinct_tokens() {
    let first = WebToken::generate().unwrap();
    let second = WebToken::generate().unwrap();
    assert_eq!(first.expose().len(), 64);
    assert_ne!(first.expose(), second.expose());
    for addr in ["0.0.0.0:0", "[::]:0", "192.0.2.1:0"] {
        let addr = addr.parse().unwrap();
        assert!(matches!(
            WebServer::bind(addr, WebToken::generate().unwrap(), MethodRegistry::new()),
            Err(ServerError::NonLoopbackAddress(rejected)) if rejected == addr
        ));
    }
}

#[test]
fn ipv6_loopback_uses_bracketed_host_and_origin() {
    let token = WebToken::generate().unwrap();
    let secret = token.expose().to_owned();
    let server = match WebServer::bind(
        "[::1]:0".parse().unwrap(),
        token,
        MethodRegistry::with_builtins(),
    ) {
        Ok(server) => server,
        Err(ServerError::Io(error)) if error.kind() == std::io::ErrorKind::AddrNotAvailable => {
            return;
        }
        Err(error) => panic!("IPv6 bind failed: {error}"),
    };
    let addr = server.local_addr();
    let result = request(
        addr,
        "POST",
        "/api",
        &headers(addr, &secret),
        r#"{"jsonrpc":"2.0","method":"system.ping","id":1}"#,
    );
    assert_eq!(status(&result), 200);
    assert!(result.contains(r#""status":"ok""#));
}

#[test]
fn bundled_assets_require_the_exact_host_and_forbid_embedding() {
    let (server, _, _) = server();
    let addr = server.local_addr();
    let response = request(addr, "GET", "/", &format!("Host: {addr}\r\n"), "");
    assert_eq!(status(&response), 200);
    assert!(response.contains("Exponential local service"));
    assert!(response.contains("frame-ancestors 'none'"));
    assert!(response.contains("no-store"));
    let script = request(addr, "GET", "/app.js", &format!("Host: {addr}\r\n"), "");
    assert_eq!(status(&script), 200);
    assert!(script.contains("fetch(\"/api\""));
    let stylesheet = request(addr, "GET", "/app.css", &format!("Host: {addr}\r\n"), "");
    assert_eq!(status(&stylesheet), 200);
    assert!(stylesheet.contains("text/css"));
    assert!(stylesheet.contains("no-store"));
    for host in ["evil.example", "localhost", "127.0.0.1"] {
        assert_eq!(
            status(&request(addr, "GET", "/", &format!("Host: {host}\r\n"), "")),
            403
        );
    }
    assert_eq!(
        status(&request(
            addr,
            "GET",
            "/",
            &format!("Host: {addr}\r\nHost: {addr}\r\n"),
            ""
        )),
        403
    );
    assert_eq!(
        status(&request(
            addr,
            "GET",
            "/../Cargo.toml",
            &format!("Host: {addr}\r\n"),
            ""
        )),
        404
    );
}

#[test]
fn origin_and_token_are_required_before_any_dispatch() {
    let (server, token, calls) = server();
    let addr = server.local_addr();
    let valid = headers(addr, &token);
    let cases = [
        (
            valid.replace(&format!("Origin: http://{addr}\r\n"), ""),
            403,
        ),
        (valid.replace(&format!("http://{addr}"), "null"), 403),
        (
            valid.replace(&format!("http://{addr}"), "http://evil.example"),
            403,
        ),
        (
            valid.replace(&format!("http://{addr}"), &format!("https://{addr}")),
            403,
        ),
        (
            valid.replace(
                &format!("http://{addr}"),
                &format!("http://{addr}.evil.example"),
            ),
            403,
        ),
        (
            valid.replace(&format!("http://{addr}"), "http://127.0.0.1:1"),
            403,
        ),
        (
            valid.replace(
                &format!("Origin: http://{addr}\r\n"),
                &format!("Origin: http://{addr}\r\nOrigin: http://{addr}\r\n"),
            ),
            403,
        ),
        (
            valid.replace(&format!("Authorization: Bearer {token}\r\n"), ""),
            401,
        ),
        (valid.replace(&token, "wrong-token"), 401),
        (valid.replace("Bearer ", "Basic "), 401),
        (
            valid.replace(
                &format!("Authorization: Bearer {token}\r\n"),
                &format!("Authorization: Bearer {token}\r\nAuthorization: Bearer {token}\r\n"),
            ),
            401,
        ),
        (valid.replace("application/json", "text/plain"), 415),
        (
            valid.replace(
                "Content-Type: application/json\r\n",
                "Content-Type: application/json\r\nContent-Type: application/json\r\n",
            ),
            415,
        ),
        (
            valid.replace(&format!("Host: {addr}"), "Host: evil.example"),
            403,
        ),
    ];
    for (headers, expected) in cases {
        let response = request(addr, "POST", "/api", &headers, MUTATION);
        assert_eq!(status(&response), expected, "{headers:?}: {response}");
    }
    let preflight = request(addr, "OPTIONS", "/api", &valid, "");
    assert_eq!(status(&preflight), 404);
    assert!(
        !preflight
            .to_ascii_lowercase()
            .contains("access-control-allow-origin")
    );
    assert_eq!(calls.load(Ordering::SeqCst), 0);
    let response = request(addr, "POST", "/api", &valid, MUTATION);
    assert_eq!(status(&response), 200);
    assert!(response.contains(r#""result":{"ok":true}"#));
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[test]
fn authorization_is_per_request_and_tokens_are_isolated_between_servers() {
    let (first, first_token, first_calls) = server();
    let (second, second_token, second_calls) = server();
    let first_addr = first.local_addr();
    let second_addr = second.local_addr();

    assert_eq!(
        status(&request(
            first_addr,
            "POST",
            "/api",
            &headers(first_addr, &first_token),
            MUTATION
        )),
        200
    );
    assert_eq!(
        status(&request(
            first_addr,
            "POST",
            "/api",
            &headers(first_addr, &second_token),
            MUTATION
        )),
        401
    );
    assert_eq!(
        status(&request(
            second_addr,
            "POST",
            "/api",
            &headers(second_addr, &first_token),
            MUTATION
        )),
        401
    );
    assert_eq!(first_calls.load(Ordering::SeqCst), 1);
    assert_eq!(second_calls.load(Ordering::SeqCst), 0);
    assert_eq!(
        status(&request(
            second_addr,
            "POST",
            "/api",
            &headers(second_addr, &second_token),
            MUTATION
        )),
        200
    );
    assert_eq!(second_calls.load(Ordering::SeqCst), 1);
}

#[test]
fn api_bounds_bodies_and_preserves_rpc_semantics() {
    let (server, token, calls) = server();
    let addr = server.local_addr();
    let headers = headers(addr, &token);
    let oversized = " ".repeat(65_537);
    assert_eq!(
        status(&request(addr, "POST", "/api", &headers, &oversized)),
        413
    );
    let invalid = request(addr, "POST", "/api", &headers, "{");
    assert!(invalid.contains(r#""code":-32700"#));
    let notification = request(
        addr,
        "POST",
        "/api",
        &headers,
        r#"{"jsonrpc":"2.0","method":"test.mutate"}"#,
    );
    assert_eq!(status(&notification), 204);
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    let auth = request(
        addr,
        "POST",
        "/api",
        &headers,
        r#"{"jsonrpc":"2.0","method":"auth.authenticate","id":2}"#,
    );
    assert!(auth.contains(r#""code":-32601"#));
}

#[test]
fn api_batches_match_rpc_order_and_bound_oversized_results() {
    let (server, token, _) = server();
    let addr = server.local_addr();
    let headers = headers(addr, &token);
    let batch = request(
        addr,
        "POST",
        "/api",
        &headers,
        r#"[{"jsonrpc":"2.0","method":"system.ping","id":1},{"jsonrpc":"2.0","method":"missing.method","id":"missing"}]"#,
    );
    assert_eq!(status(&batch), 200);
    let body = json_body(&batch);
    assert_eq!(body[0]["id"], 1);
    assert_eq!(body[0]["result"]["status"], "ok");
    assert_eq!(body[1]["id"], "missing");
    assert_eq!(body[1]["error"]["code"], -32601);

    let large = request(
        addr,
        "POST",
        "/api",
        &headers,
        r#"{"jsonrpc":"2.0","method":"test.large","id":"large"}"#,
    );
    assert_eq!(status(&large), 200);
    let body = json_body(&large);
    assert_eq!(body["id"], "large");
    assert_eq!(body["error"]["code"], -32008);
    assert!(large.len() < 1024 * 1024 + 512);
}

#[test]
fn shutdown_closes_incomplete_connections() {
    let (server, _, _) = server();
    let mut connection = TcpStream::connect(server.local_addr()).unwrap();
    connection
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    connection.write_all(b"GET / HTTP/1.1\r\n").unwrap();
    server.shutdown();
    let mut buf = [0; 1];
    match connection.read(&mut buf) {
        Ok(0) => {}
        Err(error) if error.kind() == std::io::ErrorKind::ConnectionReset => {}
        result => panic!("connection did not close: {result:?}"),
    }
}

#[test]
fn browser_assets_expose_views_disconnect_and_safe_dom_handling() {
    let (server, _, _) = server();
    let addr = server.local_addr();
    let html = request(addr, "GET", "/", &format!("Host: {addr}\r\n"), "");
    assert_eq!(status(&html), 200);
    for expected in [
        "id=\"token\"",
        "id=\"status\"",
        "role=\"status\"",
        "id=\"stale\"",
        "role=\"alert\"",
        "id=\"reload\"",
        "id=\"view\"",
        "id=\"edit-title\"",
        "id=\"save-title\"",
    ] {
        assert!(html.contains(expected), "missing {expected}");
    }
    assert!(!html.contains("http://"));
    assert!(!html.contains("https://"));
    let script = request(addr, "GET", "/app.js", &format!("Host: {addr}\r\n"), "");
    assert_eq!(status(&script), 200);
    for expected in [
        "vault.snapshot",
        "mutations.retry_scope",
        "node.edit_title",
        "Disconnected",
        "Reconnecting",
        "Stale edit conflict",
        "No matching items.",
        "textContent",
        "createApp",
    ] {
        assert!(script.contains(expected), "missing {expected}");
    }
    assert!(!script.contains("innerHTML"));
    assert!(!script.contains("http://"));
    assert!(!script.contains("https://"));
}

#[test]
fn key_engine_assets_are_served_with_strict_csp_and_no_inline_execution() {
    let (server, _, _) = server();
    let addr = server.local_addr();
    let html = request(addr, "GET", "/", &format!("Host: {addr}\r\n"), "");
    assert_eq!(status(&html), 200);
    for asset in ["commands.js", "keys.js", "palette.js", "help.js", "app.js"] {
        assert!(
            html.contains(&format!("src=\"/{asset}\"")),
            "missing script {asset}"
        );
    }
    for (path, needle) in [
        ("/commands.js", "SHARED_DOMAIN_COMMANDS"),
        ("/keys.js", "createKeyEngine"),
        ("/palette.js", "createPaletteModel"),
        ("/help.js", "buildHelpModel"),
    ] {
        let response = request(addr, "GET", path, &format!("Host: {addr}\r\n"), "");
        assert_eq!(status(&response), 200);
        assert!(response.contains("text/javascript"));
        assert!(response.contains("no-store"));
        assert!(response.contains("script-src 'self'"));
        assert!(response.contains(needle), "{path} missing {needle}");
        for forbidden in [
            "innerHTML",
            "outerHTML",
            "insertAdjacentHTML",
            "document.write",
            "eval(",
            "new Function",
            "http://",
            "https://",
            "accesskey",
        ] {
            assert!(
                !response.contains(forbidden),
                "{path} must not contain {forbidden}"
            );
        }
    }
    assert_eq!(
        status(&request(
            addr,
            "GET",
            "/keys.js",
            &format!("Host: {addr}\r\nOrigin: http://{addr}\r\n"),
            ""
        )),
        200
    );
}

#[test]
fn browser_snapshot_serves_shared_query_views_and_detects_external_changes() {
    let vault = TempVault::new("snapshot");
    vault.write(
        "TODO.org",
        "\
#+TITLE: Work
#+TODO: INBOX TODO NEXT ACTIVE WAITING | DONE CANCELLED
* Work
:PROPERTIES:
:ID: epic-work
:EXP_TYPE: epic
:END:
** INBOX [#A] Triage mail :ops:
DEADLINE: <2026-12-24 Thu>
:PROPERTIES:
:ID: task-mail
:EXP_KEY: INB-1
:END:
** TODO [#B] Plan launch :ops:
:PROPERTIES:
:ID: task-plan
:EXP_KEY: PLAN-1
:END:
** DONE Finished work :ops:
:PROPERTIES:
:ID: task-done
:END:
** TODO Archived item :ops:ARCHIVE:
:PROPERTIES:
:ID: task-archive
:END:
* Notes
:PROPERTIES:
:ID: note-1
:EXP_TYPE: note
:END:
",
    );
    vault.write(
        "extra.org",
        "\
#+TITLE: Extra
* TODO Other task
:PROPERTIES:
:ID: task-other
:END:
",
    );
    let mut registry = MethodRegistry::with_builtins();
    VaultViews::open(&vault.root, false)
        .unwrap()
        .register(&mut registry)
        .unwrap();
    let (server, token) = web_server(registry);
    let addr = server.local_addr();

    let unauthorized = request(
        addr,
        "POST",
        "/api",
        &format!("Host: {addr}\r\nOrigin: http://{addr}\r\nContent-Type: application/json\r\n"),
        r#"{"jsonrpc":"2.0","method":"vault.snapshot","id":1}"#,
    );
    assert_eq!(status(&unauthorized), 401);

    let response = api_request(
        addr,
        &token,
        "vault.snapshot",
        Some(json!({"today": "2026-12-23"})),
    );
    assert_eq!(status(&response), 200);
    let body = json_body(&response);
    let result = &body["result"];
    assert_eq!(
        result["vault"],
        vault.root.file_name().unwrap().to_str().unwrap()
    );
    assert_eq!(result["today"], "2026-12-23");
    assert_eq!(result["editing"], false);
    assert_eq!(result["files"].as_array().unwrap().len(), 2);
    assert_eq!(result["files"][0]["path"], "TODO.org");
    assert_eq!(result["files"][1]["path"], "extra.org");
    assert!(result["files"][0]["revision"].as_str().unwrap().len() > 16);

    let nodes = result["nodes"].as_array().unwrap();
    let mail_index = nodes
        .iter()
        .position(|node| node["id"] == "task-mail")
        .unwrap();
    let mail = &nodes[mail_index];
    assert_eq!(mail["title"], "Triage mail");
    assert_eq!(mail["kind"], "task");
    assert_eq!(mail["keyword"], "INBOX");
    assert_eq!(mail["is_terminal"], false);
    assert_eq!(mail["priority"], "A");
    assert_eq!(mail["exp_key"], "INB-1");
    assert_eq!(mail["tags"], json!(["ops"]));
    assert_eq!(mail["deadline"], "<2026-12-24 Thu>");
    assert_eq!(mail["line"], 8);
    assert_eq!(mail["epic"], "Work");
    assert_eq!(mail["archived"], false);

    let views = result["views"].as_array().unwrap();
    let view_ids: Vec<&str> = views
        .iter()
        .map(|view| view["id"].as_str().unwrap())
        .collect();
    assert_eq!(view_ids, ["inbox", "backlog", "outline", "list", "board"]);

    let titles = |view: &Value, section_index: usize| -> Vec<String> {
        view["sections"][section_index]["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|index| {
                nodes[index.as_u64().unwrap() as usize]["title"]
                    .as_str()
                    .unwrap()
                    .to_owned()
            })
            .collect()
    };
    let inbox = &views[0];
    assert_eq!(inbox["layout"], "list");
    assert_eq!(titles(inbox, 0), ["Triage mail"]);

    let backlog = &views[1];
    assert_eq!(backlog["layout"], "backlog");
    assert_eq!(backlog["sections"][0]["label"], "Work");
    assert_eq!(
        titles(backlog, 0),
        ["Triage mail", "Plan launch", "Finished work"]
    );
    assert_eq!(backlog["sections"][1]["label"], "Extra");
    assert_eq!(titles(backlog, 1), ["Other task"]);

    let outline = &views[2];
    assert_eq!(outline["layout"], "outline");
    assert_eq!(outline["sections"][0]["label"], "TODO.org");
    assert_eq!(
        titles(outline, 0),
        [
            "Work",
            "Triage mail",
            "Plan launch",
            "Finished work",
            "Notes"
        ]
    );
    assert_eq!(outline["sections"][1]["label"], "extra.org");
    assert_eq!(titles(outline, 1), ["Other task"]);

    let list = &views[3];
    assert_eq!(
        titles(list, 0),
        ["Finished work", "Other task", "Plan launch", "Triage mail"]
    );

    let board = &views[4];
    assert_eq!(board["layout"], "board");
    let board_labels: Vec<&str> = board["sections"]
        .as_array()
        .unwrap()
        .iter()
        .map(|section| section["label"].as_str().unwrap())
        .collect();
    assert_eq!(
        board_labels,
        ["TO DO", "IN PROGRESS", "WAITING", "COMPLETE"]
    );
    assert_eq!(
        titles(board, 0),
        ["Triage mail", "Plan launch", "Other task"]
    );
    assert_eq!(titles(board, 3), ["Finished work"]);

    let snapshot_revision = result["snapshot_revision"].as_str().unwrap().to_owned();
    let unchanged = api_request(
        addr,
        &token,
        "vault.snapshot",
        Some(json!({
            "today": "2026-12-23",
            "known_revision": snapshot_revision,
        })),
    );
    assert_eq!(status(&unchanged), 200);
    let unchanged = json_body(&unchanged);
    assert_eq!(unchanged["result"]["unchanged"], true);
    assert_eq!(
        unchanged["result"]["snapshot_revision"],
        snapshot_revision.as_str()
    );

    vault.write(
        "extra.org",
        "\
#+TITLE: Extra
* TODO Other task
:PROPERTIES:
:ID: task-other
:END:
* TODO New task
:PROPERTIES:
:ID: task-new
:END:
",
    );
    let changed = api_request(
        addr,
        &token,
        "vault.snapshot",
        Some(json!({
            "today": "2026-12-23",
            "known_revision": snapshot_revision,
        })),
    );
    assert_eq!(status(&changed), 200);
    let changed = json_body(&changed);
    let result = &changed["result"];
    assert!(result.get("unchanged").is_none());
    assert_ne!(result["snapshot_revision"], snapshot_revision.as_str());
    assert!(
        result["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .any(|node| node["id"] == "task-new")
    );

    let invalid_today = api_request(
        addr,
        &token,
        "vault.snapshot",
        Some(json!({"today": "2026-02-29"})),
    );
    let invalid_today = json_body(&invalid_today);
    assert_eq!(invalid_today["error"]["code"], -32602);
}

#[cfg(target_os = "macos")]
#[test]
fn browser_stale_title_edit_conflict_is_refused_and_marks_snapshot_changed() {
    use std::os::unix::fs::DirBuilderExt;

    use exponential_daemon::{ChangeFeed, VaultMutations};

    let vault = TempVault::new("edit");
    vault.write(
        "org/tasks.org",
        "#+TITLE: Tasks\n#+TODO: TODO | DONE\n* TODO Before\n:PROPERTIES:\n:ID: task-1\n:END:\n",
    );
    let state = vault.root.join("state");
    fs::DirBuilder::new().mode(0o700).create(&state).unwrap();
    let feed = ChangeFeed::new("web-edit-test").unwrap();
    let mut registry = MethodRegistry::with_builtins();
    VaultMutations::open(&vault.root.join("org"), &state, feed)
        .unwrap()
        .register(&mut registry)
        .unwrap();
    VaultViews::open(&vault.root.join("org"), true)
        .unwrap()
        .register(&mut registry)
        .unwrap();
    let (server, token) = web_server(registry);
    let addr = server.local_addr();

    let snapshot = api_request(
        addr,
        &token,
        "vault.snapshot",
        Some(json!({"today": "2026-12-23"})),
    );
    let snapshot = json_body(&snapshot);
    let result = &snapshot["result"];
    assert_eq!(result["editing"], true);
    let initial_revision = result["files"][0]["revision"].as_str().unwrap().to_owned();
    let initial_snapshot_revision = result["snapshot_revision"].as_str().unwrap().to_owned();

    let scope = api_request(addr, &token, "mutations.retry_scope", Some(json!({})));
    let scope = json_body(&scope)["result"]["retry_scope"]
        .as_str()
        .unwrap()
        .to_owned();
    let saved = api_request(
        addr,
        &token,
        "node.edit_title",
        Some(json!({
            "retry_scope": scope,
            "retry_key": "edit-1",
            "id": "task-1",
            "expected_revision": initial_revision,
            "title": "After",
        })),
    );
    let saved = json_body(&saved);
    assert_eq!(saved["result"]["changed"], true, "{saved}");
    let after_edit_revision = saved["result"]["revision"].as_str().unwrap().to_owned();
    assert!(
        fs::read_to_string(vault.root.join("org/tasks.org"))
            .unwrap()
            .contains("* TODO After")
    );

    let refreshed = api_request(
        addr,
        &token,
        "vault.snapshot",
        Some(json!({
            "today": "2026-12-23",
            "known_revision": initial_snapshot_revision,
        })),
    );
    let refreshed = json_body(&refreshed);
    let result = &refreshed["result"];
    let after_snapshot_revision = result["snapshot_revision"].as_str().unwrap().to_owned();
    assert_ne!(after_snapshot_revision, initial_snapshot_revision);

    let external =
        "#+TITLE: Tasks\n#+TODO: TODO | DONE\n* TODO External\n:PROPERTIES:\n:ID: task-1\n:END:\n";
    fs::write(vault.root.join("org/tasks.org"), external).unwrap();
    let conflicting = api_request(
        addr,
        &token,
        "node.edit_title",
        Some(json!({
            "retry_scope": scope,
            "retry_key": "edit-2",
            "id": "task-1",
            "expected_revision": after_edit_revision,
            "title": "Overwrite",
        })),
    );
    let conflicting = json_body(&conflicting);
    assert_eq!(conflicting["error"]["code"], -32003);
    assert!(
        conflicting["error"]["message"]
            .as_str()
            .unwrap()
            .contains("revision changed")
    );
    assert_eq!(
        fs::read_to_string(vault.root.join("org/tasks.org")).unwrap(),
        external
    );

    let stale_snapshot = api_request(
        addr,
        &token,
        "vault.snapshot",
        Some(json!({
            "today": "2026-12-23",
            "known_revision": after_snapshot_revision,
        })),
    );
    let stale_snapshot = json_body(&stale_snapshot);
    let result = &stale_snapshot["result"];
    assert!(result.get("unchanged").is_none());
    assert_ne!(
        result["snapshot_revision"],
        after_snapshot_revision.as_str()
    );
    assert_eq!(result["nodes"][0]["title"], "External");
}

#[test]
fn browser_snapshot_returns_empty_sections_for_empty_views() {
    let vault = TempVault::new("empty-views");
    let mut registry = MethodRegistry::with_builtins();
    VaultViews::open(&vault.root, false)
        .unwrap()
        .register(&mut registry)
        .unwrap();
    let (server, token) = web_server(registry);
    let addr = server.local_addr();

    let response = api_request(
        addr,
        &token,
        "vault.snapshot",
        Some(json!({"today": "2026-12-23"})),
    );
    assert_eq!(status(&response), 200);
    let body = json_body(&response);
    let result = &body["result"];
    assert_eq!(result["files"], json!([]));
    assert_eq!(result["nodes"], json!([]));
    let views = result["views"].as_array().unwrap();
    for (index, id) in ["inbox", "backlog", "outline", "list"].iter().enumerate() {
        assert_eq!(views[index]["id"], *id);
        assert_eq!(views[index]["sections"], json!([]), "empty {id} view");
    }
    let board = &views[4];
    assert_eq!(board["layout"], "board");
    let labels: Vec<&str> = board["sections"]
        .as_array()
        .unwrap()
        .iter()
        .map(|section| section["label"].as_str().unwrap())
        .collect();
    assert_eq!(labels, ["TO DO", "IN PROGRESS", "WAITING", "COMPLETE"]);
    assert!(
        board["sections"]
            .as_array()
            .unwrap()
            .iter()
            .all(|section| section["items"] == json!([]))
    );
}

#[test]
fn browser_snapshot_reports_unavailable_state_errors() {
    let vault = TempVault::new("snapshot-errors");
    vault.write("a.org", "* TODO A\n:PROPERTIES:\n:ID: a\n:END:\n");
    let mut registry = MethodRegistry::with_builtins();
    VaultViews::open(&vault.root, false)
        .unwrap()
        .register(&mut registry)
        .unwrap();
    let (server, token) = web_server(registry);
    let addr = server.local_addr();

    vault.write_bytes("a.org", &[0xff, 0xfe]);
    let invalid = api_request(
        addr,
        &token,
        "vault.snapshot",
        Some(json!({"today": "2026-12-23"})),
    );
    let invalid = json_body(&invalid);
    assert_eq!(invalid["error"]["code"], -32006);
    assert!(
        invalid["error"]["message"]
            .as_str()
            .unwrap()
            .contains("not valid UTF-8")
    );

    vault.write("a.org", "* TODO A\n:PROPERTIES:\n:ID: a\n:END:\n");
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let path = vault.root.join("a.org");
        let original = fs::metadata(&path).unwrap().permissions();
        let mut unreadable = original.clone();
        unreadable.set_mode(0o000);
        fs::set_permissions(&path, unreadable).unwrap();
        let response = api_request(
            addr,
            &token,
            "vault.snapshot",
            Some(json!({"today": "2026-12-23"})),
        );
        let body = json_body(&response);
        assert_eq!(body["error"]["code"], -32006);
        assert!(
            body["error"]["message"]
                .as_str()
                .unwrap()
                .contains("cannot read")
        );
        fs::set_permissions(&path, original).unwrap();
    }

    fs::remove_file(vault.root.join("a.org")).unwrap();
    fs::remove_dir(&vault.root).unwrap();
    let missing = api_request(
        addr,
        &token,
        "vault.snapshot",
        Some(json!({"today": "2026-12-23"})),
    );
    let missing = json_body(&missing);
    assert_eq!(missing["error"]["code"], -32006);
}

#[test]
fn browser_snapshot_board_merges_custom_workflow_columns_in_path_order() {
    let vault = TempVault::new("custom-board");
    vault.write(
        "a.org",
        "\
#+TODO: OPEN WORK | SHIPPED
* OPEN One
:PROPERTIES:
:ID: one
:END:
* WORK Two
:PROPERTIES:
:ID: two
:END:
* SHIPPED Shipped
:PROPERTIES:
:ID: shipped
:END:
",
    );
    vault.write(
        "b.org",
        "\
#+TODO: OPEN REVIEW | DONE
* REVIEW Three
:PROPERTIES:
:ID: three
:END:
* REVIEW Four
:PROPERTIES:
:ID: four
:END:
* Unstated
:PROPERTIES:
:ID: unstated
:EXP_TYPE: task
:END:
",
    );
    let mut registry = MethodRegistry::with_builtins();
    VaultViews::open(&vault.root, false)
        .unwrap()
        .register(&mut registry)
        .unwrap();
    let (server, token) = web_server(registry);
    let addr = server.local_addr();
    let response = api_request(
        addr,
        &token,
        "vault.snapshot",
        Some(json!({"today": "2026-12-23"})),
    );
    let body = json_body(&response);
    let result = &body["result"];
    let nodes = result["nodes"].as_array().unwrap();
    let views = result["views"].as_array().unwrap();
    let board = &views[4];
    let labels: Vec<&str> = board["sections"]
        .as_array()
        .unwrap()
        .iter()
        .map(|section| section["label"].as_str().unwrap())
        .collect();
    assert_eq!(
        labels,
        ["OPEN", "WORK", "SHIPPED", "REVIEW", "DONE", "NO STATE"]
    );
    let titles = |label: &str| -> Vec<String> {
        let section = board["sections"]
            .as_array()
            .unwrap()
            .iter()
            .find(|section| section["label"] == label)
            .unwrap();
        section["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|index| {
                nodes[index.as_u64().unwrap() as usize]["title"]
                    .as_str()
                    .unwrap()
                    .to_owned()
            })
            .collect()
    };
    assert_eq!(titles("OPEN"), ["One"]);
    assert_eq!(titles("WORK"), ["Two"]);
    assert_eq!(titles("SHIPPED"), ["Shipped"]);
    assert_eq!(titles("REVIEW"), ["Three", "Four"]);
    assert_eq!(titles("DONE"), Vec::<String>::new());
    assert_eq!(titles("NO STATE"), ["Unstated"]);
}

#[test]
fn browser_snapshot_outline_matches_gui_grouping_for_untitled_files() {
    let vault = TempVault::new("outline-parity");
    vault.write("a.org", "* TODO Alpha\n:PROPERTIES:\n:ID: alpha\n:END:\n");
    vault.write(
        "b.org",
        "\
:PROPERTIES:
:ID: b-file
:EXP_TYPE: note
:END:
* TODO Beta
:PROPERTIES:
:ID: beta
:END:
",
    );
    let mut registry = MethodRegistry::with_builtins();
    VaultViews::open(&vault.root, false)
        .unwrap()
        .register(&mut registry)
        .unwrap();
    let (server, token) = web_server(registry);
    let addr = server.local_addr();
    let response = api_request(
        addr,
        &token,
        "vault.snapshot",
        Some(json!({"today": "2026-12-23"})),
    );
    let body = json_body(&response);
    let result = &body["result"];
    let nodes = result["nodes"].as_array().unwrap();
    let outline = &result["views"][2];
    assert_eq!(outline["layout"], "outline");
    let labels: Vec<&str> = outline["sections"]
        .as_array()
        .unwrap()
        .iter()
        .map(|section| section["label"].as_str().unwrap())
        .collect();
    assert_eq!(labels, ["a.org", "b.org"]);
    let titles = |section_index: usize| -> Vec<String> {
        outline["sections"][section_index]["items"]
            .as_array()
            .unwrap()
            .iter()
            .map(|index| {
                nodes[index.as_u64().unwrap() as usize]["title"]
                    .as_str()
                    .unwrap()
                    .to_owned()
            })
            .collect()
    };
    assert_eq!(titles(0), ["Alpha"]);
    assert_eq!(titles(1), ["b.org", "Beta"]);
}

#[test]
fn browser_snapshot_defaults_today_to_utc_and_accepts_empty_params() {
    let vault = TempVault::new("default-today");
    vault.write("a.org", "* TODO A\n:PROPERTIES:\n:ID: a\n:END:\n");
    let mut registry = MethodRegistry::with_builtins();
    VaultViews::open(&vault.root, false)
        .unwrap()
        .register(&mut registry)
        .unwrap();
    let (server, token) = web_server(registry);
    let addr = server.local_addr();

    let seconds = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs();
    let days = i32::try_from(seconds / 86_400).unwrap();
    let (year, month, day) = LocalDate::from_day_number(days).to_ymd();
    let expected_today = format!("{year:04}-{month:02}-{day:02}");

    for params in [None, Some(json!({})), Some(json!([]))] {
        let response = api_request(addr, &token, "vault.snapshot", params);
        assert_eq!(status(&response), 200);
        let body = json_body(&response);
        assert_eq!(body["result"]["today"], expected_today);
    }

    let invalid = api_request(
        addr,
        &token,
        "vault.snapshot",
        Some(json!({"unexpected": true})),
    );
    let invalid = json_body(&invalid);
    assert_eq!(invalid["error"]["code"], -32602);
}

#[cfg(target_os = "macos")]
#[test]
fn browser_duplicate_id_edit_is_refused_without_writing() {
    use std::os::unix::fs::DirBuilderExt;

    use exponential_daemon::{ChangeFeed, VaultMutations};

    let vault = TempVault::new("duplicate-id");
    let first = "#+TITLE: A\n#+TODO: TODO | DONE\n* TODO One\n:PROPERTIES:\n:ID: dup\n:END:\n";
    let second = "#+TITLE: B\n#+TODO: TODO | DONE\n* TODO Two\n:PROPERTIES:\n:ID: dup\n:END:\n";
    vault.write("org/a.org", first);
    vault.write("org/b.org", second);
    let state = vault.root.join("state");
    fs::DirBuilder::new().mode(0o700).create(&state).unwrap();
    let feed = ChangeFeed::new("web-duplicate-test").unwrap();
    let mut registry = MethodRegistry::with_builtins();
    VaultMutations::open(&vault.root.join("org"), &state, feed)
        .unwrap()
        .register(&mut registry)
        .unwrap();
    VaultViews::open(&vault.root.join("org"), true)
        .unwrap()
        .register(&mut registry)
        .unwrap();
    let (server, token) = web_server(registry);
    let addr = server.local_addr();

    let snapshot = api_request(
        addr,
        &token,
        "vault.snapshot",
        Some(json!({"today": "2026-12-23"})),
    );
    let snapshot = json_body(&snapshot);
    let revision = snapshot["result"]["files"][0]["revision"]
        .as_str()
        .unwrap()
        .to_owned();
    let scope = api_request(addr, &token, "mutations.retry_scope", Some(json!({})));
    let scope = json_body(&scope)["result"]["retry_scope"]
        .as_str()
        .unwrap()
        .to_owned();
    let refused = api_request(
        addr,
        &token,
        "node.edit_title",
        Some(json!({
            "retry_scope": scope,
            "retry_key": "duplicate-edit",
            "id": "dup",
            "expected_revision": revision,
            "title": "Changed",
        })),
    );
    let refused = json_body(&refused);
    assert_eq!(refused["error"]["code"], -32003);
    assert!(
        refused["error"]["message"]
            .as_str()
            .unwrap()
            .contains("duplicate node ID")
    );
    assert_eq!(
        fs::read_to_string(vault.root.join("org/a.org")).unwrap(),
        first
    );
    assert_eq!(
        fs::read_to_string(vault.root.join("org/b.org")).unwrap(),
        second
    );
}
