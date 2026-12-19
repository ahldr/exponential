use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpStream;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Barrier};
use std::thread;
use std::time::{Duration, Instant};

use exponential_daemon::{
    AuthToken, ChangeFeed, MethodRegistry, RetryLedger, RpcError, RpcServer, ServerConfig,
    VaultChanges,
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
fn retries_are_deduplicated_across_connections_and_attribution_reaches_handler() {
    let feed = ChangeFeed::new("run-unique-2").unwrap();
    let ledger = RetryLedger::default();
    let calls = Arc::new(AtomicUsize::new(0));
    let mut registry = MethodRegistry::new();
    feed.register(&mut registry).unwrap();
    let calls_in_handler = calls.clone();
    let handler_feed = feed.clone();
    ledger
        .register(&mut registry, "task.update", move |actor, command| {
            calls_in_handler.fetch_add(1, Ordering::SeqCst);
            handler_feed.publish(actor, command.clone())?;
            Ok(json!({"updated":command}))
        })
        .unwrap();
    let server = server(registry);
    let mut observer = Client::connect(&server);
    let cursor = observer.call("changes.subscribe", json!({}))["result"].clone();
    let barrier = Arc::new(Barrier::new(3));
    thread::scope(|scope| {
        let mut handles = Vec::new();
        for _ in 0..2 {
            let barrier = barrier.clone();
            let server = &server;
            handles.push(scope.spawn(move || {
                let mut client = Client::connect(server);
                barrier.wait();
                client.call(
                    "task.update",
                    json!({"actor":"agent","retry_key":"key-1","command":{"id":"a"}}),
                )
            }));
        }
        barrier.wait();
        for handle in handles {
            assert_eq!(handle.join().unwrap()["result"]["updated"]["id"], "a");
        }
    });
    assert_eq!(calls.load(Ordering::SeqCst), 1);
    let changes = observer.call("changes.poll", cursor);
    assert_eq!(
        changes["result"]["events"],
        json!([{"sequence":1,"actor":"agent","change":{"id":"a"}}])
    );
    assert_eq!(
        observer.call(
            "task.update",
            json!({"actor":"other","retry_key":"key-1","command":{"id":"a"}})
        )["error"]["code"],
        -32003
    );
}

#[test]
fn ledger_retains_failures_and_rejects_new_keys_at_capacity() {
    let mut registry = MethodRegistry::new();
    let ledger = RetryLedger::default();
    let count = Arc::new(AtomicUsize::new(0));
    let calls = count.clone();
    ledger
        .register(&mut registry, "mutate", move |_, _| {
            calls.fetch_add(1, Ordering::SeqCst);
            Err(RpcError::new(-32050, "failed"))
        })
        .unwrap();
    let server = server(registry);
    let mut client = Client::connect(&server);
    for key in 0..256 {
        assert_eq!(
            client.call(
                "mutate",
                json!({"actor":"a","retry_key":key.to_string(),"command":{}})
            )["error"]["code"],
            -32050
        );
    }
    assert_eq!(
        client.call("mutate", json!({"actor":"a","retry_key":"0","command":{}}))["error"]["code"],
        -32050
    );
    assert_eq!(
        client.call(
            "mutate",
            json!({"actor":"a","retry_key":"extra","command":{}})
        )["error"]["code"],
        -32004
    );
    assert_eq!(count.load(Ordering::SeqCst), 256);
}

#[test]
fn oversized_outcome_is_retained_without_reexecution() {
    let mut registry = MethodRegistry::new();
    let calls = Arc::new(AtomicUsize::new(0));
    let count = calls.clone();
    RetryLedger::default()
        .register(&mut registry, "mutate", move |_, _| {
            count.fetch_add(1, Ordering::SeqCst);
            Ok(json!("x".repeat(65537)))
        })
        .unwrap();
    let server = server(registry);
    let mut client = Client::connect(&server);
    for _ in 0..2 {
        assert_eq!(
            client.call(
                "mutate",
                json!({"actor":"a","retry_key":"key","command":{}})
            )["error"]["code"],
            -32007
        );
    }
    assert_eq!(calls.load(Ordering::SeqCst), 1);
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
