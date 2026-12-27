use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::os::unix::fs::{DirBuilderExt, PermissionsExt};
use std::path::PathBuf;
use std::process;
use std::sync::atomic::{AtomicBool, Ordering as AtomicOrdering};
use std::sync::{Arc, Barrier, Condvar, Mutex, mpsc};
use std::time::Duration;

use exponential_index::{Index, VaultConfig};
use exponential_org::FileRevision;

use super::*;
use crate::{AuthToken, MethodRegistry, RpcServer, ServerConfig, UNAUTHORIZED};

const BEFORE: &str = "#+TITLE: Fixture\r\n* TODO Before :tag:\r\n:PROPERTIES:\r\n:ID: task\r\n:END:\r\n#+BEGIN_SRC sh\r\n# leave untouched\r\n#+END_SRC\r\n";
const AFTER: &str = "#+TITLE: Fixture\r\n* TODO After :tag:\r\n:PROPERTIES:\r\n:ID: task\r\n:END:\r\n#+BEGIN_SRC sh\r\n# leave untouched\r\n#+END_SRC\r\n";

struct Vault(PathBuf);

impl Vault {
    fn new(name: &str) -> Self {
        let mount = std::env::temp_dir().join(format!("exp-rpc-{}-{name}", process::id()));
        fs::DirBuilder::new().mode(0o700).create(&mount).unwrap();
        let vault = Self(mount);
        fs::create_dir(vault.0.join("org")).unwrap();
        fs::DirBuilder::new()
            .mode(0o700)
            .create(vault.0.join("state"))
            .unwrap();
        fs::write(vault.source(), BEFORE).unwrap();
        vault
    }

    fn source(&self) -> PathBuf {
        self.0.join("org/tasks.org")
    }

    fn vault(&self) -> PathBuf {
        self.0.join("org")
    }

    fn write(&self, relative: &str, contents: &str) {
        fs::write(self.vault().join(relative), contents).unwrap();
    }

    fn revision(&self, relative: &str) -> String {
        let bytes = fs::read(self.vault().join(relative)).unwrap();
        FileRevision::from_bytes(&bytes).to_string()
    }

    fn service(&self) -> VaultMutations {
        VaultMutations::open(
            &self.0.join("org"),
            &self.0.join("state"),
            ChangeFeed::new("test").unwrap(),
        )
        .unwrap()
    }

    fn server(&self) -> RpcServer {
        let mut registry = MethodRegistry::new();
        let service = self.service();
        service.feed.register(&mut registry).unwrap();
        service.register(&mut registry).unwrap();
        RpcServer::bind(
            ServerConfig::new(
                "127.0.0.1:0".parse().unwrap(),
                AuthToken::new("secret").unwrap(),
            ),
            registry,
        )
        .unwrap()
    }
}

impl Drop for Vault {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn web_server(vault: &Vault) -> (crate::WebServer, String) {
    let service = vault.service();
    let mut registry = MethodRegistry::new();
    service.feed.register(&mut registry).unwrap();
    service.register(&mut registry).unwrap();
    let token = crate::WebToken::generate().unwrap();
    let secret = token.expose().to_owned();
    let server = crate::WebServer::bind("127.0.0.1:0".parse().unwrap(), token, registry).unwrap();
    (server, secret)
}

fn http_edit(addr: SocketAddr, token: &str, method: &str, params: Value) -> Value {
    let body = json!({
        "jsonrpc": "2.0",
        "method": method,
        "params": params,
        "id": 1,
    })
    .to_string();
    let mut stream = TcpStream::connect(addr).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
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

fn request(scope: String) -> EditTitleRequest {
    EditTitleRequest {
        retry_scope: scope,
        retry_key: "edit-1".into(),
        id: "task".into(),
        expected_revision: FileRevision::from_bytes(BEFORE.as_bytes()).to_string(),
        title: "After".into(),
        actor_label: Some("Alice".into()),
    }
}

fn connect(server: &RpcServer) -> BufReader<TcpStream> {
    let stream = TcpStream::connect(server.local_addr()).unwrap();
    stream
        .set_read_timeout(Some(Duration::from_secs(3)))
        .unwrap();
    BufReader::new(stream)
}

fn rpc(method: &str, params: Value, id: u64) -> Value {
    json!({ "jsonrpc": "2.0", "method": method, "params": params, "id": id })
}

fn send(client: &mut BufReader<TcpStream>, request: Value) -> Value {
    writeln!(client.get_mut(), "{request}").unwrap();
    let mut line = String::new();
    client.read_line(&mut line).unwrap();
    serde_json::from_str(&line).unwrap()
}

fn authenticate(client: &mut BufReader<TcpStream>) {
    assert_eq!(
        send(
            client,
            rpc("auth.authenticate", json!({"token":"secret"}), 0)
        )["result"]["authenticated"],
        true
    );
}

#[derive(Clone)]
struct BatchCheckpoint {
    root: PathBuf,
    entered: Arc<(Mutex<bool>, Condvar)>,
    release: Arc<(Mutex<bool>, Condvar)>,
}

static BATCH_CHECKPOINT: Mutex<Option<BatchCheckpoint>> = Mutex::new(None);

static POISON_HISTORY_AFTER_WRITE: AtomicBool = AtomicBool::new(false);

pub(super) fn after_history_write(service: &VaultMutations) {
    if !POISON_HISTORY_AFTER_WRITE.swap(false, AtomicOrdering::SeqCst) {
        return;
    }
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        let _guard = service.history.lock().unwrap();
        panic!("poison history after write");
    }));
}

pub(super) fn after_batch_item(vault: &exponential_index::VaultConfig, index: usize) {
    let checkpoint = BATCH_CHECKPOINT.lock().ok().and_then(|guard| guard.clone());
    let Some(checkpoint) = checkpoint else {
        return;
    };
    if index != 0 || vault.root() != checkpoint.root {
        return;
    }
    let (entered_lock, entered_cv) = &*checkpoint.entered;
    *entered_lock.lock().unwrap() = true;
    entered_cv.notify_all();
    let (release_lock, release_cv) = &*checkpoint.release;
    let mut released = release_lock.lock().unwrap();
    while !*released {
        released = release_cv.wait(released).unwrap();
    }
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
            process::exit(0);
        }
        Err(_) => process::exit(1),
    }
}

fn lock_probe(path: &Path) -> Option<i32> {
    process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", "mutation::tests::lock_probe_child"])
        .env("EXP_LOCK_PROBE_PATH", path)
        .output()
        .unwrap()
        .status
        .code()
}

#[test]
fn batch_apply_holds_writer_ownership_across_all_items() {
    let vault = Vault::new("batch-ownership");
    let a_before = "* TODO A\n:PROPERTIES:\n:ID: a\n:END:\n";
    let b_before = "* TODO B\n:PROPERTIES:\n:ID: b\n:END:\n";
    let c_before = "* TODO C\n:PROPERTIES:\n:ID: c\n:END:\n";
    vault.write("a.org", a_before);
    vault.write("b.org", b_before);
    vault.write("c.org", c_before);
    let canonical_vault = fs::canonicalize(vault.vault()).unwrap();
    let canonical_state = fs::canonicalize(vault.0.join("state")).unwrap();
    let service = Arc::new(vault.service());
    let scope = service.scope.clone();
    let checkpoint = BatchCheckpoint {
        root: canonical_vault.clone(),
        entered: Arc::new((Mutex::new(false), Condvar::new())),
        release: Arc::new((Mutex::new(false), Condvar::new())),
    };
    *BATCH_CHECKPOINT.lock().unwrap() = Some(checkpoint.clone());
    let entered = Arc::clone(&checkpoint.entered);
    let release = Arc::clone(&checkpoint.release);
    let params = json!({
        "retry_scope": scope,
        "retry_key": "batch-ownership-1",
        "items": [
            {
                "method": "node.set_priority",
                "params": {
                    "id": "a",
                    "priority": "high",
                    "expected_revisions": {"a.org": vault.revision("a.org")},
                },
            },
            {
                "method": "node.set_priority",
                "params": {
                    "id": "b",
                    "priority": "low",
                    "expected_revisions": {"b.org": vault.revision("b.org")},
                },
            },
        ],
    });
    let batch = {
        let service = Arc::clone(&service);
        std::thread::spawn(move || service.batch_apply(Some(params)))
    };
    {
        let (lock, cv) = &*entered;
        let mut ready = lock.lock().unwrap();
        while !*ready {
            let (next, timeout) = cv.wait_timeout(ready, Duration::from_secs(5)).unwrap();
            ready = next;
            if timeout.timed_out() && !*ready {
                drop(ready);
                let (lock, cv) = &*release;
                *lock.lock().unwrap() = true;
                cv.notify_all();
                *BATCH_CHECKPOINT.lock().unwrap() = None;
                panic!("batch never reached the post-item checkpoint");
            }
        }
    }
    let (done_tx, done_rx) = mpsc::channel();
    let external = {
        let c = canonical_vault.join("c.org");
        let worker_vault = canonical_vault.clone();
        let worker_state = canonical_state.clone();
        let revision = FileRevision::from_bytes(c_before.as_bytes());
        std::thread::spawn(move || {
            let coordinator = WriteCoordinator::new(&worker_state).with_vault_root(&worker_vault);
            let result = coordinator.write_durable_with_metadata_guard(
                &c,
                revision,
                b"* TODO C external\n:PROPERTIES:\n:ID: c\n:END:\n",
            );
            done_tx.send(result).unwrap();
        })
    };
    let gate = canonical_state.join("move-gate.lock");
    assert_eq!(
        lock_probe(&gate),
        Some(1),
        "batch did not hold writer gate at post-item checkpoint"
    );
    let c_during = fs::read_to_string(canonical_vault.join("c.org")).unwrap();
    {
        let (lock, cv) = &*release;
        *lock.lock().unwrap() = true;
        cv.notify_all();
    }
    *BATCH_CHECKPOINT.lock().unwrap() = None;
    let external_result = done_rx
        .recv_timeout(Duration::from_secs(5))
        .expect("external writer did not finish after batch released");
    external.join().unwrap();
    let batch_result = batch.join().unwrap();
    assert_eq!(c_during, c_before);
    assert_eq!(
        lock_probe(&gate),
        Some(0),
        "batch left writer gate locked after completion"
    );
    let batch = batch_result.unwrap();
    assert_eq!(batch["changed"], true);
    assert_eq!(batch["results"][0]["status"], "applied");
    assert_eq!(batch["results"][1]["status"], "applied");
    external_result.unwrap();
    assert_eq!(
        fs::read_to_string(canonical_vault.join("a.org")).unwrap(),
        a_before.replace("TODO A", "TODO [#A] A")
    );
    assert_eq!(
        fs::read_to_string(canonical_vault.join("b.org")).unwrap(),
        b_before.replace("TODO B", "TODO [#C] B")
    );
    assert_eq!(
        fs::read_to_string(canonical_vault.join("c.org")).unwrap(),
        "* TODO C external\n:PROPERTIES:\n:ID: c\n:END:\n"
    );
    assert!(!canonical_state.join("write.journal").exists());
}

#[test]
fn authenticated_batch_returns_independent_receipts_and_replays_after_restart() {
    let vault = Vault::new("batch");
    let server = vault.server();
    let mut client = connect(&server);
    assert_eq!(
        send(&mut client, rpc(RETRY_SCOPE, json!({}), 1))["error"]["code"],
        UNAUTHORIZED
    );
    authenticate(&mut client);
    let scope = send(&mut client, rpc(RETRY_SCOPE, json!({}), 2))["result"]["retry_scope"]
        .as_str()
        .unwrap()
        .to_owned();
    let params = json!(request(scope.clone()));
    let mut unauthenticated = connect(&server);
    assert_eq!(
        send(
            &mut unauthenticated,
            rpc("auth.authenticate", json!({"token":"wrong"}), 1)
        )["error"]["code"],
        UNAUTHORIZED
    );
    assert_eq!(
        send(&mut unauthenticated, rpc(EDIT_TITLE, params.clone(), 2))["error"]["code"],
        UNAUTHORIZED
    );
    assert_eq!(fs::read_to_string(vault.source()).unwrap(), BEFORE);
    let cursor = send(&mut client, rpc("changes.subscribe", json!({}), 3))["result"].clone();
    let mut mismatched = params.clone();
    mismatched["actor_label"] = json!("Bob");
    let mut stale = params.clone();
    stale["retry_key"] = json!("edit-2");
    let batch = send(
        &mut client,
        json!([
            rpc(EDIT_TITLE, params.clone(), 10),
            rpc(EDIT_TITLE, stale.clone(), 11),
            rpc(EDIT_TITLE, mismatched, 12),
            rpc(EDIT_TITLE, params.clone(), 13),
        ]),
    );
    let expected = json!({
        "path": "tasks.org", "id": "task", "changed": true,
        "revision": FileRevision::from_bytes(AFTER.as_bytes()).to_string(),
        "files": [{
            "path": "tasks.org",
            "before_revision": FileRevision::from_bytes(BEFORE.as_bytes()).to_string(),
            "after_revision": FileRevision::from_bytes(AFTER.as_bytes()).to_string(),
            "changed": true,
        }],
        "undo_token": "undo-1",
        "actor": "shared-rpc-credential", "actor_label": "Alice",
    });
    assert_eq!(batch[0]["result"], expected, "{batch}");
    assert_eq!(batch[1]["error"]["code"], REVISION_CONFLICT);
    assert_eq!(batch[2]["error"]["code"], RETRY_CONFLICT);
    assert_eq!(batch[3]["id"], 13);
    assert_eq!(batch[3]["result"], expected);
    assert_eq!(
        send(&mut client, rpc("changes.poll", cursor, 14))["result"]["events"],
        json!([
            {"sequence":1,"actor":"shared-rpc-credential","change":{"kind":"vault.invalidated","actor_label":"Alice"}}
        ])
    );
    let on_disk = fs::read_to_string(vault.source()).unwrap();
    assert_eq!(on_disk, AFTER);
    let index = Index::from_files([("tasks.org", on_disk.as_str())]).unwrap();
    assert_eq!(index.nodes_by_id("task").unwrap()[0].title, "After");

    drop(client);
    drop(unauthenticated);
    server.shutdown();
    fs::write(vault.source(), BEFORE).unwrap();

    let restarted = vault.server();
    let mut client = connect(&restarted);
    authenticate(&mut client);
    let cursor = send(&mut client, rpc("changes.subscribe", json!({}), 1))["result"].clone();
    assert_eq!(
        send(&mut client, rpc(EDIT_TITLE, params, 2))["result"],
        expected
    );
    assert_eq!(
        send(&mut client, rpc(EDIT_TITLE, stale, 3))["error"]["code"],
        REVISION_CONFLICT
    );
    assert_eq!(
        send(&mut client, rpc("changes.poll", cursor, 4))["result"]["events"],
        json!([])
    );
    assert_eq!(fs::read_to_string(vault.source()).unwrap(), BEFORE);
}

#[test]
fn ambiguous_target_and_pending_move_preserve_external_bytes() {
    let vault = Vault::new("conflicts");
    let service = vault.service();
    let duplicate = vault.0.join("org/duplicate.org");
    fs::write(&duplicate, BEFORE).unwrap();
    assert_eq!(
        service
            .edit_title(request(service.scope.clone()))
            .unwrap_err()
            .code,
        REVISION_CONFLICT
    );
    assert_eq!(fs::read_to_string(&duplicate).unwrap(), BEFORE);
    fs::remove_file(duplicate).unwrap();
    let journal = vault.0.join("state/move.journal");
    fs::write(&journal, b"preserve").unwrap();
    let mut retry = request(service.scope.clone());
    retry.retry_key = "edit-2".into();
    assert_eq!(
        service.edit_title(retry).unwrap_err().code,
        REVISION_CONFLICT
    );
    assert_eq!(fs::read_to_string(vault.source()).unwrap(), BEFORE);
    assert_eq!(fs::read(journal).unwrap(), b"preserve");
    fs::remove_file(vault.0.join("state/move.journal")).unwrap();
    let conflicted = format!("{BEFORE}<<<<<<< HEAD\n=======\n>>>>>>> other\n");
    fs::write(vault.source(), &conflicted).unwrap();
    let mut marked = request(service.scope.clone());
    marked.retry_key = "edit-3".into();
    marked.expected_revision = FileRevision::from_bytes(conflicted.as_bytes()).to_string();
    assert_eq!(
        service.edit_title(marked).unwrap_err().code,
        REVISION_CONFLICT
    );
}

#[test]
fn noop_edit_emits_no_event_and_validation_error_does_not_consume_key() {
    let vault = Vault::new("noop-and-validation");
    let server = vault.server();
    let mut client = connect(&server);
    authenticate(&mut client);
    let scope = send(&mut client, rpc(RETRY_SCOPE, json!({}), 1))["result"]["retry_scope"]
        .as_str()
        .unwrap()
        .to_owned();
    let cursor = send(&mut client, rpc("changes.subscribe", json!({}), 2))["result"].clone();

    let mut invalid = request(scope.clone());
    invalid.title = "Bad\nTitle".into();
    assert_eq!(
        send(&mut client, rpc(EDIT_TITLE, json!(invalid), 3))["error"]["code"],
        crate::INVALID_PARAMS
    );

    use std::os::unix::fs::MetadataExt;
    let before_metadata = fs::metadata(vault.source()).unwrap();
    let mut noop = request(scope);
    noop.title = "Before".into();
    let result = send(&mut client, rpc(EDIT_TITLE, json!(noop), 4))["result"].clone();
    assert_eq!(result["changed"], false);
    let after_metadata = fs::metadata(vault.source()).unwrap();
    assert_eq!(before_metadata.ino(), after_metadata.ino());
    assert_eq!(before_metadata.mtime(), after_metadata.mtime());
    assert_eq!(before_metadata.mtime_nsec(), after_metadata.mtime_nsec());
    assert_eq!(
        send(&mut client, rpc("changes.poll", cursor, 5))["result"]["events"],
        json!([])
    );
}

#[test]
fn open_requires_private_coordination_outside_vault_and_one_instance() {
    let vault = Vault::new("open-guards");
    let org = vault.0.join("org");
    let feed = || ChangeFeed::new("guard").unwrap();

    let inside = org.join("state");
    fs::DirBuilder::new().mode(0o700).create(&inside).unwrap();
    assert!(VaultMutations::open(&org, &inside, feed()).is_err());
    fs::remove_dir(&inside).unwrap();

    let loose = vault.0.join("loose");
    fs::DirBuilder::new().mode(0o700).create(&loose).unwrap();
    fs::set_permissions(&loose, fs::Permissions::from_mode(0o755)).unwrap();
    assert!(VaultMutations::open(&org, &loose, feed()).is_err());

    let active = vault.service();
    assert!(VaultMutations::open(&org, &vault.0.join("state"), feed()).is_err());
    drop(active);
    assert!(VaultMutations::open(&org, &vault.0.join("state"), feed()).is_ok());
}

#[test]
fn invalid_parameters_do_not_consume_retry_key() {
    let vault = Vault::new("validation");
    let service = vault.service();
    let invalid = [
        {
            let mut request = request(service.scope.clone());
            request.title = " After ".into();
            request
        },
        {
            let mut request = request(service.scope.clone());
            request.title = "After\0bad".into();
            request
        },
        {
            let mut request = request(service.scope.clone());
            request.actor_label = Some("Alice\nBob".into());
            request
        },
        {
            let mut request = request(service.scope.clone());
            request.expected_revision = "not-a-revision".into();
            request
        },
        {
            let mut request = request(service.scope.clone());
            request.id = " task".into();
            request
        },
        {
            let mut request = request(service.scope.clone());
            request.retry_key = "edit\n1".into();
            request
        },
        {
            let mut request = request(service.scope.clone());
            request.retry_scope = " ".into();
            request
        },
        {
            let mut request = request(service.scope.clone());
            request.retry_scope = "scope\ncontrol".into();
            request
        },
        {
            let mut request = request(service.scope.clone());
            request.retry_scope = "x".repeat(257);
            request
        },
    ];
    for request in invalid {
        assert_eq!(
            service.edit_title(request).unwrap_err().code,
            crate::INVALID_PARAMS
        );
    }
    assert_eq!(
        service.edit_title(request(service.scope.clone())).unwrap()["changed"],
        true
    );
}

#[test]
fn vault_state_conflicts_return_revision_conflict() {
    let vault = Vault::new("state-conflict");
    let service = vault.service();

    let bad_utf8 = vault.0.join("org/bad.org");
    fs::write(&bad_utf8, [0xff, b'\n']).unwrap();
    let mut non_utf8 = request(service.scope.clone());
    non_utf8.retry_key = "non-utf8".into();
    assert_eq!(
        service.edit_title(non_utf8).unwrap_err().code,
        REVISION_CONFLICT
    );
    fs::remove_file(bad_utf8).unwrap();

    fs::hard_link(vault.source(), vault.0.join("outside.org")).unwrap();
    let mut hard_link = request(service.scope.clone());
    hard_link.retry_key = "hard-link".into();
    assert_eq!(
        service.edit_title(hard_link).unwrap_err().code,
        REVISION_CONFLICT
    );
    assert_eq!(fs::read_to_string(vault.source()).unwrap(), BEFORE);
}

#[test]
fn concurrent_edits_with_distinct_keys_serialize_under_coordination() {
    let vault = Vault::new("concurrent");
    let service = Arc::new(vault.service());
    let barrier = Arc::new(Barrier::new(2));
    let handles: Vec<_> = (0..2)
        .map(|index| {
            let service = Arc::clone(&service);
            let barrier = Arc::clone(&barrier);
            std::thread::spawn(move || {
                let mut request = request(service.scope.clone());
                request.retry_key = format!("concurrent-{index}");
                request.title = format!("After-{index}");
                barrier.wait();
                service.edit_title(request)
            })
        })
        .collect();
    let outcomes: Vec<_> = handles
        .into_iter()
        .map(|handle| handle.join().unwrap())
        .collect();
    let successes = outcomes.iter().filter(|outcome| outcome.is_ok()).count();
    let conflicts = outcomes
        .iter()
        .filter(|outcome| matches!(outcome, Err(error) if error.code == REVISION_CONFLICT))
        .count();
    assert_eq!((successes, conflicts), (1, 1));
}

#[test]
fn shared_command_cache_revalidates_external_content_and_writes_nothing_on_preview() {
    let vault = Vault::new("command-cache-external");
    let original = "* TODO [#B] Alpha :tag:\n:PROPERTIES:\n:ID: task\n:END:\n";
    let external = "* TODO [#B] Bravo :tag:\n:PROPERTIES:\n:ID: task\n:END:\n";
    assert_eq!(original.len(), external.len());
    vault.write("tasks.org", original);
    let service = vault.service();
    let config = VaultConfig::new(fs::canonicalize(vault.vault()).unwrap());
    let original_revision = FileRevision::from_bytes(original.as_bytes()).to_string();
    let preview_params = json!({
        "command": "node.set_priority",
        "params": {
            "id": "task",
            "priority": "high",
            "expected_revisions": {"tasks.org": original_revision},
        },
    });
    let preview = service.preview(Some(preview_params.clone())).unwrap();
    let spec = exponential_commands::parse_spec(
        "node.set_priority",
        Some(preview_params["params"].clone()),
    )
    .unwrap();
    assert_eq!(
        preview,
        exponential_commands::preview(&config, &spec).unwrap()
    );
    assert_eq!(
        service.preview(Some(preview_params.clone())).unwrap(),
        preview
    );
    assert_eq!(
        fs::read_to_string(vault.vault().join("tasks.org")).unwrap(),
        original
    );

    let path = vault.vault().join("tasks.org");
    let modified = fs::metadata(&path).unwrap().modified().unwrap();
    fs::write(&path, external).unwrap();
    fs::OpenOptions::new()
        .write(true)
        .open(&path)
        .unwrap()
        .set_modified(modified)
        .unwrap();
    let stale = service
        .preview(Some(preview_params))
        .expect_err("cached snapshot must not hide an external content edit");
    assert_eq!(stale.code, REVISION_CONFLICT);
    let stale_apply = service
        .apply_command(
            "node.set_priority",
            Some(json!({
                "retry_scope": service.scope.clone(),
                "retry_key": "stale-after-external-edit",
                "id": "task",
                "priority": "high",
                "expected_revisions": {"tasks.org": original_revision},
            })),
        )
        .expect_err("cached snapshot must not let a stale apply overwrite external bytes");
    assert_eq!(stale_apply.code, REVISION_CONFLICT);
    assert_eq!(fs::read_to_string(&path).unwrap(), external);
    let external_revision = FileRevision::from_bytes(external.as_bytes()).to_string();
    let fresh = service
        .preview(Some(json!({
            "command": "node.set_priority",
            "params": {
                "id": "task",
                "priority": "high",
                "expected_revisions": {"tasks.org": external_revision},
            },
        })))
        .unwrap();
    let fresh_spec = exponential_commands::parse_spec(
        "node.set_priority",
        Some(json!({
            "id": "task",
            "priority": "high",
            "expected_revisions": {"tasks.org": external_revision},
        })),
    )
    .unwrap();
    assert_eq!(
        fresh,
        exponential_commands::preview(&config, &fresh_spec).unwrap()
    );
    assert_eq!(
        fresh["files"][0]["hunks"][0]["before"],
        json!("* TODO [#B] Bravo :tag:\n")
    );
    assert_eq!(fs::read_to_string(&path).unwrap(), external);
}

#[test]
fn concurrent_previews_and_command_apply_share_cache_without_stale_results() {
    let vault = Vault::new("command-cache-concurrent");
    let original = "* TODO [#B] Alpha :tag:\n:PROPERTIES:\n:ID: task\n:END:\n";
    vault.write("tasks.org", original);
    let service = Arc::new(vault.service());
    let scope = service.scope.clone();
    let expected = FileRevision::from_bytes(original.as_bytes()).to_string();
    let preview_params = json!({
        "command": "node.set_priority",
        "params": {
            "id": "task",
            "priority": "high",
            "expected_revisions": {"tasks.org": expected},
        },
    });
    assert_eq!(
        service.preview(Some(preview_params.clone())).unwrap()["changed"],
        true
    );
    let barrier = Arc::new(Barrier::new(5));
    let mut readers = Vec::new();
    for _ in 0..4 {
        let service = Arc::clone(&service);
        let barrier = Arc::clone(&barrier);
        let preview_params = preview_params.clone();
        readers.push(std::thread::spawn(move || {
            barrier.wait();
            for _ in 0..25 {
                match service.preview(Some(preview_params.clone())) {
                    Ok(value) => assert_eq!(value["changed"], true),
                    Err(error) => assert_eq!(error.code, REVISION_CONFLICT),
                }
            }
        }));
    }
    let apply_params = json!({
        "retry_scope": scope,
        "retry_key": "concurrent-cache-priority",
        "id": "task",
        "priority": "high",
        "expected_revisions": {"tasks.org": expected},
    });
    let applier = {
        let service = Arc::clone(&service);
        let barrier = Arc::clone(&barrier);
        std::thread::spawn(move || {
            barrier.wait();
            service.apply_command("node.set_priority", Some(apply_params))
        })
    };
    for reader in readers {
        reader.join().unwrap();
    }
    let applied = applier.join().unwrap().unwrap();
    assert_eq!(applied["changed"], true);
    let after = fs::read_to_string(vault.vault().join("tasks.org")).unwrap();
    assert_eq!(
        after,
        "* TODO [#A] Alpha :tag:\n:PROPERTIES:\n:ID: task\n:END:\n"
    );
    let replay = service
        .apply_command(
            "node.set_priority",
            Some(json!({
                "retry_scope": service.scope.clone(),
                "retry_key": "concurrent-cache-priority",
                "id": "task",
                "priority": "high",
                "expected_revisions": {"tasks.org": expected},
            })),
        )
        .unwrap();
    assert_eq!(replay, applied);
    assert_eq!(
        fs::read_to_string(vault.vault().join("tasks.org")).unwrap(),
        after
    );
    let next_revision = FileRevision::from_bytes(after.as_bytes()).to_string();
    let next_params = json!({
        "id": "task",
        "priority": "medium",
        "expected_revisions": {"tasks.org": next_revision},
    });
    let preview = service
        .preview(Some(json!({
            "command": "node.set_priority",
            "params": next_params.clone(),
        })))
        .unwrap();
    let config = VaultConfig::new(fs::canonicalize(vault.vault()).unwrap());
    let spec = exponential_commands::parse_spec("node.set_priority", Some(next_params)).unwrap();
    assert_eq!(
        preview,
        exponential_commands::preview(&config, &spec).unwrap()
    );
    assert_eq!(preview["changed"], true);
    assert_eq!(
        fs::read_to_string(vault.vault().join("tasks.org")).unwrap(),
        after
    );
}

#[test]
fn title_edit_preserves_the_rest_of_a_backlog_copy() {
    let vault = Vault::new("backlog-copy");
    let backlog = include_str!("../../../../TODO.org");
    fs::write(vault.source(), backlog).unwrap();
    let service = vault.service();
    let mut edit = request(service.scope.clone());
    edit.id = "01a28f40-cd26-7769-b37d-4fcbb59f312c".into();
    edit.expected_revision = FileRevision::from_bytes(backlog.as_bytes()).to_string();
    edit.title = "Local scripting fixture".into();
    assert_eq!(service.edit_title(edit).unwrap()["changed"], true);
    assert_eq!(
        fs::read_to_string(vault.source()).unwrap(),
        backlog.replacen(
            "\n* Local scripting service\n",
            "\n* Local scripting fixture\n",
            1
        )
    );
}

#[test]
fn replacement_ledger_fences_all_requests_from_the_lost_scope() {
    let vault = Vault::new("lost-ledger");
    let before_loss = vault.service();
    let scope = before_loss.scope.clone();
    before_loss.edit_title(request(scope.clone())).unwrap();
    drop(before_loss);
    fs::rename(
        vault.0.join("state/rpc-retries.sqlite"),
        vault.0.join("state/retained.sqlite"),
    )
    .unwrap();
    fs::write(vault.source(), BEFORE).unwrap();
    let after_loss = vault.service();
    assert_ne!(after_loss.scope, scope);
    assert_eq!(
        after_loss.edit_title(request(scope)).unwrap_err().code,
        RETRY_CONFLICT
    );
    assert_eq!(fs::read_to_string(vault.source()).unwrap(), BEFORE);
}

#[test]
fn interrupted_attempts_never_guess_from_source_bytes() {
    for (stage, initial, external) in [("reserved", BEFORE, AFTER), ("written", AFTER, BEFORE)] {
        let vault = Vault::new(stage);
        let scope = vault.service().scope.clone();
        run_until_interrupted(&vault, stage);
        assert_eq!(fs::read_to_string(vault.source()).unwrap(), initial);
        let restarted = vault.service();
        assert_eq!(
            restarted
                .edit_title(request(scope.clone()))
                .unwrap_err()
                .code,
            UNCERTAIN_OUTCOME
        );
        assert_eq!(fs::read_to_string(vault.source()).unwrap(), initial);
        fs::write(vault.source(), external).unwrap();
        assert_eq!(
            restarted.edit_title(request(scope)).unwrap_err().code,
            UNCERTAIN_OUTCOME
        );
        assert_eq!(fs::read_to_string(vault.source()).unwrap(), external);
    }
}

#[test]
fn interruption_after_receipt_returns_success_without_reapplying() {
    let vault = Vault::new("finished");
    let scope = vault.service().scope.clone();
    run_until_interrupted(&vault, "finished");
    assert_eq!(fs::read_to_string(vault.source()).unwrap(), AFTER);
    fs::write(vault.source(), BEFORE).unwrap();
    let result = vault.service().edit_title(request(scope)).unwrap();
    assert_eq!(
        result["revision"],
        FileRevision::from_bytes(AFTER.as_bytes()).to_string()
    );
    assert_eq!(result["changed"], true);
    assert_eq!(fs::read_to_string(vault.source()).unwrap(), BEFORE);
}

fn run_until_interrupted(vault: &Vault, stage: &str) {
    run_child_until_interrupted(vault, stage, "mutation::tests::interruption_child");
}

fn run_child_until_interrupted(vault: &Vault, stage: &str, test_name: &str) {
    let output = process::Command::new(std::env::current_exe().unwrap())
        .args(["--exact", test_name])
        .env("EXP_TEST_RPC_STAGE", stage)
        .env("EXP_TEST_RPC_ROOT", &vault.0)
        .output()
        .unwrap();
    assert_eq!(
        output.status.code(),
        Some(74),
        "child never reached {stage}: {} {}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
}

#[test]
fn http_interrupted_attempts_never_guess_from_source_bytes() {
    for (stage, initial, external) in [("reserved", BEFORE, AFTER), ("written", AFTER, BEFORE)] {
        let vault = Vault::new(&format!("http-{stage}"));
        let scope = vault.service().scope.clone();
        run_child_until_interrupted(&vault, stage, "mutation::tests::http_interruption_child");
        assert_eq!(fs::read_to_string(vault.source()).unwrap(), initial);
        let (restarted, token) = web_server(&vault);
        let response = http_edit(
            restarted.local_addr(),
            &token,
            EDIT_TITLE,
            json!(request(scope.clone())),
        );
        assert_eq!(response["error"]["code"], UNCERTAIN_OUTCOME);
        assert_eq!(fs::read_to_string(vault.source()).unwrap(), initial);
        fs::write(vault.source(), external).unwrap();
        let response = http_edit(
            restarted.local_addr(),
            &token,
            EDIT_TITLE,
            json!(request(scope)),
        );
        assert_eq!(response["error"]["code"], UNCERTAIN_OUTCOME);
        assert_eq!(fs::read_to_string(vault.source()).unwrap(), external);
        restarted.shutdown();
    }
}

#[test]
fn http_interruption_child() {
    let Some(root) = std::env::var_os("EXP_TEST_RPC_ROOT") else {
        return;
    };
    let service = VaultMutations::open(
        &PathBuf::from(&root).join("org"),
        &PathBuf::from(&root).join("state"),
        ChangeFeed::new("child").unwrap(),
    )
    .unwrap();
    let scope = service.scope.clone();
    let mut registry = MethodRegistry::new();
    service.feed.register(&mut registry).unwrap();
    service.register(&mut registry).unwrap();
    let token = crate::WebToken::generate().unwrap();
    let secret = token.expose().to_owned();
    let server = crate::WebServer::bind("127.0.0.1:0".parse().unwrap(), token, registry).unwrap();
    let _ = http_edit(
        server.local_addr(),
        &secret,
        EDIT_TITLE,
        json!(request(scope)),
    );
    panic!("expected abrupt process exit");
}

#[test]
fn interruption_child() {
    let Some(root) = std::env::var_os("EXP_TEST_RPC_ROOT") else {
        return;
    };
    let service = VaultMutations::open(
        &PathBuf::from(&root).join("org"),
        &PathBuf::from(&root).join("state"),
        ChangeFeed::new("child").unwrap(),
    )
    .unwrap();
    service.edit_title(request(service.scope.clone())).unwrap();
    panic!("expected abrupt process exit");
}

pub(super) fn interrupt_at(stage: &str) {
    if std::env::var("EXP_TEST_RPC_STAGE").as_deref() == Ok(stage) {
        process::exit(74);
    }
}

fn priority_request(scope: &str, key: &str, expected: &str, priority: &str) -> Value {
    json!({
        "retry_scope": scope,
        "retry_key": key,
        "id": "task",
        "expected_revisions": { "tasks.org": expected },
        "priority": priority,
    })
}

#[test]
fn interrupted_new_command_retries_remain_uncertain_without_guessing() {
    for (stage, changed) in [("command-reserved", false), ("command-written", true)] {
        let vault = Vault::new(stage);
        let scope = vault.service().scope.clone();
        let expected = FileRevision::from_bytes(BEFORE.as_bytes()).to_string();
        let output = process::Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "mutation::tests::command_interruption_child"])
            .env("EXP_TEST_RPC_STAGE", stage)
            .env("EXP_TEST_RPC_ROOT", &vault.0)
            .output()
            .unwrap();
        assert_eq!(
            output.status.code(),
            Some(74),
            "child never reached {stage}: {} {}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        if changed {
            assert!(
                fs::read_to_string(vault.source())
                    .unwrap()
                    .contains("[#A] Before")
            );
        } else {
            assert_eq!(fs::read_to_string(vault.source()).unwrap(), BEFORE);
        }
        let external = "* TODO External\n:PROPERTIES:\n:ID: task\n:END:\n";
        fs::write(vault.source(), external).unwrap();
        let restarted = vault.service();
        let request = priority_request(&scope, "priority-1", &expected, "high");
        assert_eq!(
            restarted
                .apply_command("node.set_priority", Some(request.clone()))
                .unwrap_err()
                .code,
            UNCERTAIN_OUTCOME
        );
        assert_eq!(fs::read_to_string(vault.source()).unwrap(), external);
        assert_eq!(
            restarted
                .apply_command("node.set_priority", Some(request))
                .unwrap_err()
                .code,
            UNCERTAIN_OUTCOME
        );
        assert_eq!(fs::read_to_string(vault.source()).unwrap(), external);
    }
}

#[test]
fn command_interruption_child() {
    let Some(root) = std::env::var_os("EXP_TEST_RPC_ROOT") else {
        return;
    };
    let service = VaultMutations::open(
        &PathBuf::from(&root).join("org"),
        &PathBuf::from(&root).join("state"),
        ChangeFeed::new("child").unwrap(),
    )
    .unwrap();
    let expected = FileRevision::from_bytes(BEFORE.as_bytes()).to_string();
    let request = priority_request(&service.scope, "priority-1", &expected, "high");
    let _ = service.apply_command("node.set_priority", Some(request));
    panic!("expected abrupt process exit");
}

#[test]
fn http_command_interruptions_stay_uncertain_and_never_guess_from_bytes() {
    for (stage, changed) in [("command-reserved", false), ("command-written", true)] {
        let vault = Vault::new(&format!("http-command-{stage}"));
        let scope = vault.service().scope.clone();
        let output = process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "mutation::tests::http_command_interruption_child",
            ])
            .env("EXP_TEST_RPC_STAGE", stage)
            .env("EXP_TEST_RPC_ROOT", &vault.0)
            .output()
            .unwrap();
        assert_eq!(
            output.status.code(),
            Some(74),
            "child never reached {stage}: {} {}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        if changed {
            assert!(
                fs::read_to_string(vault.source())
                    .unwrap()
                    .contains("[#A] Before")
            );
        } else {
            assert_eq!(fs::read_to_string(vault.source()).unwrap(), BEFORE);
        }
        let external = "* TODO External\n:PROPERTIES:\n:ID: task\n:END:\n";
        fs::write(vault.source(), external).unwrap();
        let (restarted, token) = web_server(&vault);
        let expected = FileRevision::from_bytes(BEFORE.as_bytes()).to_string();
        let request = priority_request(&scope, "priority-http-1", &expected, "high");
        let response = http_edit(
            restarted.local_addr(),
            &token,
            "node.set_priority",
            json!(request),
        );
        assert_eq!(response["error"]["code"], UNCERTAIN_OUTCOME, "{response}");
        assert_eq!(fs::read_to_string(vault.source()).unwrap(), external);
        let (retried, token) = {
            drop(restarted);
            web_server(&vault)
        };
        let response = http_edit(
            retried.local_addr(),
            &token,
            "node.set_priority",
            json!(priority_request(
                &scope,
                "priority-http-1",
                &expected,
                "high"
            )),
        );
        assert_eq!(response["error"]["code"], UNCERTAIN_OUTCOME, "{response}");
        assert_eq!(fs::read_to_string(vault.source()).unwrap(), external);
        retried.shutdown();
    }
}

#[test]
fn http_command_interruption_child() {
    let Some(root) = std::env::var_os("EXP_TEST_RPC_ROOT") else {
        return;
    };
    let service = VaultMutations::open(
        &PathBuf::from(&root).join("org"),
        &PathBuf::from(&root).join("state"),
        ChangeFeed::new("child").unwrap(),
    )
    .unwrap();
    let scope = service.scope.clone();
    let mut registry = MethodRegistry::new();
    service.feed.register(&mut registry).unwrap();
    service.register(&mut registry).unwrap();
    let token = crate::WebToken::generate().unwrap();
    let secret = token.expose().to_owned();
    let server = crate::WebServer::bind("127.0.0.1:0".parse().unwrap(), token, registry).unwrap();
    let expected = FileRevision::from_bytes(BEFORE.as_bytes()).to_string();
    let _ = http_edit(
        server.local_addr(),
        &secret,
        "node.set_priority",
        json!(priority_request(
            &scope,
            "priority-http-1",
            &expected,
            "high"
        )),
    );
    panic!("expected abrupt process exit");
}

#[test]
fn new_command_finishes_receipt_once_and_replays_after_restart() {
    let vault = Vault::new("command-replay");
    let scope = vault.service().scope.clone();
    let expected = FileRevision::from_bytes(BEFORE.as_bytes()).to_string();
    let request = priority_request(&scope, "priority-replay", &expected, "high");
    let service = vault.service();
    let result = service
        .apply_command("node.set_priority", Some(request.clone()))
        .unwrap();
    assert_eq!(result["changed"], true);
    let after = fs::read_to_string(vault.source()).unwrap();
    assert!(after.contains("[#A] Before"));
    drop(service);
    let restarted = vault.service();
    let replay = restarted
        .apply_command("node.set_priority", Some(request.clone()))
        .unwrap();
    assert_eq!(replay, result);
    let mut different = request;
    different["priority"] = json!("low");
    assert_eq!(
        restarted
            .apply_command("node.set_priority", Some(different))
            .unwrap_err()
            .code,
        RETRY_CONFLICT
    );
    assert_eq!(fs::read_to_string(vault.source()).unwrap(), after);
}

#[test]
fn invalid_journal_encoding_rejects_without_pinning_retry_key() {
    let vault = Vault::new("invalid-journal");
    let bulk = vault.vault().join("bulk");
    fs::create_dir(&bulk).unwrap();
    let empty = FileRevision::from_bytes(b"");
    let files: Vec<HistoryFile> = (0..=1024)
        .map(|index| {
            let relative = format!("bulk/{index}.org");
            fs::write(vault.vault().join(&relative), b"").unwrap();
            HistoryFile {
                path: relative,
                before_bytes: Vec::new(),
                after_bytes: Vec::new(),
                before_revision: empty,
                after_revision: empty,
            }
        })
        .collect();
    let service = vault.service();
    {
        let mut history = service.history.lock().unwrap();
        assert!(history.push(files).is_some());
    }
    let request = json!({
        "retry_scope": service.scope.clone(),
        "retry_key": "bulk-undo",
    });
    let first = service
        .history_step(Some(request.clone()), true)
        .unwrap_err();
    assert_eq!(first.code, REVISION_CONFLICT);
    assert_ne!(first.code, UNCERTAIN_OUTCOME);
    assert!(!vault.0.join("state/write.journal").exists());
    assert_eq!(fs::read_dir(&bulk).unwrap().count(), 1025);
    let retried = service.history_step(Some(request), true).unwrap_err();
    assert_eq!(retried.code, REVISION_CONFLICT);
    assert_ne!(retried.code, UNCERTAIN_OUTCOME);
    assert_eq!(fs::read_dir(&bulk).unwrap().count(), 1025);
}

#[test]
fn post_write_history_lock_failure_is_uncertain_and_keeps_key_pending() {
    let vault = Vault::new("history-lock-uncertain");
    let service = vault.service();
    let scope = service.scope.clone();
    service
        .edit_title(request(scope.clone()))
        .expect("seed title edit for history");
    assert_eq!(fs::read_to_string(vault.source()).unwrap(), AFTER);
    POISON_HISTORY_AFTER_WRITE.store(true, AtomicOrdering::SeqCst);
    let params = json!({
        "retry_scope": scope,
        "retry_key": "undo-poisoned-history",
    });
    let error = service
        .history_step(Some(params.clone()), true)
        .unwrap_err();
    assert_eq!(error.code, UNCERTAIN_OUTCOME);
    assert_eq!(fs::read_to_string(vault.source()).unwrap(), BEFORE);
    let retried = service.history_step(Some(params), true).unwrap_err();
    assert_eq!(retried.code, UNCERTAIN_OUTCOME);
    assert_eq!(fs::read_to_string(vault.source()).unwrap(), BEFORE);
}

#[test]
fn net_revert_batch_preserves_prior_redo_and_uncertain_revert_publishes_feed() {
    let vault = Vault::new("net-revert-batch");
    let service = vault.service();
    let scope = service.scope.clone();
    let rev0 = vault.revision("tasks.org");

    let mut registry = MethodRegistry::new();
    service.feed.register(&mut registry).unwrap();

    service.edit_title(request(scope.clone())).unwrap();
    assert_eq!(fs::read_to_string(vault.source()).unwrap(), AFTER);
    service
        .history_step(
            Some(json!({
                "retry_scope": scope.clone(),
                "retry_key": "undo-seed",
            })),
            true,
        )
        .unwrap();
    assert_eq!(fs::read_to_string(vault.source()).unwrap(), BEFORE);

    let sub = registry
        .dispatch("changes.subscribe", None)
        .expect("subscribe");
    let stream = sub["stream"].as_str().unwrap().to_owned();
    let cursor0 = sub["cursor"].as_u64().unwrap();

    let batch_result = service
        .batch_apply(Some(json!({
            "retry_scope": scope.clone(),
            "retry_key": "batch-net-revert",
            "items": [
                {
                    "method": "node.edit_title",
                    "params": {
                        "id": "task",
                        "title": "Temp",
                        "expected_revision": rev0.clone()
                    }
                },
                {
                    "method": "node.edit_title",
                    "params": {
                        "id": "task",
                        "title": "Before",
                        "expected_revision": rev0
                    }
                }
            ]
        })))
        .unwrap();
    assert_eq!(batch_result["changed"], true);
    assert_eq!(batch_result["undo_token"], Value::Null);
    assert_eq!(fs::read_to_string(vault.source()).unwrap(), BEFORE);

    let undo_err = service
        .history_step(
            Some(json!({
                "retry_scope": scope.clone(),
                "retry_key": "undo-after-net-revert",
            })),
            true,
        )
        .unwrap_err();
    assert!(
        undo_err.message.contains("nothing to undo"),
        "{}",
        undo_err.message
    );

    let redo_ok = service
        .history_step(
            Some(json!({
                "retry_scope": scope.clone(),
                "retry_key": "redo-preserved",
            })),
            false,
        )
        .unwrap();
    assert_eq!(redo_ok["changed"], true);
    assert_eq!(fs::read_to_string(vault.source()).unwrap(), AFTER);

    let poll1 = registry
        .dispatch(
            "changes.poll",
            Some(json!({ "stream": stream.clone(), "cursor": cursor0 })),
        )
        .expect("poll after batch");
    let events1 = poll1["events"].as_array().unwrap();
    assert!(
        events1
            .iter()
            .any(|event| event["change"]["command"] == BATCH_APPLY),
        "{events1:?}"
    );
    let cursor1 = poll1["cursor"].as_u64().unwrap();

    service.record_uncertain_batch_history(
        &BatchRequest {
            retry_scope: scope,
            retry_key: "uncertain-net-revert".into(),
            actor_label: Some("test-actor".into()),
            items: Vec::new(),
        },
        Vec::new(),
        None,
        true,
    );
    let poll2 = registry
        .dispatch(
            "changes.poll",
            Some(json!({ "stream": stream, "cursor": cursor1 })),
        )
        .expect("poll after uncertain net revert");
    let events2 = poll2["events"].as_array().unwrap();
    assert_eq!(events2.len(), 1, "{events2:?}");
    assert_eq!(events2[0]["change"]["kind"], "vault.invalidated");
    assert_eq!(events2[0]["change"]["command"], BATCH_APPLY);
    assert_eq!(events2[0]["change"]["actor_label"], "test-actor");
}
