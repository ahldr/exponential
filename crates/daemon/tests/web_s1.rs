use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use exponential_daemon::{MethodRegistry, VaultViews, WebServer, WebToken};
use serde_json::{Value, json};

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

struct TempVault {
    root: PathBuf,
}

impl TempVault {
    fn new(label: &str) -> Self {
        let id = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let root =
            std::env::temp_dir().join(format!("exp-web-s1-{label}-{}-{id}", std::process::id()));
        fs::create_dir_all(&root).unwrap();
        Self { root }
    }

    fn write(&self, relative: &str, contents: &str) {
        let path = self.root.join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, contents).unwrap();
    }

    fn snapshot(&self) -> Vec<(PathBuf, Vec<u8>)> {
        fn walk(directory: &Path, files: &mut Vec<(PathBuf, Vec<u8>)>) {
            for entry in fs::read_dir(directory).unwrap() {
                let entry = entry.unwrap();
                let path = entry.path();
                let metadata = fs::symlink_metadata(&path).unwrap();
                if metadata.is_dir() {
                    walk(&path, files);
                } else if metadata.is_file() {
                    files.push((path.clone(), fs::read(&path).unwrap()));
                }
            }
        }
        let mut files = Vec::new();
        walk(&self.root, &mut files);
        files.sort_by(|left, right| left.0.cmp(&right.0));
        files
    }
}

impl Drop for TempVault {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

struct Server {
    _server: WebServer,
    token: String,
    addr: SocketAddr,
}

impl Server {
    fn from_vault(vault: &TempVault) -> Self {
        let mut registry = MethodRegistry::with_builtins();
        VaultViews::open(&vault.root, false)
            .unwrap()
            .register(&mut registry)
            .unwrap();
        let token = WebToken::generate().unwrap();
        let secret = token.expose().to_owned();
        let server = WebServer::bind("127.0.0.1:0".parse().unwrap(), token, registry).unwrap();
        let addr = server.local_addr();
        Self {
            _server: server,
            token: secret,
            addr,
        }
    }

    fn raw_bytes(&self, method: &str, path: &str, headers: &str, body: &str) -> Vec<u8> {
        let mut stream = TcpStream::connect(self.addr).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        write!(
            stream,
            "{method} {path} HTTP/1.1\r\n{headers}Content-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        let mut bytes = Vec::new();
        let mut chunk = [0u8; 4096];
        loop {
            match stream.read(&mut chunk) {
                Ok(0) => break,
                Ok(count) => bytes.extend_from_slice(&chunk[..count]),
                Err(error) if error.kind() == std::io::ErrorKind::ConnectionReset => break,
                Err(error) => panic!("cannot read response: {error}"),
            }
        }
        bytes
    }

    fn raw(&self, method: &str, path: &str, headers: &str, body: &str) -> String {
        String::from_utf8(self.raw_bytes(method, path, headers, body)).unwrap()
    }

    fn headers(&self) -> String {
        format!(
            "Host: {}\r\nOrigin: http://{}\r\nAuthorization: Bearer {}\r\nContent-Type: application/json\r\n",
            self.addr, self.addr, self.token
        )
    }

    fn call(&self, method: &str, params: Option<Value>) -> Value {
        let body = match params {
            Some(params) => json!({"jsonrpc":"2.0","method":method,"params":params,"id":1}),
            None => json!({"jsonrpc":"2.0","method":method,"id":1}),
        };
        let response = self.raw("POST", "/api", &self.headers(), &body.to_string());
        let status: u16 = response.split_whitespace().nth(1).unwrap().parse().unwrap();
        assert_eq!(status, 200, "{response}");
        let body = response.split_once("\r\n\r\n").unwrap().1;
        serde_json::from_str(body).unwrap()
    }

    fn ok(&self, method: &str, params: Option<Value>) -> Value {
        let response = self.call(method, params);
        assert!(response.get("result").is_some(), "{response}");
        response["result"].clone()
    }

    fn error(&self, method: &str, params: Option<Value>, code: i32) -> Value {
        let response = self.call(method, params);
        assert_eq!(response["error"]["code"], code, "{response}");
        response
    }
}

fn titles(response: &Value) -> Vec<String> {
    let nodes = if let Some(nodes) = response["nodes"].as_array() {
        nodes.clone()
    } else if let Some(hits) = response["hits"].as_array() {
        hits.clone()
    } else {
        response["groups"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|group| group["nodes"].as_array().unwrap().iter().cloned())
            .collect()
    };
    nodes
        .iter()
        .map(|node| node["title"].as_str().unwrap().to_owned())
        .collect()
}

const WORK: &str = "\
#+TITLE: Work
#+TODO: INBOX TODO NEXT ACTIVE WAITING SOMEDAY | DONE CANCELLED
* INBOX [#A] Triage mail :ops:
DEADLINE: <2026-12-24 Thu>
:PROPERTIES:
:ID: task-mail
:EXP_KEY: IN-1
:EFFORT: 0:45
:END:
BODY_SECRET_MAIL marker.
* TODO [#B] Plan launch :ops:
:PROPERTIES:
:ID: task-plan
:EXP_KEY: PLAN-1
:END:
Depends on: [[id:task-mail][Triage mail]]
BODY_SECRET_PLAN marker.
* DONE Finished work
:PROPERTIES:
:ID: task-done
:END:
* TODO Archived work :ops:ARCHIVE:
:PROPERTIES:
:ID: task-archived
:END:
";

const CUSTOM: &str = "\
#+TITLE: Custom
#+TODO: OPEN REVIEW | SHIPPED
* OPEN Custom open :ops:
:PROPERTIES:
:ID: task-custom
:END:
BODY_SECRET_CUSTOM
* SHIPPED Custom shipped
:PROPERTIES:
:ID: task-shipped
:END:
";

const ARCHIVED_INBOX: &str = "\
#+TITLE: Archived inbox
#+TODO: INBOX TODO | DONE CANCELLED
* INBOX Archived capture :ARCHIVE:
:PROPERTIES:
:ID: archived-inbox
:END:
";

const DUP_A: &str = "\
#+TITLE: Dup A
* TODO Duplicate first
:PROPERTIES:
:ID: dup-id
:EXP_KEY: DUP-KEY
:END:
";

const DUP_B: &str = "#+TITLE: Dup B\r\n* TODO Duplicate second\r\n:PROPERTIES:\r\n:ID: dup-id\r\n:EXP_KEY: DUP-KEY\r\n:END:\r\n";

#[test]
fn s1_shell_assets_routes_and_paged_reads_serve_temp_vault_without_writes() {
    let vault = TempVault::new("flow");
    vault.write("work.org", WORK);
    vault.write("custom.org", CUSTOM);
    vault.write("archived.org", ARCHIVED_INBOX);
    vault.write("dup-a.org", DUP_A);
    vault.write("dup-b.org", DUP_B);
    let before = vault.snapshot();
    let server = Server::from_vault(&vault);

    let shell = server.raw("GET", "/", &format!("Host: {}\r\n", server.addr), "");
    assert!(shell.starts_with("HTTP/1.1 200"));
    assert!(shell.contains("/workspace.js"));
    assert!(shell.contains("/favicon.ico"));
    assert!(shell.contains("frame-ancestors 'none'"));
    for route in [
        "/triage",
        "/my-work",
        "/inbox",
        "/tasks",
        "/list",
        "/active",
        "/backlog",
        "/board",
        "/outline",
        "/views",
        "/views/local-1",
        "/search?q=solar",
        "/settings",
        "/tasks/task-mail",
        "/keys/IN-1",
        "/tags",
        "/tags/ops",
        "/projects",
        "/archive",
    ] {
        let response = server.raw("GET", route, &format!("Host: {}\r\n", server.addr), "");
        assert!(
            response.starts_with("HTTP/1.1 200"),
            "route {route}: {}",
            response.lines().next().unwrap_or("")
        );
        assert!(response.contains("id=\"main-content\""), "route {route}");
    }
    for (path, expected, needle) in [
        ("/workspace.js", "text/javascript", "routeQuerySpec"),
        ("/workspace.js", "text/javascript", "parseRoute"),
    ] {
        let response = server.raw("GET", path, &format!("Host: {}\r\n", server.addr), "");
        assert!(response.starts_with("HTTP/1.1 200"), "{path}");
        assert!(response.contains(expected), "{path} content type");
        assert!(response.contains("no-store"), "{path} no-store");
        assert!(response.contains(needle), "{path} missing {needle}");
        for forbidden in ["http://", "https://", "innerHTML", "eval("] {
            assert!(!response.contains(forbidden), "{path} contains {forbidden}");
        }
    }
    let favicon = server.raw_bytes(
        "GET",
        "/favicon.ico",
        &format!("Host: {}\r\n", server.addr),
        "",
    );
    let favicon_headers =
        String::from_utf8_lossy(&favicon[..favicon.iter().position(|byte| *byte == 0).unwrap()]);
    assert!(favicon_headers.starts_with("HTTP/1.1 200"));
    assert!(favicon_headers.contains("image/x-icon"));
    assert!(favicon_headers.contains("no-store"));
    for unknown in ["/unknown-route", "/api", "/workspace.js/extra"] {
        let response = server.raw("GET", unknown, &format!("Host: {}\r\n", server.addr), "");
        assert!(response.starts_with("HTTP/1.1 404"), "{unknown}");
    }

    let capabilities = server.ok("system.capabilities", None);
    assert_eq!(capabilities["editing"], false);
    assert_eq!(capabilities["search"], true);
    let methods: Vec<&str> = capabilities["methods"]
        .as_array()
        .unwrap()
        .iter()
        .map(|value| value.as_str().unwrap())
        .collect();
    for method in [
        "system.capabilities",
        "view.query",
        "node.detail",
        "search.query",
        "diagnostics.list",
    ] {
        assert!(methods.contains(&method), "missing {method}");
    }

    let today = "2026-12-23";
    let snapshot = server.ok("vault.snapshot", Some(json!({"today": today})));
    let revision = snapshot["snapshot_revision"].as_str().unwrap().to_owned();
    let inbox_query = server.ok(
        "view.query",
        Some(json!({
            "query": "kind:task state:INBOX archived:false sort:priority",
            "today": today,
            "limit": 200,
        })),
    );
    assert_eq!(titles(&inbox_query), ["Triage mail"]);
    assert_eq!(inbox_query["snapshot_revision"], revision);
    assert!(!inbox_query.to_string().contains("BODY_SECRET"));

    let builtins = server.ok(
        "view.query",
        Some(json!({"view": "list", "today": today, "limit": 200})),
    );
    assert_eq!(
        titles(&builtins),
        [
            "Custom open",
            "Custom shipped",
            "Duplicate first",
            "Duplicate second",
            "Finished work",
            "Plan launch",
            "Triage mail",
        ]
    );
    for view in ["inbox", "backlog", "outline", "list", "board"] {
        let response = server.ok(
            "view.query",
            Some(json!({"view": view, "today": today, "limit": 200})),
        );
        assert_eq!(response["view"], view);
        assert_eq!(response["known_revision"], revision);
        let snapshot_view = snapshot["views"]
            .as_array()
            .unwrap()
            .iter()
            .find(|entry| entry["id"] == view)
            .unwrap();
        if view == "board" {
            let labels: Vec<&str> = response["groups"]
                .as_array()
                .unwrap()
                .iter()
                .map(|group| group["label"].as_str().unwrap())
                .collect();
            for expected in ["OPEN", "REVIEW", "SHIPPED"] {
                assert!(labels.contains(&expected), "{view} columns: {labels:?}");
            }
        }
        let expected: Vec<Value> = snapshot_view["sections"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|section| section["items"].as_array().unwrap().iter())
            .map(|index| snapshot["nodes"][index.as_u64().unwrap() as usize].clone())
            .collect();
        let nodes = response["nodes"].as_array().cloned().unwrap_or_else(|| {
            response["groups"]
                .as_array()
                .unwrap()
                .iter()
                .flat_map(|group| group["nodes"].as_array().unwrap().iter().cloned())
                .collect()
        });
        assert_eq!(nodes, expected, "built-in view {view} parity");
    }

    let active = server.ok(
        "view.query",
        Some(json!({
            "query": "kind:task archived:false filter:(state:TODO OR state:SOMEDAY OR state:NEXT OR state:ACTIVE) sort:priority",
            "today": today,
            "limit": 200,
        })),
    );
    assert_eq!(
        titles(&active),
        ["Plan launch", "Duplicate first", "Duplicate second"]
    );

    let focus = server.ok(
        "view.query",
        Some(json!({
            "query": "kind:task archived:false terminal:false filter:(NOT state:INBOX) sort:priority",
            "today": today,
            "limit": 200,
        })),
    );
    assert_eq!(
        titles(&focus),
        [
            "Plan launch",
            "Duplicate first",
            "Duplicate second",
            "Custom open",
        ]
    );

    let page_one = server.ok(
        "view.query",
        Some(json!({"view": "list", "today": today, "limit": 2})),
    );
    assert_eq!(page_one["returned"], 2);
    assert_eq!(page_one["has_more"], true);
    let cursor = page_one["next_cursor"].as_str().unwrap().to_owned();
    let page_two = server.ok(
        "view.query",
        Some(json!({"view": "list", "today": today, "limit": 2, "cursor": cursor})),
    );
    assert_eq!(page_two["offset"], 2);
    let unchanged = server.ok(
        "view.query",
        Some(json!({
            "view": "list",
            "today": today,
            "limit": 2,
            "known_revision": revision,
        })),
    );
    assert_eq!(unchanged["unchanged"], true);
    server.error(
        "view.query",
        Some(json!({"view": "list", "today": today, "cursor": "bad"})),
        -32602,
    );

    let detail = server.ok("node.detail", Some(json!({"id": "task-mail"})));
    assert_eq!(detail["node"]["title"], "Triage mail");
    assert_eq!(detail["node"]["exp_key"], "IN-1");
    assert_eq!(detail["relations"]["incoming"][0]["source_id"], "task-plan");
    assert_eq!(
        detail["relations"]["incoming"][0]["relationship"],
        "depends_on"
    );
    assert_eq!(detail["body"]["editable"], true);
    assert!(
        detail["body"]["text"]
            .as_str()
            .unwrap()
            .contains("BODY_SECRET_MAIL")
    );
    let by_key = server.ok("node.detail", Some(json!({"key": "PLAN-1"})));
    assert_eq!(by_key["node"]["id"], "task-plan");
    assert_eq!(by_key["relations"]["outgoing"][0]["target_id"], "task-mail");
    assert_eq!(by_key["body"]["editable"], false);
    assert!(by_key["body"]["text"].is_null());
    assert!(!by_key.to_string().contains("BODY_SECRET"));
    let ambiguous = server.error("node.detail", Some(json!({"id": "dup-id"})), -32010);
    let matches = ambiguous["error"]["data"]["matches"].as_array().unwrap();
    assert_eq!(matches.len(), 2);
    assert_eq!(matches[0]["path"], "dup-a.org");
    assert_eq!(matches[1]["path"], "dup-b.org");
    assert_eq!(matches[0]["line"], 2);
    assert_eq!(matches[1]["line"], 2);
    server.error("node.detail", Some(json!({"key": "DUP-KEY"})), -32010);
    server.error("node.detail", Some(json!({"id": "missing"})), -32009);
    server.error("node.detail", Some(json!({})), -32602);

    let exact = server.ok(
        "search.query",
        Some(json!({"query": "IN-1", "today": today})),
    );
    assert_eq!(exact["hits"][0]["id"], "task-mail");
    assert_eq!(exact["hits"][0]["exact"], "key");
    let archived = server.ok(
        "search.query",
        Some(json!({"query": "task-archived", "today": today})),
    );
    assert_eq!(archived["hits"][0]["archived"], true);
    let filtered = server.ok(
        "search.query",
        Some(json!({
            "query": "",
            "filters": "kind:task archived:false state:INBOX",
            "today": today,
        })),
    );
    assert_eq!(titles(&filtered), ["Triage mail"]);
    let duplicate = server.ok(
        "search.query",
        Some(json!({"query": "DUP-KEY", "today": today})),
    );
    assert_eq!(duplicate["total"], 2);
    assert!(
        duplicate["hits"]
            .as_array()
            .unwrap()
            .iter()
            .all(|hit| hit["ambiguous"] == true && hit["exact"] == "key")
    );
    server.error(
        "search.query",
        Some(json!({"query": "x".repeat(1025), "today": today})),
        -32013,
    );

    let diagnostics = server.ok("diagnostics.list", None);
    let kinds: Vec<&str> = diagnostics["diagnostics"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| entry["kind"].as_str().unwrap())
        .collect();
    assert!(kinds.contains(&"duplicate_id"), "{kinds:?}");
    assert!(kinds.contains(&"duplicate_key"), "{kinds:?}");
    assert!(
        diagnostics["diagnostics"]
            .as_array()
            .unwrap()
            .iter()
            .any(|entry| entry["path"] == "dup-b.org"
                && entry["line"].as_u64().is_some_and(|line| line >= 2))
    );

    assert_eq!(vault.snapshot(), before);

    let stale_cursor = page_one["next_cursor"].as_str().unwrap().to_owned();
    let changed = format!("{WORK}* TODO Added after\n:PROPERTIES:\n:ID: task-added\n:END:\n");
    vault.write("work.org", &changed);
    server.error(
        "view.query",
        Some(json!({"view": "list", "today": today, "limit": 2, "cursor": stale_cursor})),
        -32005,
    );
    let stale = vault.snapshot();
    assert_eq!(stale.len(), before.len());
    let edited = fs::read_to_string(vault.root.join("work.org")).unwrap();
    assert_eq!(edited, changed);
}

#[test]
fn s1_triage_excludes_archived_inbox_and_custom_terminal_states_leave_my_work() {
    let vault = TempVault::new("terminal");
    vault.write(
        "triage.org",
        "\
#+TITLE: Triage
#+TODO: INBOX TODO WAITING | DONE CANCELLED
* INBOX Live capture
:PROPERTIES:
:ID: live-inbox
:END:
* INBOX Archived capture :ARCHIVE:
:PROPERTIES:
:ID: archived-inbox
:END:
* WAITING Open waiting
:PROPERTIES:
:ID: open-waiting
:END:
* DONE Done task
:PROPERTIES:
:ID: done-task
:END:
",
    );
    vault.write(
        "custom.org",
        "\
#+TITLE: Custom terminal
#+TODO: OPEN | WAITING SHIPPED
* WAITING Terminal waiting
DEADLINE: <2026-12-23 Wed>
:PROPERTIES:
:ID: terminal-waiting
:END:
* SHIPPED Shipped task
DEADLINE: <2026-12-23 Wed>
:PROPERTIES:
:ID: shipped-task
:END:
* OPEN Open task
DEADLINE: <2026-12-23 Wed>
:PROPERTIES:
:ID: open-task
:END:
",
    );
    let before = vault.snapshot();
    let server = Server::from_vault(&vault);
    let today = "2026-12-23";

    let built_in_inbox = server.ok(
        "view.query",
        Some(json!({"view": "inbox", "today": today, "limit": 200})),
    );
    assert_eq!(titles(&built_in_inbox), ["Live capture"]);
    let explicit_inbox = server.ok(
        "view.query",
        Some(json!({
            "query": "kind:task state:INBOX archived:false",
            "today": today,
            "limit": 200,
        })),
    );
    assert_eq!(titles(&explicit_inbox), ["Live capture"]);
    let archived_inbox = server.ok(
        "view.query",
        Some(json!({
            "query": "kind:task state:INBOX archived:true",
            "today": today,
            "limit": 200,
        })),
    );
    assert_eq!(titles(&archived_inbox), ["Archived capture"]);

    let focus = server.ok(
        "view.query",
        Some(json!({
            "query": "kind:task archived:false terminal:false filter:(NOT state:INBOX) sort:priority",
            "today": today,
            "limit": 200,
        })),
    );
    let focus_titles = titles(&focus);
    assert!(
        focus_titles.contains(&"Open task".to_owned()),
        "{focus_titles:?}"
    );
    assert!(
        focus_titles.contains(&"Open waiting".to_owned()),
        "{focus_titles:?}"
    );
    for excluded in [
        "Terminal waiting",
        "Shipped task",
        "Live capture",
        "Archived capture",
        "Done task",
    ] {
        assert!(
            !focus_titles.contains(&excluded.to_owned()),
            "{excluded} leaked into {focus_titles:?}"
        );
    }

    let due = server.ok(
        "view.query",
        Some(json!({
            "query": "kind:task archived:false terminal:false filter:(deadline:today OR deadline:+7d OR scheduled:today OR scheduled:+7d)",
            "today": today,
            "limit": 200,
        })),
    );
    let due_titles = titles(&due);
    assert!(
        due_titles.contains(&"Open task".to_owned()),
        "{due_titles:?}"
    );
    assert!(
        !due_titles.contains(&"Terminal waiting".to_owned()),
        "{due_titles:?}"
    );
    assert!(
        !due_titles.contains(&"Shipped task".to_owned()),
        "{due_titles:?}"
    );

    let waiting = server.ok(
        "view.query",
        Some(json!({
            "query": "kind:task archived:false terminal:false state:WAITING",
            "today": today,
            "limit": 200,
        })),
    );
    assert_eq!(titles(&waiting), ["Open waiting"]);
    assert_eq!(vault.snapshot(), before);
}
