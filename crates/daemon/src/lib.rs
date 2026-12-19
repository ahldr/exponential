//! Loopback alone does not authenticate callers: a browser can initiate local requests.

mod auth;
mod frame;
mod protocol;
mod server;
mod web;

pub use auth::{AuthToken, AuthTokenError};
pub use frame::DEFAULT_MAX_FRAME_BYTES;
pub use protocol::{
    FRAME_TOO_LARGE, INVALID_PARAMS, INVALID_REQUEST, JSONRPC_VERSION, METHOD_NOT_FOUND,
    PARSE_ERROR, RpcError, UNAUTHORIZED,
};
pub use server::{MethodRegistry, RegistryError, RpcServer, ServerConfig, ServerError};
pub use web::{WebServer, WebToken};
