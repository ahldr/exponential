use std::{collections::HashMap, fs, io::Write};

use serde::Serialize;

use crate::{
    exit::CliError,
    files::{self, FilesRequest},
};

#[derive(Serialize)]
pub struct DiagnosticReport {
    vault: String,
    excludes: Vec<String>,
    count: usize,
    diagnostics: Vec<DiagnosticRecord>,
}

#[derive(Serialize)]
struct DiagnosticRecord {
    path: String,
    line: Option<usize>,
    byte_start: usize,
    byte_end: usize,
    message: String,
}

pub fn run(request: &FilesRequest) -> Result<DiagnosticReport, CliError> {
    let paths = files::discover_diagnostic_files(request)?;
    let mut documents = Vec::with_capacity(paths.len());
    for path in paths {
        let relative = path.to_str().ok_or_else(|| {
            CliError::io(format!("non-UTF-8 path inside vault: {}", path.display()))
        })?;
        let source = if path.extension().is_some_and(|ext| ext == "org") {
            let full_path = request.vault.join(&path);
            fs::read_to_string(&full_path).map_err(|error| {
                CliError::io(format!("cannot read {}: {error}", full_path.display()))
            })?
        } else {
            String::new()
        };
        documents.push((relative.to_owned(), source));
    }

    let inputs: Vec<_> = documents
        .iter()
        .map(|(path, source)| (path.as_str(), source.as_str()))
        .collect();
    let sources: HashMap<_, _> = inputs.iter().copied().collect();
    let diagnostics = exponential_org::diagnose(&inputs)
        .into_iter()
        .map(|diagnostic| {
            let line = if diagnostic.message == "Syncthing conflict copy" {
                None
            } else {
                let source = sources.get(diagnostic.path.as_str()).ok_or_else(|| {
                    CliError::io(format!("missing diagnostic source: {}", diagnostic.path))
                })?;
                let prefix = source
                    .as_bytes()
                    .get(..diagnostic.source.start)
                    .ok_or_else(|| {
                        CliError::io(format!("invalid diagnostic location: {}", diagnostic.path))
                    })?;
                Some(prefix.iter().filter(|&&byte| byte == b'\n').count() + 1)
            };
            Ok(DiagnosticRecord {
                path: diagnostic.path,
                line,
                byte_start: diagnostic.source.start,
                byte_end: diagnostic.source.end,
                message: diagnostic.message,
            })
        })
        .collect::<Result<Vec<_>, CliError>>()?;
    Ok(DiagnosticReport {
        vault: request.vault_display(),
        excludes: request.excludes_display(),
        count: diagnostics.len(),
        diagnostics,
    })
}

pub fn write_human(writer: &mut impl Write, report: &DiagnosticReport) -> Result<(), CliError> {
    for diagnostic in &report.diagnostics {
        let location = match diagnostic.line {
            Some(line) => format!("{}:{line}", diagnostic.path),
            None => diagnostic.path.clone(),
        };
        writeln!(writer, "{location}: {}", diagnostic.message)
            .map_err(|error| CliError::io(format!("cannot write diagnostics: {error}")))?;
    }
    Ok(())
}
