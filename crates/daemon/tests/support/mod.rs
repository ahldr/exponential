use std::cell::RefCell;
use std::fs;
use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use exponential_daemon::{MethodRegistry, VaultViews, WebServer, WebToken};
use serde_json::{Value, json};

static NEXT_ROOT: AtomicU64 = AtomicU64::new(0);

struct RunningServer {
    _server: WebServer,
    endpoint: Server,
}

pub struct Fixture {
    root: PathBuf,
    servers: RefCell<Vec<RunningServer>>,
}

impl Fixture {
    pub fn new(label: &str) -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let sequence = NEXT_ROOT.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "exp-daemon-{label}-{}-{nonce}-{sequence}",
            std::process::id()
        ));
        fs::create_dir_all(&root).unwrap();
        Self {
            root,
            servers: RefCell::new(Vec::new()),
        }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn write(&self, relative: &str, contents: &str) {
        self.write_bytes(relative, contents.as_bytes());
    }

    pub fn write_bytes(&self, relative: &str, contents: &[u8]) {
        let path = self.root.join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, contents).unwrap();
    }

    pub fn snapshot(&self) -> Vec<(PathBuf, Vec<u8>)> {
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

    pub fn registry(&self, editing: bool, coordination: Option<&Path>) -> MethodRegistry {
        let mut registry = MethodRegistry::with_builtins();
        let mut views = VaultViews::open(&self.root, editing).unwrap();
        if let Some(directory) = coordination {
            views = views.with_coordination_dir(directory);
        }
        views.register(&mut registry).unwrap();
        registry
    }

    pub fn serve(&self, registry: MethodRegistry) -> Server {
        let token = WebToken::generate().unwrap();
        let secret = token.expose().to_owned();
        let server =
            WebServer::bind(SocketAddr::from(([127, 0, 0, 1], 0)), token, registry).unwrap();
        let addr = server.local_addr();
        let mut servers = self.servers.borrow_mut();
        servers.push(RunningServer {
            _server: server,
            endpoint: Server {
                addr,
                token: secret,
            },
        });
        servers.last().unwrap().endpoint.clone()
    }

    pub fn serve_vault(&self, editing: bool, coordination: Option<&Path>) -> Server {
        self.serve(self.registry(editing, coordination))
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        self.servers.borrow_mut().clear();
        let _ = fs::remove_dir_all(&self.root);
    }
}

#[derive(Clone)]
pub struct Server {
    pub addr: SocketAddr,
    pub token: String,
}

impl Server {
    pub fn raw_bytes(&self, method: &str, path: &str, headers: &str, body: &str) -> Vec<u8> {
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

    pub fn raw(&self, method: &str, path: &str, headers: &str, body: &str) -> String {
        String::from_utf8(self.raw_bytes(method, path, headers, body)).unwrap()
    }

    pub fn headers(&self) -> String {
        format!(
            "Host: {}\r\nOrigin: http://{}\r\nAuthorization: Bearer {}\r\nContent-Type: application/json\r\n",
            self.addr, self.addr, self.token
        )
    }

    pub fn call(&self, method: &str, params: Option<Value>) -> Value {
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

    pub fn ok(&self, method: &str, params: Option<Value>) -> Value {
        let response = self.call(method, params);
        assert!(response.get("result").is_some(), "{response}");
        response["result"].clone()
    }

    pub fn error(&self, method: &str, params: Option<Value>, code: i32) -> Value {
        let response = self.call(method, params);
        assert_eq!(response["error"]["code"], code, "{response}");
        response
    }
}
