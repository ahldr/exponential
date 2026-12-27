use std::fs;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpStream;
use std::time::{Duration, Instant};

use exponential_daemon::{
    AuthToken, ChangeFeed, MethodRegistry, RpcServer, ServerConfig, VaultChanges, WebServer,
    WebToken,
};
use exponential_index::{Index, VaultConfig, VaultWatcher};
use serde_json::{Value, json};

struct Client {
    reader: BufReader<TcpStream>,
    writer: TcpStream,
}

impl Client {
    fn connect(server: &RpcServer) -> Self {
        let writer = TcpStream::connect(server.local_addr()).unwrap();
        writer
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let mut client = Self {
            reader: BufReader::new(writer.try_clone().unwrap()),
            writer,
        };
        assert_eq!(
            client.call("auth.authenticate", json!({"token":"secret"}))["result"]["authenticated"],
            true
        );
        client
    }

    fn call(&mut self, method: &str, params: Value) -> Value {
        writeln!(
            self.writer,
            "{}",
            json!({"jsonrpc":"2.0","method":method,"params":params,"id":1})
        )
        .unwrap();
        let mut line = String::new();
        self.reader.read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap()
    }
}

fn server(registry: MethodRegistry) -> RpcServer {
    RpcServer::bind(
        ServerConfig::new(
            "127.0.0.1:0".parse().unwrap(),
            AuthToken::new("secret").unwrap(),
        ),
        registry,
    )
    .unwrap()
}

#[test]
fn subscribed_clients_observe_attributed_changes_and_detect_gaps() {
    let feed = ChangeFeed::new("run-unique-1").unwrap();
    let mut registry = MethodRegistry::new();
    feed.register(&mut registry).unwrap();
    let server = server(registry);
    let mut one = Client::connect(&server);
    let mut two = Client::connect(&server);
    let cursor = one.call("changes.subscribe", json!({}))["result"].clone();
    let cursor2 = two.call("changes.subscribe", json!({}))["result"].clone();
    feed.publish("agent-1", json!({"id":"task-1"})).unwrap();
    for (client, start) in [(&mut one, &cursor), (&mut two, &cursor2)] {
        let response = client.call("changes.poll", start.clone());
        assert_eq!(response["result"]["cursor"], 1);
        assert_eq!(
            response["result"]["events"],
            json!([{"sequence":1,"actor":"agent-1","change":{"id":"task-1"}}])
        );
    }
    for _ in 0..128 {
        feed.publish("editor", json!({})).unwrap();
    }
    assert_eq!(one.call("changes.poll", cursor)["error"]["code"], -32005);
    assert_eq!(
        two.call("changes.poll", json!({"stream":"previous-run","cursor":0}))["error"]["code"],
        -32005
    );
}

#[test]
fn restarted_feed_rejects_cursor_when_caller_reuses_stream_label() {
    let first = ChangeFeed::new("restarted-feed").unwrap();
    let mut first_registry = MethodRegistry::new();
    first.register(&mut first_registry).unwrap();
    let first_server = server(first_registry);
    let mut first_client = Client::connect(&first_server);
    let cursor = first_client.call("changes.subscribe", json!({}))["result"].clone();

    let second = ChangeFeed::new("restarted-feed").unwrap();
    let mut second_registry = MethodRegistry::new();
    second.register(&mut second_registry).unwrap();
    let second_server = server(second_registry);
    let mut second_client = Client::connect(&second_server);
    assert_eq!(
        second_client.call("changes.poll", cursor)["error"]["code"],
        -32005
    );
}

#[test]
fn polling_drains_retained_events_once_and_rejects_cursor_before_retention() {
    let feed = ChangeFeed::new("retention-boundary").unwrap();
    let mut registry = MethodRegistry::new();
    feed.register(&mut registry).unwrap();
    let server = server(registry);
    let mut client = Client::connect(&server);
    let start = client.call("changes.subscribe", json!({}))["result"].clone();
    for sequence in 1..=130 {
        feed.publish("editor", json!({"sequence":sequence}))
            .unwrap();
    }

    let mut cursor = 2;
    let mut seen = Vec::new();
    loop {
        let result = client.call(
            "changes.poll",
            json!({"stream":start["stream"], "cursor":cursor}),
        )["result"]
            .clone();
        let events = result["events"].as_array().unwrap();
        assert!(events.len() <= 3);
        seen.extend(
            events
                .iter()
                .map(|event| event["change"]["sequence"].as_u64().unwrap()),
        );
        cursor = result["cursor"].as_u64().unwrap();
        if !result["has_more"].as_bool().unwrap() {
            assert_eq!(cursor, 130);
            break;
        }
    }

    assert_eq!(seen, (3..=130).collect::<Vec<_>>());
    assert_eq!(
        client.call(
            "changes.poll",
            json!({"stream":start["stream"], "cursor":1}),
        )["error"]["code"],
        -32005
    );
}

#[test]
fn repeated_history_polls_have_a_bounded_batch_response() {
    let feed = ChangeFeed::new("batch-history").unwrap();
    let mut registry = MethodRegistry::new();
    feed.register(&mut registry).unwrap();
    let server = server(registry);
    let mut client = Client::connect(&server);
    let cursor = client.call("changes.subscribe", json!({}))["result"].clone();
    for _ in 0..128 {
        feed.publish(&"e".repeat(128), json!("x".repeat(4000)))
            .unwrap();
    }
    let requests: Vec<_> = (0..64)
        .map(|id| json!({"jsonrpc":"2.0","method":"changes.poll","params":cursor,"id":id}))
        .collect();
    writeln!(client.writer, "{}", json!(requests)).unwrap();
    let mut line = String::new();
    client.reader.read_line(&mut line).unwrap();
    assert!(line.len() <= 1024 * 1024 + 1);
    let responses: Value = serde_json::from_str(&line).unwrap();
    let responses = responses.as_array().unwrap();
    assert_eq!(responses.len(), 64);
    assert_eq!(
        responses[0]["result"]["events"].as_array().unwrap().len(),
        3
    );
    assert_eq!(responses[0]["result"]["has_more"], true);
    for (id, response) in responses.iter().enumerate() {
        assert_eq!(response["id"], id);
        assert_eq!(response["result"]["events"].as_array().unwrap().len(), 3);
    }
    let first_page = client.call(
        "changes.poll",
        json!({"stream":cursor["stream"], "cursor":0}),
    )["result"]
        .clone();
    assert_eq!(first_page["cursor"], 3);
    assert_eq!(first_page["has_more"], true);
    let second_page = client.call(
        "changes.poll",
        json!({"stream":cursor["stream"], "cursor":first_page["cursor"]}),
    )["result"]
        .clone();
    assert_eq!(second_page["cursor"], 6);
    assert_eq!(second_page["events"].as_array().unwrap().len(), 3);
    assert_eq!(
        client.call(
            "changes.poll",
            json!({
                "stream":cursor["stream"],
                "cursor":0
            })
        )["result"]["cursor"],
        3
    );
    assert_eq!(
        client.call(
            "changes.poll",
            json!({
                "stream":cursor["stream"],
                "cursor":128
            })
        )["result"]["events"],
        json!([])
    );
}

#[test]
fn failed_feed_registration_does_not_install_half_a_feed() {
    let mut registry = MethodRegistry::new();
    registry
        .register("changes.poll", |_| Ok(json!({})))
        .unwrap();
    assert!(
        ChangeFeed::new("one")
            .unwrap()
            .register(&mut registry)
            .is_err()
    );
    let server = server(registry);
    let mut client = Client::connect(&server);
    assert_eq!(
        client.call("changes.subscribe", json!({}))["error"]["code"],
        -32601
    );
}

#[test]
fn reconciliation_notifies_subscribers_of_external_edits_and_failures() {
    let temp = std::env::temp_dir().join(format!("exp-rpc-reconcile-{}", std::process::id()));
    fs::create_dir(&temp).unwrap();
    let file = temp.join("tasks.org");
    fs::write(&file, "* TODO Before\n").unwrap();
    let config = VaultConfig::new(&temp);
    let watcher = VaultWatcher::new(config).unwrap();
    let feed = ChangeFeed::new("reconcile-test").unwrap();
    let mut vault = VaultChanges::new(watcher, Index::open_in_memory().unwrap(), feed.clone());
    vault.force_reconcile().unwrap();
    let mut registry = MethodRegistry::new();
    feed.register(&mut registry).unwrap();
    let server = server(registry);
    let mut client = Client::connect(&server);
    let cursor = client.call("changes.subscribe", json!({}))["result"].clone();

    fs::write(&file, "* TODO After\n").unwrap();
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let remaining = deadline.saturating_duration_since(Instant::now());
        assert!(!remaining.is_zero(), "watcher did not report the edit");
        if vault
            .wait_and_reconcile(remaining)
            .unwrap()
            .is_some_and(|report| report.has_changes())
        {
            break;
        }
    }
    assert_eq!(vault.index().all_nodes().unwrap()[0].title, "After");
    let result = client.call("changes.poll", cursor)["result"].clone();
    assert_eq!(result["events"].as_array().unwrap().len(), 1);
    assert_eq!(result["events"][0]["actor"], "filesystem");
    assert_eq!(result["events"][0]["change"]["kind"], "vault.invalidated");

    let next = json!({"stream":result["stream"], "cursor":result["cursor"]});
    assert!(!vault.force_reconcile().unwrap().has_changes());
    assert_eq!(
        client.call("changes.poll", next.clone())["result"]["events"],
        json!([])
    );
    fs::write(&file, [0xff]).unwrap();
    assert!(vault.force_reconcile().is_err());
    assert_eq!(
        client.call("changes.poll", next)["result"]["events"][0]["change"]["kind"],
        "vault.invalidated"
    );
    drop(vault);
    fs::remove_dir_all(&temp).unwrap();
}

#[test]
fn web_change_feed_enforces_origin_bearer_bounds_and_rejects_query_tokens() {
    fn post(addr: std::net::SocketAddr, path: &str, headers: &str, body: &str) -> String {
        let mut stream = TcpStream::connect(addr).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        write!(
            stream,
            "POST {path} HTTP/1.1\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        let mut response = String::new();
        stream.read_to_string(&mut response).unwrap();
        response
    }

    let feed = ChangeFeed::new("web-feed").unwrap();
    let mut registry = MethodRegistry::new();
    feed.register(&mut registry).unwrap();
    let token = WebToken::generate().unwrap();
    let secret = token.expose().to_owned();
    let server = WebServer::bind("127.0.0.1:0".parse().unwrap(), token, registry).unwrap();
    let addr = server.local_addr();
    let valid = format!(
        "Host: {addr}\r\nOrigin: http://{addr}\r\nAuthorization: Bearer {secret}\r\nContent-Type: application/json\r\n"
    );
    let subscribe = json!({"jsonrpc":"2.0","method":"changes.subscribe","id":1}).to_string();
    let response = post(addr, "/api", &valid, &subscribe);
    assert!(response.starts_with("HTTP/1.1 200"), "{response}");
    let body: Value = serde_json::from_str(response.split_once("\r\n\r\n").unwrap().1).unwrap();
    let cursor = body["result"].clone();
    assert_eq!(cursor["cursor"], 0);
    assert_eq!(
        post(
            addr,
            "/api",
            &valid.replace(&format!("Origin: http://{addr}\r\n"), ""),
            &subscribe
        )
        .split_whitespace()
        .nth(1)
        .unwrap(),
        "403"
    );
    assert_eq!(
        post(addr, "/api", &valid.replace(&secret, "wrong"), &subscribe)
            .split_whitespace()
            .nth(1)
            .unwrap(),
        "401"
    );
    assert_eq!(
        post(addr, &format!("/api?token={secret}"), &valid, &subscribe)
            .split_whitespace()
            .nth(1)
            .unwrap(),
        "400"
    );

    for sequence in 1..=5 {
        feed.publish("editor", json!({"sequence": sequence}))
            .unwrap();
    }
    let poll = json!({"jsonrpc":"2.0","method":"changes.poll","params":cursor,"id":2}).to_string();
    let response = post(addr, "/api", &valid, &poll);
    assert!(response.starts_with("HTTP/1.1 200"), "{response}");
    assert!(!response.contains(&secret));
    let body: Value = serde_json::from_str(response.split_once("\r\n\r\n").unwrap().1).unwrap();
    let events = body["result"]["events"].as_array().unwrap();
    assert_eq!(events.len(), 3);
    assert_eq!(body["result"]["has_more"], true);
    assert_eq!(body["result"]["cursor"], 3);

    let malformed = json!({"jsonrpc":"2.0","method":"changes.poll","params":{"stream":"x","cursor":"bad"},"id":3}).to_string();
    let response = post(addr, "/api", &valid, &malformed);
    assert!(response.contains(r#""code":-32602"#), "{response}");
    let stale = json!({"jsonrpc":"2.0","method":"changes.poll","params":{"stream":"other","cursor":0},"id":4}).to_string();
    let response = post(addr, "/api", &valid, &stale);
    assert!(response.contains(r#""code":-32005"#), "{response}");
}
