use std::net::{SocketAddr, TcpListener};
use std::sync::Arc;
use std::thread::{self, JoinHandle};
use std::time::Duration;

use axum::body::to_bytes;
use axum::extract::{Request, State};
use axum::http::{HeaderMap, Method, StatusCode, header};
use axum::response::{IntoResponse, Response};
use axum::routing::any;
use axum::{Json, Router};
use tokio::sync::oneshot;

use crate::auth::{AUTH_METHOD, AuthToken};
use crate::protocol::{RpcError, RpcResponse, parse_request};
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

async fn handle(State(state): State<Arc<WebState>>, request: Request) -> Response {
    let headers = request.headers();
    if single_header(headers, header::HOST) != Some(state.authority.as_str()) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let method = request.method();
    let path = request.uri().path();
    if *method == Method::GET && (path == "/" || path == "/app.js") {
        let (content_type, body) = if path == "/" {
            (
                "text/html; charset=utf-8",
                include_str!("../web/index.html"),
            )
        } else {
            (
                "text/javascript; charset=utf-8",
                include_str!("../web/app.js"),
            )
        };
        return (
            [
                (header::CONTENT_TYPE, content_type),
                (header::CACHE_CONTROL, "no-store"),
                (header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
                (header::CONTENT_SECURITY_POLICY, "default-src 'none'; script-src 'self'; connect-src 'self'; style-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"),
            ],
            body,
        ).into_response();
    }
    if *method != Method::POST || path != "/api" {
        return StatusCode::NOT_FOUND.into_response();
    }
    if single_header(headers, header::ORIGIN) != Some(state.origin.as_str()) {
        return StatusCode::FORBIDDEN.into_response();
    }
    let authorized = single_header(headers, header::AUTHORIZATION)
        .and_then(|value| value.strip_prefix("Bearer "))
        .is_some_and(|candidate| state.token.verify(candidate));
    if !authorized {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    if single_header(headers, header::CONTENT_TYPE) != Some("application/json") {
        return StatusCode::UNSUPPORTED_MEDIA_TYPE.into_response();
    }
    let body = match tokio::time::timeout(
        Duration::from_secs(10),
        to_bytes(request.into_body(), DEFAULT_MAX_FRAME_BYTES),
    )
    .await
    {
        Ok(Ok(body)) => body,
        Ok(Err(_)) => return StatusCode::PAYLOAD_TOO_LARGE.into_response(),
        Err(_) => return StatusCode::REQUEST_TIMEOUT.into_response(),
    };
    let response = match std::str::from_utf8(&body) {
        Ok(line) => match serde_json::from_str(line)
            .map_err(|error| {
                (
                    crate::protocol::RequestId::Null,
                    RpcError::parse_error(format!("invalid JSON: {error}")),
                )
            })
            .and_then(parse_request)
        {
            Ok(request) => {
                let result = if request.method == AUTH_METHOD {
                    Err(RpcError::method_not_found(&request.method))
                } else {
                    state.registry.dispatch(&request.method, request.params)
                };
                request.id.map(|id| match result {
                    Ok(value) => RpcResponse::result(id, value),
                    Err(error) => RpcResponse::error(id, error),
                })
            }
            Err((id, error)) => Some(RpcResponse::error(id, error)),
        },
        Err(_) => Some(RpcResponse::error(
            crate::protocol::RequestId::Null,
            RpcError::parse_error("request must be valid UTF-8"),
        )),
    };
    match response {
        Some(response) => ([(header::CACHE_CONTROL, "no-store")], Json(response)).into_response(),
        None => StatusCode::NO_CONTENT.into_response(),
    }
}
