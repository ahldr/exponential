use std::collections::HashMap;

use crate::outline::directive;
use crate::regions::{Region, regions};
use crate::section::property;
use crate::{Document, Properties, Text, Workflow, parse};

pub(crate) type IdOccurrences = HashMap<String, Vec<(String, std::ops::Range<usize>)>>;

pub(crate) fn collect_id_occurrences(
    document: &Document<'_>,
    path: &str,
    occurrences: &mut IdOccurrences,
) {
    let drawers = document.preamble.properties.iter().chain(
        document
            .headlines
            .iter()
            .filter_map(|headline| headline.section.properties.as_ref()),
    );
    for drawer in drawers {
        for field in &drawer.entries {
            if field.name.as_str().eq_ignore_ascii_case("ID") && !field.value.as_str().is_empty() {
                occurrences
                    .entry(field.value.as_str().to_owned())
                    .or_default()
                    .push((path.to_owned(), field.value.span()));
            }
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Diagnostic {
    pub path: String,
    pub source: std::ops::Range<usize>,
    pub message: String,
}

struct Identity<'a> {
    kind: &'static str,
    path: &'a str,
    value: &'a str,
    span: std::ops::Range<usize>,
}

/// Reports source conflicts and malformed data across the supplied documents.
/// A filename-level conflict uses an empty span at byte zero.
pub fn diagnose(documents: &[(&str, &str)]) -> Vec<Diagnostic> {
    let mut diagnostics = Vec::new();
    let mut identities = Vec::new();
    let mut counts = HashMap::new();
    let mut view_entries = Vec::new();
    let mut id_occurrences = IdOccurrences::new();
    for (path, source) in documents {
        if is_syncthing_conflict_copy(path) {
            diagnostics.push(Diagnostic {
                path: (*path).to_owned(),
                source: 0..0,
                message: "Syncthing conflict copy".to_owned(),
            });
        }
        let doc = parse(source);
        diagnose_document(path, &doc, &mut diagnostics, &mut identities, &mut counts);
        collect_id_occurrences(&doc, path, &mut id_occurrences);
        view_entries.extend(crate::views::parse_document(
            path,
            source,
            &doc,
            &mut diagnostics,
        ));
    }
    for identity in identities {
        let count = counts[&(identity.kind, identity.value)];
        if count > 1 {
            diagnostics.push(Diagnostic {
                path: identity.path.to_owned(),
                source: identity.span,
                message: format!(
                    "duplicate {} {:?} ({count} locations)",
                    identity.kind, identity.value
                ),
            });
        }
    }
    crate::views::diagnose_duplicates(view_entries, &mut diagnostics, &id_occurrences);
    diagnostics
}

fn diagnose_document<'a>(
    path: &'a str,
    doc: &Document<'a>,
    diagnostics: &mut Vec<Diagnostic>,
    identities: &mut Vec<Identity<'a>>,
    counts: &mut HashMap<(&'static str, &'a str), usize>,
) {
    for (_, line) in doc.source.lines() {
        if conflict_marker(line.as_str()) {
            push(diagnostics, path, line, "Git conflict marker");
        }
    }
    let mut drawers = doc
        .preamble
        .properties
        .iter()
        .chain(
            doc.headlines
                .iter()
                .filter_map(|h| h.section.properties.as_ref()),
        )
        .peekable();
    for region in regions(doc.source) {
        match region {
            Region::Line(line)
                if directive(line).is_some_and(|(key, value)| {
                    key.as_str().eq_ignore_ascii_case("FILETAGS")
                        && crate::outline::tag_group(value).is_empty()
                }) =>
            {
                push(diagnostics, path, line, "malformed #+FILETAGS directive");
            }
            Region::Line(line)
                if matches!(doc.workflow, Workflow::Unsupported)
                    && directive(line).is_some_and(|(key, _)| {
                        ["TODO", "SEQ_TODO", "TYP_TODO"]
                            .iter()
                            .any(|name| key.as_str().eq_ignore_ascii_case(name))
                    }) =>
            {
                push(
                    diagnostics,
                    path,
                    line,
                    "unsupported or ambiguous workflow declaration",
                );
            }
            Region::Drawer { name, body, source } if name.eq_ignore_ascii_case("PROPERTIES") => {
                if let Some(drawer) = drawers.next_if(|d| d.source.start == source.start) {
                    diagnose_properties(path, drawer, diagnostics, identities, counts);
                } else {
                    diagnose_invalid_drawer(path, source, body, diagnostics);
                }
            }
            Region::Unclosed(open) => push(diagnostics, path, open, "unclosed Org structure"),
            _ => {}
        }
    }

    for headline in &doc.headlines {
        let section = &headline.section;
        if section.planning.is_empty() {
            let Some(line) = section.source.lines().next().map(|(_, line)| line) else {
                continue;
            };
            if ["SCHEDULED:", "DEADLINE:", "CLOSED:"]
                .iter()
                .any(|key| line.trim_start().as_str().starts_with(key))
            {
                push(diagnostics, path, line, "malformed planning line");
            }
        }
    }
}

pub(crate) fn conflict_marker(line: &str) -> bool {
    let Some(marker @ (b'<' | b'|' | b'=' | b'>')) = line.bytes().next() else {
        return false;
    };
    let count = line.bytes().take_while(|byte| *byte == marker).count();
    count >= 7 && (line.len() == count || line.as_bytes()[count] == b' ')
}

pub fn is_syncthing_conflict_copy(path: &str) -> bool {
    let Some(name) = std::path::Path::new(path)
        .file_name()
        .and_then(|n| n.to_str())
    else {
        return false;
    };
    let Some((_, suffix)) = name.rsplit_once(".sync-conflict-") else {
        return false;
    };
    let bytes = suffix.as_bytes();
    bytes.len() > 16
        && bytes[..8].iter().all(u8::is_ascii_digit)
        && bytes[8] == b'-'
        && bytes[9..15].iter().all(u8::is_ascii_digit)
        && bytes[15] == b'-'
        && bytes[16] != b'.'
}

fn diagnose_invalid_drawer(
    path: &str,
    source: Text<'_>,
    body: Text<'_>,
    diagnostics: &mut Vec<Diagnostic>,
) {
    let mut invalid = false;
    for (_, line) in body.lines() {
        if line.trim().as_str().is_empty() || property(line).is_some() {
            continue;
        }
        push(diagnostics, path, line, "malformed managed property syntax");
        invalid = true;
        if !line.trim_start().as_str().starts_with(':') {
            break;
        }
    }
    if !invalid {
        push(diagnostics, path, source, "misplaced property drawer");
    }
}

fn diagnose_properties<'a>(
    path: &'a str,
    drawer: &Properties<'a>,
    diagnostics: &mut Vec<Diagnostic>,
    identities: &mut Vec<Identity<'a>>,
    counts: &mut HashMap<(&'static str, &'a str), usize>,
) {
    let mut names = std::collections::HashSet::new();
    for field in &drawer.entries {
        let name = field.name.as_str().to_ascii_uppercase();
        if !names.insert(name.clone()) {
            push(diagnostics, path, field.name, "duplicate property");
        }
        let value = field.value.as_str();
        if name == "ID" || name == "EXP_KEY" {
            if value.is_empty() {
                push(
                    diagnostics,
                    path,
                    field.value,
                    "empty managed identity value",
                );
            } else {
                let kind = if name == "ID" { "ID" } else { "key" };
                *counts.entry((kind, value)).or_default() += 1;
                identities.push(Identity {
                    kind,
                    path,
                    value,
                    span: field.value.span(),
                });
            }
        }
        if name == "EXP_SCHEMA" {
            if value != "1" {
                push(diagnostics, path, field.value, "unsupported schema version");
            }
        } else if !valid_property_value(&name, value) {
            push(
                diagnostics,
                path,
                field.value,
                "malformed managed property value",
            );
        }
        if name == "EXP_TEMPLATE" && path != crate::TEMPLATE_FILE {
            push(
                diagnostics,
                path,
                field.name,
                "EXP_TEMPLATE is only allowed in templates.org",
            );
        }
    }
}

pub(crate) fn valid_property_value(name: &str, value: &str) -> bool {
    match name {
        "EXP_SCHEMA" => value == "1",
        "EXP_TYPE" => [
            "area",
            "goal",
            "project",
            "epic",
            "milestone",
            "task",
            "note",
        ]
        .contains(&value),
        "EXP_RANK" => !value.is_empty() && value.bytes().all(|byte| byte.is_ascii_alphanumeric()),
        "EXP_ENERGY" => ["low", "medium", "high"].contains(&value),
        "EXP_TEMPLATE" => ["task", "project", "note"].contains(&value),
        "ROAM_ALIASES" | "ROAM_ALIASES+" => crate::parse_roam_aliases(value).is_ok(),
        _ => true,
    }
}

fn push(diagnostics: &mut Vec<Diagnostic>, path: &str, text: Text<'_>, message: &str) {
    diagnostics.push(Diagnostic {
        path: path.to_owned(),
        source: text.span(),
        message: message.to_owned(),
    });
}
