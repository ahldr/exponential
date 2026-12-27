use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use exponential_daemon::{MethodRegistry, VaultViews, WebServer, WebToken};
use serde_json::{Value, json};

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

struct TempDir {
    root: PathBuf,
}

impl TempDir {
    fn new(label: &str) -> Self {
        let id = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "exp-web-conflicts-{label}-{}-{id}",
            std::process::id()
        ));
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
            let entries = match fs::read_dir(directory) {
                Ok(entries) => entries,
                Err(_) => return,
            };
            for entry in entries {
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

impl Drop for TempDir {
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

    fn for_vault(vault: &TempDir, coordination: Option<&Path>) -> Self {
        let mut registry = MethodRegistry::with_builtins();
        let mut views = VaultViews::open(&vault.root, false).unwrap();
        if let Some(directory) = coordination {
            views = views.with_coordination_dir(directory);
        }
        views.register(&mut registry).unwrap();
        Self::new(registry)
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
        stream.read_to_end(&mut bytes).unwrap();
        String::from_utf8(bytes).unwrap()
    }

    fn get(&self, path: &str) -> (u16, String, String) {
        let response = self.raw("GET", path, &format!("Host: {}\r\n", self.addr), "");
        let (headers, body) = response.split_once("\r\n\r\n").unwrap();
        let status = headers.split_whitespace().nth(1).unwrap().parse().unwrap();
        (status, headers.to_owned(), body.to_owned())
    }

    fn call(&self, method: &str, params: Option<Value>) -> Value {
        let body = match params {
            Some(params) => json!({"jsonrpc":"2.0","method":method,"params":params,"id":1}),
            None => json!({"jsonrpc":"2.0","method":method,"id":1}),
        };
        let response = self.raw(
            "POST",
            "/api",
            &format!(
                "Host: {}\r\nOrigin: http://{}\r\nAuthorization: Bearer {}\r\nContent-Type: application/json\r\n",
                self.addr, self.addr, self.token
            ),
            &body.to_string(),
        );
        let (headers, body) = response.split_once("\r\n\r\n").unwrap();
        let status: u16 = headers.split_whitespace().nth(1).unwrap().parse().unwrap();
        assert_eq!(status, 200, "{headers}\n{body}");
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

fn diagnostic<'a>(result: &'a Value, kind: &str) -> Vec<&'a Value> {
    result["diagnostics"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|diagnostic| diagnostic["kind"] == kind)
        .collect()
}

#[test]
fn conflicts_route_and_diagnostics_are_served_read_only_over_http() {
    let vault = TempDir::new("vault");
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
    vault.write("locked.org", "* TODO Locked\n");
    let coordination = TempDir::new("coord");
    coordination.write("move.journal", "journal-bytes");
    let vault_before = vault.snapshot();
    let coordination_before = coordination.snapshot();

    let locked = vault.root.join("locked.org");
    #[cfg(unix)]
    let locked_permissions = {
        use std::os::unix::fs::PermissionsExt;
        let original = fs::metadata(&locked).unwrap().permissions();
        let mut denied = original.clone();
        denied.set_mode(0o000);
        fs::set_permissions(&locked, denied).unwrap();
        original
    };
    let blocked_unreadable = fs::read(&locked).is_err();

    let server = Server::for_vault(&vault, Some(&coordination.root));

    for path in ["/conflicts", "/conflicts.js"] {
        let (status, headers, body) = server.get(path);
        assert_eq!(status, 200, "{path}");
        assert!(headers.contains("no-store"), "{path} no-store");
        assert!(headers.contains("nosniff"), "{path} nosniff");
        assert!(
            headers.contains("referrer-policy: no-referrer"),
            "{path} referrer"
        );
        assert!(
            headers.contains("cross-origin-resource-policy: same-origin"),
            "{path} CORP"
        );
        assert!(headers.contains("default-src 'none'"), "{path} CSP");
        assert!(headers.contains("frame-ancestors 'none'"), "{path} CSP");
        assert!(!headers.contains("unsafe-inline"), "{path} CSP");
        assert!(!headers.contains("unsafe-eval"), "{path} CSP");
        if path == "/conflicts" {
            assert!(headers.contains("text/html; charset=utf-8"));
            for expected in [
                "id=\"conflicts-nav\"",
                "id=\"conflicts-count\"",
                "href=\"/conflicts\"",
                "src=\"/conflicts.js\"",
            ] {
                assert!(body.contains(expected), "shell missing {expected}");
            }
        } else {
            assert!(headers.contains("text/javascript; charset=utf-8"));
            for expected in [
                "Read-only conflict centre",
                "normalizeReport",
                "diagnostics may be stale",
                "never resolves, deletes, rewrites or moves",
            ] {
                assert!(
                    body.to_ascii_lowercase()
                        .contains(&expected.to_ascii_lowercase()),
                    "/conflicts.js missing {expected}"
                );
            }
            for forbidden in [
                "innerHTML",
                "outerHTML",
                "insertAdjacentHTML",
                "document.write",
                "eval(",
                "new Function",
                "localStorage",
                "sessionStorage",
                "indexedDB",
                "Authorization",
                "Bearer ",
                "http://",
                "https://",
                "fetch(",
                "node.edit_title",
                "node.delete",
                "batch.apply",
            ] {
                assert!(
                    !body.contains(forbidden),
                    "/conflicts.js contains {forbidden}"
                );
            }
        }
    }

    let post_route = server.raw(
        "POST",
        "/conflicts",
        &format!("Host: {}\r\nContent-Length: 0\r\n", server.addr),
        "",
    );
    assert_eq!(
        post_route.split_whitespace().nth(1).unwrap(),
        "404",
        "conflicts shell route is GET-only"
    );
    assert_eq!(server.get("/conflicts/extra").0, 404);

    let result = server.ok("diagnostics.list", Some(json!({})));
    assert_eq!(
        result["vault"],
        vault.root.file_name().unwrap().to_str().unwrap()
    );
    assert_eq!(result["coordination_checked"], true);
    let count = result["count"].as_u64().unwrap() as usize;
    assert_eq!(count, result["diagnostics"].as_array().unwrap().len());

    let markers = diagnostic(&result, "git_conflict_marker");
    assert_eq!(markers.len(), 3);
    let marker = markers
        .iter()
        .find(|diagnostic| diagnostic["path"] == "a.org" && diagnostic["line"] == 7)
        .unwrap();
    let source = fs::read_to_string(vault.root.join("a.org")).unwrap();
    let start = marker["byte_start"].as_u64().unwrap() as usize;
    let end = marker["byte_end"].as_u64().unwrap() as usize;
    assert_eq!(&source[start..end], "<<<<<<< HEAD");

    let copies = diagnostic(&result, "syncthing_conflict_copy");
    let copy_paths: Vec<&str> = copies
        .iter()
        .map(|diagnostic| diagnostic["path"].as_str().unwrap())
        .collect();
    assert_eq!(
        copy_paths,
        [
            "notes.sync-conflict-20261219-120001-ABC123.org",
            "photo.sync-conflict-20261219-120001-ABC123.jpg"
        ]
    );
    assert!(copies.iter().all(|diagnostic| diagnostic["line"].is_null()
        && diagnostic["guidance"].as_str().unwrap().len() > 20));

    let duplicate_ids = diagnostic(&result, "duplicate_id");
    let id_paths: Vec<&str> = duplicate_ids
        .iter()
        .map(|diagnostic| diagnostic["path"].as_str().unwrap())
        .collect();
    assert_eq!(id_paths.len(), 3);
    for path in [
        "a.org",
        "b.org",
        "notes.sync-conflict-20261219-120001-ABC123.org",
    ] {
        assert!(
            id_paths.contains(&path),
            "missing duplicate ID location {path}"
        );
    }
    assert!(
        duplicate_ids
            .iter()
            .all(|diagnostic| diagnostic["line"].as_u64().is_some()
                && diagnostic["message"].as_str().unwrap().contains("shared"))
    );
    let duplicate_keys = diagnostic(&result, "duplicate_key");
    assert_eq!(duplicate_keys.len(), 2);
    let key_paths: Vec<&str> = duplicate_keys
        .iter()
        .map(|diagnostic| diagnostic["path"].as_str().unwrap())
        .collect();
    assert_eq!(key_paths, ["a.org", "b.org"]);

    let schema = diagnostic(&result, "unsupported_schema");
    assert_eq!(schema.len(), 1);
    assert_eq!(schema[0]["path"], "b.org");
    assert_eq!(schema[0]["line"], 2);
    let malformed = diagnostic(&result, "malformed_org");
    assert!(!malformed.is_empty());
    assert!(
        malformed
            .iter()
            .all(|diagnostic| diagnostic["path"] == "malformed.org")
    );
    let utf8 = diagnostic(&result, "invalid_utf8");
    assert_eq!(utf8.len(), 1);
    assert_eq!(utf8[0]["path"], "broken.org");
    assert!(
        result["diagnostics"]
            .as_array()
            .unwrap()
            .iter()
            .all(|diagnostic| diagnostic["path"] != "empty.org"),
        "zero-byte Org files must not produce diagnostics"
    );
    let journals = diagnostic(&result, "pending_move_journal");
    assert_eq!(journals.len(), 1);
    assert_eq!(journals[0]["scope"], "coordination");
    assert_eq!(journals[0]["path"], "move.journal");
    assert!(
        journals[0]["guidance"]
            .as_str()
            .unwrap()
            .contains("move-inspect")
    );
    if blocked_unreadable {
        let unreadable = diagnostic(&result, "unreadable");
        assert!(
            unreadable
                .iter()
                .any(|diagnostic| diagnostic["path"] == "locked.org"),
            "unreadable file was not reported: {unreadable:?}"
        );
    }
    for diagnostic in result["diagnostics"].as_array().unwrap() {
        assert!(diagnostic["scope"].is_string());
        assert!(diagnostic["guidance"].as_str().unwrap().len() > 20);
        assert!(diagnostic["path"].is_string());
    }

    // Repeated reads and the route asset never modify vault or coordination bytes.
    let again = server.ok("diagnostics.list", None);
    assert_eq!(again["count"], result["count"]);
    let route_again = server.get("/conflicts");
    assert_eq!(route_again.0, 200);
    #[cfg(unix)]
    fs::set_permissions(&locked, locked_permissions).unwrap();
    assert_eq!(vault.snapshot(), vault_before);
    assert_eq!(coordination.snapshot(), coordination_before);

    // Parameter validation still returns the shared bad-params error without writes.
    let invalid = server.error(
        "diagnostics.list",
        Some(json!({"unexpected": true})),
        -32602,
    );
    assert!(!invalid["error"]["message"].as_str().unwrap().is_empty());
    assert_eq!(vault.snapshot(), vault_before);
    assert_eq!(coordination.snapshot(), coordination_before);

    // External edits are observed on the next read; the request itself writes nothing.
    vault.write(
        "a.org",
        "#+TITLE: A\n* TODO Existing\n:PROPERTIES:\n:ID: shared\n:EXP_KEY: DUP\n:END:\n<<<<<<< HEAD\n<<<<<<< OURS\n",
    );
    let after_external = vault.snapshot();
    let updated = server.ok("diagnostics.list", None);
    assert_eq!(
        diagnostic(&updated, "git_conflict_marker").len(),
        2,
        "external edit is reflected on the next read"
    );
    assert_eq!(vault.snapshot(), after_external);
    assert_eq!(coordination.snapshot(), coordination_before);
}

#[test]
fn conflicts_route_reports_empty_and_error_states_without_writes() {
    let vault = TempDir::new("empty");
    vault.write("empty.org", "");
    let before = vault.snapshot();
    let server = Server::for_vault(&vault, None);
    let (status, headers, body) = server.get("/conflicts");
    assert_eq!(status, 200);
    assert!(headers.contains("text/html"));
    assert!(body.contains("id=\"conflicts-nav\""));

    let empty = server.ok("diagnostics.list", None);
    assert_eq!(empty["coordination_checked"], false);
    assert_eq!(empty["count"], 0);
    assert_eq!(empty["diagnostics"], json!([]));
    assert_eq!(vault.snapshot(), before);

    let unregistered = Server::new(MethodRegistry::with_builtins());
    unregistered.error("diagnostics.list", None, -32601);
    assert_eq!(vault.snapshot(), before);

    let missing_root = TempDir::new("missing");
    let views = VaultViews::open(&missing_root.root, false).unwrap();
    let mut registry = MethodRegistry::with_builtins();
    views.register(&mut registry).unwrap();
    let missing_server = Server::new(registry);
    fs::remove_dir_all(&missing_root.root).unwrap();
    let missing = missing_server.error("diagnostics.list", None, -32006);
    assert!(missing["error"]["message"].is_string());
}
