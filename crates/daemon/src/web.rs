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
use tokio::sync::oneshot;

use crate::auth::AuthToken;
use crate::protocol::{RequestId, RpcError, RpcResponse};
use crate::server::handle_web_value;
use crate::{DEFAULT_MAX_FRAME_BYTES, MethodRegistry, ServerError};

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
        if !addr.ip().is_loopback() {
            return Err(ServerError::NonLoopbackAddress(addr));
        }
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
                runtime.block_on(async move {
                    tokio::select! {
                        _ = axum::serve(listener, app) => {}
                        _ = receiver => {}
                    }
                });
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

fn single_header(headers: &HeaderMap, name: header::HeaderName) -> Option<&str> {
    let mut values = headers.get_all(name).iter();
    let value = values.next()?.to_str().ok()?;
    if values.next().is_some() {
        return None;
    }
    Some(value)
}

const REQUEST_BODY_TIMEOUT: Duration = Duration::from_secs(10);

enum BodyReadError {
    TooLarge,
    TimedOut,
    Read,
}

async fn read_bounded_body(body: Body) -> Result<Bytes, BodyReadError> {
    let mut body = body;
    let mut buffer = Vec::new();
    let mut too_large = false;
    let read = poll_fn(|cx| {
        loop {
            match Pin::new(&mut body).poll_frame(cx) {
                Poll::Ready(Some(Ok(frame))) => {
                    if let Ok(data) = frame.into_data()
                        && !too_large
                    {
                        if data.len() > DEFAULT_MAX_FRAME_BYTES - buffer.len() {
                            too_large = true;
                            buffer.clear();
                        } else {
                            buffer.extend_from_slice(&data);
                        }
                    }
                }
                Poll::Ready(Some(Err(_))) => return Poll::Ready(Err(BodyReadError::Read)),
                Poll::Ready(None) => {
                    return Poll::Ready(if too_large {
                        Err(BodyReadError::TooLarge)
                    } else {
                        Ok(Bytes::from(std::mem::take(&mut buffer)))
                    });
                }
                Poll::Pending => return Poll::Pending,
            }
        }
    });
    match tokio::time::timeout(REQUEST_BODY_TIMEOUT, read).await {
        Ok(result) => result,
        Err(_) => Err(BodyReadError::TimedOut),
    }
}

async fn discard_body(body: Body) {
    let mut body = body;
    let drain = poll_fn(|cx| {
        loop {
            match Pin::new(&mut body).poll_frame(cx) {
                Poll::Ready(Some(Ok(_))) => {}
                Poll::Ready(Some(Err(_)) | None) => return Poll::Ready(()),
                Poll::Pending => return Poll::Pending,
            }
        }
    });
    let _ = tokio::time::timeout(REQUEST_BODY_TIMEOUT, drain).await;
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
    discard_body(request.into_body()).await;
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
            discard_body(request.into_body()).await;
            return version_response();
        }
        if path == "/sw.js" {
            discard_body(request.into_body()).await;
            return service_worker_response();
        }
        if let Some(asset) = web_asset(&path) {
            discard_body(request.into_body()).await;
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
    let response = match std::str::from_utf8(&body) {
        Ok(line) => match serde_json::from_str(line) {
            Ok(value) => handle_web_value(value, &state.registry),
            Err(_) => Some(encode_error(RpcError::parse_error("invalid JSON"))),
        },
        Err(_) => Some(encode_error(RpcError::parse_error(
            "frame must be valid UTF-8",
        ))),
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
