use std::{
    ffi::OsString,
    io::Write,
    path::{Component, Path, PathBuf},
};

use exponential_core::{Command, NodeRef};
use exponential_org::{FileRevision, WriteCoordinator, diagnose};
use serde::Serialize;

use crate::{
    exit::CliError,
    files::FilesRequest,
    history::{History, RecordedFile},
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
    actor: &'static str,
    actor_label: Option<&'static str>,
}

pub fn run(args: &[OsString], excludes: &[PathBuf]) -> Result<CaptureReport, CliError> {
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

    let (canonical_vault, canonical_locks) = crate::coord::resolve_write_dirs(vault, lock_dir)?;
    let normalized: PathBuf = relative_path.components().collect();
    crate::files::ensure_not_excluded(&normalized, excludes)?;
    let path = normalized.to_string_lossy().replace('\\', "/");
    let target_path = canonical_vault.join(&normalized);

    let coordinator = WriteCoordinator::new(&canonical_locks).with_vault_root(&canonical_vault);
    let writer = crate::coord::lock_writer(&coordinator, &canonical_vault, &canonical_locks)?;
    let loaded = LoadedVault::open(&FilesRequest {
        vault: canonical_vault.clone(),
        excludes: excludes.to_vec(),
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
    if let Some(diagnostic) = diagnose(&[(&path, source)]).first() {
        return Err(CliError::validation(format!(
            "capture file has unsupported or malformed Org metadata at byte {}: {}",
            diagnostic.source.start, diagnostic.message
        )));
    }
    let appended = exponential_org::append_capture(source, title)
        .map_err(|error| CliError::validation(error.to_string()))?;
    let mut history = if appended.created {
        Some(History::open(&canonical_locks, &canonical_vault)?)
    } else {
        None
    };
    let new_revision = if appended.created {
        coordinator
            .write_durable_with_metadata_guard_locked(
                &writer,
                &target_path,
                revision,
                appended.source.as_bytes(),
            )
            .map_err(crate::coord::write_error)?
    } else {
        revision
    };
    if appended.created
        && let Some(history) = history.as_mut()
        && let Err(error) = history.record(
            vec![RecordedFile::new(
                path.clone(),
                source.to_owned(),
                appended.source.clone(),
                revision,
                new_revision,
            )],
            None,
        )
    {
        return Err(CliError::uncertain(format!(
            "capture committed but history could not be saved: {}; inspect before retrying",
            error.message()
        )));
    }
    Ok(CaptureReport {
        path,
        state: appended.state.into(),
        title: title.into(),
        revision: new_revision.to_string(),
        created: appended.created,
        actor: "exp-cli",
        actor_label: None,
    })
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
            actor: "exp-cli",
            actor_label: None,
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
