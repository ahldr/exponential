use std::{ffi::OsString, path::PathBuf};

use crate::{
    exit::CliError,
    files::{self, FilesRequest},
    output::OutputFormat,
};

pub const USAGE: &str = "\
Usage:
  exp files [--vault PATH] [--exclude PATH]... [--json | --format human|json]
  exp schema [--json | --format human|json]
  exp version [--json | --format human|json]
  exp --version [--json | --format human|json]";

#[derive(Debug, Eq, PartialEq)]
pub enum Invocation {
    Help,
    Version,
    Schema,
    Files(FilesRequest),
}

impl Invocation {
    pub const fn command_name(&self) -> Option<&'static str> {
        match self {
            Self::Help => None,
            Self::Version => Some("version"),
            Self::Schema => Some("schema"),
            Self::Files(_) => Some("files"),
        }
    }
}

#[derive(Debug, Eq, PartialEq)]
pub struct ParsedInvocation {
    pub format: OutputFormat,
    pub invocation: Invocation,
}

#[derive(Debug, Eq, PartialEq)]
pub struct ParseFailure {
    pub format: OutputFormat,
    pub command: Option<&'static str>,
    pub error: CliError,
}

pub fn parse_args(
    args: impl IntoIterator<Item = OsString>,
) -> Result<ParsedInvocation, ParseFailure> {
    let args: Vec<OsString> = args.into_iter().collect();
    let mut iter = args.iter();
    let mut format = None;

    let command_arg = loop {
        let Some(arg) = iter.next() else {
            return Err(ParseFailure {
                format: format.unwrap_or_default(),
                command: None,
                error: CliError::usage(USAGE),
            });
        };
        let option = arg.to_string_lossy();
        if matches!(option.as_ref(), "--help" | "-h") {
            return Ok(ParsedInvocation {
                format: OutputFormat::Human,
                invocation: Invocation::Help,
            });
        }
        match try_parse_format_flag(option.as_ref(), &mut iter, &mut format) {
            Ok(true) => continue,
            Ok(false) => break arg,
            Err(error) => {
                return Err(ParseFailure {
                    format: resolve_error_format(format, iter.as_slice()),
                    command: None,
                    error,
                });
            }
        }
    };

    match command_arg.to_str() {
        Some("version" | "--version") => {
            parse_flagless_command("version", Invocation::Version, &mut iter, format)
        }
        Some("schema") => parse_flagless_command("schema", Invocation::Schema, &mut iter, format),
        Some("files") => parse_files(&mut iter, format),
        _ => {
            let unknown = command_arg.to_string_lossy();
            Err(ParseFailure {
                format: resolve_error_format(format, iter.as_slice()),
                command: None,
                error: CliError::usage(format!("unknown command {unknown:?}\n{USAGE}")),
            })
        }
    }
}

fn parse_flagless_command(
    command: &'static str,
    invocation: Invocation,
    iter: &mut std::slice::Iter<'_, OsString>,
    mut format: Option<OutputFormat>,
) -> Result<ParsedInvocation, ParseFailure> {
    while let Some(arg) = iter.next() {
        let option = arg.to_string_lossy();
        if matches!(option.as_ref(), "--help" | "-h") {
            return Ok(ParsedInvocation {
                format: OutputFormat::Human,
                invocation: Invocation::Help,
            });
        }
        match try_parse_format_flag(option.as_ref(), iter, &mut format) {
            Ok(true) => {}
            Ok(false) => {
                return Err(ParseFailure {
                    format: resolve_error_format(format, iter.as_slice()),
                    command: Some(command),
                    error: CliError::usage(format!("unknown option {option:?}\n{USAGE}")),
                });
            }
            Err(error) => {
                return Err(ParseFailure {
                    format: resolve_error_format(format, iter.as_slice()),
                    command: Some(command),
                    error,
                });
            }
        }
    }

    Ok(ParsedInvocation {
        format: format.unwrap_or_default(),
        invocation,
    })
}

fn parse_files(
    iter: &mut std::slice::Iter<'_, OsString>,
    mut format: Option<OutputFormat>,
) -> Result<ParsedInvocation, ParseFailure> {
    let mut vault = None;
    let mut excludes = Vec::new();

    while let Some(arg) = iter.next() {
        let option = arg.to_string_lossy();
        if matches!(option.as_ref(), "--help" | "-h") {
            return Ok(ParsedInvocation {
                format: OutputFormat::Human,
                invocation: Invocation::Help,
            });
        }
        match try_parse_format_flag(option.as_ref(), iter, &mut format) {
            Ok(true) => continue,
            Ok(false) => {}
            Err(error) => {
                return Err(ParseFailure {
                    format: resolve_error_format(format, iter.as_slice()),
                    command: Some("files"),
                    error,
                });
            }
        }

        let fail = |error, remaining: &[OsString]| ParseFailure {
            format: resolve_error_format(format, remaining),
            command: Some("files"),
            error,
        };

        match option.as_ref() {
            "--vault" if vault.is_none() => {
                let path =
                    next_path(iter, "--vault").map_err(|error| fail(error, iter.as_slice()))?;
                vault = Some(path);
            }
            "--vault" => {
                return Err(fail(
                    CliError::usage("specify --vault only once"),
                    iter.as_slice(),
                ));
            }
            "--exclude" => {
                let path =
                    next_path(iter, "--exclude").map_err(|error| fail(error, iter.as_slice()))?;
                let normalized =
                    files::normalize_exclude(path).map_err(|error| fail(error, iter.as_slice()))?;
                excludes.push(normalized);
            }
            _ => {
                return Err(fail(
                    CliError::usage(format!("unknown option {option:?}\n{USAGE}")),
                    iter.as_slice(),
                ));
            }
        }
    }

    Ok(ParsedInvocation {
        format: format.unwrap_or_default(),
        invocation: Invocation::Files(FilesRequest {
            vault: vault.unwrap_or_else(|| PathBuf::from(".")),
            excludes,
        }),
    })
}

fn next_path(iter: &mut std::slice::Iter<'_, OsString>, option: &str) -> Result<PathBuf, CliError> {
    iter.next()
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| CliError::usage(format!("{option} requires a path\n{USAGE}")))
}

fn try_parse_format_flag(
    option: &str,
    iter: &mut std::slice::Iter<'_, OsString>,
    format: &mut Option<OutputFormat>,
) -> Result<bool, CliError> {
    let parsed = match option {
        "--json" => OutputFormat::Json,
        "--format" => {
            let value = iter
                .next()
                .and_then(|arg| arg.to_str())
                .filter(|value| !value.is_empty())
                .ok_or_else(|| {
                    CliError::usage(format!("--format requires human or json\n{USAGE}"))
                })?;
            OutputFormat::parse(value).ok_or_else(|| {
                CliError::usage(format!(
                    "unsupported output format {value:?}; expected human or json"
                ))
            })?
        }
        _ => return Ok(false),
    };
    if format.replace(parsed).is_some() {
        return Err(CliError::usage("specify output format only once"));
    }
    Ok(true)
}

fn resolve_error_format(parsed: Option<OutputFormat>, remaining: &[OsString]) -> OutputFormat {
    match parsed {
        Some(format) => format,
        None if has_json_flag(remaining) => OutputFormat::Json,
        None => OutputFormat::Human,
    }
}

fn has_json_flag(args: &[OsString]) -> bool {
    let mut index = 0;
    while index < args.len() {
        match args[index].to_str() {
            Some("--json") => return true,
            Some("--format") => {
                if args.get(index + 1).and_then(|arg| arg.to_str()) == Some("json") {
                    return true;
                }
                index += 2;
                continue;
            }
            Some("--vault" | "--exclude") => {
                index += 2;
                continue;
            }
            _ => {}
        }
        index += 1;
    }
    false
}
