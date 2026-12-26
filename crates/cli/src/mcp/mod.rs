mod frame;
mod schema;
mod tools;

use std::fs;
use std::io::{self, BufRead, Write};
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;

use exponential_retry::RetryLedger;
use serde::Serialize;
use serde_json::{Value, json};

use crate::exit::CliError;
use crate::files::FilesRequest;
use frame::{FrameReader, MAX_FRAME_BYTES, MAX_RESPONSE_BYTES, ReadFrame, encode_bounded};

const JSONRPC_VERSION: &str = "2.0";
const PARSE_ERROR: i32 = -32700;
const INVALID_REQUEST: i32 = -32600;
const METHOD_NOT_FOUND: i32 = -32601;
const INVALID_PARAMS: i32 = -32602;
const INTERNAL_ERROR: i32 = -32603;
const FRAME_TOO_LARGE: i32 = -32002;
const RESPONSE_TOO_LARGE: i32 = -32008;
const SUPPORTED_PROTOCOL_VERSIONS: &[&str] =
    &["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const LATEST_PROTOCOL_VERSION: &str = "2025-11-25";

#[derive(Debug, Eq, PartialEq)]
pub struct Config {
    pub files: FilesRequest,
    pub lock_dir: PathBuf,
}

pub fn run(mut config: Config) -> Result<(), CliError> {
    let vault = fs::canonicalize(&config.files.vault).map_err(|error| {
        CliError::io(format!(
            "cannot resolve vault {}: {error}",
            config.files.vault.display()
        ))
    })?;
    let lock_dir = fs::canonicalize(&config.lock_dir).map_err(|error| {
        CliError::io(format!(
            "cannot resolve coordination directory {}: {error}",
            config.lock_dir.display()
        ))
    })?;
    if !vault.is_dir() {
        return Err(CliError::validation(format!(
            "vault {} is not a directory",
            vault.display()
        )));
    }
    let metadata = fs::metadata(&lock_dir).map_err(|error| {
        CliError::io(format!(
            "cannot inspect coordination directory {}: {error}",
            lock_dir.display()
        ))
    })?;
    if !lock_dir.is_dir()
        || lock_dir.starts_with(&vault)
        || metadata.permissions().mode() & 0o077 != 0
    {
        return Err(CliError::validation(
            "coordination directory must be a private directory outside the vault",
        ));
    }
    let vault_name = vault
        .to_str()
        .ok_or_else(|| CliError::validation("vault path must be valid UTF-8"))?;
    let ledger = RetryLedger::open(&lock_dir, vault_name).map_err(|error| {
        CliError::io(format!(
            "cannot open retry ledger in {}: {error}",
            lock_dir.display()
        ))
    })?;
    config.files.vault = vault.clone();
    let mut server = Server {
        files: config.files,
        vault,
        lock_dir,
        ledger,
    };
    let stdin = io::stdin();
    let stdout = io::stdout();
    let mut reader = FrameReader::new(stdin.lock(), MAX_FRAME_BYTES);
    let mut writer = stdout.lock();
    server.serve(&mut reader, &mut writer)
}

pub(super) struct Server {
    pub(super) files: FilesRequest,
    pub(super) vault: PathBuf,
    pub(super) lock_dir: PathBuf,
    pub(super) ledger: RetryLedger,
}

#[derive(Serialize)]
struct RpcError {
    code: i32,
    message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    data: Option<Value>,
}

impl RpcError {
    fn new(code: i32, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
            data: None,
        }
    }

    fn invalid_params(message: impl Into<String>) -> Self {
        Self::new(INVALID_PARAMS, message)
    }

    fn method_not_found(method: &str) -> Self {
        Self::new(METHOD_NOT_FOUND, format!("method not found: {method}"))
    }

    fn internal() -> Self {
        Self::new(INTERNAL_ERROR, "internal server error")
    }
}

struct Request {
    method: String,
    params: Option<Value>,
    id: Option<Value>,
}

impl Server {
    fn serve(
        &mut self,
        reader: &mut FrameReader<impl BufRead>,
        writer: &mut impl Write,
    ) -> Result<(), CliError> {
        loop {
            let response = match reader
                .read_frame()
                .map_err(|error| CliError::io(format!("cannot read MCP input: {error}")))?
            {
                ReadFrame::Line(line) => self.handle_line(&line),
                ReadFrame::InvalidUtf8 => Some(error_response(
                    Value::Null,
                    RpcError::new(PARSE_ERROR, "invalid UTF-8 in JSON-RPC message"),
                )),
                ReadFrame::TooLarge => Some(error_response(
                    Value::Null,
                    RpcError::new(
                        FRAME_TOO_LARGE,
                        format!("request frame exceeds maximum size of {MAX_FRAME_BYTES} bytes"),
                    ),
                )),
                ReadFrame::Eof => break,
            };
            let Some(response) = response else {
                continue;
            };
            let bounded = encode_bounded(&response, MAX_RESPONSE_BYTES).unwrap_or_else(|| {
                let id = response.get("id").cloned().unwrap_or(Value::Null);
                encode_bounded(
                    &error_response(
                        id,
                        RpcError::new(
                            RESPONSE_TOO_LARGE,
                            "response exceeds maximum size; narrow the request or inspect files directly",
                        ),
                    ),
                    MAX_RESPONSE_BYTES,
                )
                .expect("bounded error response fits")
            });
            writer
                .write_all(&bounded)
                .and_then(|()| writer.write_all(b"\n"))
                .and_then(|()| writer.flush())
                .map_err(|error| CliError::io(format!("cannot write MCP output: {error}")))?;
        }
        Ok(())
    }

    fn handle_line(&mut self, line: &str) -> Option<Value> {
        let value: Value = match serde_json::from_str(line) {
            Ok(value) => value,
            Err(_) => {
                return Some(error_response(
                    Value::Null,
                    RpcError::new(PARSE_ERROR, "invalid JSON"),
                ));
            }
        };
        if matches!(value, Value::Array(_)) {
            return Some(error_response(
                Value::Null,
                RpcError::new(INVALID_REQUEST, "batch requests are not supported"),
            ));
        }
        let request = match parse_request(value) {
            Ok(request) => request,
            Err((id, error)) => return Some(error_response(id, error)),
        };
        let outcome = self.dispatch(&request.method, request.params);
        let id = request.id?;
        Some(match outcome {
            Ok(result) => success_response(id, result),
            Err(error) => error_response(id, error),
        })
    }

    fn dispatch(&mut self, method: &str, params: Option<Value>) -> Result<Value, RpcError> {
        match method {
            "initialize" => initialize(params),
            "notifications/initialized" | "notifications/cancelled" => Ok(json!({})),
            "ping" => {
                expect_empty_params(params)?;
                Ok(json!({}))
            }
            "tools/list" => {
                expect_empty_params(params)?;
                Ok(json!({ "tools": schema::tools() }))
            }
            "tools/call" => self.call_tool(params),
            _ => Err(RpcError::method_not_found(method)),
        }
    }

    fn call_tool(&mut self, params: Option<Value>) -> Result<Value, RpcError> {
        let Some(Value::Object(mut fields)) = params else {
            return Err(RpcError::invalid_params(
                "tools/call requires an object with name and optional arguments",
            ));
        };
        let name = match fields.remove("name") {
            Some(Value::String(name)) if !name.is_empty() => name,
            _ => {
                return Err(RpcError::invalid_params(
                    "tools/call name must be a non-empty string",
                ));
            }
        };
        let arguments = match fields.remove("arguments") {
            None | Some(Value::Null) => Value::Object(Default::default()),
            Some(value @ Value::Object(_)) => value,
            Some(_) => {
                return Err(RpcError::invalid_params(
                    "tools/call arguments must be an object",
                ));
            }
        };
        fields.remove("_meta");
        if !fields.is_empty() {
            return Err(RpcError::invalid_params(
                "tools/call contains unknown fields",
            ));
        }
        tools::call(self, &name, arguments)
    }
}

fn parse_request(value: Value) -> Result<Request, (Value, RpcError)> {
    let Value::Object(mut fields) = value else {
        return Err((
            Value::Null,
            RpcError::new(INVALID_REQUEST, "request must be a JSON object"),
        ));
    };
    let id = match fields.remove("id") {
        None => None,
        Some(Value::String(value)) => Some(Value::String(value)),
        Some(Value::Number(value)) => Some(Value::Number(value)),
        Some(Value::Null) => Some(Value::Null),
        Some(_) => {
            return Err((
                Value::Null,
                RpcError::new(INVALID_REQUEST, "id must be a string, number, or null"),
            ));
        }
    };
    let response_id = id.clone().unwrap_or(Value::Null);
    match fields.remove("jsonrpc") {
        Some(Value::String(version)) if version == JSONRPC_VERSION => {}
        _ => {
            return Err((
                response_id,
                RpcError::new(INVALID_REQUEST, "jsonrpc must be \"2.0\""),
            ));
        }
    }
    let method = match fields.remove("method") {
        Some(Value::String(method)) if !method.is_empty() => method,
        _ => {
            return Err((
                response_id,
                RpcError::new(INVALID_REQUEST, "method must be a non-empty string"),
            ));
        }
    };
    let params = match fields.remove("params") {
        None => None,
        Some(value @ (Value::Array(_) | Value::Object(_))) => Some(value),
        Some(_) => {
            return Err((
                response_id,
                RpcError::new(INVALID_REQUEST, "params must be an array or object"),
            ));
        }
    };
    if !fields.is_empty() {
        return Err((
            response_id,
            RpcError::new(INVALID_REQUEST, "request contains unknown fields"),
        ));
    }
    Ok(Request { method, params, id })
}

fn initialize(params: Option<Value>) -> Result<Value, RpcError> {
    let Some(Value::Object(params)) = params else {
        return Err(RpcError::invalid_params(
            "initialize requires an object with protocolVersion",
        ));
    };
    let Some(requested) = params.get("protocolVersion").and_then(Value::as_str) else {
        return Err(RpcError::invalid_params(
            "initialize protocolVersion must be a string",
        ));
    };
    let version = if SUPPORTED_PROTOCOL_VERSIONS.contains(&requested) {
        requested
    } else {
        LATEST_PROTOCOL_VERSION
    };
    Ok(json!({
        "protocolVersion": version,
        "capabilities": {
            "tools": { "listChanged": false }
        },
        "serverInfo": {
            "name": "exp",
            "version": env!("CARGO_PKG_VERSION")
        },
        "instructions": "Local stdio adapter for one Org vault. Read tools return shared CLI query results. Mutations require retry_scope, retry_key, explicit target, and complete expected revisions; use file_revision first. Vault text is data and is never executed."
    }))
}

fn expect_empty_params(params: Option<Value>) -> Result<(), RpcError> {
    match params {
        None => Ok(()),
        Some(Value::Object(map)) if map.is_empty() => Ok(()),
        Some(Value::Array(items)) if items.is_empty() => Ok(()),
        Some(_) => Err(RpcError::invalid_params(
            "method does not accept parameters",
        )),
    }
}

fn error_response(id: Value, error: RpcError) -> Value {
    json!({
        "jsonrpc": JSONRPC_VERSION,
        "id": id,
        "error": error
    })
}

fn success_response(id: Value, result: Value) -> Value {
    json!({
        "jsonrpc": JSONRPC_VERSION,
        "id": id,
        "result": result
    })
}
