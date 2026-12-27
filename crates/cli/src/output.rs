use std::io::Write;

use serde::Serialize;

use crate::exit::CliError;

pub const JSON_SCHEMA_VERSION: u32 = 1;

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum OutputFormat {
    #[default]
    Human,
    Json,
}

impl OutputFormat {
    pub const ALL: &'static [Self] = &[Self::Human, Self::Json];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Human => "human",
            Self::Json => "json",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "human" => Some(Self::Human),
            "json" => Some(Self::Json),
            _ => None,
        }
    }
}

#[derive(Serialize)]
struct SuccessEnvelope<'a, T: Serialize> {
    schema_version: u32,
    command: &'static str,
    ok: bool,
    data: &'a T,
}

#[derive(Serialize)]
struct ErrorEnvelope<'a> {
    schema_version: u32,
    command: Option<&'static str>,
    ok: bool,
    error: ErrorBody<'a>,
}

#[derive(Serialize)]
struct FailureEnvelope<'a, T: Serialize> {
    schema_version: u32,
    command: Option<&'static str>,
    ok: bool,
    data: &'a T,
    error: ErrorBody<'a>,
}

#[derive(Serialize)]
struct ErrorBody<'a> {
    code: &'static str,
    exit_code: u8,
    message: &'a str,
}

pub fn write_success<T: Serialize>(
    writer: &mut impl Write,
    command: &'static str,
    data: &T,
) -> Result<(), CliError> {
    let envelope = SuccessEnvelope {
        schema_version: JSON_SCHEMA_VERSION,
        command,
        ok: true,
        data,
    };
    write_json_line(writer, &envelope)
}

pub fn write_error(
    writer: &mut impl Write,
    command: Option<&'static str>,
    error: &CliError,
) -> Result<(), CliError> {
    let envelope = ErrorEnvelope {
        schema_version: JSON_SCHEMA_VERSION,
        command,
        ok: false,
        error: error_body(error),
    };
    write_json_line(writer, &envelope)
}

pub fn write_error_with_data<T: Serialize>(
    writer: &mut impl Write,
    command: Option<&'static str>,
    error: &CliError,
    data: &T,
) -> Result<(), CliError> {
    let envelope = FailureEnvelope {
        schema_version: JSON_SCHEMA_VERSION,
        command,
        ok: false,
        data,
        error: error_body(error),
    };
    write_json_line(writer, &envelope)
}

fn error_body(error: &CliError) -> ErrorBody<'_> {
    ErrorBody {
        code: error.status().name(),
        exit_code: error.status().code(),
        message: error.message(),
    }
}

fn write_json_line<T: Serialize>(writer: &mut impl Write, value: &T) -> Result<(), CliError> {
    serde_json::to_writer(&mut *writer, value)
        .map_err(|error| CliError::io(format!("cannot encode JSON output: {error}")))?;
    writeln!(writer).map_err(|error| CliError::io(format!("cannot write output: {error}")))
}
