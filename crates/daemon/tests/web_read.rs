use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use exponential_daemon::{MethodRegistry, VaultViews, WebServer, WebToken};
use exponential_org::FileRevision;
use serde_json::{Value, json};

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

struct TempVault {
    root: PathBuf,
}

impl TempVault {
    fn new(label: &str) -> Self {
        let id = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let root =
            std::env::temp_dir().join(format!("exp-web-read-{label}-{}-{id}", std::process::id()));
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

    fn snapshot(&self) -> Vec<(PathBuf, Vec<u8>)> {
        fn walk(root: &Path, directory: &Path, files: &mut Vec<(PathBuf, Vec<u8>)>) {
            for entry in fs::read_dir(directory).unwrap() {
                let entry = entry.unwrap();
                let path = entry.path();
                let metadata = fs::symlink_metadata(&path).unwrap();
                if metadata.is_dir() {
                    walk(root, &path, files);
                } else if metadata.is_file() {
                    files.push((
                        path.strip_prefix(root).unwrap().to_owned(),
                        fs::read(&path).unwrap(),
                    ));
                }
            }
        }
        let mut files = Vec::new();
        walk(&self.root, &self.root, &mut files);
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
    fn new(registry: MethodRegistry) -> Self {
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

    fn registry(vault: &TempVault, editing: bool, coordination: Option<&Path>) -> MethodRegistry {
        let mut registry = MethodRegistry::with_builtins();
        let mut views = VaultViews::open(&vault.root, editing).unwrap();
        if let Some(directory) = coordination {
            views = views.with_coordination_dir(directory);
        }
        views.register(&mut registry).unwrap();
        registry
    }

    fn from_vault(vault: &TempVault, editing: bool, coordination: Option<&Path>) -> Self {
        Self::new(Self::registry(vault, editing, coordination))
    }

    fn raw(&self, method: &str, path: &str, headers: &str, body: &str) -> String {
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
        String::from_utf8(bytes).unwrap()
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

fn flat_titles(response: &Value) -> Vec<String> {
    response["hits"]
        .as_array()
        .unwrap_or_else(|| response["nodes"].as_array().unwrap())
        .iter()
        .map(|node| node["title"].as_str().unwrap().to_owned())
        .collect()
}

fn all_view_nodes(response: &Value) -> Vec<Value> {
    if response["grouped"] == true {
        response["groups"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|group| group["nodes"].as_array().unwrap().iter().cloned())
            .collect()
    } else {
        response["nodes"].as_array().unwrap().clone()
    }
}

fn check_highlight_ranges(snippets: &Value) {
    for snippet in snippets.as_array().unwrap() {
        let text = snippet["text"].as_str().unwrap();
        for range in snippet["ranges"].as_array().unwrap() {
            let start = range["start"].as_u64().unwrap() as usize;
            let end = range["end"].as_u64().unwrap() as usize;
            assert!(start < end, "{snippet}");
            assert!(end <= text.len(), "{snippet}");
            assert!(text.is_char_boundary(start), "{snippet}");
            assert!(text.is_char_boundary(end), "{snippet}");
        }
    }
}

#[test]
fn capabilities_handshake_reports_live_methods_flags_and_limits() {
    let vault = TempVault::new("capabilities");
    vault.write("a.org", "* TODO A\n:PROPERTIES:\n:ID: a\n:END:\n");
    let mut registry = Server::registry(&vault, true, None);
    registry
        .register("node.edit_title", |_| Ok(json!({})))
        .unwrap();
    registry
        .register("mutations.retry_scope", |_| Ok(json!({})))
        .unwrap();
    registry
        .register("batch.preview", |_| Ok(json!({})))
        .unwrap();
    registry.register("undo.apply", |_| Ok(json!({}))).unwrap();
    registry
        .register("notifications.list", |_| Ok(json!({})))
        .unwrap();
    let feed = exponential_daemon::ChangeFeed::new("capabilities-feed").unwrap();
    feed.register(&mut registry).unwrap();
    let server = Server::new(registry);

    for params in [None, Some(json!({})), Some(json!([]))] {
        let result = server.ok("system.capabilities", params);
        assert_eq!(result["protocol_version"], 1);
        assert_eq!(
            result["vault"],
            vault.root.file_name().unwrap().to_str().unwrap()
        );
        assert_eq!(result["vault_id"].as_str().unwrap().len(), 64);
        assert_eq!(result["asset_version"].as_str().unwrap().len(), 64);
        assert_eq!(result["editing"], true);
        assert_eq!(result["previews"], true);
        assert_eq!(result["undo"], true);
        assert_eq!(result["notifications"], true);
        assert_eq!(result["search"], true);
        assert_eq!(result["changeFeed"], true);
        let methods: Vec<&str> = result["methods"]
            .as_array()
            .unwrap()
            .iter()
            .map(|method| method.as_str().unwrap())
            .collect();
        assert!(methods.windows(2).all(|pair| pair[0] < pair[1]));
        for expected in [
            "system.capabilities",
            "view.query",
            "node.detail",
            "search.query",
            "diagnostics.list",
            "vault.snapshot",
            "system.ping",
            "system.commands",
            "node.edit_title",
            "changes.poll",
        ] {
            assert!(
                methods.contains(&expected),
                "missing {expected}: {methods:?}"
            );
        }
        assert_eq!(result["limits"]["request_bytes"], 65_536);
        assert_eq!(result["limits"]["response_bytes"], 1_048_576);
        assert_eq!(result["limits"]["batch_requests"], 64);
        assert_eq!(result["limits"]["view_page_default"], 50);
        assert_eq!(result["limits"]["view_page_max"], 200);
        assert_eq!(result["limits"]["search_page_default"], 50);
        assert_eq!(result["limits"]["search_page_max"], 50);
        assert_eq!(result["limits"]["search_total_max"], 500);
        assert_eq!(result["limits"]["search_query_bytes"], 1024);
        assert_eq!(result["limits"]["query_bytes"], 8192);
        assert_eq!(result["limits"]["query_depth"], 16);
    }
    let invalid = server.call("system.capabilities", Some(json!({"unexpected": true})));
    assert_eq!(invalid["error"]["code"], -32602);

    let simple = Server::from_vault(&vault, false, None);
    let result = simple.ok("system.capabilities", None);
    assert_eq!(result["editing"], false);
    assert_eq!(result["previews"], false);
    assert_eq!(result["undo"], false);
    assert_eq!(result["notifications"], false);
    assert_eq!(result["changeFeed"], false);
    assert_eq!(result["search"], true);
    assert_eq!(result["vault_id"].as_str().unwrap().len(), 64);
    assert_eq!(
        result["asset_version"],
        simple.ok("system.capabilities", None)["asset_version"]
    );
}

#[test]
fn read_methods_enforce_http_boundaries_and_no_store() {
    let vault = TempVault::new("boundaries");
    vault.write("a.org", "* TODO A\n:PROPERTIES:\n:ID: a\n:END:\n");
    let server = Server::from_vault(&vault, false, None);
    let valid = server.headers();
    let body = r#"{"jsonrpc":"2.0","method":"system.capabilities","id":1}"#;
    let allowed = server.raw("POST", "/api", &valid, body);
    assert!(allowed.starts_with("HTTP/1.1 200"));
    let lowercase = allowed.to_ascii_lowercase();
    assert!(lowercase.contains("content-type: application/json"));
    assert!(lowercase.contains("cache-control: no-store"));
    assert!(!lowercase.contains("access-control-allow-origin"));

    let cases = [
        (
            valid.replace(&format!("Host: {}", server.addr), "Host: evil.example"),
            403,
        ),
        (
            valid.replace(
                &format!("Origin: http://{}", server.addr),
                "Origin: http://evil.example",
            ),
            403,
        ),
        (
            valid.replace(&format!("Origin: http://{}\r\n", server.addr), ""),
            403,
        ),
        (valid.replace("Bearer ", "Basic "), 401),
        (valid.replace(&server.token, "wrong-token"), 401),
        (valid.replace("application/json", "text/plain"), 415),
    ];
    for (headers, expected) in cases {
        let response = server.raw("POST", "/api", &headers, body);
        let status: u16 = response.split_whitespace().nth(1).unwrap().parse().unwrap();
        assert_eq!(status, expected, "{headers}: {response}");
    }
    let preflight = server.raw("OPTIONS", "/api", &valid, "");
    assert_eq!(preflight.split_whitespace().nth(1).unwrap(), "404");
    assert!(
        !preflight
            .to_ascii_lowercase()
            .contains("access-control-allow-origin")
    );
    assert_eq!(
        server
            .raw(
                "GET",
                "/../Cargo.toml",
                &format!("Host: {}\r\n", server.addr),
                ""
            )
            .split_whitespace()
            .nth(1)
            .unwrap(),
        "404"
    );
}

#[cfg(unix)]
#[test]
fn read_methods_skip_symlinked_vault_content_and_never_leak_outside_files() {
    use std::os::unix::fs::symlink;

    let vault = TempVault::new("symlink-boundary");
    let outside = TempVault::new("symlink-outside");
    outside.write(
        "secret.org",
        "* TODO Outside leak\n:PROPERTIES:\n:ID: outside-secret\n:END:\nOutsideLeakMarker\n",
    );
    vault.write(
        "real.org",
        "* TODO Real item\n:PROPERTIES:\n:ID: real-1\n:END:\nRealMarker\n",
    );
    symlink(
        outside.root.join("secret.org"),
        vault.root.join("linked.org"),
    )
    .unwrap();
    symlink(&outside.root, vault.root.join("linked-dir")).unwrap();
    let vault_before = vault.snapshot();
    let outside_before = outside.snapshot();
    let server = Server::from_vault(&vault, false, None);

    let snapshot = server.ok("vault.snapshot", Some(json!({"today": "2026-12-23"})));
    let files = snapshot["files"].as_array().unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(files[0]["path"], "real.org");
    let nodes = snapshot["nodes"].as_array().unwrap();
    assert!(
        nodes
            .iter()
            .all(|node| node["id"] != "outside-secret" && node["title"] != "Outside leak")
    );

    let leaked = server.ok(
        "search.query",
        Some(json!({"query": "outsideleakmarker", "today": "2026-12-23"})),
    );
    assert_eq!(leaked["total"], 0);
    let found = server.ok(
        "search.query",
        Some(json!({"query": "realmarker", "today": "2026-12-23"})),
    );
    assert_eq!(found["total"], 1);
    assert_eq!(found["hits"][0]["id"], "real-1");
    assert_eq!(vault.snapshot(), vault_before);
    assert_eq!(outside.snapshot(), outside_before);
}

const VIEW_WORK: &str = "\
:PROPERTIES:\n\
:ID: epic-work\n\
:EXP_TYPE: epic\n\
:END:\n\
#+TITLE: Work\n\
#+TODO: INBOX TODO NEXT ACTIVE WAITING | DONE CANCELLED\n\
* INBOX [#A] Triage mail :ops:\n\
DEADLINE: <2026-12-24 Thu>\n\
:PROPERTIES:\n\
:ID: task-mail\n\
:EXP_KEY: IN-1\n\
:END:\n\
BODY_SECRET_MAIL marker inbox.\n\
* TODO [#B] Plan launch :ops:\n\
:PROPERTIES:\n\
:ID: task-plan\n\
:EXP_KEY: PLAN-1\n\
:END:\n\
BODY_SECRET_PLAN marker.\n\
* DONE Finished :ops:\n\
:PROPERTIES:\n\
:ID: task-done\n\
:END:\n\
BODY_SECRET_DONE\n\
* TODO Archived :ops:ARCHIVE:\n\
:PROPERTIES:\n\
:ID: task-archive\n\
:END:\n\
BODY_SECRET_ARCHIVE\n\
* Plain note\n\
:PROPERTIES:\n\
:ID: note-1\n\
:EXP_TYPE: note\n\
:END:\n\
BODY_SECRET_NOTE\n";

const VIEW_EXTRA: &str = "\
#+TITLE: Extra\n\
#+TODO: OPEN REVIEW | SHIPPED\n\
* OPEN Custom open\n\
:PROPERTIES:\n\
:ID: task-custom\n\
:END:\n\
BODY_SECRET_CUSTOM\n\
* SHIPPED Custom done\n\
:PROPERTIES:\n\
:ID: task-shipped\n\
:END:\n\
* Unstated\n\
:PROPERTIES:\n\
:ID: task-unstated\n\
:EXP_TYPE: task\n\
:END:\n\
* Duplicate first\n\
:PROPERTIES:\n\
:ID: dup-id\n\
:END:\n";

const VIEW_DUP: &str = "\
#+TITLE: Duplicate file\n\
* Duplicate second\n\
:PROPERTIES:\n\
:ID: dup-id\n\
:END:\n";

#[test]
fn view_query_paginates_matches_snapshot_and_never_returns_bodies() {
    let vault = TempVault::new("view-query");
    vault.write("work.org", VIEW_WORK);
    vault.write("extra.org", VIEW_EXTRA);
    vault.write("zdup.org", VIEW_DUP);
    let before = vault.snapshot();
    let server = Server::from_vault(&vault, false, None);
    let today = "2026-12-23";
    let snapshot = server.ok("vault.snapshot", Some(json!({"today": today})));
    let snapshot_revision = snapshot["snapshot_revision"].as_str().unwrap().to_owned();

    for view_id in ["inbox", "backlog", "outline", "list", "board"] {
        let response = server.ok(
            "view.query",
            Some(json!({"view": view_id, "today": today, "limit": 200})),
        );
        assert_eq!(response["view"], view_id);
        assert_eq!(response["today"], today);
        assert_eq!(response["known_revision"], snapshot_revision);
        assert_eq!(response["snapshot_revision"], snapshot_revision);
        assert_eq!(
            response["query"],
            snapshot["views"][["inbox", "backlog", "outline", "list", "board"]
                .iter()
                .position(|id| *id == view_id)
                .unwrap()]["query"]
        );
        assert!(!response.to_string().contains("BODY_SECRET"));
        let snapshot_view = snapshot["views"]
            .as_array()
            .unwrap()
            .iter()
            .find(|view| view["id"] == view_id)
            .unwrap();
        let expected_nodes: Vec<Value> = snapshot_view["sections"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|section| section["items"].as_array().unwrap().iter())
            .map(|index| snapshot["nodes"][index.as_u64().unwrap() as usize].clone())
            .collect();
        let actual_nodes = all_view_nodes(&response);
        assert_eq!(
            actual_nodes.len() as u64,
            response["total"].as_u64().unwrap()
        );
        assert_eq!(actual_nodes, expected_nodes, "view {view_id}");
        if response["grouped"] == true {
            let labels: Vec<&str> = response["groups"]
                .as_array()
                .unwrap()
                .iter()
                .map(|group| group["label"].as_str().unwrap())
                .collect();
            let snapshot_labels: Vec<&str> = snapshot_view["sections"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|section| section["label"].as_str())
                .collect();
            assert_eq!(labels, snapshot_labels, "view {view_id}");
        }
        for file in response["files"].as_array().unwrap() {
            let path = file["path"].as_str().unwrap();
            let snapshot_file = snapshot["files"]
                .as_array()
                .unwrap()
                .iter()
                .find(|candidate| candidate["path"] == path)
                .unwrap();
            assert_eq!(file["revision"], snapshot_file["revision"]);
        }
    }

    let grouped = server.ok(
        "view.query",
        Some(json!({
            "query": "kind:task archived:false group:state sort:title",
            "today": today,
            "limit": 200,
        })),
    );
    assert_eq!(grouped["grouped"], true);
    assert_eq!(grouped["total"], 6);
    let labels: Vec<&str> = grouped["groups"]
        .as_array()
        .unwrap()
        .iter()
        .map(|group| group["label"].as_str().unwrap())
        .collect();
    assert_eq!(
        labels,
        ["DONE", "INBOX", "OPEN", "SHIPPED", "TODO", "(none)"]
    );
    let group_titles: Vec<Vec<String>> = grouped["groups"]
        .as_array()
        .unwrap()
        .iter()
        .map(flat_titles)
        .collect();
    assert_eq!(
        group_titles,
        [
            vec!["Finished"],
            vec!["Triage mail"],
            vec!["Custom open"],
            vec!["Custom done"],
            vec!["Plan launch"],
            vec!["Unstated"],
        ]
    );
    assert!(!grouped.to_string().contains("BODY_SECRET"));

    let relative = server.ok(
        "view.query",
        Some(json!({
            "query": "deadline:+1d archived:false",
            "today": today,
        })),
    );
    assert_eq!(flat_titles(&relative), ["Triage mail"]);
    let unknown_kind = server.ok(
        "view.query",
        Some(json!({"query": "kind:note archived:false", "today": today})),
    );
    assert_eq!(
        flat_titles(&unknown_kind),
        ["Duplicate first", "Duplicate second", "Plain note"]
    );

    let full = server.ok(
        "view.query",
        Some(json!({"view": "list", "today": today, "limit": 200})),
    );
    let full_titles = flat_titles(&full);
    let first = server.ok(
        "view.query",
        Some(json!({"view": "list", "today": today, "limit": 2})),
    );
    assert_eq!(first["returned"], 2);
    assert_eq!(first["has_more"], true);
    let mut paged = flat_titles(&first);
    let mut cursor = first["next_cursor"].as_str().unwrap().to_owned();
    while !cursor.is_empty() {
        let page = server.ok(
            "view.query",
            Some(json!({"view": "list", "today": today, "limit": 2, "cursor": cursor})),
        );
        paged.extend(flat_titles(&page));
        cursor = page["next_cursor"].as_str().unwrap_or("").to_owned();
        if page["has_more"] == false {
            break;
        }
    }
    assert_eq!(paged, full_titles);
    let offset_page = server.ok(
        "view.query",
        Some(json!({"view": "list", "today": today, "limit": 2, "offset": 2})),
    );
    assert_eq!(flat_titles(&offset_page), full_titles[2..4].to_vec());

    let unchanged = server.ok(
        "view.query",
        Some(json!({
            "view": "list",
            "today": today,
            "known_revision": snapshot_revision,
            "limit": 2,
        })),
    );
    assert_eq!(unchanged["unchanged"], true);
    assert_eq!(unchanged["snapshot_revision"], snapshot_revision);
    assert_eq!(unchanged["today"], today);
    for cursor in [
        "bad",
        "v1:abc:0",
        "v1:0000000000000000000000000000000000000000000000000000000000000000:not-a-number",
    ] {
        server.error(
            "view.query",
            Some(json!({
                "view": "list",
                "today": today,
                "known_revision": snapshot_revision,
                "cursor": cursor,
            })),
            -32602,
        );
    }

    let stale_cursor = first["next_cursor"].as_str().unwrap().to_owned();
    let external = format!(
        "{}* TODO Added after\n:PROPERTIES:\n:ID: task-added\n:END:\n",
        VIEW_WORK
    );
    vault.write("work.org", &external);
    let stale = server.error(
        "view.query",
        Some(json!({"view": "list", "today": today, "limit": 2, "cursor": stale_cursor})),
        -32005,
    );
    assert!(
        stale["error"]["message"]
            .as_str()
            .unwrap()
            .contains("resynchronization")
    );

    for (params, code) in [
        (json!({}), -32602),
        (json!({"view": "list", "query": "kind:task"}), -32602),
        (json!({"view": "missing"}), -32602),
        (json!({"view": "list", "limit": 0}), -32602),
        (json!({"view": "list", "limit": 201}), -32602),
        (json!({"view": "list", "today": "2026-02-29"}), -32602),
        (json!({"view": "list", "cursor": "bad"}), -32602),
        (json!({"view": "list", "cursor": "v1:abc:0"}), -32602),
        (
            json!({"view": "list", "limit": 2, "offset": 1, "cursor": "v1:abc:0"}),
            -32602,
        ),
        (json!({"query": "filter:(state:TODO OR)"}), -32602),
        (json!({"query": "group:state group:priority"}), -32602),
        (json!({"query": "a".repeat(8193)}), -32013),
    ] {
        server.error("view.query", Some(params), code);
    }
    let parse_error = server.call(
        "view.query",
        Some(json!({"query": "filter:(state:TODO OR)"})),
    );
    assert!(parse_error["error"]["data"]["start"].is_number());
    assert!(parse_error["error"]["data"]["end"].is_number());
    let after = vault.snapshot();
    assert_eq!(after.len(), before.len());
    for ((path, before_bytes), (after_path, after_bytes)) in before.iter().zip(after.iter()) {
        assert_eq!(path, after_path);
        if path != Path::new("work.org") {
            assert_eq!(before_bytes, after_bytes);
        }
    }
    assert_eq!(
        fs::read_to_string(vault.root.join("work.org")).unwrap(),
        external
    );
}

const DETAIL_SOURCE: &str = "\
#+TITLE: Tasks\n\
#+FILETAGS: :home:\n\
#+TODO: INBOX TODO NEXT ACTIVE WAITING | DONE CANCELLED\n\
* Goal\n\
:PROPERTIES:\n\
:ID: goal-1\n\
:EXP_TYPE: goal\n\
:END:\n\
* Project\n\
:PROPERTIES:\n\
:ID: proj-1\n\
:EXP_TYPE: project\n\
:END:\n\
** TODO [#A] Focus task :local:extra:\n\
SCHEDULED: <2026-12-20 Sun 09:30> DEADLINE: <2026-12-24 Thu> CLOSED: [2026-12-21 Mon 12:00]\n\
:PROPERTIES:\n\
:ID: task-focus\n\
:EXP_KEY: FOCUS-1\n\
:EXP_RANK: 0010\n\
:EXP_ENERGY: high\n\
:EFFORT: 0:45\n\
:END:\n\
SECRET_BODY_PARAGRAPH_XYZ\n\
Some prose with an inert block.\n\
- [ ] first item\n\
- [X] second item\n\
- [-] partial item\n\
Depends on: [[id:goal-1]]\n\
Related to: [[id:missing-target]]\n\
Duplicate of: [[id:dup-target]]\n\
:LOGBOOK:\n\
- State \"TODO\" from \"DONE\" [2026-12-21 Mon 12:00]\n\
- State \"ACTIVE\" from \"TODO\" [2026-12-20 Sun 10:00]\n\
CLOCK: [2026-12-20 Sun 09:30]--[2026-12-20 Sun 10:00] => 0:30\n\
:END:\n\
* DONE Duplicate target one\n\
:PROPERTIES:\n\
:ID: dup-target\n\
:END:\n\
* DONE Duplicate target two\n\
:PROPERTIES:\n\
:ID: dup-target\n\
:END:\n\
* TODO Dependent\n\
:PROPERTIES:\n\
:ID: dependent\n\
:END:\n\
Depends on: [[id:task-focus]]\n\
* TODO Key one\n\
:PROPERTIES:\n\
:ID: key-one\n\
:EXP_KEY: DUP-KEY\n\
:END:\n\
* TODO Key two\n\
:PROPERTIES:\n\
:ID: key-two\n\
:EXP_KEY: DUP-KEY\n\
:END:\n";

#[test]
fn node_detail_reports_metadata_relations_activity_and_diagnostics() {
    let vault = TempVault::new("node-detail");
    vault.write("tasks.org", DETAIL_SOURCE);
    let before = vault.snapshot();
    let server = Server::from_vault(&vault, false, None);

    for params in [json!({"id": "task-focus"}), json!({"key": "FOCUS-1"})] {
        let detail = server.ok("node.detail", Some(params));
        assert_eq!(
            detail["vault"],
            vault.root.file_name().unwrap().to_str().unwrap()
        );
        assert_eq!(detail["node"]["id"], "task-focus");
        assert_eq!(detail["node"]["title"], "Focus task");
        assert_eq!(detail["node"]["keyword"], "TODO");
        assert_eq!(detail["node"]["priority"], "A");
        assert_eq!(detail["node"]["exp_key"], "FOCUS-1");
        assert_eq!(detail["node"]["rank"], "0010");
        assert_eq!(detail["node"]["energy"], "high");
        assert_eq!(detail["node"]["tags"], json!(["home", "local", "extra"]));
        assert_eq!(detail["node"]["scheduled"], "<2026-12-20 Sun 09:30>");
        assert_eq!(detail["node"]["deadline"], "<2026-12-24 Thu>");
        assert_eq!(detail["node"]["closed"], "[2026-12-21 Mon 12:00]");
        assert_eq!(detail["local_tags"], json!(["local", "extra"]));
        assert_eq!(
            detail["file"]["revision"],
            FileRevision::from_bytes(DETAIL_SOURCE.as_bytes()).to_string()
        );
        assert_eq!(detail["file"]["path"], "tasks.org");
        assert_eq!(detail["location"]["line"], 14);
        assert_eq!(detail["location"]["path"], "tasks.org");
        let body = &detail["body"];
        let body_start = body["byte_start"].as_u64().unwrap() as usize;
        let body_end = body["byte_end"].as_u64().unwrap() as usize;
        assert!(DETAIL_SOURCE[body_start..body_end].contains("- [ ] first item"));
        assert!(
            detail
                .to_string()
                .find("SECRET_BODY_PARAGRAPH_XYZ")
                .is_none()
        );
        assert!(
            detail["body"]["line_end"].as_u64().unwrap()
                >= detail["body"]["line_start"].as_u64().unwrap()
        );
        assert!(
            detail["span"]["subtree_byte_end"].as_u64().unwrap()
                > detail["span"]["byte_end"].as_u64().unwrap()
        );

        let properties = detail["properties"].as_array().unwrap();
        let effort = properties
            .iter()
            .find(|property| property["name"] == "EFFORT")
            .unwrap();
        assert_eq!(effort["value"], "0:45");
        assert_eq!(
            &DETAIL_SOURCE[effort["byte_start"].as_u64().unwrap() as usize
                ..effort["byte_end"].as_u64().unwrap() as usize],
            ":EFFORT: 0:45"
        );
        assert_eq!(
            &DETAIL_SOURCE[effort["value_byte_start"].as_u64().unwrap() as usize
                ..effort["value_byte_end"].as_u64().unwrap() as usize],
            "0:45"
        );
        let planning: Vec<(String, String)> = detail["planning"]
            .as_array()
            .unwrap()
            .iter()
            .map(|entry| {
                (
                    entry["kind"].as_str().unwrap().to_owned(),
                    entry["timestamp"].as_str().unwrap().to_owned(),
                )
            })
            .collect();
        assert_eq!(
            planning,
            [
                ("scheduled".into(), "<2026-12-20 Sun 09:30>".into()),
                ("deadline".into(), "<2026-12-24 Thu>".into()),
                ("closed".into(), "[2026-12-21 Mon 12:00]".into()),
            ]
        );
        let checklists = detail["checklists"].as_array().unwrap();
        assert_eq!(
            checklists
                .iter()
                .map(|item| item["state"].as_str().unwrap())
                .collect::<Vec<_>>(),
            ["unchecked", "checked", "partial"]
        );
        for item in checklists {
            let marker = item["marker_byte_start"].as_u64().unwrap() as usize;
            let marker_end = item["marker_byte_end"].as_u64().unwrap() as usize;
            assert!(matches!(
                &DETAIL_SOURCE[marker..marker_end],
                "[ ]" | "[X]" | "[-]"
            ));
        }

        let outgoing = detail["relations"]["outgoing"].as_array().unwrap();
        assert_eq!(outgoing.len(), 3);
        let goal = outgoing
            .iter()
            .find(|relation| relation["target_id"] == "goal-1")
            .unwrap();
        assert_eq!(goal["relationship"], "depends_on");
        assert_eq!(goal["resolution"], "resolved");
        assert_eq!(goal["targets"].as_array().unwrap().len(), 1);
        assert_eq!(goal["targets"][0]["title"], "Goal");
        let missing = outgoing
            .iter()
            .find(|relation| relation["target_id"] == "missing-target")
            .unwrap();
        assert_eq!(missing["relationship"], "related_to");
        assert_eq!(missing["resolution"], "missing");
        assert_eq!(missing["targets"].as_array().unwrap().len(), 0);
        let ambiguous = outgoing
            .iter()
            .find(|relation| relation["target_id"] == "dup-target")
            .unwrap();
        assert_eq!(ambiguous["relationship"], "duplicate_of");
        assert_eq!(ambiguous["resolution"], "ambiguous");
        assert_eq!(ambiguous["targets"].as_array().unwrap().len(), 2);

        let incoming = detail["relations"]["incoming"].as_array().unwrap();
        assert_eq!(incoming.len(), 1);
        assert_eq!(incoming[0]["source_id"], "dependent");
        assert_eq!(incoming[0]["relationship"], "depends_on");
        assert_eq!(incoming[0]["source"]["title"], "Dependent");
        assert_eq!(incoming[0]["source_id"], "dependent");

        let activity = detail["activity"].as_array().unwrap();
        assert_eq!(activity.len(), 4);
        assert_eq!(detail["activity_recorded"], true);
        let kinds: Vec<&str> = activity
            .iter()
            .map(|entry| entry["kind"].as_str().unwrap())
            .collect();
        assert!(kinds.contains(&"state_log"));
        assert!(kinds.contains(&"clock"));
        assert!(kinds.contains(&"closed"));
        for entry in activity {
            let timestamp = entry["timestamp"].as_str().unwrap();
            assert!(!timestamp.is_empty());
            let line = entry["line"].as_u64().unwrap() as usize;
            assert!(line >= 1);
        }
        let diagnostics = detail["diagnostics"].as_array().unwrap();
        assert!(
            diagnostics
                .iter()
                .any(|diagnostic| diagnostic["kind"] == "duplicate_id")
        );
        assert!(
            diagnostics
                .iter()
                .any(|diagnostic| diagnostic["kind"] == "duplicate_key")
        );
    }

    let quiet = server.ok("node.detail", Some(json!({"id": "goal-1"})));
    assert_eq!(quiet["activity"], json!([]));
    assert_eq!(quiet["activity_recorded"], false);

    let missing = server.error("node.detail", Some(json!({"id": "missing"})), -32009);
    assert_eq!(missing["error"]["data"]["kind"], "id");
    let missing_key = server.error("node.detail", Some(json!({"key": "NOPE"})), -32009);
    assert_eq!(missing_key["error"]["data"]["kind"], "key");

    let duplicate_id = server.error("node.detail", Some(json!({"id": "dup-target"})), -32010);
    let matches = duplicate_id["error"]["data"]["matches"].as_array().unwrap();
    assert_eq!(matches.len(), 2);
    assert!(
        matches
            .iter()
            .all(|location| location["path"] == "tasks.org")
    );
    assert!(
        duplicate_id["error"]["message"]
            .as_str()
            .unwrap()
            .contains("ambiguous node id")
    );
    let duplicate_key = server.error("node.detail", Some(json!({"key": "DUP-KEY"})), -32010);
    assert_eq!(
        duplicate_key["error"]["data"]["matches"]
            .as_array()
            .unwrap()
            .len(),
        2
    );

    for params in [
        json!({}),
        json!({"id": "task-focus", "key": "FOCUS-1"}),
        json!({"id": ""}),
        json!({"id": " task-focus"}),
        json!({"id": "a".repeat(257)}),
        json!({"id": "task-focus", "unexpected": true}),
    ] {
        server.error("node.detail", Some(params), -32602);
    }
    assert_eq!(vault.snapshot(), before);
}

const SEARCH_MAIN: &str = "\
#+TITLE: Search\n\
#+TODO: INBOX TODO NEXT ACTIVE WAITING SOMEDAY | DONE CANCELLED\n\
* NEXT [#A] Active solar guide :energy:\n\
:PROPERTIES:\n\
:ID: task-active\n\
:EXP_KEY: SOL-1\n\
:END:\n\
Guide to solar panels and battery storage with Café and <script>alert(1)</script> snippet.\n\
* INBOX Triage solar mail\n\
:PROPERTIES:\n\
:ID: task-inbox\n\
:EXP_KEY: SOL-2\n\
:END:\n\
Mentions solar panels briefly.\n\
* WAITING Waiting solar\n\
:PROPERTIES:\n\
:ID: task-waiting\n\
:END:\n\
Waiting on solar quote.\n\
* DONE Finished solar\n\
:PROPERTIES:\n\
:ID: task-done\n\
:END:\n\
Done solar.\n\
* TODO Archived solar :ARCHIVE:\n\
:PROPERTIES:\n\
:ID: task-archived\n\
:EXP_KEY: ARC-1\n\
:END:\n\
Archived solar copy.\n\
* Plain note\n\
:PROPERTIES:\n\
:ID: note-solar\n\
:EXP_TYPE: note\n\
:END:\n\
Solar note body.\n\
* TODO Key one\n\
:PROPERTIES:\n\
:ID: key-one\n\
:EXP_KEY: DUP-KEY\n\
:END:\n\
* TODO Key two\n\
:PROPERTIES:\n\
:ID: key-two\n\
:EXP_KEY: DUP-KEY\n\
:END:\n";

const SEARCH_OTHER: &str = "\
#+TITLE: Other\n\
* TODO Other solar\n\
:PROPERTIES:\n\
:ID: other-1\n\
:END:\n\
Separate file solar mention.\n";

#[test]
fn search_query_returns_ranked_fts_snippets_and_bounds_pages() {
    let vault = TempVault::new("search-query");
    vault.write("search.org", SEARCH_MAIN);
    vault.write("notes/other.org", SEARCH_OTHER);
    let before = vault.snapshot();
    let server = Server::from_vault(&vault, false, None);
    let today = "2026-12-23";

    let response = server.ok(
        "search.query",
        Some(json!({"query": "solar", "today": today})),
    );
    let hits = response["hits"].as_array().unwrap();
    let titles = flat_titles(&response);
    assert_eq!(titles.len(), 6);
    assert_eq!(
        titles
            .iter()
            .map(String::as_str)
            .collect::<std::collections::BTreeSet<_>>(),
        [
            "Active solar guide",
            "Finished solar",
            "Other solar",
            "Plain note",
            "Triage solar mail",
            "Waiting solar"
        ]
        .into_iter()
        .collect::<std::collections::BTreeSet<_>>()
    );
    let bands: Vec<u8> = hits
        .iter()
        .map(|hit| {
            let keyword = hit["keyword"].as_str().unwrap_or("");
            if hit["archived"] == true {
                6
            } else {
                match keyword {
                    "NEXT" | "ACTIVE" | "TODO" => 1,
                    "INBOX" => 2,
                    "WAITING" => 3,
                    "SOMEDAY" => 4,
                    "DONE" | "CANCELLED" => 5,
                    _ => 5,
                }
            }
        })
        .collect();
    assert!(bands.windows(2).all(|pair| pair[0] <= pair[1]), "{bands:?}");
    assert_eq!(&bands[..3], &[1, 1, 2]);
    assert_eq!(bands[3], 3);
    assert_eq!(&bands[4..], &[5, 5]);
    assert_eq!(
        titles
            .iter()
            .take(2)
            .map(String::as_str)
            .collect::<std::collections::BTreeSet<_>>(),
        ["Active solar guide", "Other solar"].into_iter().collect()
    );
    assert_eq!(titles[2], "Triage solar mail");
    assert_eq!(titles[3], "Waiting solar");
    assert!(!titles.contains(&"Archived solar".to_owned()));
    assert!(titles.contains(&"Finished solar".to_owned()));
    assert!(titles.contains(&"Plain note".to_owned()));
    let note_hit = hits.iter().find(|hit| hit["id"] == "note-solar").unwrap();
    assert!(
        note_hit["snippets"]
            .as_array()
            .unwrap()
            .iter()
            .any(|snippet| snippet["field"] == "body"
                && snippet["text"]
                    .as_str()
                    .unwrap()
                    .contains("Solar note body"))
    );
    assert!(response["total"].as_u64().unwrap() >= 6);
    assert_eq!(response["truncated"], false);
    assert_eq!(response["sort"], "relevance");
    assert_eq!(response["direction"], Value::Null);
    assert_eq!(response["archived"], false);
    assert_eq!(response["scope"], "vault");
    assert_eq!(response["limit"], 50);
    for hit in hits {
        assert_eq!(hit["ambiguous"], false);
        check_highlight_ranges(&hit["snippets"]);
        assert!(
            hit["snippets"]
                .as_array()
                .unwrap()
                .iter()
                .any(|snippet| { !snippet["ranges"].as_array().unwrap().is_empty() })
        );
    }
    let active_hit = hits.iter().find(|hit| hit["id"] == "task-active").unwrap();
    let body_snippet = active_hit["snippets"]
        .as_array()
        .unwrap()
        .iter()
        .find(|snippet| snippet["field"] == "body")
        .unwrap();
    for range in body_snippet["ranges"].as_array().unwrap() {
        let start = range["start"].as_u64().unwrap() as usize;
        let end = range["end"].as_u64().unwrap() as usize;
        assert_eq!(&body_snippet["text"].as_str().unwrap()[start..end], "solar");
    }

    let with_archived = server.ok(
        "search.query",
        Some(json!({"query": "solar", "today": today, "archived": true})),
    );
    let archived_titles = flat_titles(&with_archived);
    assert_eq!(
        archived_titles.last().map(String::as_str),
        Some("Archived solar")
    );
    assert_eq!(with_archived["archived"], true);
    assert!(
        with_archived["hits"]
            .as_array()
            .unwrap()
            .iter()
            .any(|hit| hit["id"] == "task-archived" && hit["archived"] == true)
    );
    let query_clause_archived = server.ok(
        "search.query",
        Some(json!({"query": "solar archived:true", "today": today})),
    );
    assert_eq!(flat_titles(&query_clause_archived), ["Archived solar"]);
    assert_eq!(query_clause_archived["archived"], true);
    let filters_clause_archived = server.ok(
        "search.query",
        Some(json!({"query": "solar", "filters": "archived:true", "today": today})),
    );
    assert_eq!(flat_titles(&filters_clause_archived), ["Archived solar"]);
    assert_eq!(filters_clause_archived["archived"], true);
    let filter_only_archived = server.ok(
        "search.query",
        Some(json!({"query": "", "filters": "archived:true", "today": today})),
    );
    assert_eq!(flat_titles(&filter_only_archived), ["Archived solar"]);
    assert_eq!(filter_only_archived["archived"], true);
    for snippet in filter_only_archived["hits"][0]["snippets"]
        .as_array()
        .unwrap()
    {
        assert_eq!(snippet["ranges"], json!([]));
    }
    let query_clause_not_archived = server.ok(
        "search.query",
        Some(json!({"query": "solar archived:false", "today": today})),
    );
    assert_eq!(query_clause_not_archived["archived"], false);
    assert!(!flat_titles(&query_clause_not_archived).contains(&"Archived solar".to_owned()));
    assert_eq!(query_clause_not_archived["total"], 6);
    let filters_clause_not_archived = server.ok(
        "search.query",
        Some(json!({"query": "solar", "filters": "archived:false", "today": today})),
    );
    assert_eq!(filters_clause_not_archived["archived"], false);
    assert_eq!(filters_clause_not_archived["total"], 6);
    let filter_only_not_archived = server.ok(
        "search.query",
        Some(json!({"query": "", "filters": "archived:false state:WAITING", "today": today})),
    );
    assert_eq!(flat_titles(&filter_only_not_archived), ["Waiting solar"]);
    assert_eq!(filter_only_not_archived["archived"], false);
    let matching_param_and_clause = server.ok(
        "search.query",
        Some(json!({
            "query": "solar archived:false",
            "archived": false,
            "today": today,
        })),
    );
    assert_eq!(matching_param_and_clause["total"], 6);
    server.error(
        "search.query",
        Some(json!({
            "query": "solar archived:true",
            "archived": false,
            "today": today,
        })),
        -32602,
    );
    server.error(
        "search.query",
        Some(json!({
            "query": "solar archived:false",
            "archived": true,
            "today": today,
        })),
        -32602,
    );
    server.error(
        "search.query",
        Some(json!({
            "query": "solar archived:true",
            "filters": "archived:false",
            "today": today,
        })),
        -32602,
    );

    let exact_archived = server.ok(
        "search.query",
        Some(json!({"query": "task-archived", "today": today})),
    );
    assert_eq!(exact_archived["total"], 1);
    assert_eq!(exact_archived["hits"][0]["id"], "task-archived");
    assert_eq!(exact_archived["hits"][0]["exact"], "id");
    assert_eq!(exact_archived["hits"][0]["ambiguous"], false);
    assert_eq!(exact_archived["hits"][0]["snippets"][0]["field"], "id");
    assert_eq!(
        exact_archived["hits"][0]["snippets"][0]["ranges"][0],
        json!({"start":0,"end":13})
    );

    let exact_key = server.ok(
        "search.query",
        Some(json!({"query": "SOL-1", "today": today})),
    );
    assert_eq!(exact_key["total"], 1);
    assert_eq!(exact_key["hits"][0]["id"], "task-active");
    assert_eq!(exact_key["hits"][0]["exact"], "key");

    let ambiguous_key = server.ok(
        "search.query",
        Some(json!({"query": "DUP-KEY", "today": today})),
    );
    assert_eq!(ambiguous_key["total"], 2);
    let keys: Vec<&str> = ambiguous_key["hits"]
        .as_array()
        .unwrap()
        .iter()
        .map(|hit| hit["id"].as_str().unwrap())
        .collect();
    assert_eq!(keys, ["key-one", "key-two"]);
    assert!(
        ambiguous_key["hits"]
            .as_array()
            .unwrap()
            .iter()
            .all(|hit| hit["exact"] == "key" && hit["ambiguous"] == true)
    );

    let phrase = server.ok(
        "search.query",
        Some(json!({"query": "\"solar panels\"", "today": today})),
    );
    let phrase_ids: Vec<&str> = phrase["hits"]
        .as_array()
        .unwrap()
        .iter()
        .map(|hit| hit["id"].as_str().unwrap())
        .collect();
    assert_eq!(phrase_ids, ["task-active", "task-inbox"]);

    let unicode = server.ok(
        "search.query",
        Some(json!({"query": "café", "today": today})),
    );
    assert_eq!(unicode["total"], 1);
    let snippet = unicode["hits"][0]["snippets"]
        .as_array()
        .unwrap()
        .iter()
        .find(|snippet| snippet["field"] == "body")
        .unwrap();
    check_highlight_ranges(&unicode["hits"][0]["snippets"]);
    let matched: Vec<&str> = snippet["ranges"]
        .as_array()
        .unwrap()
        .iter()
        .map(|range| {
            &snippet["text"].as_str().unwrap()
                [range["start"].as_u64().unwrap() as usize..range["end"].as_u64().unwrap() as usize]
        })
        .collect();
    assert_eq!(matched, ["Café"]);

    let script = server.ok(
        "search.query",
        Some(json!({"query": "script", "today": today})),
    );
    assert_eq!(script["total"], 1);
    let script_hit = &script["hits"][0];
    check_highlight_ranges(&script_hit["snippets"]);
    assert!(
        script_hit["snippets"]
            .as_array()
            .unwrap()
            .iter()
            .any(|snippet| snippet["text"]
                .as_str()
                .unwrap()
                .contains("<script>alert(1)</script>"))
    );

    let scoped_tasks = server.ok(
        "search.query",
        Some(json!({"query": "solar", "scope": "tasks", "today": today})),
    );
    assert!(
        !scoped_tasks["hits"]
            .as_array()
            .unwrap()
            .iter()
            .any(|hit| hit["id"] == "note-solar")
    );
    let scoped_notes = server.ok(
        "search.query",
        Some(json!({"query": "solar", "scope": "notes", "today": today})),
    );
    assert_eq!(flat_titles(&scoped_notes), ["Plain note"]);
    let scoped_path = server.ok(
        "search.query",
        Some(json!({"query": "solar", "scope": "path:notes", "today": today})),
    );
    assert_eq!(flat_titles(&scoped_path), ["Other solar"]);
    let scoped_view = server.ok(
        "search.query",
        Some(json!({"query": "solar", "scope": "view:inbox", "today": today})),
    );
    assert_eq!(flat_titles(&scoped_view), ["Triage solar mail"]);

    let filtered = server.ok(
        "search.query",
        Some(json!({"query": "solar", "filters": "state:NEXT tag:energy", "today": today})),
    );
    assert_eq!(flat_titles(&filtered), ["Active solar guide"]);
    let filter_only = server.ok(
        "search.query",
        Some(json!({"query": "", "filters": "state:NEXT tag:energy", "today": today})),
    );
    assert_eq!(flat_titles(&filter_only), ["Active solar guide"]);
    assert_eq!(filter_only["hits"][0]["exact"], Value::Null);
    for snippet in filter_only["hits"][0]["snippets"].as_array().unwrap() {
        assert_eq!(snippet["ranges"], json!([]));
    }
    let filter_only_in_query = server.ok(
        "search.query",
        Some(json!({"query": "state:NEXT tag:energy", "today": today})),
    );
    assert_eq!(flat_titles(&filter_only_in_query), ["Active solar guide"]);
    let filter_only_no_query = server.ok(
        "search.query",
        Some(json!({"filters": "state:WAITING", "today": today})),
    );
    assert_eq!(flat_titles(&filter_only_no_query), ["Waiting solar"]);
    let blank_plain = server.ok("search.query", Some(json!({"query": "", "today": today})));
    assert_eq!(blank_plain["total"], 0);
    assert_eq!(blank_plain["hits"], json!([]));
    let sorted = server.ok(
        "search.query",
        Some(json!({"query": "solar", "sort": "title", "direction": "desc", "today": today})),
    );
    assert_eq!(sorted["sort"], "title");
    assert_eq!(sorted["direction"], "desc");
    let sorted_titles = flat_titles(&sorted);
    let mut expected = sorted_titles.clone();
    expected.sort_by(|left, right| right.cmp(left));
    assert_eq!(sorted_titles, expected);

    let full = server.ok(
        "search.query",
        Some(json!({"query": "solar", "today": today, "limit": 50})),
    );
    let full_ids: Vec<&str> = full["hits"]
        .as_array()
        .unwrap()
        .iter()
        .map(|hit| hit["id"].as_str().unwrap())
        .collect();
    let first = server.ok(
        "search.query",
        Some(json!({"query": "solar", "today": today, "limit": 2})),
    );
    assert_eq!(first["returned"], 2);
    assert_eq!(first["has_more"], true);
    let mut paged = first["hits"]
        .as_array()
        .unwrap()
        .iter()
        .map(|hit| hit["id"].as_str().unwrap().to_owned())
        .collect::<Vec<_>>();
    let mut cursor = first["next_cursor"].as_str().unwrap().to_owned();
    loop {
        let page = server.ok(
            "search.query",
            Some(json!({"query": "solar", "today": today, "limit": 2, "cursor": cursor})),
        );
        paged.extend(
            page["hits"]
                .as_array()
                .unwrap()
                .iter()
                .map(|hit| hit["id"].as_str().unwrap().to_owned()),
        );
        if page["has_more"] == false {
            break;
        }
        cursor = page["next_cursor"].as_str().unwrap().to_owned();
    }
    assert_eq!(paged, full_ids);

    let snapshot_revision = full["snapshot_revision"].as_str().unwrap().to_owned();
    let unchanged = server.ok(
        "search.query",
        Some(json!({
            "query": "solar", "today": today, "known_revision": snapshot_revision,
        })),
    );
    assert_eq!(unchanged["unchanged"], true);
    server.error(
        "search.query",
        Some(json!({
            "query": "solar", "today": today, "known_revision": snapshot_revision, "cursor": "bad",
        })),
        -32602,
    );

    let stale_cursor = first["next_cursor"].as_str().unwrap().to_owned();
    vault.write("notes/other.org", &format!("{SEARCH_OTHER}\n"));
    let stale = server.error(
        "search.query",
        Some(json!({"query": "solar", "today": today, "limit": 2, "cursor": stale_cursor})),
        -32005,
    );
    assert!(
        stale["error"]["message"]
            .as_str()
            .unwrap()
            .contains("resynchronization")
    );

    let oversized_filters = server.error(
        "search.query",
        Some(json!({"query": "solar", "filters": "tag:work ".repeat(120), "today": today})),
        -32013,
    );
    assert_eq!(oversized_filters["error"]["data"]["field"], "filters");
    assert_eq!(oversized_filters["error"]["data"]["max_bytes"], 1024);
    let oversized_combined = server.error(
        "search.query",
        Some(json!({
            "query": "a".repeat(520),
            "filters": format!("tag:work {}", "b".repeat(520)),
            "today": today,
        })),
        -32013,
    );
    assert_eq!(
        oversized_combined["error"]["data"]["field"],
        "query+filters"
    );
    assert_eq!(oversized_combined["error"]["data"]["max_bytes"], 1024);
    for (params, code) in [
        (json!({"query": "solar", "limit": 0}), -32602),
        (json!({"query": "solar", "limit": 51}), -32602),
        (json!({"query": "solar", "scope": "bogus"}), -32602),
        (json!({"query": "solar", "scope": "path:../escape"}), -32602),
        (json!({"query": "solar", "sort": "bogus"}), -32602),
        (
            json!({"query": "solar", "sort": "relevance", "direction": "asc"}),
            -32602,
        ),
        (json!({"query": "solar", "direction": "desc"}), -32602),
        (json!({"query": "solar", "cursor": "bad"}), -32602),
        (
            json!({"query": "solar", "offset": 1, "cursor": "v1:abc:0"}),
            -32602,
        ),
        (json!({"query": "filter:(state:TODO OR)"}), -32602),
        (
            json!({"query": "filter:(state:TODO)", "filters": "group:state"}),
            -32602,
        ),
        (json!({"query": "a".repeat(1025)}), -32013),
        (json!({"query": "term ".repeat(65)}), -32013),
        (json!({"query": "solar", "today": "2026-02-29"}), -32602),
        (json!({"query": "solar", "unknown": true}), -32602),
    ] {
        server.error("search.query", Some(params), code);
    }
    let mut expected_after = before.clone();
    for (path, bytes) in &mut expected_after {
        if path == Path::new("notes/other.org") {
            *bytes = format!("{SEARCH_OTHER}\n").into_bytes();
        }
    }
    assert_eq!(vault.snapshot(), expected_after);
}

#[test]
fn search_query_caps_total_results_at_500() {
    let vault = TempVault::new("search-cap");
    let mut source = String::from("#+TITLE: Bulk\n#+TODO: TODO | DONE\n");
    for index in 0..505 {
        source.push_str(&format!(
            "* TODO Bulk item {index}\n:PROPERTIES:\n:ID: bulk-{index}\n:END:\nbulkword body {index}\n"
        ));
    }
    vault.write("bulk.org", &source);
    let before = vault.snapshot();
    let server = Server::from_vault(&vault, false, None);
    let response = server.ok(
        "search.query",
        Some(json!({"query": "bulkword", "today": "2026-12-23"})),
    );
    assert_eq!(response["total"], 500);
    assert_eq!(response["truncated"], true);
    assert_eq!(response["returned"], 50);
    assert_eq!(response["has_more"], true);
    let last = server.ok(
        "search.query",
        Some(json!({
            "query": "bulkword", "today": "2026-12-23", "offset": 480, "limit": 50,
        })),
    );
    assert_eq!(last["returned"], 20);
    assert_eq!(last["has_more"], false);
    assert_eq!(last["next_cursor"], Value::Null);
    assert_eq!(vault.snapshot(), before);
}

#[test]
fn diagnostics_list_reports_conflicts_duplicates_schema_and_journals_read_only() {
    let vault = TempVault::new("diagnostics");
    vault.write(
        "a.org",
        "#+TITLE: A\n* TODO Existing\n:PROPERTIES:\n:ID: shared\n:EXP_KEY: DUP\n:END:\n<<<<<<< HEAD\n=======\n>>>>>>> branch\n",
    );
    vault.write(
        "b.org",
        ":PROPERTIES:\n:EXP_SCHEMA: 2\n:ID: future-file\n:END:\n* TODO Future task\n:PROPERTIES:\n:ID: shared\n:EXP_KEY: DUP\n:END:\n",
    );
    vault.write(
        "notes.sync-conflict-20261219-120001-ABC123.org",
        "* Copy\n:PROPERTIES:\n:ID: shared\n:END:\n",
    );
    vault.write_bytes(
        "photo.sync-conflict-20261219-120001-ABC123.jpg",
        &[0xff, 0x00],
    );
    vault.write_bytes("broken.org", &[0xff, 0xfe]);
    vault.write("empty.org", "");
    vault.write(
        "malformed.org",
        "* TODO Broken\n:PROPERTIES:\n:ID missing-colon\n:END:\n",
    );
    vault.write(
        "workflow.org",
        "#+SEQ_TODO: TODO | DONE\n* TODO Work\n:PROPERTIES:\n:ID: workflow-task\n:END:\n",
    );
    let coordination = TempVault::new("diagnostics-coord");
    coordination.write("move.journal", "journal-bytes");
    let vault_before = vault.snapshot();
    let coordination_before = coordination.snapshot();

    let server = Server::from_vault(&vault, false, Some(&coordination.root));
    let result = server.ok("diagnostics.list", Some(json!({})));
    assert_eq!(
        result["vault"],
        vault.root.file_name().unwrap().to_str().unwrap()
    );
    assert_eq!(result["coordination_checked"], true);
    let diagnostics = result["diagnostics"].as_array().unwrap();
    assert_eq!(
        result["count"].as_u64().unwrap() as usize,
        diagnostics.len()
    );
    for diagnostic in diagnostics {
        assert!(
            diagnostic["guidance"].as_str().unwrap().len() > 20,
            "{diagnostic}"
        );
        assert!(diagnostic["scope"].is_string());
    }
    let kinds: Vec<&str> = diagnostics
        .iter()
        .map(|diagnostic| diagnostic["kind"].as_str().unwrap())
        .collect();
    for expected in [
        "git_conflict_marker",
        "syncthing_conflict_copy",
        "duplicate_id",
        "duplicate_key",
        "unsupported_schema",
        "invalid_utf8",
        "pending_move_journal",
        "malformed_org",
        "unsupported_workflow",
    ] {
        assert!(kinds.contains(&expected), "missing {expected}: {kinds:?}");
    }
    assert_eq!(
        kinds
            .iter()
            .filter(|kind| **kind == "git_conflict_marker")
            .count(),
        3
    );
    let marker = diagnostics
        .iter()
        .find(|diagnostic| diagnostic["kind"] == "git_conflict_marker")
        .unwrap();
    assert_eq!(marker["path"], "a.org");
    assert_eq!(marker["line"], 7);
    let source = fs::read_to_string(vault.root.join("a.org")).unwrap();
    assert_eq!(
        &source[marker["byte_start"].as_u64().unwrap() as usize
            ..marker["byte_end"].as_u64().unwrap() as usize],
        "<<<<<<< HEAD"
    );
    let conflicts = diagnostics
        .iter()
        .filter(|diagnostic| diagnostic["kind"] == "syncthing_conflict_copy");
    let conflict_paths: Vec<&str> = conflicts
        .map(|diagnostic| diagnostic["path"].as_str().unwrap())
        .collect();
    assert_eq!(
        conflict_paths,
        [
            "notes.sync-conflict-20261219-120001-ABC123.org",
            "photo.sync-conflict-20261219-120001-ABC123.jpg",
        ]
    );
    assert!(
        diagnostics
            .iter()
            .filter(|diagnostic| diagnostic["kind"] == "syncthing_conflict_copy")
            .all(|diagnostic| diagnostic["line"].is_null())
    );
    let duplicate_ids: Vec<&str> = diagnostics
        .iter()
        .filter(|diagnostic| diagnostic["kind"] == "duplicate_id")
        .map(|diagnostic| diagnostic["path"].as_str().unwrap())
        .collect();
    assert!(duplicate_ids.contains(&"a.org"));
    assert!(duplicate_ids.contains(&"b.org"));
    assert!(duplicate_ids.contains(&"notes.sync-conflict-20261219-120001-ABC123.org"));
    let schema = diagnostics
        .iter()
        .find(|diagnostic| diagnostic["kind"] == "unsupported_schema")
        .unwrap();
    assert_eq!(schema["path"], "b.org");
    assert_eq!(schema["message"], "unsupported schema version");
    let utf8 = diagnostics
        .iter()
        .find(|diagnostic| diagnostic["kind"] == "invalid_utf8")
        .unwrap();
    assert_eq!(utf8["path"], "broken.org");
    assert_eq!(utf8["line"], Value::Null);
    assert!(
        !diagnostics
            .iter()
            .any(|diagnostic| diagnostic["path"] == "empty.org")
    );
    let malformed = diagnostics
        .iter()
        .find(|diagnostic| diagnostic["kind"] == "malformed_org")
        .unwrap();
    assert_eq!(malformed["path"], "malformed.org");
    assert!(malformed["line"].as_u64().unwrap() >= 1);
    let workflow = diagnostics
        .iter()
        .find(|diagnostic| diagnostic["kind"] == "unsupported_workflow")
        .unwrap();
    assert_eq!(workflow["path"], "workflow.org");
    assert_eq!(workflow["line"], 1);
    let journal = diagnostics
        .iter()
        .find(|diagnostic| diagnostic["kind"] == "pending_move_journal")
        .unwrap();
    assert_eq!(journal["scope"], "coordination");
    assert_eq!(journal["path"], "move.journal");
    assert!(
        journal["guidance"]
            .as_str()
            .unwrap()
            .contains("move-inspect")
    );

    server.error(
        "diagnostics.list",
        Some(json!({"unexpected": true})),
        -32602,
    );
    assert_eq!(vault.snapshot(), vault_before);
    assert_eq!(coordination.snapshot(), coordination_before);

    let plain = Server::from_vault(&vault, false, None);
    let plain_result = plain.ok("diagnostics.list", None);
    assert_eq!(plain_result["coordination_checked"], false);
    assert!(
        !plain_result["diagnostics"]
            .as_array()
            .unwrap()
            .iter()
            .any(|diagnostic| diagnostic["scope"] == "coordination")
    );
}

#[test]
fn node_detail_reads_file_level_node_without_returning_body_text() {
    let vault = TempVault::new("file-detail");
    let source = ":PROPERTIES:\n:ID: proj-file\n:EXP_SCHEMA: 1\n:EXP_TYPE: project\n:END:\n#+TITLE: Project\n:LOGBOOK:\nCLOCK: [2026-12-20 Sun 09:00]--[2026-12-20 Sun 09:30] => 0:30\n:END:\nBODY_SECRET_FILE_PARAGRAPH\n* TODO Child\n:PROPERTIES:\n:ID: child\n:END:\n";
    vault.write("project.org", source);
    let before = vault.snapshot();
    let server = Server::from_vault(&vault, false, None);
    let detail = server.ok("node.detail", Some(json!({"id": "proj-file"})));
    assert_eq!(detail["node"]["id"], "proj-file");
    assert_eq!(detail["node"]["title"], "Project");
    assert_eq!(detail["node"]["kind"], "project");
    assert_eq!(detail["location"]["level"], 0);
    assert_eq!(detail["body"]["byte_start"], 0);
    let body_end = detail["body"]["byte_end"].as_u64().unwrap() as usize;
    assert!(source[..body_end].contains("#+TITLE: Project"));
    assert!(!detail.to_string().contains("BODY_SECRET_FILE_PARAGRAPH"));
    assert_eq!(detail["body"]["editable"], false);
    assert!(detail["body"]["text"].is_null());
    assert!(
        detail["body"]["reason"]
            .as_str()
            .unwrap()
            .contains("requires a headline")
    );
    assert_eq!(detail["activity_recorded"], true);
    assert_eq!(detail["activity"][0]["kind"], "clock");
    let property_names: Vec<&str> = detail["properties"]
        .as_array()
        .unwrap()
        .iter()
        .map(|property| property["name"].as_str().unwrap())
        .collect();
    assert!(property_names.contains(&"ID"));
    assert!(property_names.contains(&"EXP_SCHEMA"));
    assert_eq!(vault.snapshot(), before);
}

#[test]
fn node_detail_exposes_editable_body_tag_origins_and_checklist_offsets() {
    let vault = TempVault::new("editable-body");
    let source = concat!(
        "#+TITLE: Project\r\n",
        "#+FILETAGS: :home:\r\n",
        "#+TODO: TODO NEXT | DONE\r\n",
        "* TODO Parent :parent:\n",
        ":PROPERTIES:\n",
        ":ID: parent\n",
        ":END:\n",
        "** TODO Child :local:\n",
        "SCHEDULED: <2026-12-20 Sun 09:30> DEADLINE: <2026-12-24 Thu>\n",
        ":PROPERTIES:\n",
        ":ID: child\n",
        ":END:\n",
        "Notes line\n",
        "- [ ] first\n",
        "- [X] second\n",
    );
    vault.write("tasks.org", source);
    let before = vault.snapshot();
    let server = Server::from_vault(&vault, false, None);
    let detail = server.ok("node.detail", Some(json!({"id": "child"})));
    assert_eq!(detail["file"]["path"], "tasks.org");
    assert_eq!(detail["file"]["active_states"], json!(["TODO", "NEXT"]));
    assert_eq!(detail["file"]["terminal_states"], json!(["DONE"]));
    assert_eq!(detail["file"]["workflow_supported"], true);
    assert_eq!(detail["body"]["editable"], true);
    assert!(detail["body"]["reason"].is_null());
    let body = detail["body"]["text"].as_str().unwrap();
    assert!(body.contains("Notes line\n- [ ] first\n- [X] second"));
    assert!(!body.contains(":PROPERTIES:"));
    assert!(!body.contains("SCHEDULED:"));
    assert!(!body.contains("\r"));
    assert_eq!(detail["tags"], json!(["home", "parent", "local"]));
    assert_eq!(detail["local_tags"], json!(["local"]));
    assert_eq!(
        detail["inherited_tags"],
        json!([
            {"tag": "home", "source": "file tags (#+FILETAGS)"},
            {"tag": "parent", "source": "parent task \"Parent\""}
        ])
    );
    let checklists = detail["checklists"].as_array().unwrap();
    assert_eq!(checklists.len(), 2);
    assert_eq!(
        checklists[0]["offset"].as_u64().unwrap() as usize,
        source.find("- [ ] first").unwrap()
    );
    assert_eq!(
        checklists[1]["offset"].as_u64().unwrap() as usize,
        source.find("- [X] second").unwrap()
    );
    assert_eq!(vault.snapshot(), before);
}

#[test]
fn node_detail_caps_summary_relations_diagnostics_and_sets_truncated() {
    let vault = TempVault::new("detail-caps");
    let long_title = format!("Long {}", "A".repeat(5_000));
    let long_key = "K".repeat(5_000);
    let long_description = "D".repeat(5_000);
    let long_target = "T".repeat(5_000);
    let long_source_title = "S".repeat(5_000);
    let mut source = format!(
        "* TODO {long_title}\n:PROPERTIES:\n:ID: long-target\n:EXP_KEY: {long_key}\n:END:\nRelated to: [[id:missing][{long_description}]]\nRelated to: [[id:{long_target}]]\n* TODO {long_source_title}\n:PROPERTIES:\n:ID: long-source\n:END:\nDepends on: [[id:long-target]]\n"
    );
    for index in 0..202 {
        source.push_str(&format!(
            "* TODO Duplicate {index}\n:PROPERTIES:\n:ID: duplicate-id\n:END:\n"
        ));
    }
    vault.write("caps.org", &source);
    let before = vault.snapshot();
    let server = Server::from_vault(&vault, false, None);
    let detail = server.ok("node.detail", Some(json!({"id": "long-target"})));
    assert_eq!(detail["truncated"], true);
    assert_eq!(
        detail["node"]["title"].as_str().unwrap().chars().count(),
        4096
    );
    assert_eq!(
        detail["node"]["exp_key"].as_str().unwrap().chars().count(),
        4096
    );
    let properties = detail["properties"].as_array().unwrap();
    let key_property = properties
        .iter()
        .find(|property| property["name"] == "EXP_KEY")
        .unwrap();
    assert_eq!(
        key_property["value"].as_str().unwrap().chars().count(),
        4096
    );
    let outgoing = detail["relations"]["outgoing"].as_array().unwrap();
    assert_eq!(outgoing.len(), 2);
    assert_eq!(
        outgoing[0]["description"].as_str().unwrap().chars().count(),
        4096
    );
    assert_eq!(
        outgoing[1]["target_id"].as_str().unwrap().chars().count(),
        4096
    );
    let incoming = detail["relations"]["incoming"].as_array().unwrap();
    assert_eq!(incoming.len(), 1);
    assert_eq!(
        incoming[0]["source_title"]
            .as_str()
            .unwrap()
            .chars()
            .count(),
        4096
    );
    let diagnostics = detail["diagnostics"].as_array().unwrap();
    assert_eq!(diagnostics.len(), 200);
    for diagnostic in diagnostics {
        assert!(diagnostic["path"].as_str().unwrap().chars().count() <= 4096);
        assert!(diagnostic["message"].as_str().unwrap().chars().count() <= 4096);
    }
    assert_eq!(vault.snapshot(), before);
}

#[cfg(unix)]
#[test]
fn diagnostics_list_reports_unreadable_scan_paths_and_coordination_kinds() {
    use std::ffi::OsString;
    use std::os::unix::ffi::OsStringExt;
    use std::os::unix::fs::PermissionsExt;

    let vault = TempVault::new("diagnostics-unreadable");
    vault.write("ok.org", "* TODO Ok\n:PROPERTIES:\n:ID: ok\n:END:\n");
    vault.write("locked-file.org", "* TODO Locked\n");
    vault.write("locked-dir/inside.org", "* TODO Inside\n");
    let bad_name = OsString::from_vec(b"bad-\xff.org".to_vec());
    let non_utf8_path_created = fs::write(vault.root.join(&bad_name), "* TODO Bad path\n").is_ok();
    let locked_file = vault.root.join("locked-file.org");
    let locked_dir = vault.root.join("locked-dir");
    let before = vault.snapshot();
    let file_permissions = fs::metadata(&locked_file).unwrap().permissions();
    let dir_permissions = fs::metadata(&locked_dir).unwrap().permissions();
    let mut denied_file = file_permissions.clone();
    denied_file.set_mode(0o000);
    fs::set_permissions(&locked_file, denied_file).unwrap();
    let mut denied_dir = dir_permissions.clone();
    denied_dir.set_mode(0o000);
    fs::set_permissions(&locked_dir, denied_dir).unwrap();

    let server = Server::from_vault(&vault, false, None);
    let result = server.ok("diagnostics.list", None);
    fs::set_permissions(&locked_file, file_permissions).unwrap();
    fs::set_permissions(&locked_dir, dir_permissions).unwrap();
    assert_eq!(vault.snapshot(), before);
    let diagnostics = result["diagnostics"].as_array().unwrap();
    let kinds: Vec<&str> = diagnostics
        .iter()
        .map(|diagnostic| diagnostic["kind"].as_str().unwrap())
        .collect();
    assert!(kinds.contains(&"unreadable"), "{kinds:?}");
    assert!(kinds.contains(&"unreadable_directory"), "{kinds:?}");
    assert!(
        diagnostics
            .iter()
            .any(|diagnostic| diagnostic["kind"] == "unreadable"
                && diagnostic["path"] == "locked-file.org")
    );
    assert!(
        diagnostics
            .iter()
            .any(|diagnostic| diagnostic["kind"] == "unreadable_directory"
                && diagnostic["path"] == "locked-dir")
    );
    if non_utf8_path_created {
        assert!(kinds.contains(&"invalid_utf8_path"), "{kinds:?}");
        assert!(diagnostics.iter().any(|diagnostic| {
            diagnostic["kind"] == "invalid_utf8_path"
                && diagnostic["path"].as_str().unwrap().starts_with("bad-")
        }));
    }

    let malformed_coord = TempVault::new("diagnostics-coord-malformed");
    fs::create_dir_all(malformed_coord.root.join("move.journal")).unwrap();
    let malformed_server = Server::from_vault(&vault, false, Some(&malformed_coord.root));
    let malformed_result = malformed_server.ok("diagnostics.list", None);
    assert!(
        malformed_result["diagnostics"]
            .as_array()
            .unwrap()
            .iter()
            .any(|diagnostic| diagnostic["kind"] == "malformed_coordination"
                && diagnostic["path"] == "move.journal"
                && diagnostic["scope"] == "coordination")
    );

    let unreadable_coord = TempVault::new("diagnostics-coord-unreadable");
    let coord_permissions = fs::metadata(&unreadable_coord.root).unwrap().permissions();
    let mut denied_coord = coord_permissions.clone();
    denied_coord.set_mode(0o000);
    fs::set_permissions(&unreadable_coord.root, denied_coord).unwrap();
    let unreadable_server = Server::from_vault(&vault, false, Some(&unreadable_coord.root));
    let unreadable_result = unreadable_server.ok("diagnostics.list", None);
    fs::set_permissions(&unreadable_coord.root, coord_permissions).unwrap();
    assert!(
        unreadable_result["diagnostics"]
            .as_array()
            .unwrap()
            .iter()
            .any(|diagnostic| diagnostic["kind"] == "unreadable_coordination"
                && diagnostic["path"] == "move.journal"
                && diagnostic["scope"] == "coordination")
    );
}

const CACHE_V1: &str = "\
#+TITLE: Cache\n\
#+TODO: INBOX TODO NEXT | DONE\n\
* TODO Alpha\n\
DEADLINE: <2026-12-24 Thu>\n\
:PROPERTIES:\n\
:ID: alpha\n\
:EXP_KEY: ALPHA-1\n\
:END:\n\
BODY_ALPHA\n";

const CACHE_V2: &str = "\
#+TITLE: Cache\n\
#+TODO: INBOX TODO NEXT | DONE\n\
* DONE Omega\n\
DEADLINE: <2026-12-24 Thu>\n\
:PROPERTIES:\n\
:ID: alpha\n\
:EXP_KEY: ALPHA-1\n\
:END:\n\
BODY_OMEGA\n";

#[test]
fn read_cache_revalidates_content_even_with_same_size_and_mtime() {
    let vault = TempVault::new("cache-content");
    vault.write("a.org", CACHE_V1);
    assert_eq!(CACHE_V1.len(), CACHE_V2.len());
    let before = vault.snapshot();
    let server = Server::from_vault(&vault, false, None);
    let today = "2026-12-23";

    let first_view = server.ok(
        "view.query",
        Some(json!({"query": "state:TODO archived:false", "today": today})),
    );
    let first_search = server.ok(
        "search.query",
        Some(json!({"query": "Alpha", "today": today})),
    );
    let first_detail = server.ok("node.detail", Some(json!({"id": "alpha"})));
    let revision = first_view["snapshot_revision"].as_str().unwrap().to_owned();
    assert_eq!(flat_titles(&first_view), ["Alpha"]);
    assert_eq!(flat_titles(&first_search), ["Alpha"]);
    assert_eq!(first_detail["node"]["title"], "Alpha");
    assert_eq!(vault.snapshot(), before);

    let path = vault.root.join("a.org");
    let metadata = fs::metadata(&path).unwrap();
    let modified = metadata.modified().unwrap();
    let accessed = metadata.accessed().unwrap();
    vault.write("a.org", CACHE_V2);
    let file = fs::File::options().write(true).open(&path).unwrap();
    file.set_times(
        fs::FileTimes::new()
            .set_accessed(accessed)
            .set_modified(modified),
    )
    .unwrap();
    drop(file);
    let after_metadata = fs::metadata(&path).unwrap();
    assert_eq!(after_metadata.len(), metadata.len());
    assert_eq!(after_metadata.modified().unwrap(), modified);

    let next_view = server.ok(
        "view.query",
        Some(json!({"query": "state:TODO archived:false", "today": today})),
    );
    let next_revision = next_view["snapshot_revision"].as_str().unwrap().to_owned();
    assert_ne!(revision, next_revision);
    assert!(flat_titles(&next_view).is_empty());
    let done_view = server.ok(
        "view.query",
        Some(json!({"query": "state:DONE archived:false", "today": today})),
    );
    assert_eq!(flat_titles(&done_view), ["Omega"]);
    let next_search = server.ok(
        "search.query",
        Some(json!({"query": "Omega", "today": today})),
    );
    assert_eq!(flat_titles(&next_search), ["Omega"]);
    let next_detail = server.ok("node.detail", Some(json!({"id": "alpha"})));
    assert_eq!(next_detail["node"]["title"], "Omega");
    assert_eq!(
        next_detail["file"]["revision"],
        done_view["files"][0]["revision"]
    );

    let stale_known = server.ok(
        "view.query",
        Some(json!({
            "view": "list",
            "today": today,
            "known_revision": revision,
            "limit": 50,
        })),
    );
    assert!(stale_known.get("unchanged").is_none());
    assert_eq!(stale_known["snapshot_revision"], next_revision);
    let current_known = server.ok(
        "view.query",
        Some(json!({
            "view": "list",
            "today": today,
            "known_revision": next_revision,
            "limit": 50,
        })),
    );
    assert_eq!(current_known["unchanged"], true);
    assert_eq!(current_known["snapshot_revision"], next_revision);
    assert_eq!(fs::read_to_string(&path).unwrap(), CACHE_V2);
}

#[test]
fn read_cache_invalidates_on_add_rename_remove_and_separate_vaults() {
    let vault = TempVault::new("cache-tree");
    vault.write("a.org", CACHE_V1);
    let server = Server::from_vault(&vault, false, None);
    let today = "2026-12-23";
    let list_params = json!({"view": "list", "today": today, "limit": 50});

    let base = server.ok("view.query", Some(list_params.clone()));
    let base_revision = base["snapshot_revision"].as_str().unwrap().to_owned();
    assert_eq!(flat_titles(&base), ["Alpha"]);

    vault.write(
        "b.org",
        "* TODO Beta\n:PROPERTIES:\n:ID: beta\n:END:\nBODY_BETA\n",
    );
    let added = server.ok("view.query", Some(list_params.clone()));
    let added_revision = added["snapshot_revision"].as_str().unwrap().to_owned();
    assert_ne!(base_revision, added_revision);
    assert_eq!(flat_titles(&added), ["Alpha", "Beta"]);
    assert!(
        added["files"]
            .as_array()
            .unwrap()
            .iter()
            .any(|file| file["path"] == "b.org")
    );

    fs::rename(vault.root.join("b.org"), vault.root.join("c.org")).unwrap();
    let renamed = server.ok("view.query", Some(list_params.clone()));
    let renamed_revision = renamed["snapshot_revision"].as_str().unwrap().to_owned();
    assert_ne!(added_revision, renamed_revision);
    assert_eq!(flat_titles(&renamed), ["Alpha", "Beta"]);
    let beta_detail = server.ok("node.detail", Some(json!({"id": "beta"})));
    assert_eq!(beta_detail["file"]["path"], "c.org");
    assert!(
        beta_detail["file"]["revision"]
            .as_str()
            .unwrap()
            .contains("(")
    );
    let beta_search = server.ok(
        "search.query",
        Some(json!({"query": "BODY_BETA", "today": today})),
    );
    assert_eq!(beta_search["hits"][0]["path"], "c.org");
    assert!(
        !renamed["files"]
            .as_array()
            .unwrap()
            .iter()
            .any(|file| file["path"] == "b.org")
    );

    fs::remove_file(vault.root.join("c.org")).unwrap();
    let removed = server.ok("view.query", Some(list_params.clone()));
    assert_ne!(renamed_revision, removed["snapshot_revision"]);
    assert_eq!(flat_titles(&removed), ["Alpha"]);
    server.error("node.detail", Some(json!({"id": "beta"})), -32009);

    let other = TempVault::new("cache-other");
    other.write("z.org", CACHE_V2);
    let other_server = Server::from_vault(&other, false, None);
    assert_eq!(
        flat_titles(&server.ok("view.query", Some(list_params.clone()))),
        ["Alpha"]
    );
    let other_list = other_server.ok("view.query", Some(list_params));
    assert_eq!(flat_titles(&other_list), ["Omega"]);
    assert_eq!(
        other_server.ok("node.detail", Some(json!({"id": "alpha"})))["node"]["title"],
        "Omega"
    );
    assert_eq!(
        flat_titles(&server.ok(
            "view.query",
            Some(json!({"view": "list", "today": today, "limit": 50})),
        )),
        ["Alpha"]
    );
}

#[test]
fn read_cache_keeps_today_and_known_revision_semantics() {
    let vault = TempVault::new("cache-today");
    vault.write("a.org", CACHE_V1);
    let server = Server::from_vault(&vault, false, None);

    let day_one = server.ok(
        "view.query",
        Some(json!({
            "query": "deadline:+1d archived:false",
            "today": "2026-12-23",
        })),
    );
    let revision_one = day_one["snapshot_revision"].as_str().unwrap().to_owned();
    assert_eq!(day_one["today"], "2026-12-23");
    assert_eq!(flat_titles(&day_one), ["Alpha"]);

    let day_two = server.ok(
        "view.query",
        Some(json!({
            "query": "deadline:+1d archived:false",
            "today": "2026-12-24",
        })),
    );
    let revision_two = day_two["snapshot_revision"].as_str().unwrap().to_owned();
    assert_eq!(day_two["today"], "2026-12-24");
    assert_ne!(revision_one, revision_two);
    assert!(flat_titles(&day_two).is_empty());

    let stale_known = server.ok(
        "view.query",
        Some(json!({
            "query": "deadline:+1d archived:false",
            "today": "2026-12-24",
            "known_revision": revision_one,
        })),
    );
    assert!(stale_known.get("unchanged").is_none());
    assert_eq!(stale_known["snapshot_revision"], revision_two);
    let current_known = server.ok(
        "view.query",
        Some(json!({
            "query": "deadline:+1d archived:false",
            "today": "2026-12-24",
            "known_revision": revision_two,
        })),
    );
    assert_eq!(current_known["unchanged"], true);

    let repeat_day_one = server.ok(
        "view.query",
        Some(json!({
            "query": "deadline:+1d archived:false",
            "today": "2026-12-23",
        })),
    );
    assert_eq!(repeat_day_one["snapshot_revision"], revision_one);
    assert_eq!(flat_titles(&repeat_day_one), ["Alpha"]);
    assert_eq!(
        server.ok("node.detail", Some(json!({"id": "alpha"})))["node"]["title"],
        "Alpha"
    );
}

#[test]
fn read_cache_matches_cold_reads_never_writes_and_keeps_boundaries() {
    let vault = TempVault::new("cache-parity");
    vault.write("a.org", CACHE_V1);
    let before = vault.snapshot();
    let warm = Server::from_vault(&vault, false, None);
    let today = "2026-12-23";
    let requests = [
        (
            "view.query",
            json!({"query": "kind:task archived:false", "today": today, "limit": 50}),
        ),
        (
            "view.query",
            json!({"query": "kind:task archived:false group:state", "today": today, "limit": 50}),
        ),
        (
            "search.query",
            json!({"query": "BODY_ALPHA", "today": today}),
        ),
        ("node.detail", json!({"id": "alpha"})),
        ("vault.snapshot", json!({"today": today})),
    ];
    let mut cached = Vec::new();
    let mut cached_repeats = Vec::new();
    for (method, params) in &requests {
        let first = warm.ok(method, Some(params.clone()));
        cached.push(first.clone());
        let second = warm.ok(method, Some(params.clone()));
        assert_eq!(second, first, "{method} changed between warm requests");
        cached_repeats.push(second);
    }

    let cold = Server::from_vault(&vault, false, None);
    for ((method, params), expected) in requests.iter().zip(&cached_repeats) {
        let response = cold.ok(method, Some(params.clone()));
        assert_eq!(response, *expected, "{method} differs from cold read");
    }
    assert_eq!(vault.snapshot(), before);

    let body =
        json!({"jsonrpc":"2.0","method":"view.query","params":requests[0].1,"id":1}).to_string();
    for (headers, status) in [
        (
            format!(
                "Host: {}\r\nOrigin: http://{}\r\nAuthorization: Bearer wrong\r\nContent-Type: application/json\r\n",
                warm.addr, warm.addr
            ),
            "401",
        ),
        (
            format!(
                "Host: {}\r\nOrigin: http://127.0.0.1:1\r\nAuthorization: Bearer {}\r\nContent-Type: application/json\r\n",
                warm.addr, warm.token
            ),
            "403",
        ),
        (
            format!(
                "Host: 127.0.0.1:1\r\nOrigin: http://{}\r\nAuthorization: Bearer {}\r\nContent-Type: application/json\r\n",
                warm.addr, warm.token
            ),
            "403",
        ),
    ] {
        let response = warm.raw("POST", "/api", &headers, &body);
        assert_eq!(
            response.split_whitespace().nth(1).unwrap(),
            status,
            "{response}"
        );
    }
    let ok_response = warm.raw("POST", "/api", &warm.headers(), &body);
    assert!(ok_response.contains("cache-control: no-store"));
    assert!(ok_response.contains("\"snapshot_revision\""));
    assert_eq!(vault.snapshot(), before);
}

#[test]
fn node_detail_cache_matches_cold_reads_and_invalidates_across_content_file_changes() {
    let vault = TempVault::new("detail-cache");
    let source_v1 = concat!(
        "#+TITLE: Cache\n",
        "#+TODO: TODO NEXT | DONE\n",
        "#+FILETAGS: :home:\n",
        "* TODO Parent :local:\n",
        "SCHEDULED: <2026-12-20 Sun 09:30>\n",
        ":PROPERTIES:\n",
        ":ID: parent\n",
        ":EXP_KEY: PARENT-1\n",
        ":EFFORT: 0:45\n",
        ":END:\n",
        "Body A\n",
        "- [ ] First item\n",
        "- [X] Second item\n",
        "** TODO Child old\n",
        ":PROPERTIES:\n",
        ":ID: child\n",
        ":END:\n",
        "- [ ] Child item\n",
    );
    let source_v2 = concat!(
        "#+TITLE: Cache\n",
        "#+TODO: TODO NEXT | DONE\n",
        "#+FILETAGS: :home:\n",
        "* TODO Parent :local:\n",
        "SCHEDULED: <2026-12-20 Sun 09:30>\n",
        ":PROPERTIES:\n",
        ":ID: parent\n",
        ":EXP_KEY: PARENT-1\n",
        ":EFFORT: 0:45\n",
        ":END:\n",
        "Body B\n",
        "- [X] First item\n",
        "- [X] Second item\n",
        "** TODO Child new\n",
        ":PROPERTIES:\n",
        ":ID: child\n",
        ":END:\n",
        "- [X] Child item\n",
    );
    assert_eq!(source_v1.len(), source_v2.len());
    vault.write("tasks.org", source_v1);
    let before = vault.snapshot();
    let warm = Server::from_vault(&vault, false, None);
    let cold = Server::from_vault(&vault, false, None);
    let parent_params = json!({"id": "parent"});
    let parent_first = warm.ok("node.detail", Some(parent_params.clone()));
    let parent_repeat = warm.ok("node.detail", Some(parent_params.clone()));
    assert_eq!(parent_repeat, parent_first);
    assert_eq!(
        cold.ok("node.detail", Some(parent_params.clone())),
        parent_first
    );
    assert_eq!(
        warm.ok("node.detail", Some(json!({"key": "PARENT-1"}))),
        parent_first
    );
    assert_eq!(
        parent_first["body"]["text"],
        "Body A\n- [ ] First item\n- [X] Second item\n"
    );
    assert_eq!(parent_first["checklists"][0]["state"], "unchecked");
    assert_eq!(parent_first["children"][0]["title"], "Child old");
    assert_eq!(parent_first["children"][0]["id"], "child");
    assert_eq!(parent_first["file"]["path"], "tasks.org");
    assert_eq!(
        parent_first["file"]["active_states"],
        json!(["TODO", "NEXT"])
    );
    assert_eq!(parent_first["properties"][2]["value"], "0:45");
    let child_first = warm.ok("node.detail", Some(json!({"id": "child"})));
    assert_eq!(
        child_first,
        warm.ok("node.detail", Some(json!({"id": "child"})))
    );
    assert_eq!(
        child_first,
        cold.ok("node.detail", Some(json!({"id": "child"})))
    );
    assert_eq!(child_first["checklists"][0]["state"], "unchecked");
    assert_eq!(vault.snapshot(), before);
    let path = vault.root.join("tasks.org");

    let metadata = fs::metadata(&path).unwrap();
    let modified = metadata.modified().unwrap();
    let accessed = metadata.accessed().unwrap();
    vault.write("tasks.org", source_v2);
    let file = fs::File::options().write(true).open(&path).unwrap();
    file.set_times(
        fs::FileTimes::new()
            .set_accessed(accessed)
            .set_modified(modified),
    )
    .unwrap();
    drop(file);
    let after_metadata = fs::metadata(&path).unwrap();
    assert_eq!(after_metadata.len(), metadata.len());
    assert_eq!(after_metadata.modified().unwrap(), modified);

    let parent_edited = warm.ok("node.detail", Some(parent_params.clone()));
    assert_ne!(parent_edited, parent_first);
    assert_eq!(
        parent_edited["body"]["text"],
        "Body B\n- [X] First item\n- [X] Second item\n"
    );
    assert_eq!(parent_edited["checklists"][0]["state"], "checked");
    assert_eq!(parent_edited["children"][0]["title"], "Child new");
    assert_ne!(
        parent_edited["file"]["revision"],
        parent_first["file"]["revision"]
    );
    assert_eq!(
        cold.ok("node.detail", Some(parent_params.clone())),
        parent_edited
    );
    let child_edited = warm.ok("node.detail", Some(json!({"id": "child"})));
    assert_eq!(child_edited["checklists"][0]["state"], "checked");
    assert_eq!(
        child_edited,
        cold.ok("node.detail", Some(json!({"id": "child"})))
    );
    assert_eq!(
        parent_first["node"]["title"],
        parent_edited["node"]["title"]
    );

    vault.write(
        "extra.org",
        "* TODO Dependent\n:PROPERTIES:\n:ID: dependent\n:END:\nDepends on: [[id:parent]]\n",
    );
    let parent_added = warm.ok("node.detail", Some(parent_params.clone()));
    assert_eq!(
        parent_added["relations"]["incoming"]
            .as_array()
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        parent_added["relations"]["incoming"][0]["source_path"],
        "extra.org"
    );
    assert_eq!(
        cold.ok("node.detail", Some(parent_params.clone())),
        parent_added
    );

    fs::rename(vault.root.join("extra.org"), vault.root.join("moved.org")).unwrap();
    let parent_renamed = warm.ok("node.detail", Some(parent_params.clone()));
    assert_eq!(
        parent_renamed["relations"]["incoming"][0]["source_path"],
        "moved.org"
    );
    assert_eq!(
        cold.ok("node.detail", Some(parent_params.clone())),
        parent_renamed
    );

    fs::remove_file(vault.root.join("moved.org")).unwrap();
    let parent_removed = warm.ok("node.detail", Some(parent_params.clone()));
    assert_eq!(parent_removed["relations"]["incoming"], json!([]));
    assert_eq!(
        cold.ok("node.detail", Some(parent_params.clone())),
        parent_removed
    );

    let other = TempVault::new("detail-cache-other");
    other.write(
        "tasks.org",
        "* TODO Parent\n:PROPERTIES:\n:ID: parent\n:END:\nOther body\n",
    );
    let other_server = Server::from_vault(&other, false, None);
    let other_detail = other_server.ok("node.detail", Some(parent_params.clone()));
    assert_eq!(other_detail["body"]["text"], "Other body\n");
    assert_eq!(other_detail["children"], json!([]));
    assert_eq!(warm.ok("node.detail", Some(parent_params)), parent_removed);

    fs::remove_file(vault.root.join("tasks.org")).unwrap();
    warm.error("node.detail", Some(json!({"id": "parent"})), -32009);
    assert!(fs::read_to_string(&path).is_err());
}

#[test]
fn node_detail_cache_preserves_children_checklist_and_limit_parity() {
    let vault = TempVault::new("detail-cache-limits");
    let long_title = format!("Long {}", "A".repeat(5_000));
    let mut source =
        format!("* TODO {long_title}\n:PROPERTIES:\n:ID: parent\n:EXP_KEY: PARENT\n:END:\n",);
    source.push_str(&format!("Body {}\n", "B".repeat(5_000)));
    for index in 0..205 {
        source.push_str(&format!(
            "- [{}] Item {index}\n",
            if index % 2 == 0 { "X" } else { " " }
        ));
    }
    for index in 0..205 {
        source.push_str(&format!(
            "** TODO Child {index}\n:PROPERTIES:\n:ID: child-{index}\n:END:\n"
        ));
    }
    vault.write("limits.org", &source);
    let before = vault.snapshot();
    let warm = Server::from_vault(&vault, false, None);
    let cold = Server::from_vault(&vault, false, None);
    let params = json!({"id": "parent"});
    let first = warm.ok("node.detail", Some(params.clone()));
    let repeat = warm.ok("node.detail", Some(params.clone()));
    assert_eq!(repeat, first);
    assert_eq!(cold.ok("node.detail", Some(params.clone())), first);
    assert_eq!(first["truncated"], true);
    assert_eq!(first["checklists"].as_array().unwrap().len(), 200);
    assert_eq!(first["children"].as_array().unwrap().len(), 200);
    assert_eq!(first["open_subtasks"], 205);
    assert_eq!(
        first["node"]["title"].as_str().unwrap().chars().count(),
        4096
    );
    assert_eq!(first["checklists"][0]["state"], "checked");
    assert_eq!(first["checklists"][1]["state"], "unchecked");
    assert_eq!(first["body"]["editable"], true);
    assert_eq!(vault.snapshot(), before);
}

#[test]
fn node_detail_cache_preserves_null_and_unsupported_workflow_metadata() {
    let vault = TempVault::new("detail-cache-metadata");
    vault.write(
        "custom.org",
        "#+TODO: OPEN | DONE\n* OPEN Custom task\n:PROPERTIES:\n:ID: custom-open\n:END:\n",
    );
    vault.write(
        "unsupported.org",
        "#+SEQ_TODO: TODO | DONE\n* TODO Unsupported task\n:PROPERTIES:\n:ID: unsupported-task\n:END:\n",
    );
    let before = vault.snapshot();
    let warm = Server::from_vault(&vault, false, None);
    let cold = Server::from_vault(&vault, false, None);

    let custom_params = json!({"id": "custom-open"});
    let custom_first = warm.ok("node.detail", Some(custom_params.clone()));
    let custom_cached = warm.ok("node.detail", Some(custom_params.clone()));
    assert_eq!(custom_cached, custom_first);
    assert_eq!(cold.ok("node.detail", Some(custom_params)), custom_first);
    let custom_file = custom_cached["file"].as_object().unwrap();
    assert!(custom_file.contains_key("capture_state"));
    assert!(custom_cached["file"]["capture_state"].is_null());
    assert_eq!(custom_cached["file"]["active_states"], json!(["OPEN"]));
    assert_eq!(custom_cached["file"]["terminal_states"], json!(["DONE"]));
    assert_eq!(custom_cached["file"]["workflow_supported"], true);
    assert_eq!(custom_cached["workflow"]["supported"], true);
    assert_eq!(custom_cached["workflow"]["active"], json!(["OPEN"]));

    let unsupported_params = json!({"id": "unsupported-task"});
    let unsupported_first = warm.ok("node.detail", Some(unsupported_params.clone()));
    let unsupported_cached = warm.ok("node.detail", Some(unsupported_params.clone()));
    assert_eq!(unsupported_cached, unsupported_first);
    assert_eq!(
        cold.ok("node.detail", Some(unsupported_params)),
        unsupported_first
    );
    let unsupported_file = unsupported_cached["file"].as_object().unwrap();
    assert!(unsupported_file.contains_key("capture_state"));
    assert!(unsupported_cached["file"]["capture_state"].is_null());
    assert_eq!(unsupported_cached["file"]["active_states"], json!([]));
    assert_eq!(unsupported_cached["file"]["terminal_states"], json!([]));
    assert_eq!(unsupported_cached["file"]["workflow_supported"], false);
    assert_eq!(unsupported_cached["workflow"]["supported"], false);
    assert_eq!(unsupported_cached["workflow"]["declaration"], Value::Null);
    assert_eq!(vault.snapshot(), before);
}

#[test]
fn read_cache_serves_concurrent_requests_consistently() {
    fn call(addr: SocketAddr, token: &str, method: &str, params: Value) -> Value {
        let body = json!({"jsonrpc":"2.0","method":method,"params":params,"id":1}).to_string();
        let mut stream = TcpStream::connect(addr).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        write!(
            stream,
            "POST /api HTTP/1.1\r\nHost: {addr}\r\nOrigin: http://{addr}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        )
        .unwrap();
        let mut bytes = Vec::new();
        stream.read_to_end(&mut bytes).unwrap();
        let response = String::from_utf8(bytes).unwrap();
        let status: u16 = response.split_whitespace().nth(1).unwrap().parse().unwrap();
        assert_eq!(status, 200);
        let body = response.split_once("\r\n\r\n").unwrap().1;
        let value: Value = serde_json::from_str(body).unwrap();
        assert!(value.get("result").is_some(), "{value}");
        value["result"].clone()
    }

    let vault = TempVault::new("cache-concurrent");
    vault.write("a.org", CACHE_V1);
    let before = vault.snapshot();
    let server = Server::from_vault(&vault, false, None);
    let addr = server.addr;
    let token = server.token.clone();
    let barrier = std::sync::Arc::new(std::sync::Barrier::new(8));
    let mut handles = Vec::new();
    for worker in 0..8 {
        let token = token.clone();
        let barrier = std::sync::Arc::clone(&barrier);
        handles.push(std::thread::spawn(move || {
            barrier.wait();
            for sample in 0..10 {
                match (worker + sample) % 4 {
                    0 => {
                        let result = call(
                            addr,
                            &token,
                            "view.query",
                            json!({"query": "state:TODO archived:false", "today": "2026-12-23"}),
                        );
                        assert_eq!(flat_titles(&result), ["Alpha"]);
                    }
                    1 => {
                        let result = call(
                            addr,
                            &token,
                            "search.query",
                            json!({"query": "Alpha", "today": "2026-12-23"}),
                        );
                        assert_eq!(flat_titles(&result), ["Alpha"]);
                    }
                    2 => {
                        let result = call(addr, &token, "node.detail", json!({"id": "alpha"}));
                        assert_eq!(result["node"]["title"], "Alpha");
                    }
                    _ => {
                        let result = call(
                            addr,
                            &token,
                            "vault.snapshot",
                            json!({"today": "2026-12-23"}),
                        );
                        let revision = result["snapshot_revision"].as_str().unwrap();
                        let (hex, _) = revision.split_once(' ').unwrap();
                        assert_eq!(hex.len(), 64);
                    }
                }
            }
        }));
    }
    for handle in handles {
        handle.join().unwrap();
    }
    assert_eq!(vault.snapshot(), before);
}

#[test]
fn vault_files_exposes_explicit_bounded_workflow_metadata() {
    let vault = TempVault::new("files-metadata");
    vault.write("custom.org", "#+TODO: OPEN REVIEW | DONE\n");
    vault.write("unsupported.org", "#+SEQ_TODO: TODO | DONE\n");
    vault.write("inbox.org", "#+TODO: INBOX TODO | DONE\n* INBOX Existing\n");
    vault.write("default.org", "* TODO Default workflow\n");
    let server = Server::from_vault(&vault, false, None);
    let result = server.ok("vault.files", Some(json!({"today": "2026-12-23"})));
    assert!(result.get("nodes").is_none());
    assert!(result.get("views").is_none());
    let files = result["files"].as_array().unwrap();
    assert_eq!(files.len(), 4);
    let by_path = |path: &str| {
        files
            .iter()
            .find(|file| file["path"] == path)
            .unwrap_or_else(|| panic!("missing file metadata for {path}"))
            .clone()
    };
    let custom = by_path("custom.org");
    assert!(custom.as_object().unwrap().contains_key("capture_state"));
    assert!(custom["capture_state"].is_null());
    assert_eq!(custom["active_states"], json!(["OPEN", "REVIEW"]));
    assert_eq!(custom["terminal_states"], json!(["DONE"]));
    assert_eq!(custom["workflow_supported"], true);
    let unsupported = by_path("unsupported.org");
    assert!(
        unsupported
            .as_object()
            .unwrap()
            .contains_key("capture_state")
    );
    assert!(
        unsupported
            .as_object()
            .unwrap()
            .contains_key("active_states")
    );
    assert!(unsupported["capture_state"].is_null());
    assert_eq!(unsupported["active_states"], json!([]));
    assert_eq!(unsupported["terminal_states"], json!([]));
    assert_eq!(unsupported["workflow_supported"], false);
    let inbox = by_path("inbox.org");
    assert_eq!(inbox["capture_state"], "INBOX");
    assert_eq!(inbox["active_states"], json!(["INBOX", "TODO"]));
    assert_eq!(inbox["workflow_supported"], true);
    let default = by_path("default.org");
    assert_eq!(default["capture_state"], "TODO");
    assert_eq!(default["active_states"], json!(["TODO"]));
    assert_eq!(default["terminal_states"], json!(["DONE"]));
    assert_eq!(default["workflow_supported"], true);
    assert_eq!(inbox["terminal_states"], json!(["DONE"]));
    let snapshot = server.ok("vault.snapshot", Some(json!({"today": "2026-12-23"})));
    let snapshot_files = snapshot["files"].as_array().unwrap();
    let snapshot_file = |path: &str| {
        snapshot_files
            .iter()
            .find(|file| file["path"] == path)
            .unwrap_or_else(|| panic!("missing snapshot file {path}"))
            .clone()
    };
    let snapshot_custom = snapshot_file("custom.org");
    assert!(snapshot_custom["capture_state"].is_null());
    assert_eq!(snapshot_custom["active_states"], json!(["OPEN", "REVIEW"]));
    assert_eq!(snapshot_custom["terminal_states"], json!(["DONE"]));
    assert_eq!(snapshot_custom["workflow_supported"], true);
    let snapshot_unsupported = snapshot_file("unsupported.org");
    assert!(snapshot_unsupported["capture_state"].is_null());
    assert_eq!(snapshot_unsupported["active_states"], json!([]));
    assert_eq!(snapshot_unsupported["terminal_states"], json!([]));
    assert_eq!(snapshot_unsupported["workflow_supported"], false);
    assert_eq!(result["snapshot_revision"], snapshot["snapshot_revision"]);
    server.error("vault.files", Some(json!({"bogus": true})), -32602);
    server.error("vault.files", Some(json!({"today": "not-a-date"})), -32602);
}

#[test]
fn vault_files_metadata_stays_bounded_for_large_vaults() {
    let vault = TempVault::new("files-large");
    let mut source = String::from("#+TODO: TODO | DONE\n");
    for index in 0..10_000 {
        source.push_str(&format!("* TODO Task {index}\n"));
    }
    vault.write("tasks.org", &source);
    let server = Server::from_vault(&vault, false, None);
    let result = server.ok("vault.files", Some(json!({"today": "2026-12-23"})));
    let files = result["files"].as_array().unwrap();
    assert_eq!(files.len(), 1);
    assert_eq!(files[0]["path"], "tasks.org");
    assert_eq!(files[0]["capture_state"], "TODO");
    assert_eq!(files[0]["active_states"], json!(["TODO"]));
    assert!(result.get("nodes").is_none());
    assert!(serde_json::to_vec(&result).unwrap().len() < 2048);
}

#[test]
fn capabilities_advertise_editing_for_capture_only_mutations() {
    let vault = TempVault::new("capture-only-capabilities");
    vault.write("inbox.org", "#+TODO: INBOX TODO | DONE\n");
    let mut registry = MethodRegistry::with_builtins();
    VaultViews::open(&vault.root, true)
        .unwrap()
        .register(&mut registry)
        .unwrap();
    for method in ["mutations.retry_scope", "inbox.capture", "node.create"] {
        registry.register(method, |_| Ok(json!({}))).unwrap();
    }
    let server = Server::new(registry);
    let result = server.ok("system.capabilities", None);
    assert_eq!(result["editing"], true);
    assert!(
        result["methods"]
            .as_array()
            .unwrap()
            .iter()
            .any(|method| method == "vault.files")
    );
    assert!(
        !result["methods"]
            .as_array()
            .unwrap()
            .iter()
            .any(|method| method == "node.edit_title")
    );
}
#[test]
fn node_detail_reports_capped_workflow_children_and_open_subtasks_for_notes() {
    let vault = TempVault::new("detail-workflow-caps");
    let long_state = format!("L{}", "S".repeat(4_100));
    let long_id = "I".repeat(5_000);
    let long_key = "K".repeat(5_000);
    let mut source = format!("#+TODO: TODO {long_state}");
    for index in 0..205 {
        source.push_str(&format!(" S{index:03}"));
    }
    source.push_str(" | DONE");
    for index in 0..205 {
        source.push_str(&format!(" T{index:03}"));
    }
    source.push_str("\n* TODO Parent\n:PROPERTIES:\n:ID: parent\n:END:\n");
    source.push_str(&format!(
        "** {long_state} Long keyword child\n:PROPERTIES:\n:ID: {long_id}\n:EXP_KEY: {long_key}\n:END:\n"
    ));
    for index in 0..205 {
        source.push_str(&format!(
            "** TODO Child {index}\n:PROPERTIES:\n:ID: child-{index}\n:END:\n"
        ));
    }
    source.push_str("** Note without workflow\n:PROPERTIES:\n:ID: note-child\n:END:\n");
    vault.write("workflow.org", &source);
    let before = vault.snapshot();
    let server = Server::from_vault(&vault, false, None);
    let detail = server.ok("node.detail", Some(json!({"id": "parent"})));
    assert_eq!(detail["truncated"], true);
    let workflow = &detail["workflow"];
    assert_eq!(workflow["supported"], true);
    assert_eq!(
        workflow["declaration"].as_str().unwrap().chars().count(),
        4096
    );
    assert_eq!(workflow["active"].as_array().unwrap().len(), 200);
    assert_eq!(workflow["terminal"].as_array().unwrap().len(), 200);
    for state in workflow["active"]
        .as_array()
        .unwrap()
        .iter()
        .chain(workflow["terminal"].as_array().unwrap())
    {
        assert!(state.as_str().unwrap().chars().count() <= 4096);
    }
    let children = detail["children"].as_array().unwrap();
    assert_eq!(children.len(), 200);
    assert_eq!(children[0]["id"].as_str().unwrap().chars().count(), 4096);
    assert_eq!(children[0]["key"].as_str().unwrap().chars().count(), 4096);
    assert_eq!(
        children[0]["keyword"].as_str().unwrap().chars().count(),
        4096
    );
    assert_eq!(children[0]["is_terminal"], false);
    assert_eq!(detail["open_subtasks"], 206);
    let note = server.ok("node.detail", Some(json!({"id": "note-child"})));
    assert_eq!(note["node"]["keyword"], Value::Null);
    assert_eq!(note["node"]["is_terminal"], Value::Null);
    assert_eq!(note["lifecycle"]["habit"], false);
    assert_eq!(note["lifecycle"]["repeating"], false);
    assert_eq!(vault.snapshot(), before);
}

#[test]
fn node_detail_reads_logbook_state_entries_for_reopen_selection() {
    let vault = TempVault::new("detail-logbook");
    let source = concat!(
        "#+TODO: TODO REVIEW | DONE\n",
        "* DONE Logged task\n",
        ":PROPERTIES:\n",
        ":ID: logged\n",
        ":END:\n",
        ":LOGBOOK:\n",
        "- State \"DONE\"       from \"REVIEW\"       [2026-12-27 Sun 09:00]\n",
        "- State \"REVIEW\"     from \"TODO\"         [2026-12-26 Sat 09:00]\n",
        ":END:\n",
    );
    vault.write("tasks.org", source);
    let server = Server::from_vault(&vault, false, None);
    let detail = server.ok("node.detail", Some(json!({"id": "logged"})));
    assert_eq!(detail["workflow"]["active"], json!(["TODO", "REVIEW"]));
    assert_eq!(detail["workflow"]["terminal"], json!(["DONE"]));
    let activity = detail["activity"].as_array().unwrap();
    assert_eq!(activity.len(), 2);
    assert_eq!(activity[0]["kind"], "state_log");
    assert!(
        activity[0]["text"]
            .as_str()
            .unwrap()
            .contains("from \"REVIEW\"")
    );
    assert_eq!(activity[1]["kind"], "state_log");
    assert!(
        activity[1]["text"]
            .as_str()
            .unwrap()
            .contains("from \"TODO\"")
    );
}

#[test]
fn view_query_board_layout_carries_vault_workflow_metadata_for_filters_and_empty_results() {
    let vault = TempVault::new("board-layout-filter");
    vault.write(
        "a.org",
        "#+TODO: OPEN WORK | SHIPPED\n* OPEN Alpha\n:PROPERTIES:\n:ID: alpha\n:EXP_RANK: A\n:END:\n",
    );
    vault.write(
        "b.org",
        "#+TODO: TODO NEXT | DONE\n* TODO Beta\n:PROPERTIES:\n:ID: beta\n:END:\n",
    );
    vault.write("c.org", "#+TODO: CUSTOM | ARCHIVED\n");
    let server = Server::from_vault(&vault, false, None);
    let today = "2026-12-23";
    let board = server.ok(
        "view.query",
        Some(json!({
            "query": "kind:task archived:false state:OPEN",
            "layout": "board",
            "today": today,
        })),
    );
    assert_eq!(board["layout"], "board");
    assert_eq!(board["grouped"], true);
    let labels: Vec<&str> = board["groups"]
        .as_array()
        .unwrap()
        .iter()
        .map(|group| group["label"].as_str().unwrap())
        .collect();
    assert_eq!(
        labels,
        [
            "OPEN", "WORK", "SHIPPED", "TODO", "NEXT", "DONE", "CUSTOM", "ARCHIVED"
        ]
    );
    let group_titles = |board: &Value, label: &str| -> Vec<String> {
        board["groups"]
            .as_array()
            .unwrap()
            .iter()
            .find(|group| group["label"] == label)
            .unwrap()["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|node| node["title"].as_str().unwrap().to_owned())
            .collect()
    };
    assert_eq!(group_titles(&board, "OPEN"), ["Alpha"]);
    assert!(group_titles(&board, "TODO").is_empty());
    let files = board["files"].as_array().unwrap();
    assert_eq!(files.len(), 3);
    let file = |path: &str| {
        files
            .iter()
            .find(|file| file["path"] == path)
            .unwrap_or_else(|| panic!("missing file metadata for {path}"))
            .clone()
    };
    assert_eq!(file("a.org")["active_states"], json!(["OPEN", "WORK"]));
    assert_eq!(file("a.org")["terminal_states"], json!(["SHIPPED"]));
    assert_eq!(file("b.org")["active_states"], json!(["TODO", "NEXT"]));
    assert_eq!(file("b.org")["terminal_states"], json!(["DONE"]));
    assert_eq!(file("c.org")["active_states"], json!(["CUSTOM"]));
    assert_eq!(file("c.org")["terminal_states"], json!(["ARCHIVED"]));

    let mixed = server.ok(
        "view.query",
        Some(json!({
            "query": "kind:task archived:false state:TODO",
            "layout": "board",
            "today": today,
        })),
    );
    assert_eq!(mixed["total"], 1);
    assert_eq!(group_titles(&mixed, "TODO"), ["Beta"]);
    assert!(group_titles(&mixed, "OPEN").is_empty());
    assert_eq!(mixed["files"].as_array().unwrap().len(), 3);

    let zero = server.ok(
        "view.query",
        Some(json!({
            "query": "kind:task archived:false state:WAITING",
            "layout": "board",
            "today": today,
        })),
    );
    assert_eq!(zero["total"], 0);
    assert_eq!(zero["returned"], 0);
    let zero_labels: Vec<&str> = zero["groups"]
        .as_array()
        .unwrap()
        .iter()
        .map(|group| group["label"].as_str().unwrap())
        .collect();
    assert_eq!(zero_labels, labels);
    assert!(
        zero["groups"]
            .as_array()
            .unwrap()
            .iter()
            .all(|group| group["nodes"].as_array().unwrap().is_empty())
    );
    assert_eq!(zero["files"].as_array().unwrap().len(), 3);
    server.error(
        "view.query",
        Some(json!({"query": "kind:task archived:false", "layout": "list"})),
        -32602,
    );
}
