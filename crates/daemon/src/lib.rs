//! Loopback alone does not authenticate callers: a browser can initiate local requests.

mod auth;
mod changes;
mod frame;
mod protocol;
mod retry;
mod server;
mod vault_changes;

pub use auth::{AuthToken, AuthTokenError};
pub use changes::ChangeFeed;
pub use frame::DEFAULT_MAX_FRAME_BYTES;
pub use protocol::{
    FRAME_TOO_LARGE, INVALID_PARAMS, INVALID_REQUEST, JSONRPC_VERSION, METHOD_NOT_FOUND,
    PARSE_ERROR, RpcError, UNAUTHORIZED,
};
pub use retry::RetryLedger;
pub use server::{MethodRegistry, RegistryError, RpcServer, ServerConfig, ServerError};
pub use vault_changes::{VaultChangeError, VaultChanges};
