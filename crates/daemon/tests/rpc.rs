use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::mpsc;
use std::thread;
use std::time::{Duration, Instant};

use exponential_daemon::{
    AuthToken, FRAME_TOO_LARGE, INVALID_PARAMS, INVALID_REQUEST, METHOD_NOT_FOUND, MethodRegistry,
    PARSE_ERROR, RpcServer, ServerConfig, ServerError, UNAUTHORIZED,
};
use serde_json::{Value, json};

const TEST_TOKEN: &str = "test-secret-token";

fn start_server(max_frame_bytes: Option<usize>) -> RpcServer {
    let addr: SocketAddr = "127.0.0.1:0".parse().unwrap();
    let token = AuthToken::new(TEST_TOKEN).unwrap();
    let mut config = ServerConfig::new(addr, token);
    if let Some(limit) = max_frame_bytes {
        config.max_frame_bytes = limit;
    }
    RpcServer::bind(config, MethodRegistry::with_builtins()).unwrap()
}

fn connect(addr: SocketAddr) -> (BufReader<TcpStream>, TcpStream) {
    let stream = TcpStream::connect_timeout(&addr, Duration::from_secs(2)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    stream
        .set_write_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    let reader = BufReader::new(stream.try_clone().unwrap());
    (reader, stream)
}

fn send_line(stream: &mut TcpStream, line: &str) {
    let mut frame = Vec::with_capacity(line.len() + 1);
    frame.extend_from_slice(line.as_bytes());
    frame.push(b'\n');
    stream.write_all(&frame).unwrap();
    stream.flush().unwrap();
}

fn read_json(reader: &mut BufReader<TcpStream>) -> Value {
    let mut line = String::new();
    let bytes = reader.read_line(&mut line).unwrap();
    assert!(bytes > 0, "expected JSON-RPC response line, got EOF");
    serde_json::from_str(&line).unwrap()
}

#[test]
fn rejects_non_loopback_bind_addresses() {
    for raw in ["0.0.0.0:0", "[::]:0", "192.0.2.1:0"] {
        let addr: SocketAddr = raw.parse().unwrap();
        let config = ServerConfig::new(addr, AuthToken::new(TEST_TOKEN).unwrap());
        let err = match RpcServer::bind(config, MethodRegistry::with_builtins()) {
            Ok(_) => panic!("expected bind to reject {addr}"),
            Err(err) => err,
        };
        assert!(matches!(err, ServerError::NonLoopbackAddress(rejected) if rejected == addr));
    }
}

#[test]
fn requires_authentication_and_serves_builtin_commands() {
    let server = start_server(None);
    let (mut reader, mut stream) = connect(server.local_addr());

    send_line(
        &mut stream,
        r#"{"jsonrpc":"2.0","method":"system.ping","id":1}"#,
    );
    let unauth_ping = read_json(&mut reader);
    assert_eq!(unauth_ping["jsonrpc"], "2.0");
    assert_eq!(unauth_ping["id"], 1);
    assert_eq!(unauth_ping["error"]["code"], UNAUTHORIZED);

    send_line(
        &mut stream,
        r#"{"jsonrpc":"2.0","method":"does.not.exist","id":2}"#,
    );
    let unauth_unknown = read_json(&mut reader);
    assert_eq!(unauth_unknown["id"], 2);
    assert_eq!(unauth_unknown["error"]["code"], UNAUTHORIZED);

    send_line(
        &mut stream,
        r#"{"jsonrpc":"2.0","method":"auth.authenticate","params":{"token":"wrong"},"id":3}"#,
    );
    let bad_auth = read_json(&mut reader);
    assert_eq!(bad_auth["id"], 3);
    assert_eq!(bad_auth["error"]["code"], UNAUTHORIZED);

    send_line(
        &mut stream,
        r#"{"jsonrpc":"2.0","method":"system.ping","id":4}"#,
    );
    let still_unauth = read_json(&mut reader);
    assert_eq!(still_unauth["id"], 4);
    assert_eq!(still_unauth["error"]["code"], UNAUTHORIZED);

    send_line(
        &mut stream,
        &json!({
            "jsonrpc": "2.0",
            "method": "auth.authenticate",
            "params": { "token": TEST_TOKEN },
            "id": 5,
        })
        .to_string(),
    );
    let ok_auth = read_json(&mut reader);
    assert_eq!(ok_auth["id"], 5);
    assert_eq!(ok_auth["result"], json!({ "authenticated": true }));

    send_line(
        &mut stream,
        r#"{"jsonrpc":"2.0","method":"system.ping","id":6}"#,
    );
    let ping = read_json(&mut reader);
    assert_eq!(ping["id"], 6);
    assert_eq!(ping["result"], json!({ "status": "ok" }));

    send_line(
        &mut stream,
        r#"{"jsonrpc":"2.0","method":"system.commands","id":"cmd-list"}"#,
    );
    let commands = read_json(&mut reader);
    assert_eq!(commands["id"], "cmd-list");
    assert_eq!(
        commands["result"]["commands"],
        json!([
            "node.create",
            "node.set_workflow_state",
            "node.set_parent",
            "node.set_rank",
            "relationship.add",
            "node.edit_title",
            "node.archive",
            "node.delete",
        ])
    );

    send_line(
        &mut stream,
        r#"{"jsonrpc":"2.0","method":"system.ping","params":{"unexpected":true},"id":7}"#,
    );
    let bad_params = read_json(&mut reader);
    assert_eq!(bad_params["id"], 7);
    assert_eq!(bad_params["error"]["code"], INVALID_PARAMS);

    drop(stream);
    drop(reader);
    server.shutdown();
}

#[test]
fn rejects_http_probes_immediately_without_writing_bytes() {
    let server = start_server(None);
    for probe in [
        "POST / HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: 45\r\n\r\n{\"jsonrpc\":\"2.0\",\"method\":\"system.ping\",\"id\":1}",
        "GET / HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n",
        "OPTIONS / HTTP/1.1\r\nOrigin: https://evil.example\r\n\r\n",
    ] {
        let mut stream =
            TcpStream::connect_timeout(&server.local_addr(), Duration::from_secs(2)).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(2)))
            .unwrap();
        stream.write_all(probe.as_bytes()).unwrap();
        stream.flush().unwrap();

        let mut response = Vec::new();
        stream.read_to_end(&mut response).unwrap();
        assert!(
            response.is_empty(),
            "expected empty close on HTTP probe, got: {:?}",
            String::from_utf8_lossy(&response)
        );
    }

    server.shutdown();
}

#[test]
fn rejects_oversized_frame_and_keeps_server_healthy() {
    let server = start_server(Some(128));
    let (mut reader, mut stream) = connect(server.local_addr());

    let oversized = format!(
        r#"{{"jsonrpc":"2.0","method":"auth.authenticate","params":{{"token":"{}"}},"id":1}}"#,
        "a".repeat(256)
    );
    send_line(&mut stream, &oversized);

    let err_response = read_json(&mut reader);
    assert_eq!(err_response["jsonrpc"], "2.0");
    assert!(err_response["id"].is_null());
    assert_eq!(err_response["error"]["code"], FRAME_TOO_LARGE);

    let mut trailing = Vec::new();
    reader.read_to_end(&mut trailing).unwrap();
    assert!(trailing.is_empty());

    let (mut reader2, mut stream2) = connect(server.local_addr());
    send_line(
        &mut stream2,
        &json!({
            "jsonrpc": "2.0",
            "method": "auth.authenticate",
            "params": { "token": TEST_TOKEN },
            "id": 1,
        })
        .to_string(),
    );
    let ok = read_json(&mut reader2);
    assert_eq!(ok["result"], json!({ "authenticated": true }));

    drop(stream2);
    drop(reader2);
    server.shutdown();
}

#[test]
fn handles_jsonrpc_protocol_errors_and_notifications() {
    let server = start_server(None);
    let (mut reader, mut stream) = connect(server.local_addr());

    send_line(&mut stream, "{not valid json");
    let parse_err = read_json(&mut reader);
    assert!(parse_err["id"].is_null());
    assert_eq!(parse_err["error"]["code"], PARSE_ERROR);

    send_line(
        &mut stream,
        r#"{"jsonrpc":"1.0","method":"system.ping","id":7}"#,
    );
    let wrong_version = read_json(&mut reader);
    assert_eq!(wrong_version["id"], 7);
    assert_eq!(wrong_version["error"]["code"], INVALID_REQUEST);

    send_line(&mut stream, "[]");
    let batch_err = read_json(&mut reader);
    assert!(batch_err["id"].is_null());
    assert_eq!(batch_err["error"]["code"], INVALID_REQUEST);

    send_line(
        &mut stream,
        r#"{"jsonrpc":"2.0","method":"system.ping","extra":1,"id":8}"#,
    );
    let extra_field = read_json(&mut reader);
    assert_eq!(extra_field["id"], 8);
    assert_eq!(extra_field["error"]["code"], INVALID_REQUEST);

    send_line(
        &mut stream,
        r#"{"jsonrpc":"2.0","method":"auth.authenticate","params":{"token":"x","extra":1},"id":9}"#,
    );
    let bad_auth_params = read_json(&mut reader);
    assert_eq!(bad_auth_params["id"], 9);
    assert_eq!(bad_auth_params["error"]["code"], INVALID_PARAMS);

    send_line(
        &mut stream,
        &json!({
            "jsonrpc": "2.0",
            "method": "auth.authenticate",
            "params": { "token": TEST_TOKEN },
            "id": 10,
        })
        .to_string(),
    );
    assert_eq!(
        read_json(&mut reader)["result"],
        json!({ "authenticated": true })
    );

    send_line(&mut stream, r#"{"jsonrpc":"2.0","method":"system.ping"}"#);
    send_line(
        &mut stream,
        r#"{"jsonrpc":"2.0","method":"system.ping","id":"after-notify"}"#,
    );
    let after_notify = read_json(&mut reader);
    assert_eq!(after_notify["id"], "after-notify");
    assert_eq!(after_notify["result"], json!({ "status": "ok" }));

    send_line(
        &mut stream,
        r#"{"jsonrpc":"2.0","method":"system.missing","id":11}"#,
    );
    let missing = read_json(&mut reader);
    assert_eq!(missing["id"], 11);
    assert_eq!(missing["error"]["code"], METHOD_NOT_FOUND);

    drop(stream);
    drop(reader);
    server.shutdown();
}

#[test]
fn batches_return_individual_results_and_execute_in_order() {
    let server = start_server(None);
    let (mut reader, mut stream) = connect(server.local_addr());
    send_line(
        &mut stream,
        &json!([
            {"jsonrpc":"2.0","method":"system.ping","id":1},
            {"jsonrpc":"2.0","method":"auth.authenticate","params":{"token":TEST_TOKEN},"id":2},
            {"jsonrpc":"2.0","method":"system.ping"},
            {"jsonrpc":"2.0","method":"system.ping","id":3},
            {"jsonrpc":"2.0","method":"missing","id":4},
            42
        ])
        .to_string(),
    );
    let replies = read_json(&mut reader);
    assert_eq!(replies.as_array().unwrap().len(), 5);
    assert_eq!(replies[0]["error"]["code"], UNAUTHORIZED);
    assert_eq!(replies[1]["result"]["authenticated"], true);
    assert_eq!(replies[2]["id"], 3);
    assert_eq!(replies[2]["result"]["status"], "ok");
    assert_eq!(replies[3]["error"]["code"], METHOD_NOT_FOUND);
    assert_eq!(replies[4]["error"]["code"], INVALID_REQUEST);
    assert!(replies[4]["id"].is_null());

    send_line(&mut stream, r#"[{"jsonrpc":"2.0","method":"system.ping"}]"#);
    send_line(
        &mut stream,
        r#"{"jsonrpc":"2.0","method":"system.ping","id":5}"#,
    );
    assert_eq!(read_json(&mut reader)["id"], 5);
}

#[test]
fn rejects_oversized_batch_before_executing_any_request() {
    let server = start_server(None);
    let (mut reader, mut stream) = connect(server.local_addr());
    let mut batch = vec![
        json!({"jsonrpc":"2.0","method":"auth.authenticate","params":{"token":TEST_TOKEN},"id":1}),
    ];
    batch.extend((0..64).map(|_| json!({"jsonrpc":"2.0","method":"system.ping"})));
    send_line(&mut stream, &json!(batch).to_string());
    assert_eq!(read_json(&mut reader)["error"]["code"], INVALID_REQUEST);
    send_line(
        &mut stream,
        r#"{"jsonrpc":"2.0","method":"system.ping","id":2}"#,
    );
    assert_eq!(read_json(&mut reader)["error"]["code"], UNAUTHORIZED);
}

#[test]
fn oversized_results_preserve_ids_and_later_batch_results() {
    let calls = Arc::new(AtomicUsize::new(0));
    let handler_calls = calls.clone();
    let mut registry = MethodRegistry::with_builtins();
    registry
        .register("large", move |_| {
            handler_calls.fetch_add(1, Ordering::SeqCst);
            Ok(json!("x".repeat(1024 * 1024)))
        })
        .unwrap();
    let config = ServerConfig::new(
        "127.0.0.1:0".parse().unwrap(),
        AuthToken::new(TEST_TOKEN).unwrap(),
    );
    let server = RpcServer::bind(config, registry).unwrap();
    let (mut reader, mut stream) = connect(server.local_addr());
    send_line(
        &mut stream,
        &json!({"jsonrpc":"2.0","method":"auth.authenticate","params":{"token":TEST_TOKEN},"id":1})
            .to_string(),
    );
    read_json(&mut reader);
    send_line(
        &mut stream,
        &json!([
            {"jsonrpc":"2.0","method":"large","id":"big"},
            {"jsonrpc":"2.0","method":"system.ping","id":"small"}
        ])
        .to_string(),
    );
    let response = read_json(&mut reader);
    assert_eq!(response[0]["id"], "big");
    assert_eq!(response[0]["error"]["code"], -32008);
    assert_eq!(response[1]["result"]["status"], "ok");
    assert_eq!(calls.load(Ordering::SeqCst), 1);
}

#[test]
fn unrepresentable_batch_ids_are_rejected_before_handlers_run() {
    let calls = Arc::new(AtomicUsize::new(0));
    let handler_calls = calls.clone();
    let mut registry = MethodRegistry::new();
    registry
        .register("mutate", move |_| {
            handler_calls.fetch_add(1, Ordering::SeqCst);
            Ok(json!({}))
        })
        .unwrap();
    let mut config = ServerConfig::new(
        "127.0.0.1:0".parse().unwrap(),
        AuthToken::new(TEST_TOKEN).unwrap(),
    );
    config.max_frame_bytes = 2 * 1024 * 1024;
    let server = RpcServer::bind(config, registry).unwrap();
    let (mut reader, mut stream) = connect(server.local_addr());
    send_line(
        &mut stream,
        &json!({"jsonrpc":"2.0","method":"auth.authenticate","params":{"token":TEST_TOKEN},"id":1})
            .to_string(),
    );
    read_json(&mut reader);
    send_line(
        &mut stream,
        &json!([
            {"jsonrpc":"2.0","method":"mutate","id":1},
            {"jsonrpc":"2.0","method":"mutate","id":"x".repeat(1024 * 1024)}
        ])
        .to_string(),
    );
    let response = read_json(&mut reader);
    assert_eq!(response["error"]["code"], -32008);
    assert!(response["id"].is_null());
    assert_eq!(calls.load(Ordering::SeqCst), 0);
}

#[test]
fn invalid_utf8_frames_and_mid_frame_disconnects_keep_server_healthy() {
    let server = start_server(None);
    let (mut reader, mut stream) = connect(server.local_addr());
    stream.write_all(b"\xff\xfe\n").unwrap();
    stream.flush().unwrap();
    let invalid = read_json(&mut reader);
    assert!(invalid["id"].is_null());
    assert_eq!(invalid["error"]["code"], PARSE_ERROR);
    send_line(
        &mut stream,
        &json!({
            "jsonrpc": "2.0",
            "method": "auth.authenticate",
            "params": { "token": TEST_TOKEN },
            "id": 1,
        })
        .to_string(),
    );
    assert_eq!(
        read_json(&mut reader)["result"],
        json!({ "authenticated": true })
    );

    let (partial_reader, mut partial_stream) = connect(server.local_addr());
    partial_stream
        .write_all(br#"{"jsonrpc":"2.0","method":"auth.authenticate""#)
        .unwrap();
    partial_stream.flush().unwrap();
    drop(partial_stream);
    drop(partial_reader);

    let (mut next_reader, mut next_stream) = connect(server.local_addr());
    send_line(
        &mut next_stream,
        &json!({
            "jsonrpc": "2.0",
            "method": "auth.authenticate",
            "params": { "token": TEST_TOKEN },
            "id": 2,
        })
        .to_string(),
    );
    assert_eq!(
        read_json(&mut next_reader)["result"],
        json!({ "authenticated": true })
    );
    send_line(
        &mut next_stream,
        r#"{"jsonrpc":"2.0","method":"system.ping","id":3}"#,
    );
    assert_eq!(
        read_json(&mut next_reader)["result"],
        json!({ "status": "ok" })
    );
    drop(next_stream);
    drop(next_reader);
    server.shutdown();
}

fn close_observed(stream: &mut TcpStream) -> bool {
    let mut buffer = [0u8; 8];
    match stream.read(&mut buffer) {
        Ok(0) => true,
        Err(error) if error.kind() == std::io::ErrorKind::ConnectionReset => true,
        _ => false,
    }
}

#[test]
fn trickled_frame_times_out_within_read_deadline() {
    let addr: SocketAddr = "127.0.0.1:0".parse().unwrap();
    let mut config = ServerConfig::new(addr, AuthToken::new(TEST_TOKEN).unwrap());
    config.read_timeout = Duration::from_millis(150);
    let server = RpcServer::bind(config, MethodRegistry::with_builtins()).unwrap();
    let mut stream =
        TcpStream::connect_timeout(&server.local_addr(), Duration::from_secs(2)).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    stream
        .set_write_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    let stop = Arc::new(AtomicBool::new(false));
    let writer_stop = Arc::clone(&stop);
    let mut writer = stream.try_clone().unwrap();
    let writer = thread::spawn(move || {
        while !writer_stop.load(Ordering::Relaxed) {
            if writer.write_all(b"{").is_err() {
                break;
            }
            let _ = writer.flush();
            thread::sleep(Duration::from_millis(10));
        }
    });

    let start = Instant::now();
    let closed = close_observed(&mut stream);
    let elapsed = start.elapsed();
    assert!(closed, "expected server to close the timed-out connection");
    assert!(
        elapsed < Duration::from_secs(2),
        "deadline-bounded reader held the connection for {elapsed:?}"
    );

    stop.store(true, Ordering::Relaxed);
    writer.join().unwrap();
    server.shutdown();
}

#[test]
fn shutdown_interrupts_trickled_frame_within_bounded_time() {
    let server = start_server(None);
    let stream = TcpStream::connect_timeout(&server.local_addr(), Duration::from_secs(2)).unwrap();
    stream
        .set_write_timeout(Some(Duration::from_secs(2)))
        .unwrap();
    let stop = Arc::new(AtomicBool::new(false));
    let writer_stop = Arc::clone(&stop);
    let mut writer = stream.try_clone().unwrap();
    let (started_tx, started_rx) = mpsc::channel();
    let writer = thread::spawn(move || {
        let mut sent = false;
        while !writer_stop.load(Ordering::Relaxed) {
            if writer.write_all(b"{").is_err() {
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
        elapsed < Duration::from_secs(1),
        "shutdown waited on trickling connection for {elapsed:?}"
    );

    stop.store(true, Ordering::Relaxed);
    writer.join().unwrap();
    drop(stream);
}

#[test]
fn slow_handler_does_not_drop_buffered_pipelined_frame() {
    let mut registry = MethodRegistry::with_builtins();
    registry
        .register("test.slow", |_| {
            thread::sleep(Duration::from_millis(150));
            Ok(json!({"slow": true}))
        })
        .unwrap();
    let addr: SocketAddr = "127.0.0.1:0".parse().unwrap();
    let mut config = ServerConfig::new(addr, AuthToken::new(TEST_TOKEN).unwrap());
    config.read_timeout = Duration::from_millis(50);
    let server = RpcServer::bind(config, registry).unwrap();
    let (mut reader, mut stream) = connect(server.local_addr());
    send_line(
        &mut stream,
        &json!({
            "jsonrpc": "2.0",
            "method": "auth.authenticate",
            "params": { "token": TEST_TOKEN },
            "id": 1,
        })
        .to_string(),
    );
    assert_eq!(
        read_json(&mut reader)["result"],
        json!({ "authenticated": true })
    );

    let pipelined = format!(
        "{}\n{}\n",
        r#"{"jsonrpc":"2.0","method":"test.slow","id":2}"#,
        r#"{"jsonrpc":"2.0","method":"system.ping","id":3}"#
    );
    stream.write_all(pipelined.as_bytes()).unwrap();
    stream.flush().unwrap();
    let slow = read_json(&mut reader);
    assert_eq!(slow["id"], 2);
    assert_eq!(slow["result"], json!({"slow": true}));
    let ping = read_json(&mut reader);
    assert_eq!(ping["id"], 3);
    assert_eq!(ping["result"], json!({"status": "ok"}));
    drop(stream);
    drop(reader);
    server.shutdown();
}
