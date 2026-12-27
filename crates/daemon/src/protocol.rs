use serde::{Deserialize, Serialize};
use serde_json::{Map, Number, Value};

pub const JSONRPC_VERSION: &str = "2.0";

pub const PARSE_ERROR: i32 = -32700;
pub const INVALID_REQUEST: i32 = -32600;
pub const METHOD_NOT_FOUND: i32 = -32601;
pub const INVALID_PARAMS: i32 = -32602;
pub const UNAUTHORIZED: i32 = -32001;
pub const FRAME_TOO_LARGE: i32 = -32002;
pub const STALE_REVISION: i32 = -32003;
pub const CURSOR_RESYNC: i32 = -32005;
pub const SERVICE_UNAVAILABLE: i32 = -32006;
pub const UNCERTAIN_OUTCOME: i32 = -32007;
pub const RESPONSE_TOO_LARGE: i32 = -32008;
pub const NODE_NOT_FOUND: i32 = -32009;
pub const AMBIGUOUS_NODE: i32 = -32010;
pub const READ_ONLY: i32 = -32011;
pub const UNSUPPORTED_SYNTAX: i32 = -32012;
pub const QUERY_TOO_LARGE: i32 = -32013;

pub(crate) const MAX_BODY_BYTES: usize = exponential_commands::MAX_BODY_BYTES;
pub(crate) const MAX_PREVIEW_BYTES: usize = exponential_commands::MAX_PREVIEW_BYTES;
pub(crate) const HISTORY_MAX_ENTRIES: usize = exponential_commands::HISTORY_MAX_ENTRIES;
pub(crate) const HISTORY_MAX_BYTES: usize = exponential_commands::HISTORY_MAX_BYTES;

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(untagged)]
pub(crate) enum RequestId {
    String(String),
    Number(Number),
    Null,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct RpcRequest {
    pub(crate) method: String,
    pub(crate) params: Option<Value>,
    pub(crate) id: Option<RequestId>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub(crate) struct RpcResponse {
    pub(crate) jsonrpc: &'static str,
    #[serde(flatten)]
    pub(crate) payload: RpcPayload,
    pub(crate) id: RequestId,
}

impl RpcResponse {
    pub(crate) fn result(id: RequestId, value: Value) -> Self {
        Self {
            jsonrpc: JSONRPC_VERSION,
            payload: RpcPayload::Result(value),
            id,
        }
    }

    pub(crate) fn error(id: RequestId, error: RpcError) -> Self {
        Self {
            jsonrpc: JSONRPC_VERSION,
            payload: RpcPayload::Error(error),
            id,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub(crate) enum RpcPayload {
    Result(Value),
    Error(RpcError),
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct RpcError {
    pub code: i32,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<Value>,
}

impl RpcError {
    pub fn new(code: i32, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            data: None,
        }
    }

    pub fn parse_error(message: impl Into<String>) -> Self {
        Self::new(PARSE_ERROR, message)
    }

    pub fn invalid_request(message: impl Into<String>) -> Self {
        Self::new(INVALID_REQUEST, message)
    }

    pub fn method_not_found(method: &str) -> Self {
        Self::new(METHOD_NOT_FOUND, format!("method not found: {method}"))
    }

    pub fn invalid_params(message: impl Into<String>) -> Self {
        Self::new(INVALID_PARAMS, message)
    }

    pub fn unauthorized(message: impl Into<String>) -> Self {
        Self::new(UNAUTHORIZED, message)
    }

    pub fn frame_too_large(max_bytes: usize) -> Self {
        Self::new(
            FRAME_TOO_LARGE,
            format!("request frame exceeds maximum size of {max_bytes} bytes"),
        )
    }

    pub fn with_data(mut self, data: Value) -> Self {
        self.data = Some(data);
        self
    }
}

pub(crate) fn parse_request(value: Value) -> Result<RpcRequest, (RequestId, RpcError)> {
    let Value::Object(mut fields) = value else {
        return Err((
            RequestId::Null,
            RpcError::invalid_request("request must be a JSON object"),
        ));
    };

    let id = parse_id(&mut fields)?;
    let response_id = || id.clone().unwrap_or(RequestId::Null);

    match fields.remove("jsonrpc") {
        Some(Value::String(version)) if version == JSONRPC_VERSION => {}
        _ => {
            return Err((
                response_id(),
                RpcError::invalid_request("jsonrpc must be \"2.0\""),
            ));
        }
    }

    let method = match fields.remove("method") {
        Some(Value::String(method)) if !method.is_empty() => method,
        _ => {
            return Err((
                response_id(),
                RpcError::invalid_request("method must be a non-empty string"),
            ));
        }
    };

    let params = match fields.remove("params") {
        None => None,
        Some(value @ (Value::Array(_) | Value::Object(_))) => Some(value),
        Some(_) => {
            return Err((
                response_id(),
                RpcError::invalid_request("params must be an array or object"),
            ));
        }
    };

    if !fields.is_empty() {
        return Err((
            response_id(),
            RpcError::invalid_request("request contains unknown fields"),
        ));
    }

    Ok(RpcRequest { method, params, id })
}

fn parse_id(fields: &mut Map<String, Value>) -> Result<Option<RequestId>, (RequestId, RpcError)> {
    match fields.remove("id") {
        None => Ok(None),
        Some(Value::String(value)) => Ok(Some(RequestId::String(value))),
        Some(Value::Number(value)) => Ok(Some(RequestId::Number(value))),
        Some(Value::Null) => Ok(Some(RequestId::Null)),
        Some(_) => Err((
            RequestId::Null,
            RpcError::invalid_request("id must be a string, number, or null"),
        )),
    }
}
