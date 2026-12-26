use std::collections::HashMap;
use std::fs;
use std::io::Write;

use serde::Serialize;

use crate::{
    diagnose::{self, DiagnosticRecord},
    exit::CliError,
    files::{self, FilesRequest},
};

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct ViewRecord {
    pub path: String,
    pub line: usize,
    pub byte_start: usize,
    pub byte_end: usize,
    pub id: String,
    pub label: String,
    pub scope: &'static str,
    pub query: String,
    pub layout: &'static str,
    pub grouping: &'static str,
    pub subgrouping: &'static str,
    pub ordering: &'static str,
    pub direction: &'static str,
    pub display_properties: Vec<&'static str>,
    pub nested_subtasks: bool,
    pub show_empty: bool,
    pub completed_window: &'static str,
    pub hidden_columns: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub timeline_zoom: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub calendar_mode: Option<&'static str>,
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct ViewsReport {
    pub vault: String,
    pub excludes: Vec<String>,
    pub count: usize,
    pub views: Vec<ViewRecord>,
    pub diagnostics: Vec<DiagnosticRecord>,
}

pub fn run(request: &FilesRequest) -> Result<ViewsReport, CliError> {
    let paths = files::discover_vault(request)?;
    let mut documents = Vec::with_capacity(paths.len());
    for path in paths {
        let relative = path.to_str().ok_or_else(|| {
            CliError::io(format!("non-UTF-8 path inside vault: {}", path.display()))
        })?;
        let full_path = request.vault.join(&path);
        let source = fs::read_to_string(&full_path).map_err(|error| {
            CliError::io(format!("cannot read {}: {error}", full_path.display()))
        })?;
        documents.push((relative.to_owned(), source));
    }

    let inputs: Vec<_> = documents
        .iter()
        .map(|(path, source)| (path.as_str(), source.as_str()))
        .collect();
    let note = exponential_org::parse_saved_views_documents(&inputs);
    let sources: HashMap<_, _> = inputs.iter().copied().collect();
    let diagnostics = diagnose::diagnostic_records(&sources, &note.diagnostics)?;
    let views: Vec<_> = note
        .views
        .iter()
        .map(|entry| {
            let view = &entry.view;
            ViewRecord {
                path: entry.path.clone(),
                line: entry.line,
                byte_start: entry.byte_start,
                byte_end: entry.byte_end,
                id: view.id.clone(),
                label: view.label.clone(),
                scope: view.scope.as_str(),
                query: view.canonical_query(),
                layout: view.layout.as_str(),
                grouping: view.grouping.as_str(),
                subgrouping: view.subgrouping.as_str(),
                ordering: view.ordering.as_str(),
                direction: view.direction.as_str(),
                display_properties: view
                    .display_properties
                    .iter()
                    .map(|property| property.as_str())
                    .collect(),
                nested_subtasks: view.flags.nested_subtasks,
                show_empty: view.flags.show_empty,
                completed_window: view.flags.completed_window.as_str(),
                hidden_columns: view.flags.hidden_columns.clone(),
                timeline_zoom: view
                    .flags
                    .timeline_zoom
                    .map(exponential_core::TimelineZoom::as_str),
                calendar_mode: view
                    .flags
                    .calendar_mode
                    .map(exponential_core::CalendarMode::as_str),
            }
        })
        .collect();
    let count = views.len();
    Ok(ViewsReport {
        vault: request.vault_display(),
        excludes: request.excludes_display(),
        count,
        views,
        diagnostics,
    })
}

pub fn write_human(writer: &mut impl Write, report: &ViewsReport) -> Result<(), CliError> {
    for view in &report.views {
        writeln!(
            writer,
            "{}:{}: {} [{}] ({}, {}) {}",
            view.path, view.line, view.label, view.id, view.scope, view.layout, view.query
        )
        .map_err(|error| CliError::io(format!("cannot write views: {error}")))?;
    }
    for diagnostic in &report.diagnostics {
        let location = match diagnostic.line {
            Some(line) => format!("{}:{line}", diagnostic.path),
            None => diagnostic.path.clone(),
        };
        writeln!(writer, "{location}: {}", diagnostic.message)
            .map_err(|error| CliError::io(format!("cannot write views: {error}")))?;
    }
    Ok(())
}
