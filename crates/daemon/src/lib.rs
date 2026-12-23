//! Loopback alone does not authenticate callers: a browser can initiate local requests.

mod auth;
mod browser;
mod changes;
mod frame;
#[cfg(target_os = "macos")]
mod mutation;
mod protocol;
#[cfg(any(target_os = "macos", all(test, unix)))]
mod retry_ledger;
mod server;
mod vault_changes;
mod web;

pub use auth::{AuthToken, AuthTokenError};
pub use browser::VaultViews;
pub use changes::ChangeFeed;
pub use frame::DEFAULT_MAX_FRAME_BYTES;
#[cfg(target_os = "macos")]
pub use mutation::VaultMutations;
pub use protocol::{
    FRAME_TOO_LARGE, INVALID_PARAMS, INVALID_REQUEST, JSONRPC_VERSION, METHOD_NOT_FOUND,
    PARSE_ERROR, RESPONSE_TOO_LARGE, RpcError, UNAUTHORIZED,
};
pub use server::{MethodRegistry, RegistryError, RpcServer, ServerConfig, ServerError};
pub use vault_changes::{VaultChangeError, VaultChanges};
pub use web::{WebServer, WebToken};
