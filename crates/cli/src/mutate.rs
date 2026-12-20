use std::{ffi::OsString, fs, io::Write, path::Path};

use exponential_core::{Command, NodeId};
use exponential_org::{Edit, EditTarget, FileRevision, WriteCoordinator, WriteError, edit};
use serde::Serialize;

use crate::{
    exit::CliError,
    files::FilesRequest,
    output::{self, OutputFormat},
    vault::LoadedVault,
};

#[derive(Serialize)]
pub struct MutationReport {
    path: String,
    id: String,
    revision: String,
}

pub fn run(command: &str, args: &[OsString]) -> Result<MutationReport, CliError> {
    let vault = Path::new(&args[0]);
    let lock_dir = Path::new(&args[1]);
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
    let text = |index: usize| {
        args[index]
            .to_str()
            .ok_or_else(|| CliError::validation("expected UTF-8 argument"))
    };
    let selector = text(2)?;
    let expected = text(3)?;
    let value = text(4)?;
    let loaded = LoadedVault::open(&FilesRequest {
        vault: canonical_vault.clone(),
        excludes: Vec::new(),
    })?;
    let node = loaded.resolve_node(selector)?;
    let id = node
        .id
        .ok_or_else(|| CliError::validation("target must have an ID"))?;
    let matches = loaded
        .index()
        .nodes_by_id(&id)
        .map_err(|error| loaded.map_index_error(error))?;
    if matches.len() != 1 {
        return Err(CliError::validation(format!(
            "ambiguous duplicate node ID: {id}"
        )));
    }
    let target = NodeId::parse(&id)
        .map_err(|error| CliError::validation(format!("invalid ID: {error:?}")))?;
    let (domain, change) = if command == "edit-title" {
        (
            Command::EditTitle {
                target: target.into(),
                title: value.into(),
            },
            Edit::Title(value),
        )
    } else {
        (
            Command::SetRank {
                target: target.into(),
                rank: Some(value.into()),
            },
            Edit::Property {
                name: "EXP_RANK",
                value,
            },
        )
    };
    domain
        .validate()
        .map_err(|error| CliError::validation(format!("invalid command: {error:?}")))?;
    let source = loaded
        .source(&node.path)
        .ok_or_else(|| CliError::io("target source missing from vault snapshot"))?;
    let revision = FileRevision::from_bytes(source.as_bytes());
    if revision.to_string() != expected {
        return Err(CliError::conflict(format!(
            "{} changed; inspect the source again",
            node.path
        )));
    }
    let updated = edit(source, source, EditTarget::Id(&id), change)
        .map_err(|error| CliError::validation(error.to_string()))?;
    let revision = WriteCoordinator::new(canonical_locks)
        .write_checked_with_metadata_guard(
            &canonical_vault.join(&node.path),
            revision,
            updated.as_bytes(),
        )
        .map_err(|error| match error {
            WriteError::StaleRevision { .. } | WriteError::PendingMove { .. } => {
                CliError::conflict(error.to_string())
            }
            _ => CliError::io(error.to_string()),
        })?;
    Ok(MutationReport {
        path: node.path,
        id,
        revision: revision.to_string(),
    })
}

pub fn write_result(
    writer: &mut impl Write,
    format: OutputFormat,
    command: &'static str,
    vault: &std::ffi::OsStr,
    report: &MutationReport,
) -> Result<(), CliError> {
    let result = match format {
        OutputFormat::Human => writeln!(
            writer,
            "{}: {} (revision: {})",
            report.path, report.id, report.revision
        )
        .map_err(|error| CliError::io(format!("cannot report mutation: {error}"))),
        OutputFormat::Json => output::write_success(writer, command, report),
    };
    result
        .and_then(|()| writer.flush().map_err(|error| CliError::io(error.to_string())))
        .map_err(|error| {
            CliError::committed_output(format!(
                "mutation committed to {:?}; revision: {}; output failed: {}; inspect before retrying",
                Path::new(vault).join(&report.path),
                report.revision,
                error.message()
            ))
        })
}

#[cfg(test)]
mod tests {
    use std::{
        ffi::OsStr,
        io::{self, Write},
    };

    use super::{MutationReport, OutputFormat, write_result};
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
    fn output_failure_reports_committed_path_and_revision() {
        let report = MutationReport {
            path: "tasks.org".into(),
            id: "task".into(),
            revision: "revision-token".into(),
        };
        for format in [OutputFormat::Human, OutputFormat::Json] {
            for fail_flush in [false, true] {
                let error = write_result(
                    &mut FailingWriter { fail_flush },
                    format,
                    "edit-title",
                    OsStr::new("/vault"),
                    &report,
                )
                .unwrap_err();
                assert_eq!(error.status(), ExitStatus::Io);
                assert!(error.stderr_only());
                assert!(error.message().contains("mutation committed"));
                assert!(error.message().contains("/vault/tasks.org"));
                assert!(error.message().contains("revision-token"));
                assert!(error.message().contains("inspect before retrying"));
            }
        }
    }
}
