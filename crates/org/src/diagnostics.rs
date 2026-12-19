use std::collections::HashMap;

use crate::outline::directive;
use crate::regions::{Region, regions};
use crate::section::property;
use crate::{Document, Properties, Text, Workflow, parse};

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

pub fn diagnose(documents: &[(&str, &str)]) -> Vec<Diagnostic> {
    let mut diagnostics = Vec::new();
    let mut identities = Vec::new();
    let mut counts = HashMap::new();
    for (path, source) in documents {
        let doc = parse(source);
        diagnose_document(path, &doc, &mut diagnostics, &mut identities, &mut counts);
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
    diagnostics
}

fn diagnose_document<'a>(
    path: &'a str,
    doc: &Document<'a>,
    diagnostics: &mut Vec<Diagnostic>,
    identities: &mut Vec<Identity<'a>>,
    counts: &mut HashMap<(&'static str, &'a str), usize>,
) {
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
        if !valid_property_value(&name, value) {
            push(
                diagnostics,
                path,
                field.value,
                "malformed managed property value",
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
