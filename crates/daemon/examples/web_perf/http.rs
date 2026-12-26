use std::io::{Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

use serde_json::{Value, json};

const IO_TIMEOUT: Duration = Duration::from_secs(60);

pub struct HttpResponse {
    pub status: u16,
    pub body: Vec<u8>,
}

#[derive(Debug)]
pub struct RpcError {
    pub code: i64,
    pub message: String,
}

#[derive(Debug)]
pub enum RpcReply {
    Ok(Value),
    Error(RpcError),
}

pub fn get(addr: SocketAddr, path: &str) -> Result<HttpResponse, String> {
    request(
        addr,
        &format!("GET {path} HTTP/1.1\r\nHost: {addr}\r\nConnection: close\r\n\r\n"),
    )
    .map_err(|error| format!("GET {path}: {error}"))
}

pub fn rpc(
    addr: SocketAddr,
    token: &str,
    method: &str,
    params: Option<Value>,
) -> Result<RpcReply, String> {
    let mut request_value = json!({"jsonrpc": "2.0", "method": method, "id": 1});
    if let Some(params) = params {
        request_value["params"] = params;
    }
    let body = request_value.to_string();
    let response = request(
        addr,
        &format!(
            "POST /api HTTP/1.1\r\nHost: {addr}\r\nOrigin: http://{addr}\r\nAuthorization: Bearer {token}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        ),
    )
    .map_err(|error| format!("{method}: {error}"))?;
    if response.status != 200 {
        return Err(format!("HTTP {} from {method}", response.status));
    }
    let payload: Value = serde_json::from_slice(&response.body)
        .map_err(|error| format!("invalid JSON response from {method}: {error}"))?;
    if let Some(error) = payload.get("error") {
        let code = error["code"].as_i64().unwrap_or_default();
        let message = error["message"].as_str().unwrap_or("").to_owned();
        return Ok(RpcReply::Error(RpcError { code, message }));
    }
    let result = payload
        .get("result")
        .cloned()
        .ok_or_else(|| format!("missing result in response from {method}"))?;
    Ok(RpcReply::Ok(result))
}

fn request(addr: SocketAddr, raw: &str) -> Result<HttpResponse, String> {
    let mut stream = TcpStream::connect_timeout(&addr, IO_TIMEOUT)
        .map_err(|error| format!("cannot connect to {addr}: {error}"))?;
    stream
        .set_read_timeout(Some(IO_TIMEOUT))
        .map_err(|error| format!("cannot set read timeout: {error}"))?;
    stream
        .set_write_timeout(Some(IO_TIMEOUT))
        .map_err(|error| format!("cannot set write timeout: {error}"))?;
    stream
        .write_all(raw.as_bytes())
        .map_err(|error| format!("cannot send request to {addr}: {error}"))?;
    let mut response = Vec::new();
    let mut chunk = [0u8; 4096];
    let header_end = loop {
        if let Some(position) = response.windows(4).position(|window| window == b"\r\n\r\n") {
            break position;
        }
        let bytes = stream
            .read(&mut chunk)
            .map_err(|error| format!("cannot read response headers from {addr}: {error}"))?;
        if bytes == 0 {
            return Err(format!(
                "connection closed before response headers from {addr}"
            ));
        }
        response.extend_from_slice(&chunk[..bytes]);
    };
    let head = std::str::from_utf8(&response[..header_end])
        .map_err(|error| format!("non-UTF-8 response headers: {error}"))?;
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|value| value.parse::<u16>().ok())
        .ok_or_else(|| format!("missing status line from {addr}"))?;
    let content_length = head.lines().skip(1).find_map(|line| {
        let (name, value) = line.split_once(':')?;
        name.eq_ignore_ascii_case("content-length")
            .then(|| value.trim().parse::<usize>().ok())
            .flatten()
    });
    let body_start = header_end + 4;
    if let Some(content_length) = content_length {
        let total = body_start
            .checked_add(content_length)
            .ok_or_else(|| format!("content-length overflow from {addr}"))?;
        while response.len() < total {
            let bytes = stream
                .read(&mut chunk)
                .map_err(|error| format!("cannot read response body from {addr}: {error}"))?;
            if bytes == 0 {
                return Err(format!(
                    "connection closed before response body from {addr}"
                ));
            }
            response.extend_from_slice(&chunk[..bytes]);
        }
        response.truncate(total);
    } else {
        loop {
            let bytes = stream
                .read(&mut chunk)
                .map_err(|error| format!("cannot read response body from {addr}: {error}"))?;
            if bytes == 0 {
                break;
            }
            response.extend_from_slice(&chunk[..bytes]);
        }
    }
    Ok(HttpResponse {
        status,
        body: response[body_start..].to_vec(),
    })
}
