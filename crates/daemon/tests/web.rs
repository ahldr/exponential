use std::fs;
use std::io::{ErrorKind, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use exponential_core::LocalDate;
use exponential_daemon::{
    MethodRegistry, ServerError, VaultViews, WebServer, WebServerConfig, WebToken,
};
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

#[cfg(target_os = "macos")]
fn mutation_web_server(vault: &TempVault, feed_label: &str) -> (WebServer, String) {
    use std::os::unix::fs::DirBuilderExt;

    use exponential_daemon::{ChangeFeed, VaultMutations};

    let state = vault.root.join("state");
    if !state.exists() {
        fs::DirBuilder::new().mode(0o700).create(&state).unwrap();
    }
    let mut registry = MethodRegistry::with_builtins();
    let feed = ChangeFeed::new(feed_label).unwrap();
    VaultMutations::open(&vault.root.join("org"), &state, feed)
        .unwrap()
        .register(&mut registry)
        .unwrap();
    VaultViews::open(&vault.root.join("org"), true)
        .unwrap()
        .register(&mut registry)
        .unwrap();
    web_server(registry)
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
    request_bytes(addr, method, path, headers, body.as_bytes())
}

fn request_bytes(addr: SocketAddr, method: &str, path: &str, headers: &str, body: &[u8]) -> String {
    let mut stream = TcpStream::connect(addr).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    write!(
        stream,
        "{method} {path} HTTP/1.1\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n",
        body.len()
    )
    .unwrap();
    stream.write_all(body).unwrap();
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

type Signal = (Mutex<bool>, Condvar);

fn set_signal(signal: &Arc<Signal>) {
    let (lock, ready) = &**signal;
    *lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner()) = true;
    ready.notify_all();
}

fn wait_for_signal(signal: &Arc<Signal>, timeout: Duration) -> bool {
    let (lock, ready) = &**signal;
    let deadline = Instant::now() + timeout;
    let mut value = lock.lock().unwrap_or_else(|poisoned| poisoned.into_inner());
    while !*value {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            return false;
        }
        let (guard, waited) = ready
            .wait_timeout(value, remaining)
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        value = guard;
        if waited.timed_out() {
            return *value;
        }
    }
    true
}

struct SignalGuard(Arc<Signal>);

impl SignalGuard {
    fn release(&self) {
        set_signal(&self.0);
    }
}

impl Drop for SignalGuard {
    fn drop(&mut self) {
        set_signal(&self.0);
    }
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
    let host_line = format!("Host: {addr}\r\n");
    let origin = format!("http://{addr}");
    let authorization = format!("Authorization: Bearer {token}\r\n");
    let content_type = "Content-Type: application/json\r\n";
    let port = addr.port();
    let cases = [
        (valid.replace(&origin, "http://evil.example"), 403),
        (valid.replace(&origin, "null"), 403),
        (valid.replace(&origin, &format!("https://{addr}")), 403),
        (valid.replace(&origin, "http://evil.example"), 403),
        (
            valid.replace(&origin, &format!("http://{addr}.evil.example")),
            403,
        ),
        (valid.replace(&origin, &format!("http://{addr}/")), 403),
        (valid.replace(&origin, &format!("HTTP://{addr}")), 403),
        (
            valid.replace(
                &origin,
                &format!("http://127.0.0.1:{}", port.wrapping_add(1)),
            ),
            403,
        ),
        (
            valid.replace(
                &format!("Origin: {origin}\r\n"),
                &format!("Origin: {origin}\r\nOrigin: {origin}\r\n"),
            ),
            403,
        ),
        (valid.replace(&format!("Origin: {origin}\r\n"), ""), 403),
        (valid.replace(&host_line, ""), 403),
        (
            valid.replace(&host_line, &format!("Host: localhost:{port}\r\n")),
            403,
        ),
        (
            valid.replace(&host_line, &format!("Host: {addr}.evil.example\r\n")),
            403,
        ),
        (
            valid.replace(&host_line, &format!("Host: {addr}\r\nHost: {addr}\r\n")),
            403,
        ),
        (valid.replace(&authorization, ""), 401),
        (valid.replace(&token, "wrong-token"), 401),
        (valid.replace("Bearer ", "Basic "), 401),
        (valid.replace("Bearer ", "bearer "), 401),
        (
            valid.replace(&authorization, "Authorization: Bearer \r\n"),
            401,
        ),
        (
            valid.replace(
                &authorization,
                &format!("Authorization: Bearer {token} extra\r\n"),
            ),
            401,
        ),
        (
            valid.replace(
                &authorization,
                &format!("Authorization: Bearer cookie-{token}\r\n"),
            ),
            401,
        ),
        (
            valid.replace(&authorization, &format!("Cookie: token={token}\r\n")),
            401,
        ),
        (
            valid.replace(&authorization, &format!("{authorization}{authorization}")),
            401,
        ),
        (valid.replace(content_type, ""), 415),
        (
            valid.replace(
                content_type,
                "Content-Type: application/json; charset=utf-8\r\n",
            ),
            415,
        ),
        (
            valid.replace(content_type, "Content-Type: Application/JSON\r\n"),
            415,
        ),
        (
            valid.replace(content_type, "Content-Type: text/plain\r\n"),
            415,
        ),
        (
            valid.replace(content_type, &format!("{content_type}{content_type}")),
            415,
        ),
    ];
    for (headers, expected) in cases {
        let response = request(addr, "POST", "/api", &headers, MUTATION);
        assert_eq!(status(&response), expected, "{headers:?}: {response}");
        assert!(
            !response.to_ascii_lowercase().contains("access-control"),
            "{headers:?}: {response}"
        );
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
    let ping = r#"{"jsonrpc":"2.0","method":"system.ping","id":1}"#;
    let exact = format!("{ping}{}", " ".repeat(65_536 - ping.len()));
    let response = request_bytes(addr, "POST", "/api", &headers, exact.as_bytes());
    assert_eq!(status(&response), 200);
    assert!(response.contains(r#""status":"ok""#));
    let oversized = format!("{ping}{}", " ".repeat(65_537 - ping.len()));
    let response = request_bytes(addr, "POST", "/api", &headers, oversized.as_bytes());
    assert_eq!(status(&response), 413);
    assert!(
        response
            .to_ascii_lowercase()
            .contains("cache-control: no-store")
    );
    assert!(
        response
            .to_ascii_lowercase()
            .contains("x-content-type-options: nosniff")
    );
    let invalid_json = request(addr, "POST", "/api", &headers, "{");
    assert!(invalid_json.contains(r#""code":-32700"#));
    let lowercase = invalid_json.to_ascii_lowercase();
    assert!(lowercase.contains("content-type: application/json"));
    assert!(lowercase.contains("cache-control: no-store"));
    assert!(lowercase.contains("x-content-type-options: nosniff"));
    let invalid_utf8 = request_bytes(addr, "POST", "/api", &headers, b"{\xff}");
    assert!(invalid_utf8.contains(r#""code":-32700"#));
    for malformed in [
        "42",
        "{}",
        r#"{"jsonrpc":"1.0","method":"system.ping","id":1}"#,
        r#"{"jsonrpc":"2.0","method":"system.ping","extra":true,"id":1}"#,
        r#"{"jsonrpc":"2.0","method":"system.ping","params":1,"id":1}"#,
    ] {
        let response = request(addr, "POST", "/api", &headers, malformed);
        let body = json_body(&response);
        assert_eq!(body["error"]["code"], -32600, "{malformed}: {body}");
    }
    let malformed_batch = request(addr, "POST", "/api", &headers, r#"[42,"bad"]"#);
    let batch = json_body(&malformed_batch);
    assert_eq!(batch.as_array().unwrap().len(), 2);
    assert_eq!(batch[0]["error"]["code"], -32600);
    assert_eq!(batch[1]["error"]["code"], -32600);
    let mut oversized_batch =
        vec![json!({"jsonrpc":"2.0","method":"test.mutate","params":{},"id":1})];
    oversized_batch.extend((0..64).map(|_| json!({"jsonrpc":"2.0","method":"system.ping"})));
    let response = request(
        addr,
        "POST",
        "/api",
        &headers,
        &Value::Array(oversized_batch).to_string(),
    );
    let body = json_body(&response);
    assert_eq!(body["error"]["code"], -32600);
    assert_eq!(calls.load(Ordering::SeqCst), 0);
    for (params, code) in [
        (json!({"unexpected": true}), -32602),
        (json!([1]), -32602),
        (json!("scalar"), -32600),
    ] {
        let response = api_request(addr, &token, "system.ping", Some(params));
        let body = json_body(&response);
        assert_eq!(body["error"]["code"], code, "{body}");
    }
    let unknown = api_request(addr, &token, "missing.method", Some(json!({})));
    assert_eq!(json_body(&unknown)["error"]["code"], -32601);
    let notification = request(
        addr,
        "POST",
        "/api",
        &headers,
        r#"{"jsonrpc":"2.0","method":"test.mutate"}"#,
    );
    assert_eq!(status(&notification), 204);
    let lowercase = notification.to_ascii_lowercase();
    assert!(lowercase.contains("cache-control: no-store"));
    assert!(lowercase.contains("x-content-type-options: nosniff"));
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
fn api_rejects_query_strings_and_token_in_query_without_dispatch() {
    let (server, token, calls) = server();
    let addr = server.local_addr();
    let valid = headers(addr, &token);
    for path in [
        format!("/api?token={token}"),
        "/api?access_token=secret".into(),
        "/api?token=secret&x=1".into(),
        "/api?x=1".into(),
        "/api?".into(),
    ] {
        for request_headers in [
            valid.clone(),
            format!("Host: {addr}\r\nOrigin: http://{addr}\r\nContent-Type: application/json\r\n"),
        ] {
            let response = request(addr, "POST", &path, &request_headers, MUTATION);
            assert_eq!(status(&response), 400, "{path}: {response}");
            assert!(!response.contains(&token), "{path}: {response}");
        }
    }
    assert_eq!(calls.load(Ordering::SeqCst), 0);
    let response = request(addr, "POST", "/api", &valid, MUTATION);
    assert_eq!(status(&response), 200);
    assert!(!response.contains(&token));
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    let shell = request(
        addr,
        "GET",
        &format!("/?token={token}"),
        &format!("Host: {addr}\r\n"),
        "",
    );
    assert_eq!(status(&shell), 200);
    assert!(!shell.contains(&token));
}

#[test]
fn method_and_path_boundaries_reject_without_dispatch() {
    let (server, token, calls) = server();
    let addr = server.local_addr();
    let valid = headers(addr, &token);
    let cases: [(&str, &str, &str); 16] = [
        ("GET", "/api", ""),
        ("PUT", "/api", MUTATION),
        ("PATCH", "/api", MUTATION),
        ("DELETE", "/api", MUTATION),
        ("HEAD", "/", ""),
        ("POST", "/", MUTATION),
        ("POST", "/api/", MUTATION),
        ("POST", "//api", MUTATION),
        ("POST", "/api/../api", MUTATION),
        ("POST", "/%61pi", MUTATION),
        ("POST", "/api%3ftoken=secret", MUTATION),
        ("GET", "/app.js/..", ""),
        ("GET", "/fonts/../app.js", ""),
        ("GET", "/fonts/%2e%2e/app.js", ""),
        ("GET", "/tasks/a/b", ""),
        ("GET", "/..", ""),
    ];
    for (method, path, body) in cases {
        let response = request(addr, method, path, &valid, body);
        assert_eq!(status(&response), 404, "{method} {path}: {response}");
        assert!(
            !response.to_ascii_lowercase().contains("access-control"),
            "{method} {path}: {response}"
        );
    }
    assert_eq!(calls.load(Ordering::SeqCst), 0);
}

#[test]
fn rejected_requests_drain_bodies_before_closing() {
    let (server, token, calls) = server();
    let addr = server.local_addr();
    let body = format!("{MUTATION}{}", " ".repeat(60_000));
    let valid = headers(addr, &token);
    let host = format!("Host: {addr}");
    let origin = format!("Origin: http://{addr}");
    let auth = format!("Authorization: Bearer {token}");
    let content_type = "Content-Type: application/json";
    let cases = [
        (
            format!("Host: evil.example\r\n{origin}\r\n{auth}\r\n{content_type}\r\n"),
            403,
        ),
        (
            format!("{host}\r\nOrigin: http://evil.example\r\n{auth}\r\n{content_type}\r\n"),
            403,
        ),
        (
            format!("{host}\r\n{origin}\r\nAuthorization: Bearer wrong\r\n{content_type}\r\n"),
            401,
        ),
        (
            format!("{host}\r\n{origin}\r\n{auth}\r\nContent-Type: text/plain\r\n"),
            415,
        ),
        (format!("{host}\r\n{origin}\r\n{auth}\r\n"), 415),
    ];
    for (headers, expected) in cases {
        for _ in 0..4 {
            let response = request(addr, "POST", "/api", &headers, &body);
            assert_eq!(status(&response), expected, "{headers}");
            assert!(!response.contains(&token));
        }
    }
    let response = request(addr, "POST", "/api?token=secret", &valid, &body);
    assert_eq!(status(&response), 400);
    let oversized = format!("{MUTATION}{}", " ".repeat(65_537 - MUTATION.len()));
    let response = request(addr, "POST", "/api", &valid, &oversized);
    assert_eq!(status(&response), 413);
    let response = request(addr, "POST", "/api", &valid, MUTATION);
    assert_eq!(status(&response), 200);
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[test]
fn abrupt_and_partial_disconnects_leave_service_healthy() {
    let (server, token, calls) = server();
    let addr = server.local_addr();
    let valid = headers(addr, &token);
    let mut partial = TcpStream::connect(addr).unwrap();
    partial.write_all(b"POST /api HTTP/1.1\r\nHost: ").unwrap();
    drop(partial);
    let mut full = TcpStream::connect(addr).unwrap();
    write!(
        full,
        "POST /api HTTP/1.1\r\n{valid}Content-Length: {}\r\nConnection: close\r\n\r\n{MUTATION}",
        MUTATION.len()
    )
    .unwrap();
    drop(full);
    let response = request(addr, "POST", "/api", &valid, MUTATION);
    assert_eq!(status(&response), 200);
    assert!(response.contains(r#""ok":true"#));
    assert!(calls.load(Ordering::SeqCst) >= 1);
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

    let mixed = request(
        addr,
        "POST",
        "/api",
        &headers,
        r#"[{"jsonrpc":"2.0","method":"test.large","id":"big"},{"jsonrpc":"2.0","method":"system.ping","id":"small"}]"#,
    );
    assert_eq!(status(&mixed), 200);
    let body = json_body(&mixed);
    assert_eq!(body[0]["id"], "big");
    assert_eq!(body[0]["error"]["code"], -32008);
    assert_eq!(body[1]["id"], "small");
    assert_eq!(body[1]["result"]["status"], "ok");
}

#[test]
fn hostile_vault_text_stays_json_data_and_responses_do_not_leak_tokens_or_bodies() {
    let vault = TempVault::new("hostile-content");
    let hostile_title = "</script><img src=x onerror=alert(1)>";
    let source = format!(
        "#+TITLE: <script>alert('title')</script>\n* TODO {hostile_title} :ops:\n:PROPERTIES:\n:ID: hostile-1\n:EXP_KEY: XSS-1\n:END:\nbodyleak <script>alert(2)</script> [[javascript:alert(3)][click]] [[data:text/html,boom][data]] [[file:///etc/passwd][file]]\n"
    );
    vault.write("hostile.org", &source);
    let mut registry = MethodRegistry::with_builtins();
    VaultViews::open(&vault.root, false)
        .unwrap()
        .register(&mut registry)
        .unwrap();
    let (server, token) = web_server(registry);
    let addr = server.local_addr();

    for (method, params) in [
        ("vault.snapshot", Some(json!({"today": "2026-12-23"}))),
        (
            "view.query",
            Some(json!({"view": "list", "today": "2026-12-23"})),
        ),
        (
            "search.query",
            Some(json!({"query": "bodyleak", "today": "2026-12-23"})),
        ),
        ("node.detail", Some(json!({"id": "hostile-1"}))),
    ] {
        let response = api_request(addr, &token, method, params);
        assert_eq!(status(&response), 200, "{method}: {response}");
        let (response_headers, body) = response.split_once("\r\n\r\n").unwrap();
        let lowercase = response_headers.to_ascii_lowercase();
        assert!(
            lowercase.contains("content-type: application/json"),
            "{method}"
        );
        assert!(lowercase.contains("cache-control: no-store"), "{method}");
        assert!(
            lowercase.contains("x-content-type-options: nosniff"),
            "{method}"
        );
        assert!(!response.contains(&token), "{method}");
        let parsed: Value = serde_json::from_str(body).unwrap();
        assert!(parsed.get("result").is_some(), "{method}: {parsed}");
        if method == "search.query" || method == "node.detail" {
            assert!(body.contains("bodyleak"), "{method}: {body}");
        } else {
            assert!(!body.contains("bodyleak"), "{method}: {body}");
        }
        if method == "vault.snapshot" {
            let nodes = parsed["result"]["nodes"].as_array().unwrap();
            assert_eq!(nodes[0]["title"], hostile_title);
        }
        if method == "node.detail" {
            assert_eq!(parsed["result"]["node"]["title"], hostile_title);
        }
    }
    let unauthorized = request(
        addr,
        "POST",
        "/api",
        &format!(
            "Host: {addr}\r\nOrigin: http://{addr}\r\nAuthorization: Bearer wrong\r\nContent-Type: application/json\r\n"
        ),
        r#"{"jsonrpc":"2.0","method":"vault.snapshot","id":1}"#,
    );
    assert_eq!(status(&unauthorized), 401);
    assert!(!unauthorized.contains(&token));
    assert!(!unauthorized.contains("bodyleak"));
    let shell = request(addr, "GET", "/", &format!("Host: {addr}\r\n"), "");
    assert_eq!(status(&shell), 200);
    assert!(!shell.contains(&token));
    assert!(!shell.contains("bodyleak"));
    assert!(!shell.contains(hostile_title));
}

#[test]
fn read_only_service_refuses_unregistered_mutations_without_writing() {
    let vault = TempVault::new("read-only-http");
    let source =
        "#+TITLE: Tasks\n#+TODO: TODO | DONE\n* TODO Before\n:PROPERTIES:\n:ID: task-1\n:END:\n";
    vault.write("tasks.org", source);
    let before = fs::read(vault.root.join("tasks.org")).unwrap();
    let mut registry = MethodRegistry::with_builtins();
    VaultViews::open(&vault.root, false)
        .unwrap()
        .register(&mut registry)
        .unwrap();
    let (server, token) = web_server(registry);
    let addr = server.local_addr();
    let revision = exponential_org::FileRevision::from_bytes(source.as_bytes()).to_string();
    for (method, params) in [
        ("mutations.retry_scope", json!({})),
        (
            "node.edit_title",
            json!({
                "retry_scope": "scope",
                "retry_key": "edit-1",
                "id": "task-1",
                "expected_revision": revision,
                "title": "After",
            }),
        ),
    ] {
        let response = api_request(addr, &token, method, Some(params));
        assert_eq!(
            json_body(&response)["error"]["code"],
            -32601,
            "{method}: {response}"
        );
    }
    let capabilities = api_request(addr, &token, "system.capabilities", None);
    assert_eq!(json_body(&capabilities)["result"]["editing"], false);
    assert_eq!(fs::read(vault.root.join("tasks.org")).unwrap(), before);
}

#[test]
fn daemon_sources_do_not_log_requests_tokens_or_vault_content() {
    fn collect(directory: &Path, files: &mut Vec<PathBuf>) {
        for entry in fs::read_dir(directory).unwrap() {
            let entry = entry.unwrap();
            let path = entry.path();
            if entry.file_type().unwrap().is_dir() {
                collect(&path, files);
            } else if path.extension().is_some_and(|extension| extension == "rs") {
                files.push(path);
            }
        }
    }
    let source_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("src");
    let mut files = Vec::new();
    collect(&source_root, &mut files);
    assert!(!files.is_empty());
    for path in files {
        let source = fs::read_to_string(&path).unwrap();
        for forbidden in [
            "println!",
            "eprintln!",
            "print!",
            "eprint!",
            "dbg!",
            "tracing::",
            "log::",
        ] {
            assert!(
                !source.contains(forbidden),
                "{} contains logging macro {forbidden}",
                path.display()
            );
        }
    }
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
    for asset in [
        "commands.js",
        "keys.js",
        "palette.js",
        "help.js",
        "remap.js",
        "dispatcher.js",
        "drafts.js",
        "history.js",
        "composer.js",
        "app.js",
    ] {
        assert!(
            html.contains(&format!("src=\"/{asset}\"")),
            "missing script {asset}"
        );
    }
    for (path, needle) in [
        ("/dispatcher.js", "createCommandDispatcher"),
        ("/drafts.js", "createDraftStore"),
        ("/history.js", "createHistory"),
        ("/composer.js", "createComposerApi"),
        ("/commands.js", "SHARED_DOMAIN_COMMANDS"),
        ("/keys.js", "createKeyEngine"),
        ("/palette.js", "createPaletteModel"),
        ("/help.js", "buildHelpModel"),
        ("/remap.js", "loadPersistedKeymap"),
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

#[cfg(target_os = "macos")]
#[test]
fn web_retry_keys_replay_receipts_and_reject_malformed_or_reused_requests() {
    use exponential_org::FileRevision;

    const BEFORE: &str =
        "#+TITLE: Tasks\n#+TODO: TODO | DONE\n* TODO Before\n:PROPERTIES:\n:ID: task-1\n:END:\n";
    const AFTER: &str =
        "#+TITLE: Tasks\n#+TODO: TODO | DONE\n* TODO After\n:PROPERTIES:\n:ID: task-1\n:END:\n";
    const EXTERNAL: &str =
        "#+TITLE: Tasks\n#+TODO: TODO | DONE\n* TODO External\n:PROPERTIES:\n:ID: task-1\n:END:\n";

    let vault = TempVault::new("web-retry");
    vault.write("org/tasks.org", BEFORE);
    let (server, token) = mutation_web_server(&vault, "web-retry");
    let addr = server.local_addr();
    let snapshot = json_body(&api_request(
        addr,
        &token,
        "vault.snapshot",
        Some(json!({"today": "2026-12-23"})),
    ));
    let revision = snapshot["result"]["files"][0]["revision"]
        .as_str()
        .unwrap()
        .to_owned();
    assert_eq!(
        revision,
        FileRevision::from_bytes(BEFORE.as_bytes()).to_string()
    );
    let scope_response = json_body(&api_request(
        addr,
        &token,
        "mutations.retry_scope",
        Some(json!({})),
    ));
    let scope = scope_response["result"]["retry_scope"]
        .as_str()
        .unwrap()
        .to_owned();

    let malformed = json!({
        "retry_scope": scope,
        "retry_key": "edit-1",
        "id": "task-1",
        "expected_revision": revision,
        "title": " After ",
    });
    let response = json_body(&api_request(
        addr,
        &token,
        "node.edit_title",
        Some(malformed),
    ));
    assert_eq!(response["error"]["code"], -32602);
    assert_eq!(
        fs::read_to_string(vault.root.join("org/tasks.org")).unwrap(),
        BEFORE
    );

    let params = json!({
        "retry_scope": scope,
        "retry_key": "edit-1",
        "id": "task-1",
        "expected_revision": revision,
        "title": "After",
        "actor_label": "Alice",
    });
    let first = json_body(&api_request(
        addr,
        &token,
        "node.edit_title",
        Some(params.clone()),
    ));
    assert_eq!(first["result"]["changed"], true, "{first}");
    assert_eq!(first["result"]["path"], "tasks.org");
    assert_eq!(first["result"]["id"], "task-1");
    assert_eq!(first["result"]["actor"], "shared-rpc-credential");
    assert_eq!(first["result"]["actor_label"], "Alice");
    assert_eq!(
        first["result"]["revision"],
        FileRevision::from_bytes(AFTER.as_bytes()).to_string()
    );
    assert_eq!(
        fs::read_to_string(vault.root.join("org/tasks.org")).unwrap(),
        AFTER
    );

    let replay = json_body(&api_request(
        addr,
        &token,
        "node.edit_title",
        Some(params.clone()),
    ));
    assert_eq!(replay["result"], first["result"]);
    assert_eq!(
        fs::read_to_string(vault.root.join("org/tasks.org")).unwrap(),
        AFTER
    );

    let mut different = params.clone();
    different["title"] = json!("Different");
    let mismatched = json_body(&api_request(
        addr,
        &token,
        "node.edit_title",
        Some(different),
    ));
    assert_eq!(mismatched["error"]["code"], -32004);
    assert_eq!(
        fs::read_to_string(vault.root.join("org/tasks.org")).unwrap(),
        AFTER
    );

    fs::write(vault.root.join("org/tasks.org"), EXTERNAL).unwrap();
    let replay_after_external = json_body(&api_request(
        addr,
        &token,
        "node.edit_title",
        Some(params.clone()),
    ));
    assert_eq!(replay_after_external["result"], first["result"]);
    assert_eq!(
        fs::read_to_string(vault.root.join("org/tasks.org")).unwrap(),
        EXTERNAL
    );

    let stale = json_body(&api_request(
        addr,
        &token,
        "node.edit_title",
        Some(json!({
            "retry_scope": scope,
            "retry_key": "edit-2",
            "id": "task-1",
            "expected_revision": revision,
            "title": "Stale",
        })),
    ));
    assert_eq!(stale["error"]["code"], -32003);
    assert_eq!(
        fs::read_to_string(vault.root.join("org/tasks.org")).unwrap(),
        EXTERNAL
    );

    drop(server);
    let (restarted, restarted_token) = mutation_web_server(&vault, "web-retry-restarted");
    let restarted_addr = restarted.local_addr();
    let restarted_scope = json_body(&api_request(
        restarted_addr,
        &restarted_token,
        "mutations.retry_scope",
        Some(json!({})),
    ));
    assert_eq!(restarted_scope["result"]["retry_scope"], scope);
    let replayed = json_body(&api_request(
        restarted_addr,
        &restarted_token,
        "node.edit_title",
        Some(params),
    ));
    assert_eq!(replayed["result"], first["result"]);
    assert_eq!(
        fs::read_to_string(vault.root.join("org/tasks.org")).unwrap(),
        EXTERNAL
    );
}

#[cfg(target_os = "macos")]
#[test]
fn web_concurrent_edits_serialize_and_stale_revision_writes_zero_bytes() {
    use std::sync::Barrier;
    use std::thread;

    use exponential_org::FileRevision;

    const BEFORE: &str =
        "#+TITLE: Tasks\n#+TODO: TODO | DONE\n* TODO Before\n:PROPERTIES:\n:ID: task-1\n:END:\n";
    let vault = TempVault::new("web-concurrent");
    vault.write("org/tasks.org", BEFORE);
    let (server, token) = mutation_web_server(&vault, "web-concurrent");
    let addr = server.local_addr();
    let scope = json_body(&api_request(
        addr,
        &token,
        "mutations.retry_scope",
        Some(json!({})),
    ))["result"]["retry_scope"]
        .as_str()
        .unwrap()
        .to_owned();
    let revision = FileRevision::from_bytes(BEFORE.as_bytes()).to_string();
    let barrier = Arc::new(Barrier::new(2));
    let handles: Vec<_> = (0..2)
        .map(|index| {
            let barrier = Arc::clone(&barrier);
            let token = token.clone();
            let scope = scope.clone();
            let revision = revision.clone();
            thread::spawn(move || {
                barrier.wait();
                let response = api_request(
                    addr,
                    &token,
                    "node.edit_title",
                    Some(json!({
                        "retry_scope": scope,
                        "retry_key": format!("parallel-{index}"),
                        "id": "task-1",
                        "expected_revision": revision,
                        "title": format!("After-{index}"),
                    })),
                );
                assert_eq!(status(&response), 200, "{response}");
                (index, json_body(&response))
            })
        })
        .collect();
    let outcomes: Vec<_> = handles
        .into_iter()
        .map(|handle| handle.join().unwrap())
        .collect();
    let success: Vec<_> = outcomes
        .iter()
        .filter(|(_, body)| body.get("result").is_some())
        .collect();
    let conflicts: Vec<_> = outcomes
        .iter()
        .filter(|(_, body)| body["error"]["code"] == -32003)
        .collect();
    assert_eq!((success.len(), conflicts.len()), (1, 1), "{outcomes:?}");
    let winner = success[0].0;
    assert_eq!(success[0].1["result"]["changed"], true);
    let expected = BEFORE.replace("Before", &format!("After-{winner}"));
    assert_eq!(
        fs::read_to_string(vault.root.join("org/tasks.org")).unwrap(),
        expected
    );
}

#[cfg(target_os = "macos")]
#[test]
fn web_disconnect_during_retry_keyed_edit_applies_once() {
    use exponential_org::FileRevision;

    const BEFORE: &str =
        "#+TITLE: Tasks\n#+TODO: TODO | DONE\n* TODO Before\n:PROPERTIES:\n:ID: task-1\n:END:\n";
    const AFTER: &str =
        "#+TITLE: Tasks\n#+TODO: TODO | DONE\n* TODO After\n:PROPERTIES:\n:ID: task-1\n:END:\n";
    let vault = TempVault::new("web-disconnect");
    vault.write("org/tasks.org", BEFORE);
    let (server, token) = mutation_web_server(&vault, "web-disconnect");
    let addr = server.local_addr();
    let scope = json_body(&api_request(
        addr,
        &token,
        "mutations.retry_scope",
        Some(json!({})),
    ))["result"]["retry_scope"]
        .as_str()
        .unwrap()
        .to_owned();
    let params = json!({
        "retry_scope": scope,
        "retry_key": "disconnect-1",
        "id": "task-1",
        "expected_revision": FileRevision::from_bytes(BEFORE.as_bytes()).to_string(),
        "title": "After",
    });
    let body = json!({
        "jsonrpc": "2.0",
        "method": "node.edit_title",
        "params": params,
        "id": 1,
    })
    .to_string();
    let mut stream = TcpStream::connect(addr).unwrap();
    write!(
        stream,
        "POST /api HTTP/1.1\r\n{}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        headers(addr, &token),
        body.len()
    )
    .unwrap();
    stream.flush().unwrap();
    drop(stream);
    let retried = json_body(&api_request(
        addr,
        &token,
        "node.edit_title",
        Some(params.clone()),
    ));
    assert_eq!(retried["result"]["changed"], true, "{retried}");
    assert_eq!(
        fs::read_to_string(vault.root.join("org/tasks.org")).unwrap(),
        AFTER
    );
    let replayed = json_body(&api_request(addr, &token, "node.edit_title", Some(params)));
    assert_eq!(replayed["result"], retried["result"]);
    assert_eq!(
        fs::read_to_string(vault.root.join("org/tasks.org")).unwrap(),
        AFTER
    );
}

#[cfg(target_os = "macos")]
#[test]
fn web_title_edit_refuses_symlinked_org_target_and_leaves_outside_file() {
    use std::os::unix::fs::symlink;

    use exponential_org::FileRevision;

    let vault = TempVault::new("web-symlink-edit");
    let outside = TempVault::new("web-symlink-outside");
    let outside_source = "#+TITLE: Outside\\n#+TODO: TODO | DONE\\n* TODO Outside\\n:PROPERTIES:\\n:ID: task-1\\n:END:\\n";
    outside.write("secret.org", outside_source);
    fs::create_dir(vault.root.join("org")).unwrap();
    let link = vault.root.join("org/tasks.org");
    symlink(outside.root.join("secret.org"), &link).unwrap();
    let (server, token) = mutation_web_server(&vault, "web-symlink-edit");
    let addr = server.local_addr();
    let scope = json_body(&api_request(
        addr,
        &token,
        "mutations.retry_scope",
        Some(json!({})),
    ))["result"]["retry_scope"]
        .as_str()
        .unwrap()
        .to_owned();
    let response = json_body(&api_request(
        addr,
        &token,
        "node.edit_title",
        Some(json!({
            "retry_scope": scope,
            "retry_key": "symlink-edit",
            "id": "task-1",
            "expected_revision": FileRevision::from_bytes(outside_source.as_bytes()).to_string(),
            "title": "Changed",
        })),
    ));
    assert_eq!(response["error"]["code"], -32602, "{response}");
    assert!(fs::symlink_metadata(&link).unwrap().is_symlink());
    assert_eq!(
        fs::read_to_string(outside.root.join("secret.org")).unwrap(),
        outside_source
    );
    let snapshot = json_body(&api_request(
        addr,
        &token,
        "vault.snapshot",
        Some(json!({"today": "2026-12-23"})),
    ));
    assert_eq!(snapshot["result"]["files"], json!([]));
}

#[test]
fn rejects_invalid_web_server_config() {
    let addr: SocketAddr = "127.0.0.1:0".parse().unwrap();
    let mut cases = Vec::new();
    let mut config = WebServerConfig::new();
    config.max_connections = 0;
    cases.push(config);
    let mut config = WebServerConfig::new();
    config.max_connections = tokio::sync::Semaphore::MAX_PERMITS
        .checked_add(1)
        .expect("semaphore limit has room for one more");
    cases.push(config);
    let mut config = WebServerConfig::new();
    config.header_read_timeout = Duration::ZERO;
    cases.push(config);
    let mut config = WebServerConfig::new();
    config.graceful_shutdown_timeout = Duration::ZERO;
    cases.push(config);
    for config in cases {
        let result = WebServer::bind_with_config(
            addr,
            WebToken::generate().unwrap(),
            MethodRegistry::new(),
            config,
        );
        assert!(
            matches!(result, Err(ServerError::InvalidConfig(_))),
            "expected invalid config rejection"
        );
    }
}

#[test]
fn blocking_rpc_handler_does_not_stall_assets_or_other_requests() {
    use std::thread;

    let entered = Arc::new((Mutex::new(false), Condvar::new()));
    let release = Arc::new((Mutex::new(false), Condvar::new()));
    let mut registry = MethodRegistry::with_builtins();
    {
        let entered = Arc::clone(&entered);
        let release = Arc::clone(&release);
        registry
            .register("test.block", move |_| {
                set_signal(&entered);
                let released = wait_for_signal(&release, Duration::from_secs(5));
                Ok(json!({"released": released}))
            })
            .unwrap();
    }
    let (server, token) = web_server(registry);
    let release_guard = SignalGuard(Arc::clone(&release));
    let addr = server.local_addr();
    let blocked_token = token.clone();
    let blocker = thread::spawn(move || {
        request(
            addr,
            "POST",
            "/api",
            &headers(addr, &blocked_token),
            r#"{"jsonrpc":"2.0","method":"test.block","id":1}"#,
        )
    });

    assert!(
        wait_for_signal(&entered, Duration::from_secs(2)),
        "blocking handler never started"
    );

    let asset_start = Instant::now();
    let asset = request(addr, "GET", "/app.js", &format!("Host: {addr}\r\n"), "");
    assert_eq!(status(&asset), 200);
    assert!(asset.contains("text/javascript"));
    let ping = request(
        addr,
        "POST",
        "/api",
        &headers(addr, &token),
        r#"{"jsonrpc":"2.0","method":"system.ping","id":2}"#,
    );
    assert_eq!(status(&ping), 200);
    assert!(ping.contains(r#""status":"ok""#));
    assert!(
        asset_start.elapsed() < Duration::from_secs(2),
        "static assets or other RPCs stalled behind blocking handler"
    );

    release_guard.release();
    let response = blocker.join().unwrap();
    assert_eq!(status(&response), 200);
    assert!(response.contains(r#""released":true"#));
}

#[test]
fn oversized_body_returns_413_without_waiting_for_the_remaining_upload() {
    let (server, token, calls) = server();
    let addr = server.local_addr();
    let mut stream = TcpStream::connect(addr).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    write!(
        stream,
        "POST /api HTTP/1.1\r\n{}Content-Length: 10000000\r\nConnection: close\r\n\r\n",
        headers(addr, &token)
    )
    .unwrap();
    stream.write_all(&vec![b' '; 65_537]).unwrap();
    stream.flush().unwrap();

    let start = Instant::now();
    let mut response = String::new();
    stream.read_to_string(&mut response).unwrap();
    assert_eq!(status(&response), 413, "{response}");
    assert!(
        start.elapsed() < Duration::from_secs(1),
        "oversized body was drained for {:?}",
        start.elapsed()
    );
    let lowercase = response.to_ascii_lowercase();
    assert!(lowercase.contains("cache-control: no-store"));
    assert!(lowercase.contains("x-content-type-options: nosniff"));
    assert_eq!(calls.load(Ordering::SeqCst), 0);
}

#[test]
fn rejected_requests_return_without_draining_unbounded_bodies() {
    let (server, token, calls) = server();
    let addr = server.local_addr();
    let host = format!("Host: {addr}\r\n");
    let origin = format!("Origin: http://{addr}\r\n");
    let authorization = format!("Authorization: Bearer {token}\r\n");
    let content_type = "Content-Type: application/json\r\n";
    let cases = [
        (
            "POST",
            "/api",
            format!("{host}{origin}Authorization: Bearer wrong\r\n{content_type}"),
            401,
        ),
        (
            "POST",
            "/api",
            format!("{host}Origin: http://evil.example\r\n{authorization}{content_type}"),
            403,
        ),
        ("GET", "/missing", host.clone(), 404),
    ];
    for (method, path, request_headers, expected) in cases {
        let mut stream = TcpStream::connect(addr).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        write!(
            stream,
            "{method} {path} HTTP/1.1\r\n{request_headers}Content-Length: 10000000\r\nConnection: close\r\n\r\n"
        )
        .unwrap();
        stream.flush().unwrap();
        let start = Instant::now();
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();
        assert_eq!(status(&response), expected, "{response}");
        assert!(
            start.elapsed() < Duration::from_secs(1),
            "{method} {path} rejection drained for {:?}",
            start.elapsed()
        );
        let lowercase = response.to_ascii_lowercase();
        assert!(lowercase.contains("cache-control: no-store"));
        assert!(lowercase.contains("x-content-type-options: nosniff"));
    }
    assert_eq!(calls.load(Ordering::SeqCst), 0);
}

#[test]
fn trickled_http_headers_time_out_and_leave_the_server_healthy() {
    use std::thread;

    let token = WebToken::generate().unwrap();
    let mut config = WebServerConfig::new();
    config.header_read_timeout = Duration::from_millis(150);
    let server = WebServer::bind_with_config(
        "127.0.0.1:0".parse().unwrap(),
        token,
        MethodRegistry::with_builtins(),
        config,
    )
    .unwrap();
    let addr = server.local_addr();
    let mut stream = TcpStream::connect(addr).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    stream
        .set_write_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let writer_stop = Arc::clone(&stop);
    let mut writer = stream.try_clone().unwrap();
    write!(writer, "GET / HTTP/1.1\r\nHost: {addr}\r\nX-Pad: ").unwrap();
    writer.flush().unwrap();
    let writer = thread::spawn(move || {
        while !writer_stop.load(Ordering::Relaxed) {
            if writer.write_all(b"a").is_err() {
                break;
            }
            let _ = writer.flush();
            thread::sleep(Duration::from_millis(10));
        }
    });

    let start = Instant::now();
    let mut buffer = [0u8; 32];
    let closed = loop {
        match stream.read(&mut buffer) {
            Ok(0) => break true,
            Ok(_) => {}
            Err(error) if error.kind() == ErrorKind::ConnectionReset => break true,
            Err(error) if matches!(error.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {
                break false;
            }
            Err(error) => panic!("unexpected header timeout read error: {error}"),
        }
    };
    let elapsed = start.elapsed();
    assert!(closed, "trickling header connection was not closed");
    assert!(
        elapsed < Duration::from_secs(1),
        "header timeout took {elapsed:?}"
    );
    stop.store(true, Ordering::Relaxed);
    writer.join().unwrap();

    let response = request(addr, "GET", "/", &format!("Host: {addr}\r\n"), "");
    assert_eq!(status(&response), 200);
}

#[test]
fn connection_cap_queues_new_connections_until_one_closes() {
    let mut config = WebServerConfig::new();
    config.max_connections = 2;
    let server = WebServer::bind_with_config(
        "127.0.0.1:0".parse().unwrap(),
        WebToken::generate().unwrap(),
        MethodRegistry::with_builtins(),
        config,
    )
    .unwrap();
    let addr = server.local_addr();

    let held = (0..2)
        .map(|_| {
            let mut stream = TcpStream::connect(addr).unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(2)))
                .unwrap();
            write!(
                stream,
                "GET / HTTP/1.1\r\nHost: {addr}\r\nConnection: keep-alive\r\n\r\n"
            )
            .unwrap();
            let mut response = [0u8; 512];
            let count = stream.read(&mut response).unwrap();
            assert!(count > 0);
            assert!(String::from_utf8_lossy(&response[..count]).starts_with("HTTP/1.1 200"));
            stream
        })
        .collect::<Vec<_>>();

    let mut queued = TcpStream::connect(addr).unwrap();
    queued
        .set_read_timeout(Some(Duration::from_millis(150)))
        .unwrap();
    queued
        .set_write_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    write!(
        queued,
        "GET / HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n"
    )
    .unwrap();
    queued.flush().unwrap();
    let mut buffer = [0u8; 64];
    match queued.read(&mut buffer) {
        Err(error) if matches!(error.kind(), ErrorKind::WouldBlock | ErrorKind::TimedOut) => {}
        other => panic!("connection beyond cap was served immediately: {other:?}"),
    }

    drop(held.into_iter().next().unwrap());
    queued
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    let mut response = String::new();
    queued.read_to_string(&mut response).unwrap();
    assert_eq!(status(&response), 200, "{response}");
}

#[test]
fn graceful_shutdown_closes_trickling_header_connection_promptly() {
    use std::thread;

    let (server, _, _) = server();
    let addr = server.local_addr();
    let stream = TcpStream::connect(addr).unwrap();
    stream
        .set_write_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let writer_stop = Arc::clone(&stop);
    let mut writer = stream.try_clone().unwrap();
    let (started_tx, started_rx) = std::sync::mpsc::channel();
    let writer = thread::spawn(move || {
        let mut sent = false;
        let mut bytes = b"GET / HTTP/1.1\r\nHost: ".iter().copied();
        loop {
            if writer_stop.load(Ordering::Relaxed) {
                break;
            }
            let byte = bytes.next().unwrap_or(b'a');
            if writer.write_all(&[byte]).is_err() {
                break;
            }
            let _ = writer.flush();
            if !sent {
                sent = true;
                let _ = started_tx.send(());
            }
            thread::sleep(Duration::from_millis(10));
        }
    });
    started_rx
        .recv_timeout(Duration::from_secs(2))
        .expect("trickling writer made progress");
    thread::sleep(Duration::from_millis(40));

    let start = Instant::now();
    server.shutdown();
    let elapsed = start.elapsed();
    assert!(
        elapsed < Duration::from_secs(2),
        "graceful shutdown took {elapsed:?}"
    );
    stop.store(true, Ordering::Relaxed);
    writer.join().unwrap();
    drop(stream);
}

#[test]
fn shutdown_deadline_bounds_blocked_handler_without_hanging() {
    use std::thread;

    let entered = Arc::new((Mutex::new(false), Condvar::new()));
    let release = Arc::new((Mutex::new(false), Condvar::new()));
    let finished = Arc::new((Mutex::new(false), Condvar::new()));
    let mut registry = MethodRegistry::with_builtins();
    {
        let entered = Arc::clone(&entered);
        let release = Arc::clone(&release);
        let finished = Arc::clone(&finished);
        registry
            .register("test.stall", move |_| {
                set_signal(&entered);
                let released = wait_for_signal(&release, Duration::from_secs(5));
                set_signal(&finished);
                Ok(json!({"released": released}))
            })
            .unwrap();
    }
    let token = WebToken::generate().unwrap();
    let secret = token.expose().to_owned();
    let mut config = WebServerConfig::new();
    config.graceful_shutdown_timeout = Duration::from_millis(500);
    let server =
        WebServer::bind_with_config("127.0.0.1:0".parse().unwrap(), token, registry, config)
            .unwrap();
    let release_guard = SignalGuard(Arc::clone(&release));
    let addr = server.local_addr();
    let client = thread::spawn(move || {
        let mut stream = TcpStream::connect(addr).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        let body = r#"{"jsonrpc":"2.0","method":"test.stall","id":1}"#;
        write!(
            stream,
            "POST /api HTTP/1.1\r\n{}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            headers(addr, &secret),
            body.len()
        )
        .unwrap();
        stream.flush().unwrap();
        let mut response = Vec::new();
        let _ = stream.read_to_end(&mut response);
    });

    assert!(
        wait_for_signal(&entered, Duration::from_secs(2)),
        "stalled handler never started"
    );
    let start = Instant::now();
    server.shutdown();
    let elapsed = start.elapsed();
    assert!(
        elapsed < Duration::from_millis(900),
        "shutdown used more than one grace bound: {elapsed:?}"
    );
    assert!(elapsed >= Duration::from_millis(400));

    release_guard.release();
    assert!(
        wait_for_signal(&finished, Duration::from_secs(2)),
        "detached handler did not finish after release"
    );
    client.join().unwrap();
}

#[cfg(target_os = "macos")]
#[test]
fn browser_complete_reopen_custom_workflow_preserves_exact_bytes_and_reports_detail_metadata() {
    const ORIGINAL: &str = concat!(
        "#+TITLE: Tasks\r\n",
        "#+TODO: OPEN REVIEW | SHIPPED REJECTED\r\n",
        "* OPEN Parent\r\n",
        ":PROPERTIES:\r\n",
        ":ID: parent\r\n",
        ":END:\r\n",
        "#+BEGIN_SRC txt\r\n",
        "keep <bytes> & spaces\r\n",
        "#+END_SRC\r\n",
        "** OPEN Child open\r\n",
        ":PROPERTIES:\r\n",
        ":ID: child-open\r\n",
        ":END:\r\n",
        "** REJECTED Child done\r\n",
        ":PROPERTIES:\r\n",
        ":ID: child-done\r\n",
        ":END:\r\n",
        "* OPEN Repeat\r\n",
        "SCHEDULED: <2026-12-21 Mon +1w>\r\n",
        ":PROPERTIES:\r\n",
        ":ID: repeat\r\n",
        ":END:\r\n",
    );
    let vault = TempVault::new("complete-reopen");
    vault.write("org/tasks.org", ORIGINAL);
    let (server, token) = mutation_web_server(&vault, "web-complete-reopen");
    let addr = server.local_addr();
    let call =
        |method: &str, params: Value| json_body(&api_request(addr, &token, method, Some(params)));
    let detail = call("node.detail", json!({"id": "parent"}));
    let result = &detail["result"];
    assert_eq!(result["workflow"]["supported"], true);
    assert_eq!(result["workflow"]["active"], json!(["OPEN", "REVIEW"]));
    assert_eq!(
        result["workflow"]["terminal"],
        json!(["SHIPPED", "REJECTED"])
    );
    assert_eq!(
        result["workflow"]["declaration"],
        "#+TODO: OPEN REVIEW | SHIPPED REJECTED"
    );
    assert_eq!(result["lifecycle"]["habit"], false);
    assert_eq!(result["lifecycle"]["repeating"], false);
    let children = result["children"].as_array().unwrap();
    assert_eq!(children.len(), 2);
    assert_eq!(children[0]["id"], "child-open");
    assert_eq!(children[0]["is_terminal"], false);
    assert_eq!(children[1]["id"], "child-done");
    assert_eq!(children[1]["is_terminal"], true);
    assert_eq!(result["open_subtasks"], 1);
    let repeat = call("node.detail", json!({"id": "repeat"}));
    assert_eq!(repeat["result"]["lifecycle"]["repeating"], true);
    assert_eq!(repeat["result"]["lifecycle"]["habit"], false);

    let scope = call("mutations.retry_scope", json!({}))["result"]["retry_scope"]
        .as_str()
        .unwrap()
        .to_owned();
    let before_revision = call("vault.snapshot", json!({"today": "2026-12-27"}))["result"]["files"]
        [0]["revision"]
        .as_str()
        .unwrap()
        .to_owned();
    let preview = call(
        "command.preview",
        json!({
            "command": "node.complete",
            "params": {
                "id": "parent",
                "state": "SHIPPED",
                "completed_at": "2026-12-27 12:00",
                "expected_revisions": {"tasks.org": before_revision},
            }
        }),
    );
    assert_eq!(preview["result"]["changed"], true, "{preview}");
    assert_eq!(
        preview["result"]["files"][0]["hunks"][0]["before"],
        "* OPEN Parent\r\n"
    );
    assert_eq!(
        preview["result"]["files"][0]["hunks"][0]["after"],
        "* SHIPPED Parent\r\nCLOSED: [2026-12-27 Sun 12:00]\r\n"
    );
    assert_eq!(
        fs::read_to_string(vault.root.join("org/tasks.org")).unwrap(),
        ORIGINAL
    );

    let completed = call(
        "node.complete",
        json!({
            "retry_scope": scope,
            "retry_key": "complete-parent-1",
            "id": "parent",
            "state": "SHIPPED",
            "completed_at": "2026-12-27 12:00",
            "expected_revisions": {"tasks.org": before_revision},
        }),
    );
    assert_eq!(completed["result"]["changed"], true, "{completed}");
    assert_eq!(completed["result"]["previous_state"], "OPEN");
    assert_eq!(completed["result"]["state"], "SHIPPED");
    let after_complete = with_web_completion(
        ORIGINAL,
        "* OPEN Parent",
        "* SHIPPED Parent",
        "OPEN",
        "SHIPPED",
    );
    assert_eq!(
        fs::read_to_string(vault.root.join("org/tasks.org")).unwrap(),
        after_complete
    );
    assert!(after_complete.contains("** OPEN Child open\r\n"));
    assert!(after_complete.contains("** REJECTED Child done\r\n"));
    let after_revision = completed["result"]["files"][0]["after_revision"]
        .as_str()
        .unwrap()
        .to_owned();

    let stale = call(
        "node.reopen",
        json!({
            "retry_scope": scope,
            "retry_key": "reopen-stale",
            "id": "parent",
            "state": "REVIEW",
            "completed_at": "2026-12-27 12:00",
            "expected_revisions": {"tasks.org": before_revision},
        }),
    );
    assert_eq!(stale["error"]["code"], -32003, "{stale}");
    assert_eq!(
        fs::read_to_string(vault.root.join("org/tasks.org")).unwrap(),
        after_complete
    );
    let active_reopen = call(
        "node.reopen",
        json!({
            "retry_scope": scope,
            "retry_key": "reopen-active-child",
            "id": "child-open",
            "state": "OPEN",
            "completed_at": "2026-12-27 12:00",
            "expected_revisions": {"tasks.org": after_revision},
        }),
    );
    assert_eq!(active_reopen["error"]["code"], -32602, "{active_reopen}");
    let terminal_complete = call(
        "node.complete",
        json!({
            "retry_scope": scope,
            "retry_key": "complete-terminal-child",
            "id": "child-done",
            "state": "REJECTED",
            "completed_at": "2026-12-27 12:00",
            "expected_revisions": {"tasks.org": after_revision},
        }),
    );
    assert_eq!(
        terminal_complete["error"]["code"], -32602,
        "{terminal_complete}"
    );
    assert_eq!(
        fs::read_to_string(vault.root.join("org/tasks.org")).unwrap(),
        after_complete
    );
    let repeater_preview = call(
        "command.preview",
        json!({
            "command": "node.complete",
            "params": {
                "id": "repeat",
                "state": "SHIPPED",
                "completed_at": "2026-12-27 12:00",
                "expected_revisions": {"tasks.org": after_revision},
            }
        }),
    );
    assert_eq!(
        repeater_preview["error"]["code"], -32602,
        "{repeater_preview}"
    );
    assert!(
        repeater_preview["error"]["message"]
            .as_str()
            .unwrap()
            .contains("repeating tasks are not supported by complete")
    );
    let repeater = call(
        "node.complete",
        json!({
            "retry_scope": scope,
            "retry_key": "complete-repeater",
            "id": "repeat",
            "state": "SHIPPED",
            "completed_at": "2026-12-27 12:00",
            "expected_revisions": {"tasks.org": after_revision},
        }),
    );
    assert_eq!(repeater["error"]["code"], -32602, "{repeater}");
    assert_eq!(
        fs::read_to_string(vault.root.join("org/tasks.org")).unwrap(),
        after_complete
    );

    let reopened = call(
        "node.reopen",
        json!({
            "retry_scope": scope,
            "retry_key": "reopen-parent-1",
            "id": "parent",
            "state": "REVIEW",
            "completed_at": "2026-12-27 12:00",
            "expected_revisions": {"tasks.org": after_revision},
        }),
    );
    assert_eq!(reopened["result"]["changed"], true, "{reopened}");
    assert_eq!(reopened["result"]["state"], "REVIEW");
    let after_reopen = with_web_reopen(&after_complete);
    assert_eq!(
        fs::read_to_string(vault.root.join("org/tasks.org")).unwrap(),
        after_reopen
    );
    let undo = call(
        "history.undo",
        json!({
            "retry_scope": scope,
            "retry_key": "undo-reopen-1",
        }),
    );
    assert_eq!(undo["result"]["changed"], true, "{undo}");
    assert_eq!(
        fs::read_to_string(vault.root.join("org/tasks.org")).unwrap(),
        after_complete
    );
    let undo_complete = call(
        "history.undo",
        json!({
            "retry_scope": scope,
            "retry_key": "undo-complete-1",
        }),
    );
    assert_eq!(undo_complete["result"]["changed"], true, "{undo_complete}");
    assert_eq!(
        fs::read_to_string(vault.root.join("org/tasks.org")).unwrap(),
        ORIGINAL
    );
}

#[cfg(target_os = "macos")]
fn with_web_completion(
    source: &str,
    from_header: &str,
    to_header: &str,
    from: &str,
    to: &str,
) -> String {
    let mut out = source.replacen(
        &format!("{from_header}\r\n"),
        &format!("{to_header}\r\nCLOSED: [2026-12-27 Sun 12:00]\r\n"),
        1,
    );
    let start = out.find(&format!("{to_header}\r\n")).unwrap();
    let end = out[start..].find(":END:\r\n").unwrap() + start + ":END:\r\n".len();
    out.insert_str(
        end,
        &format!(
            ":LOGBOOK:\r\n- State {:<12} from {:<12} [2026-12-27 Sun 12:00]\r\n:END:\r\n",
            format!("\"{to}\""),
            format!("\"{from}\"")
        ),
    );
    out
}

#[cfg(target_os = "macos")]
fn with_web_reopen(after_complete: &str) -> String {
    after_complete
        .replacen("* SHIPPED Parent\r\n", "* REVIEW Parent\r\n", 1)
        .replacen("CLOSED: [2026-12-27 Sun 12:00]\r\n", "", 1)
        .replacen(
            ":LOGBOOK:\r\n",
            ":LOGBOOK:\r\n- State \"REVIEW\"     from \"SHIPPED\"    [2026-12-27 Sun 12:00]\r\n",
            1,
        )
}
