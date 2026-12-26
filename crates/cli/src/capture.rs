use std::{
    ffi::OsString,
    fs,
    io::Write,
    path::{Component, Path, PathBuf},
};

use exponential_core::{Command, NodeRef};
use exponential_org::{FileRevision, Workflow, WriteCoordinator, WriteError, diagnose, parse};
use serde::Serialize;

use crate::{
    exit::CliError,
    files::FilesRequest,
    output::{self, OutputFormat},
    vault::LoadedVault,
};

#[derive(Serialize)]
pub struct CaptureReport {
    path: String,
    state: String,
    title: String,
    revision: String,
    created: bool,
}

pub fn run(args: &[OsString]) -> Result<CaptureReport, CliError> {
    let vault = Path::new(&args[0]);
    let lock_dir = Path::new(&args[1]);
    let text = |index: usize| {
        args[index]
            .to_str()
            .ok_or_else(|| CliError::validation("expected UTF-8 argument"))
    };
    let relative_path = Path::new(text(2)?);
    let expected = text(3)?;
    let title = text(4)?;
    let command = Command::EditTitle {
        target: NodeRef::Provisional(exponential_core::ProvisionalId::new(0)),
        title: title.into(),
    };
    command
        .validate()
        .map_err(|error| CliError::validation(format!("invalid capture title: {error:?}")))?;
    if title.is_empty() || title.trim() != title || title.contains('\0') {
        return Err(CliError::validation(
            "capture title must be nonempty, trimmed and contain no NUL",
        ));
    }
    if relative_path.as_os_str().is_empty()
        || relative_path
            .components()
            .any(|component| !matches!(component, Component::Normal(_)))
    {
        return Err(CliError::validation(
            "capture FILE must be a vault-relative path without parent components",
        ));
    }

    let canonical_vault = fs::canonicalize(vault).map_err(|error| {
        CliError::io(format!("cannot resolve vault {}: {error}", vault.display()))
    })?;
    let canonical_locks = fs::canonicalize(lock_dir).map_err(|error| {
        CliError::io(format!(
            "cannot resolve lock directory {}: {error}",
            lock_dir.display()
        ))
    })?;
    if !canonical_locks.is_dir() || canonical_locks.starts_with(&canonical_vault) {
        return Err(CliError::validation(
            "lock directory must exist outside the vault",
        ));
    }
    let normalized: PathBuf = relative_path.components().collect();
    let path = normalized.to_string_lossy().replace('\\', "/");
    let target_path = canonical_vault.join(&normalized);

    let loaded = LoadedVault::open(&FilesRequest {
        vault: canonical_vault.clone(),
        excludes: Vec::new(),
    })?;
    let source = loaded
        .source(&path)
        .ok_or_else(|| CliError::validation("capture file is not a discovered Org file"))?;
    let revision = FileRevision::from_bytes(source.as_bytes());
    if revision.to_string() != expected {
        return Err(CliError::conflict(format!(
            "{path} changed; inspect the source again"
        )));
    }
    check_capture_source(source)?;
    if let Some(diagnostic) = diagnose(&[(&path, source)]).first() {
        return Err(CliError::validation(format!(
            "capture file has unsupported or malformed Org metadata at byte {}: {}",
            diagnostic.source.start, diagnostic.message
        )));
    }
    let document = parse(source);
    let state = match &document.workflow {
        Workflow::Default => "TODO",
        Workflow::Declared(_) if document.workflow.terminal("INBOX") == Some(false) => "INBOX",
        Workflow::Declared(_) if document.workflow.terminal("TODO") == Some(false) => "TODO",
        Workflow::Declared(_) => {
            return Err(CliError::validation(
                "capture file workflow must declare active INBOX or TODO",
            ));
        }
        Workflow::Unsupported => {
            return Err(CliError::validation(
                "capture file has an unsupported workflow declaration",
            ));
        }
    };

    let eol = line_ending_at_eof(source);
    let separator = if source.is_empty() || source.ends_with('\n') {
        ""
    } else {
        eol
    };
    let updated = format!("{source}{separator}* {state} {title}{eol}");
    let appended_at = source.len() + separator.len();
    let updated_document = parse(&updated);
    if !updated_document.headlines.last().is_some_and(|headline| {
        headline.source.span().start == appended_at
            && headline.level == 1
            && headline
                .keyword
                .is_some_and(|keyword| keyword.as_str() == state)
            && headline.priority.is_none()
            && headline.tags.is_empty()
            && headline.title.as_str() == title
            && headline.title.as_str().split([' ', '\t']).next() != Some("COMMENT")
            && !headline.title.as_str().starts_with("[#")
    }) {
        return Err(CliError::validation(
            "capture title would be interpreted as Org headline metadata",
        ));
    }

    let already_present = document.headlines.iter().any(|headline| {
        headline.level == 1
            && headline.parent.is_none()
            && headline
                .keyword
                .is_some_and(|keyword| keyword.as_str() == state)
            && headline.title.as_str() == title
    });
    let (contents, created) = if already_present {
        (source.as_bytes(), false)
    } else {
        (updated.as_bytes(), true)
    };
    let new_revision = WriteCoordinator::new(canonical_locks)
        .write_checked_with_metadata_guard(&target_path, revision, contents)
        .map_err(|error| match error {
            WriteError::StaleRevision { .. } | WriteError::PendingMove { .. } => {
                CliError::conflict(error.to_string())
            }
            WriteError::Io { .. } => CliError::uncertain(error.to_string()),
            _ => CliError::io(error.to_string()),
        })?;
    Ok(CaptureReport {
        path,
        state: state.into(),
        title: title.into(),
        revision: new_revision.to_string(),
        created,
    })
}

fn check_capture_source(source: &str) -> Result<(), CliError> {
    if source.starts_with('\u{feff}') {
        return Err(CliError::validation("capture file contains a UTF-8 BOM"));
    }
    if source.lines().any(|line| line.contains('\r')) {
        return Err(CliError::validation(
            "capture file contains unsupported lone CR line endings",
        ));
    }
    if has_local_variables_footer(source) {
        return Err(CliError::validation(
            "capture file contains a Local Variables footer",
        ));
    }
    Ok(())
}

fn has_local_variables_footer(source: &str) -> bool {
    source.lines().any(|line| {
        let trimmed = line.trim_start();
        trimmed.starts_with('#')
            && trimmed[1..]
                .trim_start()
                .to_ascii_lowercase()
                .starts_with("local variables:")
    })
}

fn line_ending_at_eof(source: &str) -> &'static str {
    if let Some(pos) = source.rfind('\n')
        && pos > 0
        && source.as_bytes()[pos - 1] == b'\r'
    {
        return "\r\n";
    }
    "\n"
}

pub fn write_result(
    writer: &mut impl Write,
    format: OutputFormat,
    vault: &std::ffi::OsStr,
    report: &CaptureReport,
) -> Result<(), CliError> {
    let result = match format {
        OutputFormat::Human => writeln!(
            writer,
            "{}: {} {} (revision: {})",
            report.path, report.state, report.title, report.revision
        )
        .map_err(|error| CliError::io(format!("cannot report capture: {error}"))),
        OutputFormat::Json => output::write_success(writer, "capture", report),
    };
    result
        .and_then(|()| {
            writer
                .flush()
                .map_err(|error| CliError::io(error.to_string()))
        })
        .map_err(|error| {
            let outcome = if report.created {
                "capture committed"
            } else {
                "capture already present"
            };
            CliError::committed_output(format!(
                "{outcome} at {:?}; revision: {}; output failed: {}; inspect before retrying",
                PathBuf::from(vault).join(&report.path),
                report.revision,
                error.message()
            ))
        })
}

#[cfg(test)]
mod tests {
    use std::io::{self, Write};

    use super::{CaptureReport, OutputFormat, write_result};
    use crate::exit::ExitStatus;

    struct FailingWriter {
        fail_flush: bool,
    }

    impl Write for FailingWriter {
        fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
            if self.fail_flush {
                Ok(bytes.len())
            } else {
                Err(io::Error::other("write failed"))
            }
        }

        fn flush(&mut self) -> io::Result<()> {
            Err(io::Error::other("flush failed"))
        }
    }

    #[test]
    fn output_failure_reports_committed_capture_path_and_revision() {
        let report = CaptureReport {
            path: "inbox.org".into(),
            state: "TODO".into(),
            title: "Buy milk".into(),
            revision: "revision-token".into(),
            created: true,
        };
        for format in [OutputFormat::Human, OutputFormat::Json] {
            for fail_flush in [false, true] {
                let error = write_result(
                    &mut FailingWriter { fail_flush },
                    format,
                    std::ffi::OsStr::new("/vault"),
                    &report,
                )
                .unwrap_err();
                assert_eq!(error.status(), ExitStatus::Io);
                assert!(error.stderr_only());
                assert!(error.message().contains("capture committed"));
                assert!(error.message().contains("/vault/inbox.org"));
                assert!(error.message().contains("revision-token"));
                assert!(error.message().contains("inspect before retrying"));
            }
        }
    }
}
