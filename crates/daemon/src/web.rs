use std::future::poll_fn;
use std::net::{SocketAddr, TcpListener};
use std::pin::Pin;
use std::sync::{Arc, OnceLock};
use std::task::Poll;
use std::thread::{self, JoinHandle};
use std::time::Duration;

use axum::Router;
use axum::body::{Body, Bytes, HttpBody};
use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderName, HeaderValue, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::any;
use exponential_org::FileRevision;
use hyper_util::rt::{TokioExecutor, TokioIo, TokioTimer};
use hyper_util::server::conn::auto::Builder;
use hyper_util::service::TowerToHyperService;
use tokio::sync::{Semaphore, oneshot, watch};
use tokio::task::JoinSet;

use crate::auth::AuthToken;
use crate::protocol::{RequestId, RpcError, RpcResponse};
use crate::server::handle_web_value;
use crate::{DEFAULT_MAX_FRAME_BYTES, MethodRegistry, ServerError};

const DEFAULT_MAX_CONNECTIONS: usize = 64;
const DEFAULT_HEADER_READ_TIMEOUT: Duration = Duration::from_secs(5);
const DEFAULT_GRACEFUL_SHUTDOWN_TIMEOUT: Duration = Duration::from_secs(1);
const REQUEST_BODY_TIMEOUT: Duration = Duration::from_secs(10);
const REJECTION_DRAIN_TIMEOUT: Duration = Duration::from_millis(100);

pub struct WebToken {
    value: String,
}

impl WebToken {
    pub fn generate() -> Result<Self, getrandom::Error> {
        let mut bytes = [0; 32];
        getrandom::fill(&mut bytes)?;
        let value = bytes.iter().map(|byte| format!("{byte:02x}")).collect();
        Ok(Self { value })
    }

    pub fn expose(&self) -> &str {
        &self.value
    }
}

#[derive(Clone, Debug)]
pub struct WebServerConfig {
    pub max_connections: usize,
    pub header_read_timeout: Duration,
    pub graceful_shutdown_timeout: Duration,
}

impl Default for WebServerConfig {
    fn default() -> Self {
        Self {
            max_connections: DEFAULT_MAX_CONNECTIONS,
            header_read_timeout: DEFAULT_HEADER_READ_TIMEOUT,
            graceful_shutdown_timeout: DEFAULT_GRACEFUL_SHUTDOWN_TIMEOUT,
        }
    }
}

impl WebServerConfig {
    pub fn new() -> Self {
        Self::default()
    }

    fn validate(&self) -> Result<(), ServerError> {
        if self.max_connections == 0 {
            return Err(ServerError::InvalidConfig(
                "max_connections must be greater than zero",
            ));
        }
        if self.max_connections > Semaphore::MAX_PERMITS {
            return Err(ServerError::InvalidConfig(
                "max_connections exceeds the semaphore limit",
            ));
        }
        if self.header_read_timeout.is_zero() {
            return Err(ServerError::InvalidConfig(
                "header_read_timeout must be greater than zero",
            ));
        }
        if self.graceful_shutdown_timeout.is_zero() {
            return Err(ServerError::InvalidConfig(
                "graceful_shutdown_timeout must be greater than zero",
            ));
        }
        Ok(())
    }
}

struct WebState {
    authority: String,
    origin: String,
    token: AuthToken,
    registry: MethodRegistry,
}

pub struct WebServer {
    local_addr: SocketAddr,
    shutdown: Option<oneshot::Sender<()>>,
    thread: Option<JoinHandle<()>>,
}

impl WebServer {
    pub fn bind(
        addr: SocketAddr,
        token: WebToken,
        registry: MethodRegistry,
    ) -> Result<Self, ServerError> {
        Self::bind_with_config(addr, token, registry, WebServerConfig::default())
    }

    pub fn bind_with_config(
        addr: SocketAddr,
        token: WebToken,
        registry: MethodRegistry,
        config: WebServerConfig,
    ) -> Result<Self, ServerError> {
        if !addr.ip().is_loopback() {
            return Err(ServerError::NonLoopbackAddress(addr));
        }
        config.validate()?;
        let listener = TcpListener::bind(addr)?;
        listener.set_nonblocking(true)?;
        let local_addr = listener.local_addr()?;
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()?;
        let listener = {
            let _guard = runtime.enter();
            tokio::net::TcpListener::from_std(listener)?
        };
        let authority = local_addr.to_string();
        let state = Arc::new(WebState {
            origin: format!("http://{authority}"),
            authority,
            token: AuthToken::new(token.value).expect("generated web token is not empty"),
            registry,
        });
        let app = Router::new().fallback(any(handle)).with_state(state);
        let (shutdown, receiver) = oneshot::channel();
        let thread = thread::Builder::new()
            .name("exp-web".into())
            .spawn(move || {
                let remaining = runtime.block_on(run_web(listener, app, config, receiver));
                runtime.shutdown_timeout(remaining);
            })?;
        Ok(Self {
            local_addr,
            shutdown: Some(shutdown),
            thread: Some(thread),
        })
    }

    pub fn local_addr(&self) -> SocketAddr {
        self.local_addr
    }

    pub fn shutdown(mut self) {
        self.stop();
    }

    fn stop(&mut self) {
        if let Some(shutdown) = self.shutdown.take() {
            let _ = shutdown.send(());
        }
        if let Some(thread) = self.thread.take() {
            let _ = thread.join();
        }
    }
}

impl Drop for WebServer {
    fn drop(&mut self) {
        self.stop();
    }
}

async fn run_web(
    listener: tokio::net::TcpListener,
    app: Router,
    config: WebServerConfig,
    shutdown: oneshot::Receiver<()>,
) -> Duration {
    tokio::pin!(shutdown);
    let semaphore = Arc::new(Semaphore::new(config.max_connections));
    let (shutdown_tx, shutdown_rx) = watch::channel(false);
    let mut tasks = JoinSet::new();
    loop {
        while tasks.try_join_next().is_some() {}
        let permit = tokio::select! {
            biased;
            _ = &mut shutdown => break,
            permit = Arc::clone(&semaphore).acquire_owned() => match permit {
                Ok(permit) => permit,
                Err(_) => break,
            },
        };
        let accepted = tokio::select! {
            biased;
            _ = &mut shutdown => {
                drop(permit);
                break;
            }
            accepted = listener.accept() => accepted,
        };
        let stream = match accepted {
            Ok((stream, _)) => stream,
            Err(_) => {
                drop(permit);
                tokio::time::sleep(Duration::from_millis(10)).await;
                continue;
            }
        };
        let _ = stream.set_nodelay(true);
        let app = app.clone();
        let header_read_timeout = config.header_read_timeout;
        let mut connection_shutdown = shutdown_rx.clone();
        tasks.spawn(async move {
            let _permit = permit;
            serve_web_connection(stream, app, header_read_timeout, &mut connection_shutdown).await;
        });
    }
    let shutdown_deadline = tokio::time::Instant::now() + config.graceful_shutdown_timeout;
    let _ = shutdown_tx.send(true);
    let drain = async { while tasks.join_next().await.is_some() {} };
    let remaining = shutdown_deadline.saturating_duration_since(tokio::time::Instant::now());
    if tokio::time::timeout(remaining, drain).await.is_err() {
        tasks.abort_all();
        while tasks.join_next().await.is_some() {}
    }
    shutdown_deadline.saturating_duration_since(tokio::time::Instant::now())
}

async fn serve_web_connection(
    stream: tokio::net::TcpStream,
    app: Router,
    header_read_timeout: Duration,
    shutdown: &mut watch::Receiver<bool>,
) {
    let io = TokioIo::new(stream);
    let service = TowerToHyperService::new(app);
    let mut builder = Builder::new(TokioExecutor::new());
    builder.http1().timer(TokioTimer::new());
    builder
        .http1()
        .header_read_timeout(Some(header_read_timeout));
    let connection = builder.serve_connection(io, service);
    tokio::pin!(connection);
    let mut graceful = *shutdown.borrow();
    if graceful {
        connection.as_mut().graceful_shutdown();
    }
    loop {
        if graceful {
            let _ = connection.as_mut().await;
            break;
        }
        tokio::select! {
            result = connection.as_mut() => {
                let _ = result;
                break;
            }
            changed = shutdown.changed() => {
                let shutdown_now = match changed {
                    Ok(()) => *shutdown.borrow(),
                    Err(_) => true,
                };
                if shutdown_now {
                    graceful = true;
                    connection.as_mut().graceful_shutdown();
                }
            }
        }
    }
}

fn single_header(headers: &HeaderMap, name: header::HeaderName) -> Option<&str> {
    let mut values = headers.get_all(name).iter();
    let value = values.next()?.to_str().ok()?;
    if values.next().is_some() {
        return None;
    }
    Some(value)
}

enum BodyReadError {
    TooLarge,
    TimedOut,
    Read,
}

async fn read_bounded_body(body: Body) -> Result<Bytes, BodyReadError> {
    let mut body = body;
    let mut buffer = Vec::new();
    let deadline = tokio::time::Instant::now() + REQUEST_BODY_TIMEOUT;
    loop {
        let next =
            tokio::time::timeout_at(deadline, poll_fn(|cx| Pin::new(&mut body).poll_frame(cx)))
                .await;
        let frame = match next {
            Err(_) => return Err(BodyReadError::TimedOut),
            Ok(None) => return Ok(Bytes::from(buffer)),
            Ok(Some(Err(_))) => return Err(BodyReadError::Read),
            Ok(Some(Ok(frame))) => frame,
        };
        if let Ok(data) = frame.into_data() {
            if data.len() > DEFAULT_MAX_FRAME_BYTES - buffer.len() {
                discard_body_bounded(body).await;
                return Err(BodyReadError::TooLarge);
            }
            buffer.extend_from_slice(&data);
        }
    }
}

// Stops before polling once the limit is reached, so the final frame may overshoot it.
async fn discard_body_bounded(body: Body) {
    let mut body = body;
    let mut drained = 0usize;
    let drain = poll_fn(|cx| {
        loop {
            if drained >= DEFAULT_MAX_FRAME_BYTES {
                return Poll::Ready(());
            }
            match Pin::new(&mut body).poll_frame(cx) {
                Poll::Ready(Some(Ok(frame))) => {
                    if let Ok(data) = frame.into_data() {
                        drained = drained.saturating_add(data.len());
                    }
                }
                Poll::Ready(Some(Err(_)) | None) => return Poll::Ready(()),
                Poll::Pending => return Poll::Pending,
            }
        }
    });
    let _ = tokio::time::timeout(REJECTION_DRAIN_TIMEOUT, drain).await;
}

fn status_response(status: StatusCode) -> Response {
    (
        status,
        [
            (header::CACHE_CONTROL, "no-store"),
            (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        ],
    )
        .into_response()
}

async fn reject(request: Request, status: StatusCode) -> Response {
    discard_body_bounded(request.into_body()).await;
    status_response(status)
}

async fn handle(State(state): State<Arc<WebState>>, request: Request) -> Response {
    let (method, path, has_query, host_ok, origin_ok, authorized, content_type_ok) = {
        let headers = request.headers();
        let method = request.method().clone();
        let path = request.uri().path().to_owned();
        let has_query = request.uri().query().is_some();
        let host_ok = single_header(headers, header::HOST) == Some(state.authority.as_str());
        let origin_ok = single_header(headers, header::ORIGIN) == Some(state.origin.as_str());
        let authorized = single_header(headers, header::AUTHORIZATION)
            .and_then(|value| value.strip_prefix("Bearer "))
            .is_some_and(|candidate| state.token.verify(candidate));
        let content_type_ok =
            single_header(headers, header::CONTENT_TYPE) == Some("application/json");
        (
            method,
            path,
            has_query,
            host_ok,
            origin_ok,
            authorized,
            content_type_ok,
        )
    };
    if !host_ok {
        return reject(request, StatusCode::FORBIDDEN).await;
    }
    if method == Method::GET {
        if path == "/asset-version.json" {
            discard_body_bounded(request.into_body()).await;
            return version_response();
        }
        if path == "/sw.js" {
            discard_body_bounded(request.into_body()).await;
            return service_worker_response();
        }
        if let Some(asset) = web_asset(&path) {
            discard_body_bounded(request.into_body()).await;
            return asset_response(asset.content_type, asset.body);
        }
        return reject(request, StatusCode::NOT_FOUND).await;
    }
    if method != Method::POST || path != "/api" {
        return reject(request, StatusCode::NOT_FOUND).await;
    }
    if has_query {
        return reject(request, StatusCode::BAD_REQUEST).await;
    }
    if !origin_ok {
        return reject(request, StatusCode::FORBIDDEN).await;
    }
    if !authorized {
        return reject(request, StatusCode::UNAUTHORIZED).await;
    }
    if !content_type_ok {
        return reject(request, StatusCode::UNSUPPORTED_MEDIA_TYPE).await;
    }
    let body = match read_bounded_body(request.into_body()).await {
        Ok(body) => body,
        Err(BodyReadError::TooLarge) => return status_response(StatusCode::PAYLOAD_TOO_LARGE),
        Err(BodyReadError::TimedOut) => return status_response(StatusCode::REQUEST_TIMEOUT),
        Err(BodyReadError::Read) => return status_response(StatusCode::BAD_REQUEST),
    };
    let state = Arc::clone(&state);
    let response = tokio::task::spawn_blocking(move || match std::str::from_utf8(&body) {
        Ok(line) => match serde_json::from_str(line) {
            Ok(value) => handle_web_value(value, &state.registry),
            Err(_) => Some(encode_error(RpcError::parse_error("invalid JSON"))),
        },
        Err(_) => Some(encode_error(RpcError::parse_error(
            "frame must be valid UTF-8",
        ))),
    })
    .await;
    let response = match response {
        Ok(response) => response,
        Err(_) => return status_response(StatusCode::INTERNAL_SERVER_ERROR),
    };
    match response {
        Some(body) => (
            [
                (header::CONTENT_TYPE, "application/json"),
                (header::CACHE_CONTROL, "no-store"),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            ],
            body,
        )
            .into_response(),
        None => status_response(StatusCode::NO_CONTENT),
    }
}

const WEB_CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; manifest-src 'self'; worker-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

struct WebAsset {
    content_type: &'static str,
    body: &'static [u8],
}

struct StaticAsset {
    path: &'static str,
    content_type: &'static str,
    body: &'static [u8],
}

const SHELL_HTML: &[u8] = include_bytes!("../web/index.html");
const SERVICE_WORKER_JS: &[u8] = include_bytes!("../web/sw.js");

const STATIC_ASSETS: &[StaticAsset] = &[
    StaticAsset {
        path: "/app.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/app.js"),
    },
    StaticAsset {
        path: "/pwa-policy.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/pwa-policy.js"),
    },
    StaticAsset {
        path: "/pwa.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/pwa.js"),
    },
    StaticAsset {
        path: "/commands.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/commands.js"),
    },
    StaticAsset {
        path: "/keys.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/keys.js"),
    },
    StaticAsset {
        path: "/palette.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/palette.js"),
    },
    StaticAsset {
        path: "/help.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/help.js"),
    },
    StaticAsset {
        path: "/remap.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/remap.js"),
    },
    StaticAsset {
        path: "/boot.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/boot.js"),
    },
    StaticAsset {
        path: "/safe-dom.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/safe-dom.js"),
    },
    StaticAsset {
        path: "/dates.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/dates.js"),
    },
    StaticAsset {
        path: "/fields.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/fields.js"),
    },
    StaticAsset {
        path: "/bulk.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/bulk.js"),
    },
    StaticAsset {
        path: "/signals.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/signals.js"),
    },
    StaticAsset {
        path: "/controls.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/controls.js"),
    },
    StaticAsset {
        path: "/views.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/views.js"),
    },
    StaticAsset {
        path: "/surfaces.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/surfaces.js"),
    },
    StaticAsset {
        path: "/conflicts.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/conflicts.js"),
    },
    StaticAsset {
        path: "/dom.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/dom.js"),
    },
    StaticAsset {
        path: "/export.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/export.js"),
    },
    StaticAsset {
        path: "/workspace.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/workspace.js"),
    },
    StaticAsset {
        path: "/dispatcher.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/dispatcher.js"),
    },
    StaticAsset {
        path: "/drafts.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/drafts.js"),
    },
    StaticAsset {
        path: "/history.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/history.js"),
    },
    StaticAsset {
        path: "/composer.js",
        content_type: "text/javascript; charset=utf-8",
        body: include_bytes!("../web/composer.js"),
    },
    StaticAsset {
        path: "/favicon.ico",
        content_type: "image/x-icon",
        body: include_bytes!("../web/favicon.ico"),
    },
    StaticAsset {
        path: "/app.css",
        content_type: "text/css; charset=utf-8",
        body: include_bytes!("../web/app.css"),
    },
    StaticAsset {
        path: "/manifest.webmanifest",
        content_type: "application/manifest+json; charset=utf-8",
        body: include_bytes!("../web/manifest.webmanifest"),
    },
    StaticAsset {
        path: "/icons/icon.svg",
        content_type: "image/svg+xml; charset=utf-8",
        body: include_bytes!("../web/icons/icon.svg"),
    },
    StaticAsset {
        path: "/icons/icon-192.png",
        content_type: "image/png",
        body: include_bytes!("../web/icons/icon-192.png"),
    },
    StaticAsset {
        path: "/icons/icon-512.png",
        content_type: "image/png",
        body: include_bytes!("../web/icons/icon-512.png"),
    },
    StaticAsset {
        path: "/icons/icon-maskable-512.png",
        content_type: "image/png",
        body: include_bytes!("../web/icons/icon-maskable-512.png"),
    },
    StaticAsset {
        path: "/icons/NOTICE.txt",
        content_type: "text/plain; charset=utf-8",
        body: include_bytes!("../web/icons/NOTICE.txt"),
    },
    StaticAsset {
        path: "/fonts/IBMPlexSans-Regular.woff2",
        content_type: "font/woff2",
        body: include_bytes!("../web/fonts/IBMPlexSans-Regular.woff2"),
    },
    StaticAsset {
        path: "/fonts/IBMPlexSans-Medium.woff2",
        content_type: "font/woff2",
        body: include_bytes!("../web/fonts/IBMPlexSans-Medium.woff2"),
    },
    StaticAsset {
        path: "/fonts/IBMPlexSans-SemiBold.woff2",
        content_type: "font/woff2",
        body: include_bytes!("../web/fonts/IBMPlexSans-SemiBold.woff2"),
    },
    StaticAsset {
        path: "/fonts/IBMPlexMono-Regular.woff2",
        content_type: "font/woff2",
        body: include_bytes!("../web/fonts/IBMPlexMono-Regular.woff2"),
    },
    StaticAsset {
        path: "/fonts/IBMPlexMono-Medium.woff2",
        content_type: "font/woff2",
        body: include_bytes!("../web/fonts/IBMPlexMono-Medium.woff2"),
    },
    StaticAsset {
        path: "/fonts/IBMPlexMono-SemiBold.woff2",
        content_type: "font/woff2",
        body: include_bytes!("../web/fonts/IBMPlexMono-SemiBold.woff2"),
    },
    StaticAsset {
        path: "/fonts/OFL.txt",
        content_type: "text/plain; charset=utf-8",
        body: include_bytes!("../web/fonts/OFL.txt"),
    },
    StaticAsset {
        path: "/fonts/NOTICE.txt",
        content_type: "text/plain; charset=utf-8",
        body: include_bytes!("../web/fonts/NOTICE.txt"),
    },
];

static ASSET_VERSION: OnceLock<String> = OnceLock::new();

pub(crate) fn asset_version() -> &'static str {
    ASSET_VERSION.get_or_init(compute_asset_version)
}

fn compute_asset_version() -> String {
    let mut bytes = Vec::new();
    append_asset_digest_input(&mut bytes, "/", SHELL_HTML);
    for asset in STATIC_ASSETS {
        append_asset_digest_input(&mut bytes, asset.path, asset.body);
    }
    append_asset_digest_input(&mut bytes, "/sw.js", SERVICE_WORKER_JS);
    let revision = FileRevision::from_bytes(&bytes).to_string();
    revision
        .split_once(' ')
        .map_or(revision.clone(), |(hex, _)| hex.to_owned())
}

fn append_asset_digest_input(input: &mut Vec<u8>, label: &str, body: &[u8]) {
    input.extend_from_slice(label.as_bytes());
    input.push(0);
    input.extend_from_slice(&(body.len() as u64).to_be_bytes());
    input.extend_from_slice(body);
}

fn shell_asset() -> WebAsset {
    WebAsset {
        content_type: "text/html; charset=utf-8",
        body: SHELL_HTML,
    }
}

fn web_asset(path: &str) -> Option<WebAsset> {
    if path == "/" || is_shell_route(path) {
        return Some(shell_asset());
    }
    STATIC_ASSETS
        .iter()
        .find(|asset| asset.path == path)
        .map(|asset| WebAsset {
            content_type: asset.content_type,
            body: asset.body,
        })
}

fn is_shell_route(path: &str) -> bool {
    const EXACT: [&str; 20] = [
        "/triage",
        "/tags",
        "/my-work",
        "/inbox",
        "/conflicts",
        "/tasks",
        "/list",
        "/active",
        "/backlog",
        "/board",
        "/outline",
        "/projects",
        "/goals",
        "/areas",
        "/cycles",
        "/roadmap",
        "/calendar",
        "/views",
        "/notes",
        "/archive",
    ];
    const PREFIXES: [&str; 9] = [
        "/tasks/",
        "/keys/",
        "/projects/",
        "/goals/",
        "/areas/",
        "/cycles/",
        "/views/",
        "/notes/",
        "/tags/",
    ];
    if EXACT.contains(&path) || path == "/search" || path == "/settings" || path == "/help" {
        return true;
    }
    PREFIXES.iter().any(|prefix| {
        path.strip_prefix(prefix)
            .is_some_and(|rest| !rest.is_empty() && !rest.contains('/'))
    })
}

fn asset_headers(content_type: &'static str) -> [(HeaderName, &'static str); 6] {
    [
        (header::CONTENT_TYPE, content_type),
        (header::CACHE_CONTROL, "no-store"),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::CONTENT_SECURITY_POLICY, WEB_CSP),
        (HeaderName::from_static("referrer-policy"), "no-referrer"),
        (
            HeaderName::from_static("cross-origin-resource-policy"),
            "same-origin",
        ),
    ]
}

fn asset_response(content_type: &'static str, body: &'static [u8]) -> Response {
    (asset_headers(content_type), body).into_response()
}

fn version_response() -> Response {
    let version = asset_version();
    let body = format!("{{\"version\":\"{version}\"}}");
    (asset_headers("application/json"), body).into_response()
}

fn service_worker_response() -> Response {
    let version = asset_version();
    let mut body = format!("self.__EXP_ASSET_VERSION__ = \"{version}\";\n").into_bytes();
    body.extend_from_slice(SERVICE_WORKER_JS);
    let mut response = body.into_response();
    let headers = response.headers_mut();
    for (name, value) in asset_headers("text/javascript; charset=utf-8") {
        headers.insert(name, HeaderValue::from_static(value));
    }
    headers.insert(
        HeaderName::from_static("service-worker-allowed"),
        HeaderValue::from_static("/"),
    );
    response
}

fn encode_error(error: RpcError) -> Vec<u8> {
    serde_json::to_vec(&RpcResponse::error(RequestId::Null, error))
        .expect("fixed parse error must serialize")
}
