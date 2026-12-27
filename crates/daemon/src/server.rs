use std::collections::{BTreeMap, BTreeSet};
use std::error::Error;
use std::fmt;
use std::io::{self, ErrorKind, Write};
use std::net::{Shutdown, SocketAddr, TcpListener, TcpStream};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use exponential_core::CommandName;
use serde::Deserialize;
use serde_json::{Value, json};

use crate::auth::{AUTH_METHOD, AuthToken};
use crate::frame::{
    DEFAULT_MAX_FRAME_BYTES, FrameReader, ReadFrame, write_encoded, write_response,
};
use crate::protocol::{RESPONSE_TOO_LARGE, RequestId, RpcError, RpcResponse, parse_request};

const DEFAULT_READ_TIMEOUT: Duration = Duration::from_secs(30);
const DEFAULT_WRITE_TIMEOUT: Duration = Duration::from_secs(10);
const DEFAULT_MAX_CONNECTIONS: usize = 64;
const READ_POLL_SLICE: Duration = Duration::from_millis(50);
const WAKEUP_CONNECT_TIMEOUT: Duration = Duration::from_millis(200);
pub(crate) const MAX_BATCH_REQUESTS: usize = 64;
pub(crate) const MAX_RESPONSE_BYTES: usize = 1024 * 1024;

type HandlerFn = Box<dyn Fn(Option<Value>) -> Result<Value, RpcError> + Send + Sync>;

#[derive(Clone, Debug)]
pub struct ServerConfig {
    pub bind_addr: SocketAddr,
    pub auth_token: AuthToken,
    pub max_frame_bytes: usize,
    pub read_timeout: Duration,
    pub write_timeout: Duration,
    pub max_connections: usize,
}

impl ServerConfig {
    pub fn new(bind_addr: SocketAddr, auth_token: AuthToken) -> Self {
        Self {
            bind_addr,
            auth_token,
            max_frame_bytes: DEFAULT_MAX_FRAME_BYTES,
            read_timeout: DEFAULT_READ_TIMEOUT,
            write_timeout: DEFAULT_WRITE_TIMEOUT,
            max_connections: DEFAULT_MAX_CONNECTIONS,
        }
    }

    fn validate(&self) -> Result<(), ServerError> {
        if !self.bind_addr.ip().is_loopback() {
            return Err(ServerError::NonLoopbackAddress(self.bind_addr));
        }
        if self.max_frame_bytes == 0 {
            return Err(ServerError::InvalidConfig(
                "max_frame_bytes must be greater than zero",
            ));
        }
        if self.read_timeout.is_zero() {
            return Err(ServerError::InvalidConfig(
                "read_timeout must be greater than zero",
            ));
        }
        if self.write_timeout.is_zero() {
            return Err(ServerError::InvalidConfig(
                "write_timeout must be greater than zero",
            ));
        }
        if self.max_connections == 0 {
            return Err(ServerError::InvalidConfig(
                "max_connections must be greater than zero",
            ));
        }
        Ok(())
    }
}

#[derive(Debug)]
pub enum ServerError {
    NonLoopbackAddress(SocketAddr),
    InvalidConfig(&'static str),
    Io(io::Error),
}

impl fmt::Display for ServerError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NonLoopbackAddress(addr) => {
                write!(formatter, "daemon refuses non-loopback bind address {addr}")
            }
            Self::InvalidConfig(reason) => write!(formatter, "invalid server config: {reason}"),
            Self::Io(error) => write!(formatter, "daemon socket error: {error}"),
        }
    }
}

impl Error for ServerError {
    fn source(&self) -> Option<&(dyn Error + 'static)> {
        match self {
            Self::Io(error) => Some(error),
            _ => None,
        }
    }
}

impl From<io::Error> for ServerError {
    fn from(error: io::Error) -> Self {
        Self::Io(error)
    }
}

#[derive(Debug, Eq, PartialEq)]
pub enum RegistryError {
    ReservedMethod(String),
    DuplicateMethod(String),
}

impl fmt::Display for RegistryError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ReservedMethod(method) => {
                write!(formatter, "method {method} is reserved for authentication")
            }
            Self::DuplicateMethod(method) => {
                write!(formatter, "method {method} is already registered")
            }
        }
    }
}

impl Error for RegistryError {}

#[derive(Default)]
pub struct MethodRegistry {
    handlers: BTreeMap<String, HandlerFn>,
    names: Arc<Mutex<BTreeSet<String>>>,
}

impl MethodRegistry {
    pub(crate) fn ensure_available(&self, methods: &[&str]) -> Result<(), RegistryError> {
        for &method in methods {
            if method == AUTH_METHOD {
                return Err(RegistryError::ReservedMethod(method.into()));
            }
            if self.handlers.contains_key(method) {
                return Err(RegistryError::DuplicateMethod(method.into()));
            }
        }
        Ok(())
    }
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_builtins() -> Self {
        let mut registry = Self::new();
        registry
            .register("system.ping", |params| {
                expect_no_params(params)?;
                Ok(json!({ "status": "ok" }))
            })
            .expect("built-in system.ping must register cleanly");
        registry
            .register("system.commands", |params| {
                expect_no_params(params)?;
                let commands: Vec<&'static str> = CommandName::ALL
                    .iter()
                    .map(|command| command.as_str())
                    .collect();
                Ok(json!({ "commands": commands }))
            })
            .expect("built-in system.commands must register cleanly");
        registry
    }

    pub(crate) fn method_names(&self) -> Arc<Mutex<BTreeSet<String>>> {
        Arc::clone(&self.names)
    }

    pub fn register<F>(
        &mut self,
        method: impl Into<String>,
        handler: F,
    ) -> Result<(), RegistryError>
    where
        F: Fn(Option<Value>) -> Result<Value, RpcError> + Send + Sync + 'static,
    {
        let method = method.into();
        if method == AUTH_METHOD {
            return Err(RegistryError::ReservedMethod(method));
        }
        if self.handlers.contains_key(&method) {
            return Err(RegistryError::DuplicateMethod(method));
        }
        let mut names = match self.names.lock() {
            Ok(guard) => guard,
            Err(poisoned) => {
                self.names.clear_poison();
                poisoned.into_inner()
            }
        };
        names.insert(method.clone());
        drop(names);
        self.handlers.insert(method, Box::new(handler));
        Ok(())
    }

    pub(crate) fn dispatch(&self, method: &str, params: Option<Value>) -> Result<Value, RpcError> {
        self.dispatch_with_limit(method, params, DEFAULT_MAX_FRAME_BYTES)
    }

    pub(crate) fn dispatch_with_limit(
        &self,
        method: &str,
        params: Option<Value>,
        request_bytes: usize,
    ) -> Result<Value, RpcError> {
        if method == "system.capabilities" && !self.handlers.contains_key(method) {
            expect_no_params(params)?;
            return Ok(self.capabilities(request_bytes));
        }
        let Some(handler) = self.handlers.get(method) else {
            return Err(RpcError::method_not_found(method));
        };
        handler(params)
    }

    fn capabilities(&self, request_bytes: usize) -> Value {
        let mut methods: BTreeMap<&str, ()> = self
            .handlers
            .keys()
            .map(|method| (method.as_str(), ()))
            .collect();
        methods.insert("system.capabilities", ());
        let methods: Vec<&str> = methods.into_keys().collect();
        json!({
            "protocol": crate::protocol::JSONRPC_VERSION,
            "protocol_version": 1,
            "editing": self.handlers.contains_key("mutations.retry_scope")
                && (self.handlers.contains_key("node.edit_title")
                    || self.handlers.contains_key("inbox.capture")
                    || self.handlers.contains_key("node.create")),
            "previews": self.handlers.contains_key("batch.preview")
                || self.handlers.contains_key("command.preview"),
            "undo": self.handlers.contains_key("history.undo")
                || self.handlers.contains_key("undo.apply"),
            "notifications": self.handlers.contains_key("notifications.list")
                || self.handlers.contains_key("preferences.get"),
            "search": self.handlers.contains_key("search.query"),
            "changeFeed": self.handlers.contains_key("changes.subscribe")
                && self.handlers.contains_key("changes.poll"),
            "methods": methods,
            "limits": {
                "request_bytes": request_bytes,
                "response_bytes": MAX_RESPONSE_BYTES,
                "batch_requests": MAX_BATCH_REQUESTS,
                "batch_items": MAX_BATCH_REQUESTS,
                "body_bytes": crate::protocol::MAX_BODY_BYTES,
                "preview_bytes": crate::protocol::MAX_PREVIEW_BYTES,
                "history_entries": crate::protocol::HISTORY_MAX_ENTRIES,
                "history_bytes": crate::protocol::HISTORY_MAX_BYTES,
            },
        })
    }
}

pub struct RpcServer {
    local_addr: SocketAddr,
    shutdown: Arc<AtomicBool>,
    accept_thread: Option<JoinHandle<()>>,
}

struct SharedState {
    auth_token: AuthToken,
    registry: MethodRegistry,
    max_frame_bytes: usize,
    read_timeout: Duration,
    write_timeout: Duration,
    max_connections: usize,
    shutdown: Arc<AtomicBool>,
}

impl RpcServer {
    pub fn bind(config: ServerConfig, registry: MethodRegistry) -> Result<Self, ServerError> {
        config.validate()?;
        let listener = TcpListener::bind(config.bind_addr)?;
        let local_addr = listener.local_addr()?;
        let shutdown = Arc::new(AtomicBool::new(false));
        let state = Arc::new(SharedState {
            auth_token: config.auth_token,
            registry,
            max_frame_bytes: config.max_frame_bytes,
            read_timeout: config.read_timeout,
            write_timeout: config.write_timeout,
            max_connections: config.max_connections,
            shutdown: Arc::clone(&shutdown),
        });

        let accept_thread = thread::Builder::new()
            .name("exp-rpc-accept".into())
            .spawn(move || accept_loop(listener, state))?;

        Ok(Self {
            local_addr,
            shutdown,
            accept_thread: Some(accept_thread),
        })
    }

    pub fn local_addr(&self) -> SocketAddr {
        self.local_addr
    }

    pub fn shutdown(mut self) {
        self.stop();
    }

    fn stop(&mut self) {
        self.shutdown.store(true, Ordering::Release);
        let Some(accept_thread) = self.accept_thread.take() else {
            return;
        };
        // Wake a blocking accept() call so shutdown finishes without polling.
        let _ = TcpStream::connect_timeout(&self.local_addr, WAKEUP_CONNECT_TIMEOUT);
        let _ = accept_thread.join();
    }
}

impl Drop for RpcServer {
    fn drop(&mut self) {
        self.stop();
    }
}

fn accept_loop(listener: TcpListener, state: Arc<SharedState>) {
    let mut workers: Vec<JoinHandle<()>> = Vec::new();
    while !state.shutdown.load(Ordering::Acquire) {
        let stream = match listener.accept() {
            Ok((stream, _)) => stream,
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(_) => {
                if state.shutdown.load(Ordering::Acquire) {
                    break;
                }
                thread::sleep(Duration::from_millis(5));
                continue;
            }
        };
        if state.shutdown.load(Ordering::Acquire) {
            break;
        }
        workers.retain(|worker| !worker.is_finished());
        if workers.len() >= state.max_connections {
            continue;
        }
        let conn_state = Arc::clone(&state);
        if let Ok(handle) = thread::Builder::new()
            .name("exp-rpc-conn".into())
            .spawn(move || {
                let _ = serve_connection(stream, &conn_state);
            })
        {
            workers.push(handle);
        }
    }
    for worker in workers {
        let _ = worker.join();
    }
}

fn serve_connection(stream: TcpStream, state: &SharedState) -> io::Result<()> {
    let read_slice = state.read_timeout.min(READ_POLL_SLICE);
    stream.set_read_timeout(Some(read_slice))?;
    stream.set_write_timeout(Some(state.write_timeout))?;
    stream.set_nodelay(true)?;
    let mut writer = stream.try_clone()?;
    let mut frame_reader = FrameReader::new(stream, state.max_frame_bytes);
    let mut authenticated = false;

    while !state.shutdown.load(Ordering::Acquire) {
        let deadline = Instant::now() + state.read_timeout;
        let frame = match frame_reader.read_frame(deadline, &state.shutdown) {
            Ok(frame) => frame,
            Err(error)
                if matches!(
                    error.kind(),
                    ErrorKind::TimedOut | ErrorKind::ConnectionAborted
                ) =>
            {
                break;
            }
            Err(error) if error.kind() == ErrorKind::Interrupted => continue,
            Err(_) => break,
        };

        match frame {
            ReadFrame::Eof | ReadFrame::HttpProbe => break,
            ReadFrame::TooLarge => {
                let response = RpcResponse::error(
                    RequestId::Null,
                    RpcError::frame_too_large(state.max_frame_bytes),
                );
                let _ = write_response(&mut writer, &response);
                let _ = writer.shutdown(Shutdown::Write);
                break;
            }
            ReadFrame::InvalidUtf8 => {
                let response = RpcResponse::error(
                    RequestId::Null,
                    RpcError::parse_error("frame must be valid UTF-8"),
                );
                write_response(&mut writer, &response)?;
            }
            ReadFrame::Line(line) => {
                if let Some(response) = handle_line(&line, state, &mut authenticated) {
                    write_encoded(&mut writer, &response)?;
                }
            }
        }
    }
    Ok(())
}

fn handle_line(line: &str, state: &SharedState, authenticated: &mut bool) -> Option<Vec<u8>> {
    let value: Value = match serde_json::from_str(line) {
        Ok(value) => value,
        Err(_) => {
            return Some(encode_small(&RpcResponse::error(
                RequestId::Null,
                RpcError::parse_error("invalid JSON"),
            )));
        }
    };
    handle_value(value, |request| {
        handle_request(request, state, authenticated)
    })
}

pub(crate) fn handle_web_value(value: Value, registry: &MethodRegistry) -> Option<Vec<u8>> {
    handle_value(value, |request| handle_web_request(request, registry))
}

fn handle_value(
    value: Value,
    mut dispatch: impl FnMut(Value) -> Option<RpcResponse>,
) -> Option<Vec<u8>> {
    match value {
        Value::Array(requests) if requests.is_empty() || requests.len() > MAX_BATCH_REQUESTS => {
            Some(encode_small(&RpcResponse::error(
                RequestId::Null,
                RpcError::invalid_request("batch must contain between 1 and 64 requests"),
            )))
        }
        Value::Array(requests) => handle_batch(requests, &mut dispatch),
        request => handle_single(request, &mut dispatch),
    }
}

fn response_limit_error(id: RequestId) -> RpcResponse {
    RpcResponse::error(
        id,
        RpcError::new(
            RESPONSE_TOO_LARGE,
            "response too large; request may have executed",
        ),
    )
}

fn fallback(request: &Value) -> Result<Option<Vec<u8>>, ()> {
    let response = match parse_request(request.clone()) {
        Ok(request) => request.id.map(response_limit_error),
        Err((id, error)) => Some(RpcResponse::error(id, error)),
    };
    response
        .map(|response| encode_bounded(&response, MAX_RESPONSE_BYTES).ok_or(()))
        .transpose()
}

fn handle_single(
    request: Value,
    dispatch: &mut impl FnMut(Value) -> Option<RpcResponse>,
) -> Option<Vec<u8>> {
    let fallback = match fallback(&request) {
        Ok(fallback) => fallback,
        Err(()) => return Some(encode_small(&response_limit_error(RequestId::Null))),
    };
    dispatch(request).map(|response| {
        encode_bounded(&response, MAX_RESPONSE_BYTES)
            .unwrap_or_else(|| fallback.expect("response has fallback"))
    })
}

fn handle_batch(
    requests: Vec<Value>,
    dispatch: &mut impl FnMut(Value) -> Option<RpcResponse>,
) -> Option<Vec<u8>> {
    let fallbacks: Vec<_> = match requests.iter().map(fallback).collect::<Result<_, _>>() {
        Ok(fallbacks) => fallbacks,
        Err(()) => return Some(encode_small(&response_limit_error(RequestId::Null))),
    };
    let count = fallbacks.iter().flatten().count();
    let reserved = fallbacks
        .iter()
        .flatten()
        .try_fold(2usize + count.saturating_sub(1), |size, item| {
            size.checked_add(item.len())
        });
    let Some(mut reserved) = reserved.filter(|&size| size <= MAX_RESPONSE_BYTES) else {
        return Some(encode_small(&response_limit_error(RequestId::Null)));
    };
    let mut output = Vec::new();
    if count > 0 {
        output.push(b'[');
    }
    let mut first = true;
    for (request, fallback) in requests.into_iter().zip(fallbacks) {
        let response = dispatch(request);
        if let (Some(response), Some(fallback)) = (response, fallback) {
            let fallback_len = fallback.len();
            let budget = MAX_RESPONSE_BYTES - reserved + fallback_len;
            let encoded = encode_bounded(&response, budget).unwrap_or(fallback);
            reserved = reserved - fallback_len + encoded.len();
            if !first {
                output.push(b',');
            }
            first = false;
            output.extend_from_slice(&encoded);
        }
    }
    if count == 0 {
        None
    } else {
        output.push(b']');
        Some(output)
    }
}

struct BoundedBuffer {
    bytes: Vec<u8>,
    limit: usize,
}

impl Write for BoundedBuffer {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        if data.len() > self.limit - self.bytes.len() {
            return Err(io::Error::other("response exceeds limit"));
        }
        self.bytes.extend_from_slice(data);
        Ok(data.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

fn encode_bounded(response: &RpcResponse, limit: usize) -> Option<Vec<u8>> {
    let mut output = BoundedBuffer {
        bytes: Vec::new(),
        limit,
    };
    serde_json::to_writer(&mut output, response).ok()?;
    Some(output.bytes)
}

fn encode_small(response: &RpcResponse) -> Vec<u8> {
    encode_bounded(response, MAX_RESPONSE_BYTES).expect("fixed error fits response limit")
}

fn handle_request(
    value: Value,
    state: &SharedState,
    authenticated: &mut bool,
) -> Option<RpcResponse> {
    let request = match parse_request(value) {
        Ok(request) => request,
        Err((id, error)) => return Some(RpcResponse::error(id, error)),
    };

    let outcome = if request.method == AUTH_METHOD {
        authenticate(request.params, &state.auth_token, authenticated)
    } else if !*authenticated {
        Err(RpcError::unauthorized("authentication required"))
    } else {
        state
            .registry
            .dispatch_with_limit(&request.method, request.params, state.max_frame_bytes)
    };

    let id = request.id?;
    Some(match outcome {
        Ok(result) => RpcResponse::result(id, result),
        Err(error) => RpcResponse::error(id, error),
    })
}

fn handle_web_request(value: Value, registry: &MethodRegistry) -> Option<RpcResponse> {
    let request = match parse_request(value) {
        Ok(request) => request,
        Err((id, error)) => return Some(RpcResponse::error(id, error)),
    };
    let outcome = if request.method == AUTH_METHOD {
        Err(RpcError::method_not_found(&request.method))
    } else {
        registry.dispatch(&request.method, request.params)
    };
    let id = request.id?;
    Some(match outcome {
        Ok(result) => RpcResponse::result(id, result),
        Err(error) => RpcResponse::error(id, error),
    })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AuthParams {
    token: String,
}

fn authenticate(
    params: Option<Value>,
    expected: &AuthToken,
    authenticated: &mut bool,
) -> Result<Value, RpcError> {
    let Some(params) = params else {
        return Err(RpcError::invalid_params("missing params object with token"));
    };
    let parsed: AuthParams = serde_json::from_value(params)
        .map_err(|_| RpcError::invalid_params("expected params object {\"token\": \"...\"}"))?;
    if !expected.verify(&parsed.token) {
        return Err(RpcError::unauthorized("invalid authentication token"));
    }
    *authenticated = true;
    Ok(json!({ "authenticated": true }))
}

pub(crate) fn expect_no_params(params: Option<Value>) -> Result<(), RpcError> {
    match params {
        None => Ok(()),
        Some(Value::Object(map)) if map.is_empty() => Ok(()),
        Some(Value::Array(items)) if items.is_empty() => Ok(()),
        Some(_) => Err(RpcError::invalid_params(
            "method does not accept parameters",
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_rejects_reserved_auth_method_and_duplicates() {
        let mut registry = MethodRegistry::with_builtins();
        let err = registry
            .register("auth.authenticate", |_| Ok(json!({})))
            .unwrap_err();
        assert_eq!(
            err,
            RegistryError::ReservedMethod("auth.authenticate".into())
        );

        let err = registry
            .register("system.ping", |_| Ok(json!({})))
            .unwrap_err();
        assert_eq!(err, RegistryError::DuplicateMethod("system.ping".into()));
    }

    #[test]
    fn registry_capabilities_reports_configured_frame_limit_and_aligned_flags() {
        let mut registry = MethodRegistry::new();
        registry
            .register("node.edit_title", |_| Ok(json!({})))
            .unwrap();
        registry
            .register("changes.poll", |_| Ok(json!({})))
            .unwrap();
        let partial = registry
            .dispatch_with_limit("system.capabilities", None, 32_768)
            .unwrap();
        assert_eq!(partial["protocol"], "2.0");
        assert_eq!(partial["protocol_version"], 1);
        assert_eq!(partial["editing"], false);
        assert_eq!(partial["changeFeed"], false);
        assert_eq!(partial["limits"]["request_bytes"], 32_768);
        assert_eq!(partial["limits"]["batch_requests"], MAX_BATCH_REQUESTS);
        assert_eq!(partial["limits"]["batch_items"], MAX_BATCH_REQUESTS);

        registry
            .register("mutations.retry_scope", |_| Ok(json!({})))
            .unwrap();
        registry
            .register("changes.subscribe", |_| Ok(json!({})))
            .unwrap();
        let complete = registry
            .dispatch_with_limit("system.capabilities", None, 131_072)
            .unwrap();
        assert_eq!(complete["editing"], true);
        assert_eq!(complete["changeFeed"], true);
        assert_eq!(complete["limits"]["request_bytes"], 131_072);
    }

    #[test]
    fn rpc_server_capabilities_reports_custom_max_frame_bytes_over_tcp() {
        use std::io::{BufRead, BufReader};

        let registry = MethodRegistry::with_builtins();
        let mut config = ServerConfig::new(
            "127.0.0.1:0".parse().unwrap(),
            AuthToken::new("secret-cap-token").unwrap(),
        );
        config.max_frame_bytes = 32_768;
        let server = RpcServer::bind(config, registry).unwrap();

        let mut stream = TcpStream::connect(server.local_addr()).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let mut reader = BufReader::new(stream.try_clone().unwrap());

        writeln!(
            stream,
            "{}",
            json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "auth.authenticate",
                "params": { "token": "secret-cap-token" }
            })
        )
        .unwrap();
        let mut line = String::new();
        reader.read_line(&mut line).unwrap();
        let auth: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(auth["result"]["authenticated"], true);

        line.clear();
        writeln!(
            stream,
            "{}",
            json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "system.capabilities"
            })
        )
        .unwrap();
        reader.read_line(&mut line).unwrap();
        let caps: Value = serde_json::from_str(&line).unwrap();
        assert_eq!(caps["result"]["limits"]["request_bytes"], 32_768);
        assert_eq!(caps["result"]["protocol_version"], 1);
        assert_eq!(caps["result"]["protocol"], "2.0");

        server.shutdown();
    }

    #[test]
    fn method_registry_and_browser_capabilities_recover_from_poisoned_names_lock() {
        let root = std::env::temp_dir().join(format!(
            "exp-server-poison-names-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("a.org"), "* TODO One\n").unwrap();

        let mut registry = MethodRegistry::new();
        let views = crate::VaultViews::open(&root, false).unwrap();
        views.register(&mut registry).unwrap();

        let poisoned_names = registry.method_names();
        let _ = std::thread::spawn(move || {
            let _guard = poisoned_names.lock().unwrap();
            panic!("intentional names poison");
        })
        .join();
        assert!(registry.method_names().is_poisoned());

        registry
            .register("custom.after_poison", |_| Ok(json!({})))
            .unwrap();
        assert!(!registry.method_names().is_poisoned());
        let caps = registry.dispatch("system.capabilities", None).unwrap();
        let methods = caps["methods"].as_array().unwrap();
        assert!(
            methods.iter().any(|method| method == "custom.after_poison"),
            "missing method after poison recovery: {methods:?}"
        );

        let poisoned_for_read = registry.method_names();
        let _ = std::thread::spawn(move || {
            let _guard = poisoned_for_read.lock().unwrap();
            panic!("intentional read poison");
        })
        .join();
        assert!(registry.method_names().is_poisoned());
        let caps_after_read = registry.dispatch("system.capabilities", None).unwrap();
        assert!(!registry.method_names().is_poisoned());
        assert!(
            caps_after_read["methods"]
                .as_array()
                .unwrap()
                .iter()
                .any(|method| method == "custom.after_poison")
        );

        let _ = std::fs::remove_dir_all(&root);
    }
}
