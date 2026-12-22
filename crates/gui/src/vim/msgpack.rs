use std::fmt;
use std::io::{self, Read, Write};

const MAX_DEPTH: usize = 64;
const MAX_BYTE_LEN: usize = 16 * 1024 * 1024;
const MAX_COLLECTION_LEN: usize = 1_000_000;

#[derive(Debug, Clone, PartialEq)]
pub enum Value {
    Nil,
    Bool(bool),
    Int(i64),
    UInt(u64),
    Float(f64),
    Str(String),
    Bin(Vec<u8>),
    Array(Vec<Value>),
    Map(Vec<(Value, Value)>),
    Ext(i8, Vec<u8>),
}

impl Value {
    pub fn as_bool(&self) -> Option<bool> {
        match self {
            Self::Bool(value) => Some(*value),
            _ => None,
        }
    }

    pub fn as_i64(&self) -> Option<i64> {
        match self {
            Self::Int(value) => Some(*value),
            Self::UInt(value) => i64::try_from(*value).ok(),
            _ => None,
        }
    }

    pub fn as_u64(&self) -> Option<u64> {
        match self {
            Self::UInt(value) => Some(*value),
            Self::Int(value) => u64::try_from(*value).ok(),
            _ => None,
        }
    }

    pub fn as_usize(&self) -> Option<usize> {
        self.as_u64().and_then(|value| usize::try_from(value).ok())
    }

    pub fn as_str(&self) -> Option<&str> {
        match self {
            Self::Str(value) => Some(value.as_str()),
            _ => None,
        }
    }

    pub fn as_array(&self) -> Option<&[Value]> {
        match self {
            Self::Array(items) => Some(items.as_slice()),
            _ => None,
        }
    }

    pub fn as_map(&self) -> Option<&[(Value, Value)]> {
        match self {
            Self::Map(entries) => Some(entries.as_slice()),
            _ => None,
        }
    }

    pub fn map_get(&self, key: &str) -> Option<&Value> {
        self.as_map()?
            .iter()
            .find_map(|(k, v)| (k.as_str() == Some(key)).then_some(v))
    }
}

impl From<bool> for Value {
    fn from(value: bool) -> Self {
        Self::Bool(value)
    }
}

impl From<i64> for Value {
    fn from(value: i64) -> Self {
        Self::Int(value)
    }
}

impl From<u64> for Value {
    fn from(value: u64) -> Self {
        Self::UInt(value)
    }
}

impl From<usize> for Value {
    fn from(value: usize) -> Self {
        Self::UInt(value as u64)
    }
}

impl From<&str> for Value {
    fn from(value: &str) -> Self {
        Self::Str(value.to_owned())
    }
}

impl From<String> for Value {
    fn from(value: String) -> Self {
        Self::Str(value)
    }
}

impl From<Vec<Value>> for Value {
    fn from(value: Vec<Value>) -> Self {
        Self::Array(value)
    }
}

#[derive(Debug, Clone, PartialEq)]
pub enum RpcMessage {
    Request {
        msgid: u32,
        method: String,
        params: Vec<Value>,
    },
    Response {
        msgid: u32,
        error: Value,
        result: Value,
    },
    Notification {
        method: String,
        params: Vec<Value>,
    },
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CodecError {
    Io(String),
    UnexpectedEof,
    InvalidFormat(String),
}

impl fmt::Display for CodecError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Io(message) => write!(f, "msgpack I/O error: {message}"),
            Self::UnexpectedEof => write!(f, "msgpack unexpected end of stream"),
            Self::InvalidFormat(message) => write!(f, "invalid msgpack format: {message}"),
        }
    }
}

impl std::error::Error for CodecError {}

pub fn write_value<W: Write>(writer: &mut W, value: &Value) -> Result<(), CodecError> {
    match value {
        Value::Nil => write_all(writer, &[0xc0]),
        Value::Bool(false) => write_all(writer, &[0xc2]),
        Value::Bool(true) => write_all(writer, &[0xc3]),
        Value::Int(n) => write_int(writer, *n),
        Value::UInt(n) => write_uint(writer, *n),
        Value::Float(n) => {
            write_all(writer, &[0xcb])?;
            write_all(writer, &n.to_be_bytes())
        }
        Value::Str(s) => write_str(writer, s),
        Value::Bin(bytes) => write_bin(writer, bytes),
        Value::Array(items) => write_array(writer, items),
        Value::Map(entries) => write_map(writer, entries),
        Value::Ext(kind, data) => write_ext(writer, *kind, data),
    }
}

pub fn read_value<R: Read>(reader: &mut R) -> Result<Value, CodecError> {
    read_value_depth(reader, 0)
}

pub fn write_request<W: Write>(
    writer: &mut W,
    msgid: u32,
    method: &str,
    params: &[Value],
) -> Result<(), CodecError> {
    write_all(writer, &[0x94, 0x00])?;
    write_uint(writer, u64::from(msgid))?;
    write_str(writer, method)?;
    write_array(writer, params)
}

pub fn write_notification<W: Write>(
    writer: &mut W,
    method: &str,
    params: &[Value],
) -> Result<(), CodecError> {
    write_all(writer, &[0x93, 0x02])?;
    write_str(writer, method)?;
    write_array(writer, params)
}

pub fn read_rpc_message<R: Read>(reader: &mut R) -> Result<RpcMessage, CodecError> {
    let Value::Array(items) = read_value(reader)? else {
        return Err(CodecError::InvalidFormat(
            "RPC message must be a msgpack array".to_owned(),
        ));
    };
    let mut iter = items.into_iter();
    let kind = iter
        .next()
        .and_then(|value| value.as_u64())
        .ok_or_else(|| {
            CodecError::InvalidFormat("RPC message missing integer type tag".to_owned())
        })?;

    match kind {
        0 => {
            let (Some(msgid_val), Some(method_val), Some(params_val), None) =
                (iter.next(), iter.next(), iter.next(), iter.next())
            else {
                return Err(CodecError::InvalidFormat(
                    "RPC request must have 4 elements".to_owned(),
                ));
            };
            Ok(RpcMessage::Request {
                msgid: expect_msgid(msgid_val)?,
                method: expect_string(method_val, "RPC request method")?,
                params: expect_array(params_val, "RPC request params")?,
            })
        }
        1 => {
            let (Some(msgid_val), Some(error), Some(result), None) =
                (iter.next(), iter.next(), iter.next(), iter.next())
            else {
                return Err(CodecError::InvalidFormat(
                    "RPC response must have 4 elements".to_owned(),
                ));
            };
            Ok(RpcMessage::Response {
                msgid: expect_msgid(msgid_val)?,
                error,
                result,
            })
        }
        2 => {
            let (Some(method_val), Some(params_val), None) =
                (iter.next(), iter.next(), iter.next())
            else {
                return Err(CodecError::InvalidFormat(
                    "RPC notification must have 3 elements".to_owned(),
                ));
            };
            Ok(RpcMessage::Notification {
                method: expect_string(method_val, "RPC notification method")?,
                params: expect_array(params_val, "RPC notification params")?,
            })
        }
        other => Err(CodecError::InvalidFormat(format!(
            "unknown RPC message type {other}"
        ))),
    }
}

fn read_value_depth<R: Read>(reader: &mut R, depth: usize) -> Result<Value, CodecError> {
    if depth > MAX_DEPTH {
        return Err(CodecError::InvalidFormat(format!(
            "msgpack nesting depth exceeds {MAX_DEPTH}"
        )));
    }
    let tag = read_u8(reader)?;
    match tag {
        0x00..=0x7f => Ok(Value::UInt(u64::from(tag))),
        0x80..=0x8f => read_map(reader, usize::from(tag & 0x0f), depth + 1),
        0x90..=0x9f => read_array(reader, usize::from(tag & 0x0f), depth + 1),
        0xa0..=0xbf => read_str(reader, usize::from(tag & 0x1f)),
        0xc0 => Ok(Value::Nil),
        0xc1 => Err(CodecError::InvalidFormat(
            "reserved msgpack tag 0xc1".to_owned(),
        )),
        0xc2 => Ok(Value::Bool(false)),
        0xc3 => Ok(Value::Bool(true)),
        0xc4 => {
            let len = usize::from(read_u8(reader)?);
            read_bytes(reader, len).map(Value::Bin)
        }
        0xc5 => {
            let len = usize::from(read_u16(reader)?);
            read_bytes(reader, len).map(Value::Bin)
        }
        0xc6 => {
            let len = read_len_u32(reader)?;
            read_bytes(reader, len).map(Value::Bin)
        }
        0xc7 => {
            let len = usize::from(read_u8(reader)?);
            read_ext(reader, len)
        }
        0xc8 => {
            let len = usize::from(read_u16(reader)?);
            read_ext(reader, len)
        }
        0xc9 => {
            let len = read_len_u32(reader)?;
            read_ext(reader, len)
        }
        0xca => Ok(Value::Float(f64::from(f32::from_be_bytes(read_fixed(
            reader,
        )?)))),
        0xcb => Ok(Value::Float(f64::from_be_bytes(read_fixed(reader)?))),
        0xcc => Ok(Value::UInt(u64::from(read_u8(reader)?))),
        0xcd => Ok(Value::UInt(u64::from(read_u16(reader)?))),
        0xce => Ok(Value::UInt(u64::from(read_u32(reader)?))),
        0xcf => Ok(Value::UInt(u64::from_be_bytes(read_fixed(reader)?))),
        0xd0 => Ok(Value::Int(i64::from(read_i8(reader)?))),
        0xd1 => Ok(Value::Int(i64::from(i16::from_be_bytes(read_fixed(
            reader,
        )?)))),
        0xd2 => Ok(Value::Int(i64::from(i32::from_be_bytes(read_fixed(
            reader,
        )?)))),
        0xd3 => Ok(Value::Int(i64::from_be_bytes(read_fixed(reader)?))),
        0xd4 => read_ext(reader, 1),
        0xd5 => read_ext(reader, 2),
        0xd6 => read_ext(reader, 4),
        0xd7 => read_ext(reader, 8),
        0xd8 => read_ext(reader, 16),
        0xd9 => {
            let len = usize::from(read_u8(reader)?);
            read_str(reader, len)
        }
        0xda => {
            let len = usize::from(read_u16(reader)?);
            read_str(reader, len)
        }
        0xdb => {
            let len = read_len_u32(reader)?;
            read_str(reader, len)
        }
        0xdc => {
            let len = usize::from(read_u16(reader)?);
            read_array(reader, len, depth + 1)
        }
        0xdd => {
            let len = read_len_u32(reader)?;
            read_array(reader, len, depth + 1)
        }
        0xde => {
            let len = usize::from(read_u16(reader)?);
            read_map(reader, len, depth + 1)
        }
        0xdf => {
            let len = read_len_u32(reader)?;
            read_map(reader, len, depth + 1)
        }
        0xe0..=0xff => Ok(Value::Int(i64::from(i8::from_be_bytes([tag])))),
    }
}

fn write_uint<W: Write>(writer: &mut W, value: u64) -> Result<(), CodecError> {
    if value <= 0x7f {
        write_all(writer, &[value as u8])
    } else if let Ok(v) = u8::try_from(value) {
        write_all(writer, &[0xcc, v])
    } else if let Ok(v) = u16::try_from(value) {
        write_all(writer, &[0xcd])?;
        write_all(writer, &v.to_be_bytes())
    } else if let Ok(v) = u32::try_from(value) {
        write_all(writer, &[0xce])?;
        write_all(writer, &v.to_be_bytes())
    } else {
        write_all(writer, &[0xcf])?;
        write_all(writer, &value.to_be_bytes())
    }
}

fn write_int<W: Write>(writer: &mut W, value: i64) -> Result<(), CodecError> {
    if let Ok(unsigned) = u64::try_from(value) {
        write_uint(writer, unsigned)
    } else if value >= -32 {
        write_all(writer, &(value as i8).to_be_bytes())
    } else if let Ok(v) = i8::try_from(value) {
        write_all(writer, &[0xd0, v.to_be_bytes()[0]])
    } else if let Ok(v) = i16::try_from(value) {
        write_all(writer, &[0xd1])?;
        write_all(writer, &v.to_be_bytes())
    } else if let Ok(v) = i32::try_from(value) {
        write_all(writer, &[0xd2])?;
        write_all(writer, &v.to_be_bytes())
    } else {
        write_all(writer, &[0xd3])?;
        write_all(writer, &value.to_be_bytes())
    }
}

fn write_str<W: Write>(writer: &mut W, value: &str) -> Result<(), CodecError> {
    let bytes = value.as_bytes();
    let len = bytes.len();
    if len <= 31 {
        write_all(writer, &[0xa0 | (len as u8)])?;
    } else if let Ok(len) = u8::try_from(len) {
        write_all(writer, &[0xd9, len])?;
    } else if let Ok(len) = u16::try_from(len) {
        write_all(writer, &[0xda])?;
        write_all(writer, &len.to_be_bytes())?;
    } else if let Ok(len) = u32::try_from(len) {
        write_all(writer, &[0xdb])?;
        write_all(writer, &len.to_be_bytes())?;
    } else {
        return Err(CodecError::InvalidFormat(format!(
            "string length {len} exceeds msgpack u32 limit"
        )));
    }
    write_all(writer, bytes)
}

fn write_bin<W: Write>(writer: &mut W, bytes: &[u8]) -> Result<(), CodecError> {
    let len = bytes.len();
    if let Ok(len) = u8::try_from(len) {
        write_all(writer, &[0xc4, len])?;
    } else if let Ok(len) = u16::try_from(len) {
        write_all(writer, &[0xc5])?;
        write_all(writer, &len.to_be_bytes())?;
    } else if let Ok(len) = u32::try_from(len) {
        write_all(writer, &[0xc6])?;
        write_all(writer, &len.to_be_bytes())?;
    } else {
        return Err(CodecError::InvalidFormat(format!(
            "binary length {len} exceeds msgpack u32 limit"
        )));
    }
    write_all(writer, bytes)
}

fn write_array<W: Write>(writer: &mut W, items: &[Value]) -> Result<(), CodecError> {
    let len = items.len();
    if len <= 15 {
        write_all(writer, &[0x90 | (len as u8)])?;
    } else if let Ok(len) = u16::try_from(len) {
        write_all(writer, &[0xdc])?;
        write_all(writer, &len.to_be_bytes())?;
    } else if let Ok(len) = u32::try_from(len) {
        write_all(writer, &[0xdd])?;
        write_all(writer, &len.to_be_bytes())?;
    } else {
        return Err(CodecError::InvalidFormat(format!(
            "array length {len} exceeds msgpack u32 limit"
        )));
    }
    for item in items {
        write_value(writer, item)?;
    }
    Ok(())
}

fn write_map<W: Write>(writer: &mut W, entries: &[(Value, Value)]) -> Result<(), CodecError> {
    let len = entries.len();
    if len <= 15 {
        write_all(writer, &[0x80 | (len as u8)])?;
    } else if let Ok(len) = u16::try_from(len) {
        write_all(writer, &[0xde])?;
        write_all(writer, &len.to_be_bytes())?;
    } else if let Ok(len) = u32::try_from(len) {
        write_all(writer, &[0xdf])?;
        write_all(writer, &len.to_be_bytes())?;
    } else {
        return Err(CodecError::InvalidFormat(format!(
            "map length {len} exceeds msgpack u32 limit"
        )));
    }
    for (key, value) in entries {
        write_value(writer, key)?;
        write_value(writer, value)?;
    }
    Ok(())
}

fn write_ext<W: Write>(writer: &mut W, kind: i8, data: &[u8]) -> Result<(), CodecError> {
    let kind_byte = kind.to_be_bytes()[0];
    let len = data.len();
    match len {
        1 => write_all(writer, &[0xd4, kind_byte])?,
        2 => write_all(writer, &[0xd5, kind_byte])?,
        4 => write_all(writer, &[0xd6, kind_byte])?,
        8 => write_all(writer, &[0xd7, kind_byte])?,
        16 => write_all(writer, &[0xd8, kind_byte])?,
        _ => {
            if let Ok(len) = u8::try_from(len) {
                write_all(writer, &[0xc7, len, kind_byte])?;
            } else if let Ok(len) = u16::try_from(len) {
                write_all(writer, &[0xc8])?;
                write_all(writer, &len.to_be_bytes())?;
                write_all(writer, &[kind_byte])?;
            } else if let Ok(len) = u32::try_from(len) {
                write_all(writer, &[0xc9])?;
                write_all(writer, &len.to_be_bytes())?;
                write_all(writer, &[kind_byte])?;
            } else {
                return Err(CodecError::InvalidFormat(format!(
                    "ext length {len} exceeds msgpack u32 limit"
                )));
            }
        }
    }
    write_all(writer, data)
}

fn read_fixed<R: Read, const N: usize>(reader: &mut R) -> Result<[u8; N], CodecError> {
    let mut buf = [0u8; N];
    reader.read_exact(&mut buf).map_err(map_io_err)?;
    Ok(buf)
}

fn read_u8<R: Read>(reader: &mut R) -> Result<u8, CodecError> {
    Ok(read_fixed::<R, 1>(reader)?[0])
}

fn read_i8<R: Read>(reader: &mut R) -> Result<i8, CodecError> {
    Ok(i8::from_be_bytes(read_fixed(reader)?))
}

fn read_u16<R: Read>(reader: &mut R) -> Result<u16, CodecError> {
    Ok(u16::from_be_bytes(read_fixed(reader)?))
}

fn read_u32<R: Read>(reader: &mut R) -> Result<u32, CodecError> {
    Ok(u32::from_be_bytes(read_fixed(reader)?))
}

fn read_len_u32<R: Read>(reader: &mut R) -> Result<usize, CodecError> {
    let len = read_u32(reader)?;
    usize::try_from(len)
        .map_err(|_| CodecError::InvalidFormat(format!("length {len} exceeds platform usize")))
}

fn read_bytes<R: Read>(reader: &mut R, len: usize) -> Result<Vec<u8>, CodecError> {
    if len > MAX_BYTE_LEN {
        return Err(CodecError::InvalidFormat(format!(
            "byte payload length {len} exceeds limit {MAX_BYTE_LEN}"
        )));
    }
    // Bound initial allocation so truncated malformed headers cannot trigger OOM.
    let mut buf = Vec::with_capacity(len.min(4096));
    reader
        .by_ref()
        .take(len as u64)
        .read_to_end(&mut buf)
        .map_err(map_io_err)?;
    if buf.len() != len {
        return Err(CodecError::UnexpectedEof);
    }
    Ok(buf)
}

fn read_str<R: Read>(reader: &mut R, len: usize) -> Result<Value, CodecError> {
    let bytes = read_bytes(reader, len)?;
    String::from_utf8(bytes)
        .map(Value::Str)
        .map_err(|err| CodecError::InvalidFormat(format!("invalid utf-8 string: {err}")))
}

fn read_ext<R: Read>(reader: &mut R, len: usize) -> Result<Value, CodecError> {
    let kind = read_i8(reader)?;
    let data = read_bytes(reader, len)?;
    Ok(Value::Ext(kind, data))
}

fn read_array<R: Read>(reader: &mut R, len: usize, depth: usize) -> Result<Value, CodecError> {
    if len > MAX_COLLECTION_LEN {
        return Err(CodecError::InvalidFormat(format!(
            "array length {len} exceeds limit {MAX_COLLECTION_LEN}"
        )));
    }
    let mut items = Vec::with_capacity(len.min(1024));
    for _ in 0..len {
        items.push(read_value_depth(reader, depth)?);
    }
    Ok(Value::Array(items))
}

fn read_map<R: Read>(reader: &mut R, len: usize, depth: usize) -> Result<Value, CodecError> {
    if len > MAX_COLLECTION_LEN {
        return Err(CodecError::InvalidFormat(format!(
            "map length {len} exceeds limit {MAX_COLLECTION_LEN}"
        )));
    }
    let mut entries = Vec::with_capacity(len.min(1024));
    for _ in 0..len {
        let key = read_value_depth(reader, depth)?;
        let value = read_value_depth(reader, depth)?;
        entries.push((key, value));
    }
    Ok(Value::Map(entries))
}

fn expect_msgid(value: Value) -> Result<u32, CodecError> {
    value
        .as_u64()
        .and_then(|n| u32::try_from(n).ok())
        .ok_or_else(|| CodecError::InvalidFormat("RPC msgid must be a u32".to_owned()))
}

fn expect_string(value: Value, field: &str) -> Result<String, CodecError> {
    match value {
        Value::Str(text) => Ok(text),
        _ => Err(CodecError::InvalidFormat(format!(
            "{field} must be a string"
        ))),
    }
}

fn expect_array(value: Value, field: &str) -> Result<Vec<Value>, CodecError> {
    match value {
        Value::Array(items) => Ok(items),
        _ => Err(CodecError::InvalidFormat(format!(
            "{field} must be an array"
        ))),
    }
}

fn write_all<W: Write>(writer: &mut W, bytes: &[u8]) -> Result<(), CodecError> {
    writer.write_all(bytes).map_err(map_io_err)
}

fn map_io_err(err: io::Error) -> CodecError {
    if err.kind() == io::ErrorKind::UnexpectedEof {
        CodecError::UnexpectedEof
    } else {
        CodecError::Io(err.to_string())
    }
}

#[cfg(test)]
mod tests {
    use std::io::Cursor;

    use super::*;

    fn round_trip(value: &Value) -> Value {
        let mut encoded = Vec::new();
        write_value(&mut encoded, value).expect("encode value");
        let mut cursor = Cursor::new(encoded);
        let decoded = read_value(&mut cursor).expect("decode value");
        assert_eq!(cursor.position() as usize, cursor.get_ref().len());
        decoded
    }

    #[test]
    fn round_trips_primitives_and_integers() {
        let cases = [
            Value::Nil,
            Value::Bool(false),
            Value::Bool(true),
            Value::UInt(0),
            Value::UInt(127),
            Value::UInt(128),
            Value::UInt(255),
            Value::UInt(256),
            Value::UInt(u16::MAX as u64),
            Value::UInt(u32::MAX as u64),
            Value::UInt(u64::MAX),
            Value::Int(-1),
            Value::Int(-32),
            Value::Int(-33),
            Value::Int(i8::MIN as i64),
            Value::Int(i16::MIN as i64),
            Value::Int(i32::MIN as i64),
            Value::Int(i64::MIN),
            Value::Float(3.5),
            Value::Float(-0.125),
        ];
        for case in cases {
            assert_eq!(round_trip(&case), case);
        }

        // Positive signed integers encode compactly as unsigned wire tags and read back via as_i64.
        let decoded = round_trip(&Value::Int(42));
        assert_eq!(decoded.as_i64(), Some(42));
        assert_eq!(decoded.as_u64(), Some(42));
    }

    #[test]
    fn decodes_float32_wire_format() {
        let mut bytes = vec![0xca];
        bytes.extend_from_slice(&1.5f32.to_be_bytes());
        let decoded = read_value(&mut Cursor::new(bytes)).expect("decode float32");
        assert_eq!(decoded, Value::Float(1.5));
    }

    #[test]
    fn round_trips_strings_binary_and_ext() {
        let cases = [
            Value::Str(String::new()),
            Value::Str("fixstr".to_owned()),
            Value::Str("a".repeat(32)),
            Value::Str("b".repeat(300)),
            Value::Bin(Vec::new()),
            Value::Bin(vec![0, 1, 255]),
            Value::Bin(vec![0xaa; 300]),
            Value::Ext(0, vec![1]),
            Value::Ext(1, vec![1, 2]),
            Value::Ext(2, vec![1, 2, 3, 4]),
            Value::Ext(-1, vec![0; 8]),
            Value::Ext(7, vec![9; 16]),
            Value::Ext(3, Vec::new()),
            Value::Ext(4, vec![1, 2, 3]),
            Value::Ext(5, vec![0x55; 300]),
        ];
        for case in cases {
            assert_eq!(round_trip(&case), case);
        }
    }

    #[test]
    fn round_trips_nested_collections_and_helpers() {
        let wide_array = Value::Array((0..20usize).map(Value::from).collect());
        let wide_map = Value::Map(
            (0..20usize)
                .map(|idx| (Value::from(format!("k{idx}")), Value::from(idx)))
                .collect(),
        );
        let nested = Value::Map(vec![
            (Value::from("flag"), Value::from(true)),
            (Value::from("count"), Value::from(-5i64)),
            (Value::from("items"), wide_array),
            (Value::from("table"), wide_map),
        ]);

        let decoded = round_trip(&nested);
        assert_eq!(decoded, nested);
        assert_eq!(decoded.map_get("flag").and_then(Value::as_bool), Some(true));
        assert_eq!(decoded.map_get("count").and_then(Value::as_i64), Some(-5));
        assert_eq!(decoded.map_get("count").and_then(Value::as_u64), None);
        assert_eq!(
            decoded
                .map_get("items")
                .and_then(Value::as_array)
                .map(<[Value]>::len),
            Some(20)
        );
        assert_eq!(
            decoded
                .map_get("table")
                .and_then(|value| value.map_get("k19"))
                .and_then(Value::as_usize),
            Some(19)
        );
        assert_eq!(Value::UInt(u64::MAX).as_i64(), None);
    }

    #[test]
    fn round_trips_rpc_messages() {
        let mut wire = Vec::new();
        write_request(
            &mut wire,
            7,
            "nvim_exec_lua",
            &[Value::from("return 1"), Value::Array(vec![])],
        )
        .expect("write request");
        write_notification(&mut wire, "redraw", &[Value::from("flush")])
            .expect("write notification");
        write_value(
            &mut wire,
            &Value::Array(vec![
                Value::UInt(1),
                Value::UInt(7),
                Value::Nil,
                Value::UInt(1),
            ]),
        )
        .expect("write response");

        let mut cursor = Cursor::new(wire);
        assert_eq!(
            read_rpc_message(&mut cursor).expect("read request"),
            RpcMessage::Request {
                msgid: 7,
                method: "nvim_exec_lua".to_owned(),
                params: vec![Value::from("return 1"), Value::Array(vec![])],
            }
        );
        assert_eq!(
            read_rpc_message(&mut cursor).expect("read notification"),
            RpcMessage::Notification {
                method: "redraw".to_owned(),
                params: vec![Value::from("flush")],
            }
        );
        assert_eq!(
            read_rpc_message(&mut cursor).expect("read response"),
            RpcMessage::Response {
                msgid: 7,
                error: Value::Nil,
                result: Value::UInt(1),
            }
        );
    }

    #[test]
    fn rejects_malformed_and_excessive_streams() {
        assert_eq!(
            read_value(&mut Cursor::new(Vec::<u8>::new())),
            Err(CodecError::UnexpectedEof)
        );
        assert!(matches!(
            read_value(&mut Cursor::new(vec![0xc1])),
            Err(CodecError::InvalidFormat(_))
        ));

        let deep = vec![0x91; MAX_DEPTH + 2];
        assert!(matches!(
            read_value(&mut Cursor::new(deep)),
            Err(CodecError::InvalidFormat(_))
        ));

        let mut huge_bin = vec![0xc6];
        huge_bin.extend_from_slice(&(MAX_BYTE_LEN as u32 + 1).to_be_bytes());
        assert!(matches!(
            read_value(&mut Cursor::new(huge_bin)),
            Err(CodecError::InvalidFormat(_))
        ));
    }
}
