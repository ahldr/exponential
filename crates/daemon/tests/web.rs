use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use exponential_daemon::{MethodRegistry, ServerError, WebServer, WebToken};
use serde_json::{Value, json};

fn server() -> (WebServer, String, Arc<AtomicUsize>) {
    let token = WebToken::generate().unwrap();
    let secret = token.expose().to_owned();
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
    let server = WebServer::bind("127.0.0.1:0".parse().unwrap(), token, registry).unwrap();
    (server, secret, calls)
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
