use std::io::Write;

use exponential_org::TEMPLATE_FILE;
use serde::Serialize;

use crate::{
    diagnose::{self, DiagnosticRecord},
    exit::CliError,
    files::{self, FilesRequest},
    output::OutputFormat,
};

#[derive(Serialize)]
pub struct ValidationReport {
    vault: String,
    excludes: Vec<String>,
    pub(crate) valid: bool,
    count: usize,
    diagnostics: Vec<DiagnosticRecord>,
}

pub fn run(request: &FilesRequest) -> Result<ValidationReport, CliError> {
    let report = diagnose::run(request)?;
    let mut diagnostics = report.diagnostics;
    let paths = files::discover_vault(request)?;
    if paths
        .iter()
        .any(|path| path == std::path::Path::new(TEMPLATE_FILE))
    {
        let path = request.vault.join(TEMPLATE_FILE);
        let source = std::fs::read_to_string(&path)
            .map_err(|error| CliError::io(format!("cannot read {}: {error}", path.display())))?;
        if let Err(error) = exponential_org::parse_template_file(TEMPLATE_FILE, &source) {
            diagnostics.push(DiagnosticRecord {
                path: error.path,
                line: error.line,
                byte_start: error.byte.unwrap_or(0),
                byte_end: error.byte.unwrap_or(0),
                message: error.message,
            });
        }
    }
    diagnostics.sort_by(|left, right| {
        (&left.path, left.line, left.byte_start, &left.message).cmp(&(
            &right.path,
            right.line,
            right.byte_start,
            &right.message,
        ))
    });
    diagnostics.dedup();
    let valid = diagnostics.is_empty();
    Ok(ValidationReport {
        vault: request.vault_display(),
        excludes: request.excludes_display(),
        valid,
        count: diagnostics.len(),
        diagnostics,
    })
}

pub fn write_result(
    writer: &mut impl Write,
    format: OutputFormat,
    report: &ValidationReport,
) -> Result<(), CliError> {
    match format {
        OutputFormat::Json if report.valid => {
            crate::output::write_success(writer, "validate", report)
        }
        OutputFormat::Json => {
            let error = CliError::validation(format!(
                "validation failed with {} finding(s)",
                report.count
            ));
            crate::output::write_error_with_data(writer, Some("validate"), &error, report)
        }
        OutputFormat::Human => {
            if report.valid {
                writeln!(writer, "valid")
                    .map_err(|error| CliError::io(format!("cannot write validation: {error}")))
            } else {
                for diagnostic in &report.diagnostics {
                    let location = match diagnostic.line {
                        Some(line) => format!("{}:{line}", diagnostic.path),
                        None => diagnostic.path.clone(),
                    };
                    writeln!(writer, "{location}: {}", diagnostic.message).map_err(|error| {
                        CliError::io(format!("cannot write validation: {error}"))
                    })?;
                }
                Ok(())
            }
        }
    }
}
