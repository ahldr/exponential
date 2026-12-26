use std::collections::{HashMap, HashSet};
use std::ops::Range;
use std::str::FromStr;

use exponential_core::{
    CalendarMode, CompletedWindow, SavedView, SavedViewDirection, SavedViewError, SavedViewField,
    SavedViewFlags, SavedViewOrdering, SavedViewSubgrouping, TimelineZoom, format_display_list,
    format_hidden_columns, parse_bool, parse_display_list, parse_hidden_columns,
};

use crate::diagnostics::{IdOccurrences, collect_id_occurrences};
use crate::regions::{Region, regions};
use crate::section::property;
use crate::{Diagnostic, Document, Headline, Properties, Section, parse};

const VIEWS_TAG: &str = "exp-views";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct PreservedProperty {
    pub name: String,
    pub line: String,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SavedViewEntry {
    pub view: SavedView,
    pub path: String,
    pub line: usize,
    pub level: usize,
    pub byte_start: usize,
    pub byte_end: usize,
    pub unknown_properties: Vec<PreservedProperty>,
    pub body: String,
    eol: String,
    end_eol: String,
    id_span: Range<usize>,
    label_span: Range<usize>,
}

impl SavedViewEntry {
    pub fn format(&self) -> String {
        format_block(
            &self.view,
            self.level,
            &self.eol,
            &self.end_eol,
            &self.unknown_properties,
            &self.body,
        )
    }
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct SavedViewsNote {
    pub views: Vec<SavedViewEntry>,
    pub diagnostics: Vec<Diagnostic>,
}

pub fn parse_saved_views(path: &str, source: &str) -> SavedViewsNote {
    let document = parse(source);
    let mut diagnostics = Vec::new();
    let mut id_occurrences = IdOccurrences::new();
    collect_id_occurrences(&document, path, &mut id_occurrences);
    let entries = parse_document(path, source, &document, &mut diagnostics);
    let views = resolve_duplicates(entries, &mut diagnostics, &id_occurrences);
    let mut note = SavedViewsNote { views, diagnostics };
    sort_note(&mut note);
    note
}

pub fn parse_saved_views_documents(documents: &[(&str, &str)]) -> SavedViewsNote {
    let mut entries = Vec::new();
    let mut diagnostics = Vec::new();
    let mut id_occurrences = IdOccurrences::new();
    for (path, source) in documents {
        let document = parse(source);
        collect_id_occurrences(&document, path, &mut id_occurrences);
        entries.extend(parse_document(path, source, &document, &mut diagnostics));
    }
    let views = resolve_duplicates(entries, &mut diagnostics, &id_occurrences);
    let mut note = SavedViewsNote { views, diagnostics };
    sort_note(&mut note);
    note
}

pub fn format_saved_view(view: &SavedView, level: usize) -> Result<String, SavedViewError> {
    view.validate()?;
    Ok(format_block(view, level, "\n", "\n", &[], ""))
}

fn sort_note(note: &mut SavedViewsNote) {
    note.views
        .sort_by(|left, right| (&left.path, left.byte_start).cmp(&(&right.path, right.byte_start)));
    note.diagnostics.sort_by(|left, right| {
        (
            &left.path,
            left.source.start,
            left.source.end,
            &left.message,
        )
            .cmp(&(
                &right.path,
                right.source.start,
                right.source.end,
                &right.message,
            ))
    });
}

pub(crate) fn parse_document(
    path: &str,
    source: &str,
    document: &Document<'_>,
    diagnostics: &mut Vec<Diagnostic>,
) -> Vec<SavedViewEntry> {
    let file_container = document
        .file_tags
        .iter()
        .any(|tag| tag.as_str() == VIEWS_TAG);
    if file_container && !container_is_note(&document.preamble) {
        push_diagnostic(
            diagnostics,
            path,
            document.preamble.source.span(),
            "saved views container must be a note",
        );
        return Vec::new();
    }
    let headline_containers: Vec<usize> = document
        .headlines
        .iter()
        .enumerate()
        .filter(|(_, headline)| headline.tags.iter().any(|tag| tag.as_str() == VIEWS_TAG))
        .map(|(index, _)| index)
        .collect();
    if !file_container && headline_containers.is_empty() {
        return Vec::new();
    }

    let mut containers = Vec::new();
    for &index in &headline_containers {
        let headline = &document.headlines[index];
        if !headline_is_note(headline) {
            push_diagnostic(
                diagnostics,
                path,
                headline.source.span(),
                "saved views container must be a note",
            );
            continue;
        }
        containers.push(index);
    }

    let mut definition_indices = Vec::new();
    if file_container {
        for (index, headline) in document.headlines.iter().enumerate() {
            if headline.parent.is_none() && !headline_containers.contains(&index) {
                definition_indices.push(index);
            }
        }
    }
    for &container in &containers {
        for (index, headline) in document.headlines.iter().enumerate() {
            if headline.parent == Some(container) {
                definition_indices.push(index);
            }
        }
    }
    definition_indices.sort_unstable();
    definition_indices.dedup();

    definition_indices
        .into_iter()
        .filter_map(|index| parse_definition(path, source, document, index, diagnostics))
        .collect()
}

fn container_is_note(preamble: &Section<'_>) -> bool {
    !preamble.properties.as_ref().is_some_and(|properties| {
        property_value(properties, "EXP_TYPE").is_some_and(|value| value != "note")
    })
}

fn headline_is_note(headline: &Headline<'_>) -> bool {
    headline.keyword.is_none()
        && headline
            .section
            .properties
            .as_ref()
            .is_none_or(|properties| {
                property_value(properties, "EXP_TYPE").is_none_or(|value| value == "note")
            })
}

fn property_value<'a>(properties: &'a Properties<'a>, name: &str) -> Option<&'a str> {
    properties
        .entries
        .iter()
        .find(|entry| entry.name.as_str().eq_ignore_ascii_case(name))
        .map(|entry| entry.value.as_str())
}

fn parse_definition(
    path: &str,
    source: &str,
    document: &Document<'_>,
    index: usize,
    diagnostics: &mut Vec<Diagnostic>,
) -> Option<SavedViewEntry> {
    let headline = &document.headlines[index];
    if headline.keyword.is_some() || headline.priority.is_some() || !headline.tags.is_empty() {
        push_diagnostic(
            diagnostics,
            path,
            headline.source.span(),
            "saved view headline must be a plain note title",
        );
        return None;
    }
    if !headline.section.planning.is_empty() {
        push_diagnostic(
            diagnostics,
            path,
            headline.section.planning[0].source.span(),
            "saved view definition must not have a planning line",
        );
        return None;
    }
    if let Some(child) = document
        .headlines
        .iter()
        .find(|candidate| candidate.parent == Some(index))
    {
        push_diagnostic(
            diagnostics,
            path,
            child.source.span(),
            "saved view definition must not contain child headlines",
        );
        return None;
    }
    let Some(properties) = headline.section.properties.as_ref() else {
        if !report_property_drawer_error(path, &headline.section, diagnostics) {
            push_diagnostic(
                diagnostics,
                path,
                headline.source.span(),
                "saved view definition requires a property drawer",
            );
        }
        return None;
    };

    let mut values: HashMap<&'static str, (String, Range<usize>)> = HashMap::new();
    let mut unknown_properties = Vec::new();
    let mut seen_names = HashSet::new();
    let mut has_duplicate = false;
    for entry in &properties.entries {
        let upper = entry.name.as_str().to_ascii_uppercase();
        if !seen_names.insert(upper.clone()) {
            push_diagnostic(diagnostics, path, entry.name.span(), "duplicate property");
            has_duplicate = true;
            continue;
        }
        let key = match upper.as_str() {
            "ID" => "ID",
            "EXP_TYPE" => "EXP_TYPE",
            "EXP_VIEW_SCOPE" => "EXP_VIEW_SCOPE",
            "EXP_VIEW_QUERY" => "EXP_VIEW_QUERY",
            "EXP_VIEW_LAYOUT" => "EXP_VIEW_LAYOUT",
            "EXP_VIEW_GROUPING" => "EXP_VIEW_GROUPING",
            "EXP_VIEW_SUBGROUPING" => "EXP_VIEW_SUBGROUPING",
            "EXP_VIEW_ORDERING" => "EXP_VIEW_ORDERING",
            "EXP_VIEW_DIRECTION" => "EXP_VIEW_DIRECTION",
            "EXP_VIEW_DISPLAY" => "EXP_VIEW_DISPLAY",
            "EXP_VIEW_NESTED" => "EXP_VIEW_NESTED",
            "EXP_VIEW_EMPTY" => "EXP_VIEW_EMPTY",
            "EXP_VIEW_COMPLETED" => "EXP_VIEW_COMPLETED",
            "EXP_VIEW_HIDDEN_COLUMNS" => "EXP_VIEW_HIDDEN_COLUMNS",
            "EXP_VIEW_ZOOM" => "EXP_VIEW_ZOOM",
            "EXP_VIEW_MODE" => "EXP_VIEW_MODE",
            _ => {
                unknown_properties.push(PreservedProperty {
                    name: entry.name.as_str().to_owned(),
                    line: entry.source.as_str().to_owned(),
                });
                continue;
            }
        };
        values.insert(key, (entry.value.as_str().to_owned(), entry.value.span()));
    }

    let headline_span = headline.source.span();
    let mut state = ParseState {
        path,
        diagnostics,
        failed: has_duplicate,
        spans: HashMap::new(),
    };

    let id = state
        .required("ID", SavedViewField::Id, &values, &headline_span)
        .map(|(value, _)| value);
    if let Some((exp_type, span)) = values.get("EXP_TYPE").cloned()
        && exp_type != "note"
    {
        state.push(span, "EXP_TYPE must be note for a saved view definition");
    }
    let scope = state.required_typed(
        "EXP_VIEW_SCOPE",
        SavedViewField::Scope,
        &values,
        &headline_span,
    );
    let query_text = state.required(
        "EXP_VIEW_QUERY",
        SavedViewField::Query,
        &values,
        &headline_span,
    );
    let query =
        query_text.and_then(
            |(query_text, span)| match SavedView::parse_query(&query_text) {
                Ok(query) => Some(query),
                Err(error) => {
                    let start = span.start + error.error.span.start.min(query_text.len());
                    let end = (span.start + error.error.span.end.min(query_text.len())).max(start);
                    state.push(
                        start..end,
                        format!("invalid saved view query: {}", error.error),
                    );
                    None
                }
            },
        );
    let layout = state.required_typed(
        "EXP_VIEW_LAYOUT",
        SavedViewField::Layout,
        &values,
        &headline_span,
    );
    let grouping = state.required_typed(
        "EXP_VIEW_GROUPING",
        SavedViewField::Grouping,
        &values,
        &headline_span,
    );
    let ordering = state.required_typed(
        "EXP_VIEW_ORDERING",
        SavedViewField::Ordering,
        &values,
        &headline_span,
    );
    let direction = if values.contains_key("EXP_VIEW_DIRECTION") {
        state.required_typed(
            "EXP_VIEW_DIRECTION",
            SavedViewField::Direction,
            &values,
            &headline_span,
        )
    } else if ordering == Some(SavedViewOrdering::Manual) {
        Some(SavedViewDirection::Ascending)
    } else {
        state.push(
            headline_span.clone(),
            "missing required saved view property EXP_VIEW_DIRECTION",
        );
        None
    };
    let display_properties = state
        .required(
            "EXP_VIEW_DISPLAY",
            SavedViewField::Display,
            &values,
            &headline_span,
        )
        .and_then(|(value, span)| match parse_display_list(&value) {
            Ok(properties) => Some(properties),
            Err(error) => {
                state.push(span, error.message);
                None
            }
        });
    let subgrouping = if values.contains_key("EXP_VIEW_SUBGROUPING") {
        state.typed(
            values.get("EXP_VIEW_SUBGROUPING").cloned(),
            SavedViewField::Subgrouping,
        )
    } else {
        Some(SavedViewSubgrouping::None)
    };
    let nested = state.bool_field(
        values.get("EXP_VIEW_NESTED").cloned(),
        SavedViewField::Nested,
        false,
    );
    let show_empty = state.bool_field(
        values.get("EXP_VIEW_EMPTY").cloned(),
        SavedViewField::Empty,
        false,
    );
    let completed_window = if values.contains_key("EXP_VIEW_COMPLETED") {
        state.typed(
            values.get("EXP_VIEW_COMPLETED").cloned(),
            SavedViewField::CompletedWindow,
        )
    } else {
        Some(CompletedWindow::All)
    };
    let hidden_columns = match values.get("EXP_VIEW_HIDDEN_COLUMNS").cloned() {
        Some((value, span)) => {
            state
                .spans
                .insert(SavedViewField::HiddenColumns, span.clone());
            match parse_hidden_columns(&value) {
                Ok(columns) => Some(columns),
                Err(error) => {
                    state.push(span, error.message);
                    None
                }
            }
        }
        None => Some(Vec::new()),
    };
    let timeline_zoom = match values.get("EXP_VIEW_ZOOM").cloned() {
        Some((value, span)) => {
            state.spans.insert(SavedViewField::Zoom, span.clone());
            match value.parse::<TimelineZoom>() {
                Ok(zoom) => Some(Some(zoom)),
                Err(error) => {
                    state.push(span, error.message);
                    None
                }
            }
        }
        None => Some(None),
    };
    let calendar_mode = match values.get("EXP_VIEW_MODE").cloned() {
        Some((value, span)) => {
            state.spans.insert(SavedViewField::Mode, span.clone());
            match value.parse::<CalendarMode>() {
                Ok(mode) => Some(Some(mode)),
                Err(error) => {
                    state.push(span, error.message);
                    None
                }
            }
        }
        None => Some(None),
    };

    if state.failed {
        return None;
    }
    let view = SavedView {
        id: id?,
        label: headline.title.as_str().to_owned(),
        scope: scope?,
        query: query?,
        layout: layout?,
        grouping: grouping?,
        subgrouping: subgrouping?,
        ordering: ordering?,
        direction: direction?,
        display_properties: display_properties?,
        flags: SavedViewFlags {
            nested_subtasks: nested?,
            show_empty: show_empty?,
            completed_window: completed_window?,
            hidden_columns: hidden_columns?,
            timeline_zoom: timeline_zoom?,
            calendar_mode: calendar_mode?,
        },
    };
    if let Err(error) = view.validate() {
        let span = match error.field {
            SavedViewField::Id => state
                .spans
                .get(&SavedViewField::Id)
                .cloned()
                .unwrap_or_else(|| headline_span.clone()),
            SavedViewField::Label => headline.title.span(),
            _ => state
                .spans
                .get(&error.field)
                .cloned()
                .unwrap_or_else(|| headline_span.clone()),
        };
        state.push(span, error.message);
        return None;
    }
    let id_span = state.spans[&SavedViewField::Id].clone();

    let eol = detect_line_ending(&source[headline.source.span().end..]);
    let end_eol = detect_trailing_line_ending(properties.source.as_str());
    let section_span = headline.section.source.span();
    let drawer_span = properties.source.span();
    let body = if drawer_span.end <= section_span.end && drawer_span.end >= section_span.start {
        source[drawer_span.end..section_span.end].to_owned()
    } else {
        String::new()
    };
    let block_span = headline.subtree.span();
    Some(SavedViewEntry {
        view,
        path: path.to_owned(),
        line: line_number(source, headline.source.span().start),
        level: headline.level,
        byte_start: block_span.start,
        byte_end: block_span.end,
        unknown_properties,
        body,
        eol: eol.to_owned(),
        end_eol: end_eol.to_owned(),
        id_span,
        label_span: headline.title.span(),
    })
}

fn report_property_drawer_error(
    path: &str,
    section: &Section<'_>,
    diagnostics: &mut Vec<Diagnostic>,
) -> bool {
    for region in regions(section.source) {
        let Region::Drawer { name, body, source } = region else {
            continue;
        };
        if !name.eq_ignore_ascii_case("PROPERTIES") {
            continue;
        }
        let mut malformed = false;
        for (_, line) in body.lines() {
            if line.trim().as_str().is_empty() || property(line).is_some() {
                continue;
            }
            push_diagnostic(
                diagnostics,
                path,
                line.span(),
                "malformed managed property syntax",
            );
            malformed = true;
            if !line.trim_start().as_str().starts_with(':') {
                break;
            }
        }
        if !malformed {
            push_diagnostic(
                diagnostics,
                path,
                source.span(),
                "misplaced property drawer",
            );
        }
        return true;
    }
    false
}

struct ParseState<'a> {
    path: &'a str,
    diagnostics: &'a mut Vec<Diagnostic>,
    failed: bool,
    spans: HashMap<SavedViewField, Range<usize>>,
}

impl ParseState<'_> {
    fn push(&mut self, span: Range<usize>, message: impl Into<String>) {
        self.failed = true;
        push_diagnostic(self.diagnostics, self.path, span, message);
    }

    fn required(
        &mut self,
        key: &'static str,
        field: SavedViewField,
        values: &HashMap<&'static str, (String, Range<usize>)>,
        missing_span: &Range<usize>,
    ) -> Option<(String, Range<usize>)> {
        let Some(value) = values.get(key).cloned() else {
            self.push(
                missing_span.clone(),
                format!("missing required saved view property {key}"),
            );
            return None;
        };
        self.spans.insert(field, value.1.clone());
        Some(value)
    }

    fn required_typed<T: FromStr<Err = SavedViewError>>(
        &mut self,
        key: &'static str,
        field: SavedViewField,
        values: &HashMap<&'static str, (String, Range<usize>)>,
        missing_span: &Range<usize>,
    ) -> Option<T> {
        let value = self.required(key, field, values, missing_span)?;
        self.typed(Some(value), field)
    }

    fn typed<T: FromStr<Err = SavedViewError>>(
        &mut self,
        value: Option<(String, Range<usize>)>,
        field: SavedViewField,
    ) -> Option<T> {
        let (value, span) = value?;
        self.spans.insert(field, span.clone());
        match value.parse::<T>() {
            Ok(parsed) => Some(parsed),
            Err(error) => {
                self.push(span, error.message);
                None
            }
        }
    }

    fn bool_field(
        &mut self,
        value: Option<(String, Range<usize>)>,
        field: SavedViewField,
        default: bool,
    ) -> Option<bool> {
        let Some((value, span)) = value else {
            return Some(default);
        };
        self.spans.insert(field, span.clone());
        match parse_bool(field, &value) {
            Ok(parsed) => Some(parsed),
            Err(error) => {
                self.push(span, error.message);
                None
            }
        }
    }
}

fn resolve_duplicates(
    entries: Vec<SavedViewEntry>,
    diagnostics: &mut Vec<Diagnostic>,
    id_occurrences: &IdOccurrences,
) -> Vec<SavedViewEntry> {
    let mut view_id_counts: HashMap<String, usize> = HashMap::new();
    let mut label_counts: HashMap<String, usize> = HashMap::new();
    for entry in &entries {
        *view_id_counts.entry(entry.view.id.clone()).or_default() += 1;
        *label_counts
            .entry(entry.view.label.to_lowercase())
            .or_default() += 1;
    }
    let mut kept = Vec::with_capacity(entries.len());
    for entry in entries {
        let mut duplicate = false;
        let id_count = view_id_counts[&entry.view.id]
            .max(id_occurrences.get(&entry.view.id).map_or(0, Vec::len));
        if id_count > 1 {
            duplicate = true;
            let message = format!("duplicate ID {:?} ({id_count} locations)", entry.view.id);
            if let Some(locations) = id_occurrences.get(&entry.view.id) {
                for (path, span) in locations {
                    push_diagnostic(diagnostics, path, span.clone(), message.clone());
                }
            } else {
                push_diagnostic(diagnostics, &entry.path, entry.id_span.clone(), message);
            }
        }
        let label_count = label_counts[&entry.view.label.to_lowercase()];
        if label_count > 1 {
            duplicate = true;
            push_diagnostic(
                diagnostics,
                &entry.path,
                entry.label_span.clone(),
                format!(
                    "duplicate saved view label {:?} ({label_count} locations)",
                    entry.view.label
                ),
            );
        }
        if !duplicate {
            kept.push(entry);
        }
    }
    kept
}

pub(crate) fn diagnose_duplicates(
    entries: Vec<SavedViewEntry>,
    diagnostics: &mut Vec<Diagnostic>,
    id_occurrences: &IdOccurrences,
) {
    resolve_duplicates(entries, diagnostics, id_occurrences);
}

fn format_block(
    view: &SavedView,
    level: usize,
    eol: &str,
    end_eol: &str,
    unknown_properties: &[PreservedProperty],
    body: &str,
) -> String {
    let stars = "*".repeat(level.max(1));
    let mut output = String::new();
    output.push_str(&stars);
    output.push(' ');
    output.push_str(&view.label);
    output.push_str(eol);
    output.push_str(":PROPERTIES:");
    output.push_str(eol);
    push_property(&mut output, "ID", &view.id, eol);
    push_property(&mut output, "EXP_TYPE", "note", eol);
    push_property(&mut output, "EXP_VIEW_SCOPE", view.scope.as_str(), eol);
    push_property(&mut output, "EXP_VIEW_QUERY", &view.canonical_query(), eol);
    push_property(&mut output, "EXP_VIEW_LAYOUT", view.layout.as_str(), eol);
    push_property(
        &mut output,
        "EXP_VIEW_GROUPING",
        view.grouping.as_str(),
        eol,
    );
    push_property(
        &mut output,
        "EXP_VIEW_SUBGROUPING",
        view.subgrouping.as_str(),
        eol,
    );
    push_property(
        &mut output,
        "EXP_VIEW_ORDERING",
        view.ordering.as_str(),
        eol,
    );
    push_property(
        &mut output,
        "EXP_VIEW_DIRECTION",
        view.direction.as_str(),
        eol,
    );
    push_property(
        &mut output,
        "EXP_VIEW_DISPLAY",
        &format_display_list(&view.display_properties),
        eol,
    );
    push_property(
        &mut output,
        "EXP_VIEW_NESTED",
        if view.flags.nested_subtasks {
            "true"
        } else {
            "false"
        },
        eol,
    );
    push_property(
        &mut output,
        "EXP_VIEW_EMPTY",
        if view.flags.show_empty {
            "true"
        } else {
            "false"
        },
        eol,
    );
    push_property(
        &mut output,
        "EXP_VIEW_COMPLETED",
        view.flags.completed_window.as_str(),
        eol,
    );
    push_property(
        &mut output,
        "EXP_VIEW_HIDDEN_COLUMNS",
        &format_hidden_columns(&view.flags.hidden_columns),
        eol,
    );
    if let Some(zoom) = view.flags.timeline_zoom {
        push_property(&mut output, "EXP_VIEW_ZOOM", zoom.as_str(), eol);
    }
    if let Some(mode) = view.flags.calendar_mode {
        push_property(&mut output, "EXP_VIEW_MODE", mode.as_str(), eol);
    }
    for property in unknown_properties {
        output.push_str(&property.line);
        output.push_str(eol);
    }
    output.push_str(":END:");
    output.push_str(end_eol);
    output.push_str(body);
    output
}

fn push_property(output: &mut String, name: &str, value: &str, eol: &str) {
    output.push(':');
    output.push_str(name);
    output.push(':');
    if !value.is_empty() {
        output.push(' ');
        output.push_str(value);
    }
    output.push_str(eol);
}

fn detect_line_ending(rest: &str) -> &'static str {
    if rest.starts_with("\r\n") {
        "\r\n"
    } else {
        "\n"
    }
}

fn detect_trailing_line_ending(value: &str) -> &'static str {
    if value.ends_with("\r\n") {
        "\r\n"
    } else if value.ends_with('\n') {
        "\n"
    } else {
        ""
    }
}

fn line_number(source: &str, offset: usize) -> usize {
    let end = offset.min(source.len());
    source.as_bytes()[..end]
        .iter()
        .filter(|&&byte| byte == b'\n')
        .count()
        + 1
}

fn push_diagnostic(
    diagnostics: &mut Vec<Diagnostic>,
    path: &str,
    source: Range<usize>,
    message: impl Into<String>,
) {
    let message = message.into();
    if diagnostics.iter().any(|existing| {
        existing.path == path && existing.source == source && existing.message == message
    }) {
        return;
    }
    diagnostics.push(Diagnostic {
        path: path.to_owned(),
        source,
        message,
    });
}
