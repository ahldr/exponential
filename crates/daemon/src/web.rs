use std::future::poll_fn;
use std::net::{SocketAddr, TcpListener};
use std::pin::Pin;
use std::sync::Arc;
use std::task::Poll;
use std::thread::{self, JoinHandle};
use std::time::Duration;

use axum::Router;
use axum::body::{Body, Bytes, HttpBody};
use axum::extract::{Request, State};
use axum::http::{HeaderMap, HeaderName, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::any;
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

const WEB_CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

struct WebAsset {
    content_type: &'static str,
    body: &'static [u8],
}

fn shell_asset() -> WebAsset {
    WebAsset {
        content_type: "text/html; charset=utf-8",
        body: include_bytes!("../web/index.html"),
    }
}

fn web_asset(path: &str) -> Option<WebAsset> {
    let asset = match path {
        "/app.js" => WebAsset {
            content_type: "text/javascript; charset=utf-8",
            body: include_bytes!("../web/app.js"),
        },
        "/commands.js" => WebAsset {
            content_type: "text/javascript; charset=utf-8",
            body: include_bytes!("../web/commands.js"),
        },
        "/keys.js" => WebAsset {
            content_type: "text/javascript; charset=utf-8",
            body: include_bytes!("../web/keys.js"),
        },
        "/palette.js" => WebAsset {
            content_type: "text/javascript; charset=utf-8",
            body: include_bytes!("../web/palette.js"),
        },
        "/help.js" => WebAsset {
            content_type: "text/javascript; charset=utf-8",
            body: include_bytes!("../web/help.js"),
        },
        "/boot.js" => WebAsset {
            content_type: "text/javascript; charset=utf-8",
            body: include_bytes!("../web/boot.js"),
        },
        "/safe-dom.js" => WebAsset {
            content_type: "text/javascript; charset=utf-8",
            body: include_bytes!("../web/safe-dom.js"),
        },
        "/dates.js" => WebAsset {
            content_type: "text/javascript; charset=utf-8",
            body: include_bytes!("../web/dates.js"),
        },
        "/signals.js" => WebAsset {
            content_type: "text/javascript; charset=utf-8",
            body: include_bytes!("../web/signals.js"),
        },
        "/controls.js" => WebAsset {
            content_type: "text/javascript; charset=utf-8",
            body: include_bytes!("../web/controls.js"),
        },
        "/views.js" => WebAsset {
            content_type: "text/javascript; charset=utf-8",
            body: include_bytes!("../web/views.js"),
        },
        "/surfaces.js" => WebAsset {
            content_type: "text/javascript; charset=utf-8",
            body: include_bytes!("../web/surfaces.js"),
        },
        "/dom.js" => WebAsset {
            content_type: "text/javascript; charset=utf-8",
            body: include_bytes!("../web/dom.js"),
        },
        "/app.css" => WebAsset {
            content_type: "text/css; charset=utf-8",
            body: include_bytes!("../web/app.css"),
        },
        "/fonts/IBMPlexSans-Regular.woff2" => WebAsset {
            content_type: "font/woff2",
            body: include_bytes!("../web/fonts/IBMPlexSans-Regular.woff2"),
        },
        "/fonts/IBMPlexSans-Medium.woff2" => WebAsset {
            content_type: "font/woff2",
            body: include_bytes!("../web/fonts/IBMPlexSans-Medium.woff2"),
        },
        "/fonts/IBMPlexSans-SemiBold.woff2" => WebAsset {
            content_type: "font/woff2",
            body: include_bytes!("../web/fonts/IBMPlexSans-SemiBold.woff2"),
        },
        "/fonts/IBMPlexMono-Regular.woff2" => WebAsset {
            content_type: "font/woff2",
            body: include_bytes!("../web/fonts/IBMPlexMono-Regular.woff2"),
        },
        "/fonts/IBMPlexMono-Medium.woff2" => WebAsset {
            content_type: "font/woff2",
            body: include_bytes!("../web/fonts/IBMPlexMono-Medium.woff2"),
        },
        "/fonts/IBMPlexMono-SemiBold.woff2" => WebAsset {
            content_type: "font/woff2",
            body: include_bytes!("../web/fonts/IBMPlexMono-SemiBold.woff2"),
        },
        "/fonts/OFL.txt" => WebAsset {
            content_type: "text/plain; charset=utf-8",
            body: include_bytes!("../web/fonts/OFL.txt"),
        },
        "/fonts/NOTICE.txt" => WebAsset {
            content_type: "text/plain; charset=utf-8",
            body: include_bytes!("../web/fonts/NOTICE.txt"),
        },
        _ if path == "/" || is_shell_route(path) => shell_asset(),
        _ => return None,
    };
    Some(asset)
}

fn is_shell_route(path: &str) -> bool {
    const EXACT: [&str; 18] = [
        "/triage",
        "/my-work",
        "/inbox",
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

fn asset_response(content_type: &'static str, body: &'static [u8]) -> Response {
    let headers = [
        (header::CONTENT_TYPE, content_type),
        (header::CACHE_CONTROL, "no-store"),
        (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
        (header::CONTENT_SECURITY_POLICY, WEB_CSP),
        (HeaderName::from_static("referrer-policy"), "no-referrer"),
        (
            HeaderName::from_static("cross-origin-resource-policy"),
            "same-origin",
        ),
    ];
    (headers, body).into_response()
}

fn encode_error(error: RpcError) -> Vec<u8> {
    serde_json::to_vec(&RpcResponse::error(RequestId::Null, error))
        .expect("fixed parse error must serialize")
}
