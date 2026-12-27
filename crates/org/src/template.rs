use std::{
    collections::{HashMap, HashSet},
    fmt,
    ops::Range,
};

use crate::diagnostics::diagnose;
use crate::links::id_links;
use crate::regions::{local_variables, non_literal_lines};
use crate::{Headline, Property, Section, Text, Workflow, parse};

pub const TEMPLATE_FILE: &str = "templates.org";

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum TemplateKind {
    Task,
    Project,
    Note,
}

impl TemplateKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Task => "task",
            Self::Project => "project",
            Self::Note => "note",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "task" => Some(Self::Task),
            "project" => Some(Self::Project),
            "note" => Some(Self::Note),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TemplateDefinition {
    pub path: String,
    pub id: String,
    pub key: Option<String>,
    pub kind: TemplateKind,
    pub title: String,
    pub line: usize,
    pub byte_start: usize,
    pub payload: String,
    pub payload_line: usize,
    pub payload_byte_start: usize,
    pub node_count: usize,
    pub link_count: usize,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct TemplateError {
    pub path: String,
    pub line: Option<usize>,
    pub byte: Option<usize>,
    pub message: String,
}

impl TemplateError {
    fn at(path: &str, source: &str, offset: usize, message: impl Into<String>) -> Self {
        let line = line_number(source, offset);
        Self {
            path: path.to_owned(),
            line: Some(line),
            byte: Some(offset),
            message: message.into(),
        }
    }

    fn message(path: &str, message: impl Into<String>) -> Self {
        Self {
            path: path.to_owned(),
            line: None,
            byte: None,
            message: message.into(),
        }
    }
}

impl fmt::Display for TemplateError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self.line {
            Some(line) => write!(f, "{}:{line}: {}", self.path, self.message),
            None => write!(f, "{}: {}", self.path, self.message),
        }
    }
}

impl std::error::Error for TemplateError {}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InstancedNode {
    pub id: String,
    pub old_id: Option<String>,
    pub title: String,
    pub kind: String,
    pub line: usize,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InstancedLink {
    pub from: String,
    pub to: String,
    pub line: usize,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InstancedTemplate {
    pub payload: String,
    pub state: Option<String>,
    pub nodes: Vec<InstancedNode>,
    pub links: Vec<InstancedLink>,
}

struct PayloadSummary {
    node_count: usize,
    link_count: usize,
}

struct LinkOccurrence {
    target: String,
    target_span: Range<usize>,
}

pub fn parse_template_file(
    path: &str,
    source: &str,
) -> Result<Vec<TemplateDefinition>, TemplateError> {
    if source.starts_with('\u{feff}') {
        return Err(TemplateError::at(
            path,
            source,
            0,
            "template file contains a UTF-8 BOM",
        ));
    }
    if let Some(offset) = lone_cr_offset(source) {
        return Err(TemplateError::at(
            path,
            source,
            offset,
            "template file contains a lone CR line ending",
        ));
    }
    if let Some(offset) = local_variables_offset(source) {
        return Err(TemplateError::at(
            path,
            source,
            offset,
            "template file contains a Local Variables footer",
        ));
    }
    if let Some(diagnostic) = diagnose(&[(path, source)]).first() {
        return Err(TemplateError {
            path: path.to_owned(),
            line: Some(line_number(source, diagnostic.source.start)),
            byte: Some(diagnostic.source.start),
            message: diagnostic.message.clone(),
        });
    }

    let doc = parse(source);
    if let Some(drawer) = &doc.preamble.properties {
        return Err(TemplateError::at(
            path,
            source,
            drawer.source.span().start,
            "template file preamble must not declare a file property drawer",
        ));
    }
    let mut definitions = Vec::new();
    let mut seen_ids = HashMap::new();
    let mut seen_keys = HashMap::new();
    for headline in &doc.headlines {
        if headline.parent.is_some() || headline.level != 1 {
            return Err(TemplateError::at(
                path,
                source,
                headline.source.span().start,
                "template definitions must be top-level headlines",
            ));
        }
        let template_property = property_entry(&headline.section, "EXP_TEMPLATE").ok_or_else(
            || {
                TemplateError::at(
                    path,
                    source,
                    headline.source.span().start,
                    "template file may contain only template definition headlines with EXP_TEMPLATE",
                )
            },
        )?;
        let kind = TemplateKind::parse(template_property.value.as_str()).ok_or_else(|| {
            TemplateError::at(
                path,
                source,
                template_property.value.span().start,
                "EXP_TEMPLATE must be task, project or note",
            )
        })?;
        if property_entry(&headline.section, "EXP_TYPE").map(|entry| entry.value.as_str())
            != Some("note")
        {
            return Err(TemplateError::at(
                path,
                source,
                headline.source.span().start,
                "template definition must declare EXP_TYPE: note",
            ));
        }
        if let Some(planning) = headline.section.planning.first() {
            return Err(TemplateError::at(
                path,
                source,
                planning.source.span().start,
                "template definition must not contain planning lines",
            ));
        }
        if let Some(keyword) = &headline.keyword {
            return Err(TemplateError::at(
                path,
                source,
                keyword.span().start,
                "template definition headline must not have a workflow keyword",
            ));
        }
        let id_property = property_entry(&headline.section, "ID").ok_or_else(|| {
            TemplateError::at(
                path,
                source,
                headline.source.span().start,
                "template definition requires an ID property",
            )
        })?;
        let id = id_property.value.as_str().to_owned();
        if let Some(previous) = seen_ids.insert(id.clone(), headline.source.span().start) {
            let _ = previous;
            return Err(TemplateError::at(
                path,
                source,
                id_property.value.span().start,
                format!("duplicate template ID {id:?}"),
            ));
        }
        let key = property_entry(&headline.section, "EXP_KEY")
            .map(|entry| entry.value.as_str().to_owned());
        if let Some(key) = &key
            && let Some(previous) = seen_keys.insert(key.clone(), headline.source.span().start)
        {
            let _ = previous;
            return Err(TemplateError::at(
                path,
                source,
                property_entry(&headline.section, "EXP_KEY")
                    .expect("key exists")
                    .value
                    .span()
                    .start,
                format!("duplicate template EXP_KEY {key:?}"),
            ));
        }
        let (payload, payload_byte_start, payload_line) = extract_payload(path, source, headline)?;
        let summary = validate_payload(path, source, &payload, payload_byte_start, kind, headline)?;
        definitions.push(TemplateDefinition {
            path: path.to_owned(),
            id,
            key,
            kind,
            title: headline.title.as_str().to_owned(),
            line: line_number(source, headline.source.span().start),
            byte_start: headline.source.span().start,
            payload,
            payload_line,
            payload_byte_start,
            node_count: summary.node_count,
            link_count: summary.link_count,
        });
    }
    Ok(definitions)
}

pub fn instance_template(
    definition: &TemplateDefinition,
    destination_workflow: &Workflow<'_>,
    destination_path: &str,
    title: &str,
    state: Option<&str>,
    allocate: &mut dyn FnMut() -> String,
) -> Result<InstancedTemplate, TemplateError> {
    let payload = definition.payload.as_str();
    let doc = parse(payload);
    let headlines = &doc.headlines;
    let root = headlines
        .first()
        .ok_or_else(|| payload_error(definition, 0, "template payload is empty"))?;
    let payload_workflow = &doc.workflow;

    let old_ids = headline_ids(definition, headlines)?;
    let old_set: HashSet<&str> = old_ids.iter().flatten().map(String::as_str).collect();
    let mut new_ids = Vec::with_capacity(headlines.len());
    let mut allocated = HashSet::new();
    for _ in headlines {
        let mut id = allocate();
        while old_set.contains(id.as_str()) || !allocated.insert(id.clone()) {
            id = allocate();
        }
        new_ids.push(id);
    }
    let new_set: HashSet<&str> = new_ids.iter().map(String::as_str).collect();
    let old_to_new: HashMap<&str, &str> = old_ids
        .iter()
        .zip(&new_ids)
        .filter_map(|(old, new)| old.as_deref().map(|old| (old, new.as_str())))
        .collect();

    validate_title(definition, title)?;
    if state.is_some() && definition.kind != TemplateKind::Task {
        return Err(payload_error(
            definition,
            0,
            "state override is only supported for task templates",
        ));
    }
    if let Some(state) = state
        && (state.is_empty()
            || state.trim() != state
            || state
                .chars()
                .any(|ch| ch.is_whitespace() || ch.is_control()))
    {
        return Err(payload_error(
            definition,
            0,
            "state must be a nonempty single workflow keyword",
        ));
    }
    for (index, headline) in headlines.iter().enumerate() {
        let Some(keyword) = &headline.keyword else {
            continue;
        };
        if index == 0 && definition.kind == TemplateKind::Task && state.is_some() {
            continue;
        }
        let name = keyword.as_str();
        let payload_terminal = payload_workflow.terminal(name).ok_or_else(|| {
            payload_error(
                definition,
                headline.source.span().start,
                format!("unrecognized template keyword {name:?}"),
            )
        })?;
        match destination_workflow.terminal(name) {
            Some(destination_terminal) if destination_terminal == payload_terminal => {}
            _ => {
                return Err(payload_error(
                    definition,
                    headline.source.span().start,
                    format!(
                        "template keyword {name:?} is not declared with matching terminal meaning in destination {destination_path}"
                    ),
                ));
            }
        }
    }
    let root_keyword = if definition.kind == TemplateKind::Task {
        match state {
            Some(state) => {
                if destination_workflow.terminal(state) != Some(false) {
                    return Err(payload_error(
                        definition,
                        0,
                        format!(
                            "state {state:?} is not a declared active workflow state in {destination_path}"
                        ),
                    ));
                }
                state.to_owned()
            }
            None => {
                let keyword = root.keyword.ok_or_else(|| {
                    payload_error(
                        definition,
                        0,
                        "task template root is missing a workflow keyword",
                    )
                })?;
                keyword.as_str().to_owned()
            }
        }
    } else {
        root.keyword
            .map(|keyword| keyword.as_str().to_owned())
            .unwrap_or_default()
    };

    let mut patches: Vec<Patch> = Vec::new();
    let mut created = Vec::with_capacity(headlines.len());
    let mut inserted_properties: Vec<(usize, Vec<(&'static str, String)>)> = Vec::new();
    for (index, headline) in headlines.iter().enumerate() {
        let old_id = old_ids[index].clone();
        let line =
            definition.payload_line + newline_count(&payload[..headline.source.span().start]);
        let explicit_type = property_entry(&headline.section, "EXP_TYPE");
        let kind = explicit_type
            .map(|entry| entry.value.as_str())
            .unwrap_or_else(|| {
                if headline.keyword.is_some() {
                    "task"
                } else {
                    "note"
                }
            })
            .to_owned();
        created.push(InstancedNode {
            id: new_ids[index].clone(),
            old_id,
            title: if index == 0 {
                title.to_owned()
            } else {
                headline.title.as_str().to_owned()
            },
            kind,
            line,
        });

        let mut missing: Vec<(&'static str, String)> = Vec::new();
        let id_entry = property_entry(&headline.section, "ID");
        if let Some(entry) = id_entry {
            patches.push(Patch {
                span: entry.value.span(),
                replacement: new_ids[index].clone(),
            });
        } else {
            missing.push(("ID", new_ids[index].clone()));
        }
        if index == 0 && definition.kind == TemplateKind::Task && explicit_type.is_none() {
            missing.push(("EXP_TYPE", "task".to_owned()));
        }
        if !missing.is_empty() {
            inserted_properties.push((index, missing));
        }
    }
    for (index, properties) in inserted_properties {
        add_drawer_properties(payload, &headlines[index], &properties, &mut patches);
    }

    if let Some(state) = state
        && definition.kind == TemplateKind::Task
        && let Some(keyword) = &root.keyword
    {
        patches.push(Patch {
            span: keyword.span(),
            replacement: state.to_owned(),
        });
    }
    patches.push(Patch {
        span: root.title.span(),
        replacement: title.to_owned(),
    });

    let mut links = Vec::new();
    for link in collect_id_links(payload) {
        let mapped = old_to_new.get(link.target.as_str()).ok_or_else(|| {
            payload_error(
                definition,
                link.target_span.start,
                format!(
                    "template id link target {:?} is not defined in this template payload; external id links are not copied",
                    link.target
                ),
            )
        })?;
        if root.title.span().start <= link.target_span.start
            && link.target_span.start < root.title.span().end
        {
            continue;
        }
        patches.push(Patch {
            span: link.target_span.clone(),
            replacement: (*mapped).to_owned(),
        });
        links.push(InstancedLink {
            from: link.target,
            to: (*mapped).to_owned(),
            line: definition.payload_line + newline_count(&payload[..link.target_span.start]),
        });
    }

    let output = apply_patches(payload, patches)?;
    let output = output[root.source.span().start..].to_owned();
    let declaration = destination_workflow.declaration().ok_or_else(|| {
        payload_error(
            definition,
            0,
            format!("destination {destination_path} workflow is unsupported or ambiguous"),
        )
    })?;
    let prefixed = format!("{declaration}{output}");
    let result = parse(&prefixed);
    if result.headlines.len() != headlines.len() {
        return Err(TemplateError::message(
            &definition.path,
            "instantiated template layout changed unexpectedly",
        ));
    }
    let result_root = &result.headlines[0];
    if result_root.level != 1 || result_root.parent.is_some() || result_root.title.as_str() != title
    {
        return Err(payload_error(
            definition,
            0,
            "title would be interpreted as Org headline metadata in the destination workflow",
        ));
    }
    if result_root
        .tags
        .iter()
        .map(|tag| tag.as_str())
        .collect::<Vec<_>>()
        != root.tags.iter().map(|tag| tag.as_str()).collect::<Vec<_>>()
    {
        return Err(payload_error(
            definition,
            0,
            "title would be interpreted as Org tags",
        ));
    }
    if result_root.priority.map(|(priority, _)| priority)
        != root.priority.map(|(priority, _)| priority)
    {
        return Err(payload_error(
            definition,
            0,
            "title would change the headline priority",
        ));
    }
    if definition.kind == TemplateKind::Task {
        if result_root.keyword.map(|keyword| keyword.as_str()) != Some(root_keyword.as_str()) {
            return Err(TemplateError::message(
                &definition.path,
                "instantiated task keyword changed unexpectedly",
            ));
        }
        if property_entry(&result_root.section, "EXP_TYPE").map(|entry| entry.value.as_str())
            != Some("task")
        {
            return Err(TemplateError::message(
                &definition.path,
                "instantiated task requires EXP_TYPE: task",
            ));
        }
    }
    for (index, headline) in result.headlines.iter().enumerate() {
        if headline_id(headline) != Some(new_ids[index].as_str()) {
            return Err(TemplateError::message(
                &definition.path,
                "instantiated node IDs do not match allocation",
            ));
        }
        let original = &headlines[index];
        let expected_keyword = if index == 0 && definition.kind == TemplateKind::Task {
            Some(root_keyword.as_str())
        } else {
            original.keyword.map(|keyword| keyword.as_str())
        };
        let expected_title = if index == 0 {
            title
        } else {
            original.title.as_str()
        };
        if headline.level != original.level
            || headline.keyword.map(|keyword| keyword.as_str()) != expected_keyword
            || headline.title.as_str() != expected_title
            || headline
                .tags
                .iter()
                .map(|tag| tag.as_str())
                .collect::<Vec<_>>()
                != original
                    .tags
                    .iter()
                    .map(|tag| tag.as_str())
                    .collect::<Vec<_>>()
            || headline.priority.map(|(priority, _)| priority)
                != original.priority.map(|(priority, _)| priority)
        {
            return Err(payload_error(
                definition,
                original.source.span().start,
                format!(
                    "template headline would be interpreted differently in destination {destination_path} workflow"
                ),
            ));
        }
    }
    for link in collect_id_links(&output) {
        if !new_set.contains(link.target.as_str()) {
            return Err(payload_error(
                definition,
                0,
                format!(
                    "title or payload introduces id link to non-created node {:?}",
                    link.target
                ),
            ));
        }
    }
    Ok(InstancedTemplate {
        payload: output,
        state: if definition.kind == TemplateKind::Task {
            Some(root_keyword)
        } else {
            root.keyword
                .map(|keyword| keyword.as_str().to_owned())
                .filter(|keyword| !keyword.is_empty())
        },
        nodes: created,
        links,
    })
}

struct Patch {
    span: Range<usize>,
    replacement: String,
}

fn apply_patches(source: &str, mut patches: Vec<Patch>) -> Result<String, TemplateError> {
    patches.sort_by_key(|patch| {
        (
            std::cmp::Reverse(patch.span.start),
            std::cmp::Reverse(patch.span.end),
        )
    });
    let mut previous_start = source.len();
    let mut output = source.to_owned();
    for patch in patches {
        if patch.span.end > previous_start || patch.span.start > patch.span.end {
            return Err(TemplateError::message(
                TEMPLATE_FILE,
                "overlapping template patches",
            ));
        }
        previous_start = patch.span.start;
        output.replace_range(patch.span, &patch.replacement);
    }
    Ok(output)
}

fn add_drawer_properties(
    payload: &str,
    headline: &Headline<'_>,
    properties: &[(&'static str, String)],
    patches: &mut Vec<Patch>,
) {
    if let Some(drawer) = &headline.section.properties {
        let (opening_full, opening) = drawer
            .source
            .lines()
            .next()
            .expect("property drawer has opening line");
        let indent_len = opening.value.len() - opening.value.trim_start().len();
        let indent = &opening.value[..indent_len];
        let eol = line_ending_after(payload, opening.span().end);
        let (closing_full, _) = drawer
            .source
            .lines()
            .last()
            .expect("property drawer has closing line");
        let mut text = String::new();
        for (name, value) in properties {
            text.push_str(indent);
            text.push(':');
            text.push_str(name);
            text.push_str(": ");
            text.push_str(value);
            text.push_str(eol);
        }
        let _ = opening_full;
        patches.push(Patch {
            span: closing_full.span().start..closing_full.span().start,
            replacement: text,
        });
        return;
    }
    let eol = line_ending_after(payload, headline.source.span().end);
    let insert_at = if !headline.section.planning.is_empty() {
        let start = headline.section.source.span().start;
        headline
            .section
            .source
            .lines()
            .next()
            .map(|(full, _)| full.span().end)
            .unwrap_or(start)
    } else {
        let end = headline.source.span().end;
        if payload[end..].starts_with("\r\n") {
            end + 2
        } else if payload[end..].starts_with('\n') {
            end + 1
        } else {
            end
        }
    };
    let mut text = String::new();
    if !payload[..insert_at].ends_with('\n') {
        text.push_str(eol);
    }
    text.push_str(":PROPERTIES:");
    text.push_str(eol);
    for (name, value) in properties {
        text.push(':');
        text.push_str(name);
        text.push_str(": ");
        text.push_str(value);
        text.push_str(eol);
    }
    text.push_str(":END:");
    text.push_str(eol);
    patches.push(Patch {
        span: insert_at..insert_at,
        replacement: text,
    });
}

fn validate_title(definition: &TemplateDefinition, title: &str) -> Result<(), TemplateError> {
    if title.is_empty()
        || title.trim() != title
        || title.len() > 4096
        || title.chars().any(char::is_control)
    {
        return Err(payload_error(
            definition,
            0,
            "title must be a nonempty trimmed single line without control characters",
        ));
    }
    if title.starts_with("* ")
        || title.split([' ', '\t']).next() == Some("COMMENT")
        || title.starts_with("[#")
    {
        return Err(payload_error(
            definition,
            0,
            "invalid title: it would be interpreted as Org headline metadata",
        ));
    }
    Ok(())
}

fn extract_payload(
    path: &str,
    source: &str,
    headline: &Headline<'_>,
) -> Result<(String, usize, usize), TemplateError> {
    let section = &headline.section;
    let drawer_range = section
        .properties
        .as_ref()
        .map(|drawer| drawer.source.span());
    let mut in_block = false;
    let mut open_offset = 0;
    let mut open_line = 0;
    let mut open_end = 0;
    let mut payload_range: Option<Range<usize>> = None;
    let mut blocks = 0;
    for (full, content) in section.source.lines() {
        if drawer_range
            .as_ref()
            .is_some_and(|range| range.start <= full.span().start && full.span().start < range.end)
        {
            continue;
        }
        if in_block {
            if content.value.trim().eq_ignore_ascii_case("#+END_EXAMPLE") {
                payload_range = Some(open_end..full.span().start);
                in_block = false;
            }
            continue;
        }
        let trimmed = content.value.trim();
        if trimmed.is_empty() {
            continue;
        }
        let first = trimmed.split_whitespace().next().unwrap_or("");
        if first.eq_ignore_ascii_case("#+BEGIN_EXAMPLE") {
            blocks += 1;
            if blocks > 1 {
                return Err(TemplateError::at(
                    path,
                    source,
                    content.span().start,
                    "template definition must contain exactly one Org example block",
                ));
            }
            in_block = true;
            open_offset = content.span().start;
            open_line = line_number(source, content.span().start);
            open_end = full.span().end;
            continue;
        }
        if first.eq_ignore_ascii_case("#+END_EXAMPLE") {
            return Err(TemplateError::at(
                path,
                source,
                content.span().start,
                "unexpected #+END_EXAMPLE without #+BEGIN_EXAMPLE",
            ));
        }
        return Err(TemplateError::at(
            path,
            source,
            content.span().start,
            "unsupported template definition layout; body must contain only one #+BEGIN_EXAMPLE block",
        ));
    }
    if in_block {
        return Err(TemplateError {
            path: path.to_owned(),
            line: Some(open_line),
            byte: Some(open_offset),
            message: "unclosed #+BEGIN_EXAMPLE block".to_owned(),
        });
    }
    let range = payload_range.ok_or_else(|| {
        TemplateError::at(
            path,
            source,
            headline.source.span().start,
            "template definition requires one #+BEGIN_EXAMPLE payload block",
        )
    })?;
    let (start, end) = trim_blank_line_edges(&source[range.clone()]);
    if start >= end {
        return Err(TemplateError::at(
            path,
            source,
            range.start,
            "template payload is empty",
        ));
    }
    let payload_start = range.start + start;
    let payload_end = range.start + end;
    let line = line_number(source, payload_start);
    Ok((
        source[payload_start..payload_end].to_owned(),
        payload_start,
        line,
    ))
}

fn trim_blank_line_edges(text: &str) -> (usize, usize) {
    let mut offset = 0;
    let mut first = None;
    let mut last_end = 0;
    for line in text.split_inclusive('\n') {
        let content = line
            .strip_suffix('\n')
            .map_or(line, |line| line.strip_suffix('\r').unwrap_or(line));
        if !content.trim().is_empty() {
            if first.is_none() {
                first = Some(offset);
            }
            last_end = offset + line.len();
        }
        offset += line.len();
    }
    (first.unwrap_or(text.len()), last_end)
}

fn validate_payload(
    path: &str,
    source: &str,
    payload: &str,
    payload_abs: usize,
    kind: TemplateKind,
    definition_headline: &Headline<'_>,
) -> Result<PayloadSummary, TemplateError> {
    let absolute = |offset: usize| payload_abs + offset;
    let error =
        |offset: usize, message: String| TemplateError::at(path, source, absolute(offset), message);
    let doc = parse(payload);
    if matches!(doc.workflow, Workflow::Unsupported) {
        return Err(error(
            0,
            "template payload has an unsupported or ambiguous workflow declaration".to_owned(),
        ));
    }
    if let Some(diagnostic) = diagnose(&[("payload", payload)]).first() {
        return Err(error(
            diagnostic.source.start,
            format!("template payload is malformed: {}", diagnostic.message),
        ));
    }
    let root = doc.headlines.first().ok_or_else(|| {
        error(
            0,
            "template payload must contain one Org headline subtree".to_owned(),
        )
    })?;
    if root.level != 1 || root.parent.is_some() {
        return Err(error(
            root.source.span().start,
            "template payload root headline must be a level-one headline".to_owned(),
        ));
    }
    if let Some(extra) = doc
        .headlines
        .iter()
        .skip(1)
        .find(|headline| headline.parent.is_none() || headline.level == 1)
    {
        return Err(error(
            extra.source.span().start,
            "template payload must contain exactly one top-level subtree".to_owned(),
        ));
    }
    for (full, content) in doc.preamble.source.lines() {
        let trimmed = content.value.trim();
        if trimmed.is_empty() {
            continue;
        }
        let first = trimmed.split_whitespace().next().unwrap_or("");
        if first.eq_ignore_ascii_case("#+TODO:") {
            continue;
        }
        let _ = full;
        return Err(error(
            content.span().start,
            "template payload preamble may contain only an optional #+TODO declaration".to_owned(),
        ));
    }
    let first_headline_start = root.source.span().start;
    for line in non_literal_lines(Text {
        start: 0,
        value: payload,
    }) {
        if line.start < first_headline_start {
            continue;
        }
        let trimmed = line.value.trim_start();
        if trimmed.starts_with("#+") {
            let token = trimmed.split_whitespace().next().unwrap_or("#+");
            return Err(error(
                line.start,
                format!(
                    "unsupported file directive {token:?} in template payload body; only Org block delimiters are allowed"
                ),
            ));
        }
    }

    let mut id_map: HashMap<&str, usize> = HashMap::new();
    for (index, headline) in doc.headlines.iter().enumerate() {
        if let Some(entry) = property_entry(&headline.section, "EXP_PARENT") {
            return Err(error(
                entry.value.span().start,
                "template payload nodes must not declare EXP_PARENT; parentage is copied from the subtree"
                    .to_owned(),
            ));
        }
        if let Some(entry) = property_entry(&headline.section, "EXP_TEMPLATE") {
            return Err(error(
                entry.value.span().start,
                "template payload must not declare EXP_TEMPLATE".to_owned(),
            ));
        }
        if let Some(entry) = property_entry(&headline.section, "EXP_SCHEMA") {
            return Err(error(
                entry.value.span().start,
                "template payload must not declare EXP_SCHEMA".to_owned(),
            ));
        }
        if let Some(entry) = property_entry(&headline.section, "ID+") {
            return Err(error(
                entry.name.span().start,
                "template payload must use ID, not additive ID+".to_owned(),
            ));
        }
        if let Some(entry) = property_entry(&headline.section, "EXP_KEY") {
            return Err(error(
                entry.name.span().start,
                "template payload nodes must not declare EXP_KEY; keys are supplied on instantiated nodes"
                    .to_owned(),
            ));
        }
        if let Some(entry) = property_entry(&headline.section, "ID") {
            let id = entry.value.as_str();
            if id.is_empty() {
                return Err(error(
                    entry.value.span().start,
                    "template payload has an empty ID property".to_owned(),
                ));
            }
            if let Some(previous) = id_map.insert(id, index) {
                let _ = previous;
                return Err(error(
                    entry.value.span().start,
                    format!("duplicate template payload ID {id:?}"),
                ));
            }
        }
        let explicit_type =
            property_entry(&headline.section, "EXP_TYPE").map(|entry| entry.value.as_str());
        if explicit_type == Some("task") && headline.keyword.is_none() {
            return Err(error(
                headline.source.span().start,
                "task node in template payload requires a workflow keyword".to_owned(),
            ));
        }
    }
    let root_explicit = property_entry(&root.section, "EXP_TYPE").map(|entry| entry.value.as_str());
    match kind {
        TemplateKind::Task => {
            if root_explicit.is_some_and(|value| value != "task") {
                return Err(error(
                    root.source.span().start,
                    "task template root must be a task, not another EXP_TYPE".to_owned(),
                ));
            }
            let keyword = root.keyword.ok_or_else(|| {
                error(
                    root.source.span().start,
                    "task template root requires a workflow keyword".to_owned(),
                )
            })?;
            if doc.workflow.terminal(keyword.as_str()) != Some(false) {
                return Err(error(
                    keyword.span().start,
                    "task template root must use an active workflow keyword".to_owned(),
                ));
            }
        }
        TemplateKind::Project => {
            if root_explicit != Some("project") {
                return Err(error(
                    root.source.span().start,
                    "project template root must declare EXP_TYPE: project".to_owned(),
                ));
            }
        }
        TemplateKind::Note => {
            if root_explicit.is_some_and(|value| value != "note") {
                return Err(error(
                    root.source.span().start,
                    "note template root must be a note, not another EXP_TYPE".to_owned(),
                ));
            }
            if root.keyword.is_some() {
                return Err(error(
                    root.source.span().start,
                    "note template root must not have a workflow keyword".to_owned(),
                ));
            }
        }
    }
    let mut link_count = 0;
    for link in collect_id_links(payload) {
        link_count += 1;
        if !id_map.contains_key(link.target.as_str()) {
            return Err(error(
                link.target_span.start,
                format!(
                    "template id link target {:?} is not defined in this template payload; external id links are not copied",
                    link.target
                ),
            ));
        }
    }
    let _ = definition_headline;
    Ok(PayloadSummary {
        node_count: doc.headlines.len(),
        link_count,
    })
}

fn headline_ids(
    definition: &TemplateDefinition,
    headlines: &[Headline<'_>],
) -> Result<Vec<Option<String>>, TemplateError> {
    let mut ids = Vec::with_capacity(headlines.len());
    let mut seen = HashSet::new();
    for headline in headlines {
        let id =
            property_entry(&headline.section, "ID").map(|entry| entry.value.as_str().to_owned());
        if let Some(id) = &id
            && !seen.insert(id.clone())
        {
            return Err(payload_error(
                definition,
                headline.source.span().start,
                format!("duplicate template payload ID {id:?}"),
            ));
        }
        ids.push(id);
    }
    Ok(ids)
}

fn headline_id<'a>(headline: &'a Headline<'a>) -> Option<&'a str> {
    property_entry(&headline.section, "ID").map(|entry| entry.value.as_str())
}

fn property_entry<'a>(section: &'a Section<'a>, name: &str) -> Option<&'a Property<'a>> {
    section
        .properties
        .as_ref()?
        .entries
        .iter()
        .find(|entry| entry.name.as_str().eq_ignore_ascii_case(name))
}

fn collect_id_links(source: &str) -> Vec<LinkOccurrence> {
    let mut links = Vec::new();
    for content in non_literal_lines(Text {
        start: 0,
        value: source,
    }) {
        let trimmed = content.value.trim_start();
        if trimmed == "#"
            || trimmed.starts_with("# ")
            || trimmed.starts_with("#\t")
            || trimmed.starts_with("#+")
        {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix(':')
            && (rest.is_empty() || rest.starts_with([' ', '\t']))
        {
            continue;
        }
        for link in id_links(content) {
            links.push(LinkOccurrence {
                target: link.target.as_str().to_owned(),
                target_span: link.target.span(),
            });
        }
    }
    links
}

fn payload_error(
    definition: &TemplateDefinition,
    payload_offset: usize,
    message: impl Into<String>,
) -> TemplateError {
    let line = definition.payload_line
        + newline_count(&definition.payload[..payload_offset.min(definition.payload.len())]);
    TemplateError {
        path: definition.path.clone(),
        line: Some(line),
        byte: Some(definition.payload_byte_start + payload_offset.min(definition.payload.len())),
        message: message.into(),
    }
}

fn line_ending_after(source: &str, offset: usize) -> &'static str {
    if source[offset..].starts_with("\r\n") {
        "\r\n"
    } else if source[offset..].starts_with('\n') {
        "\n"
    } else if source.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    }
}

fn line_number(source: &str, offset: usize) -> usize {
    source[..offset.min(source.len())]
        .bytes()
        .filter(|&byte| byte == b'\n')
        .count()
        + 1
}

fn newline_count(source: &str) -> usize {
    source.bytes().filter(|&byte| byte == b'\n').count()
}

fn lone_cr_offset(source: &str) -> Option<usize> {
    let bytes = source.as_bytes();
    bytes.iter().enumerate().find_map(|(index, &byte)| {
        (byte == b'\r' && bytes.get(index + 1) != Some(&b'\n')).then_some(index)
    })
}

fn local_variables_offset(source: &str) -> Option<usize> {
    (Text {
        start: 0,
        value: source,
    })
    .lines()
    .find_map(|(_, content)| local_variables(content.value).then_some(content.span().start))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_and_instantiates_internal_links_with_fresh_ids() {
        let source = concat!(
            "#+TITLE: Templates\n",
            "\n",
            "* Weekly review template\n",
            ":PROPERTIES:\n",
            ":ID: template-review\n",
            ":EXP_TYPE: note\n",
            ":EXP_TEMPLATE: task\n",
            ":END:\n",
            "#+BEGIN_EXAMPLE\n",
            "* TODO Weekly review :routine:\n",
            "SCHEDULED: <2026-12-28 Mon +1w>\n",
            ":PROPERTIES:\n",
            ":ID: tpl-task\n",
            ":EFFORT: 0:30\n",
            ":END:\n",
            "See [[id:tpl-child][notes]] and [[https://example.invalid][site]].\n",
            "** TODO Child\n",
            ":PROPERTIES:\n",
            ":ID: tpl-child\n",
            ":END:\n",
            "- [ ] Check\n",
            "#+END_EXAMPLE\n",
        );
        let definitions = parse_template_file(TEMPLATE_FILE, source).unwrap();
        assert_eq!(definitions.len(), 1);
        assert_eq!(definitions[0].node_count, 2);
        assert_eq!(definitions[0].link_count, 1);
        let destination =
            "#+TODO: TODO NEXT | DONE\r\n* TODO Existing\r\n:PROPERTIES:\r\n:ID: old\r\n:END:\r\n"
                .to_owned();
        let workflow = parse(&destination).workflow;
        let mut next = 0u64;
        let mut allocate = || {
            next += 1;
            format!("00000000-0000-7000-8000-{next:012}")
        };
        let instanced = instance_template(
            &definitions[0],
            &workflow,
            "tasks.org",
            "Review",
            Some("NEXT"),
            &mut allocate,
        )
        .unwrap();
        assert_eq!(instanced.nodes.len(), 2);
        assert_eq!(
            instanced.nodes[0].id,
            "00000000-0000-7000-8000-000000000001"
        );
        assert_eq!(
            instanced.nodes[1].id,
            "00000000-0000-7000-8000-000000000002"
        );
        assert_eq!(instanced.nodes[0].old_id.as_deref(), Some("tpl-task"));
        assert!(instanced.payload.starts_with("* NEXT Review :routine:\n"));
        assert!(
            instanced
                .payload
                .contains("[[id:00000000-0000-7000-8000-000000000002][notes]]")
        );
        assert!(
            instanced
                .payload
                .contains("[[https://example.invalid][site]]")
        );
        assert!(
            instanced
                .payload
                .contains(":ID: 00000000-0000-7000-8000-000000000001\n")
        );
        assert!(instanced.payload.contains("- [ ] Check\n"));
        assert_eq!(instanced.links.len(), 1);
        assert_eq!(instanced.links[0].from, "tpl-child");
    }

    #[test]
    fn refuses_unresolved_external_id_links_and_duplicate_ids() {
        let source = |body: &str| {
            format!(
                "* T\n:PROPERTIES:\n:ID: tpl\n:EXP_TYPE: note\n:EXP_TEMPLATE: note\n:END:\n#+BEGIN_EXAMPLE\n{body}#+END_EXAMPLE\n"
            )
        };
        let unresolved = source("* Note\nSee [[id:outside]].\n");
        let error = parse_template_file(TEMPLATE_FILE, &unresolved).unwrap_err();
        assert!(error.message.contains("not defined"), "{error}");
        let duplicate = source(
            "* Note\n:PROPERTIES:\n:ID: same\n:END:\n** Child\n:PROPERTIES:\n:ID: same\n:END:\n",
        );
        let error = parse_template_file(TEMPLATE_FILE, &duplicate).unwrap_err();
        assert!(error.message.contains("duplicate"), "{error}");
    }

    fn wrap_template(kind: &str, payload: &str) -> String {
        format!(
            "* Template\n:PROPERTIES:\n:ID: tpl\n:EXP_TYPE: note\n:EXP_TEMPLATE: {kind}\n:END:\n#+BEGIN_EXAMPLE\n{payload}#+END_EXAMPLE\n"
        )
    }

    #[test]
    fn custom_workflow_payload_preamble_is_validation_only() {
        let payload = concat!(
            "#+TODO: OPEN NEXT | DONE\n",
            "* OPEN Custom task\n",
            ":PROPERTIES:\n",
            ":ID: local-root\n",
            ":END:\n",
            "#+BEGIN_QUOTE\n",
            "Quoted [[id:local-root][self]]\n",
            "#+END_QUOTE\n",
        );
        let source = wrap_template("task", payload);
        let definitions = parse_template_file(TEMPLATE_FILE, &source).unwrap();
        assert_eq!(definitions.len(), 1);
        assert_eq!(definitions[0].link_count, 1);
        assert_eq!(definitions[0].node_count, 1);
        let destination =
            "#+TODO: OPEN NEXT | DONE\n* OPEN Existing\n:PROPERTIES:\n:ID: old\n:END:\n";
        let workflow = parse(destination).workflow;
        let mut next = 0u64;
        let mut allocate = || {
            next += 1;
            format!("00000000-0000-7000-8000-{next:012}")
        };
        let instanced = instance_template(
            &definitions[0],
            &workflow,
            "flow.org",
            "Renamed",
            Some("NEXT"),
            &mut allocate,
        )
        .unwrap();
        assert_eq!(
            instanced.payload,
            concat!(
                "* NEXT Renamed\n",
                ":PROPERTIES:\n",
                ":ID: 00000000-0000-7000-8000-000000000001\n",
                ":EXP_TYPE: task\n",
                ":END:\n",
                "#+BEGIN_QUOTE\n",
                "Quoted [[id:00000000-0000-7000-8000-000000000001][self]]\n",
                "#+END_QUOTE\n",
            )
        );
        assert!(!instanced.payload.contains("#+TODO:"));
        assert_eq!(instanced.links.len(), 1);
        assert_eq!(instanced.links[0].line, 14);
    }

    #[test]
    fn rewrites_links_inside_nonliteral_and_nested_blocks() {
        let payload = concat!(
            "* TODO Links\n",
            ":PROPERTIES:\n",
            ":ID: local-root\n",
            ":END:\n",
            "#+BEGIN_QUOTE\n",
            "Quote [[id:local-child][child]]\n",
            "#+END_QUOTE\n",
            "#+BEGIN_CENTER\n",
            "Center [[id:local-root][root]]\n",
            "#+END_CENTER\n",
            "#+BEGIN_SPECIAL\n",
            "Special [[id:local-child][special]]\n",
            "#+END_SPECIAL\n",
            "#+BEGIN_QUOTE\n",
            "#+BEGIN_CENTER\n",
            "Nested [[id:local-root][nested]]\n",
            "#+END_CENTER\n",
            "#+END_QUOTE\n",
            "#+BEGIN_SRC text\n",
            "Literal [[id:outside]] and [[id:local-child]]\n",
            "#+END_SRC\n",
            "** TODO Child\n",
            ":PROPERTIES:\n",
            ":ID: local-child\n",
            ":END:\n",
        );
        let source = wrap_template("task", payload);
        let definitions = parse_template_file(TEMPLATE_FILE, &source).unwrap();
        assert_eq!(definitions[0].link_count, 4);
        let destination = "#+TODO: TODO | DONE\n";
        let workflow = parse(destination).workflow;
        let mut next = 0u64;
        let mut allocate = || {
            next += 1;
            format!("00000000-0000-7000-8000-{next:012}")
        };
        let instanced = instance_template(
            &definitions[0],
            &workflow,
            "tasks.org",
            "Links",
            None,
            &mut allocate,
        )
        .unwrap();
        assert_eq!(instanced.links.len(), 4);
        assert!(
            instanced
                .payload
                .contains("Quote [[id:00000000-0000-7000-8000-000000000002][child]]")
        );
        assert!(
            instanced
                .payload
                .contains("Center [[id:00000000-0000-7000-8000-000000000001][root]]")
        );
        assert!(
            instanced
                .payload
                .contains("Special [[id:00000000-0000-7000-8000-000000000002][special]]")
        );
        assert!(
            instanced
                .payload
                .contains("Nested [[id:00000000-0000-7000-8000-000000000001][nested]]")
        );
        assert!(
            instanced
                .payload
                .contains("Literal [[id:outside]] and [[id:local-child]]")
        );
        assert_eq!(instanced.payload.matches("[[id:local-").count(), 1);

        let external = wrap_template(
            "note",
            "* Note\n:PROPERTIES:\n:ID: local-note\n:END:\n#+BEGIN_QUOTE\n[[id:outside]]\n#+END_QUOTE\n",
        );
        let error = parse_template_file(TEMPLATE_FILE, &external).unwrap_err();
        assert!(error.message.contains("not defined"), "{error}");
    }

    #[test]
    fn refuses_file_metadata_directives_in_payload_body() {
        for directive in ["#+FILETAGS: :injected:", "#+TITLE: Injected"] {
            let payload =
                format!("* TODO Safe\n:PROPERTIES:\n:ID: local\n:END:\nBody\n{directive}\n");
            let error =
                parse_template_file(TEMPLATE_FILE, &wrap_template("task", &payload)).unwrap_err();
            assert!(
                error.message.contains("unsupported file directive"),
                "{directive}: {error}"
            );
        }
        let quoted = wrap_template(
            "note",
            "* Note\n#+BEGIN_QUOTE\n#+FILETAGS: :injected:\n#+END_QUOTE\n",
        );
        let error = parse_template_file(TEMPLATE_FILE, &quoted).unwrap_err();
        assert!(
            error.message.contains("unsupported file directive"),
            "{error}"
        );
    }

    #[test]
    fn ignores_id_links_and_directives_inside_drawers_and_local_variables() {
        let payload = concat!(
            "* TODO Drawer links\n",
            ":PROPERTIES:\n",
            ":ID: local-root\n",
            ":NOTE: [[id:outside]] and [[id:local-root]]\n",
            ":END:\n",
            ":LOGBOOK:\n",
            "- Ref [[id:outside]] and [[id:local-child]]\n",
            "#+TITLE: Ignored in logbook\n",
            ":END:\n",
            ":CUSTOM:\n",
            "See [[id:outside]] and [[id:local-root]]\n",
            "#+FILETAGS: :ignored:\n",
            ":END:\n",
            "Body [[id:local-child][child]]\n",
            "** TODO Child\n",
            ":PROPERTIES:\n",
            ":ID: local-child\n",
            ":END:\n",
        );
        let source = wrap_template("task", payload);
        let definitions = parse_template_file(TEMPLATE_FILE, &source).unwrap();
        assert_eq!(definitions.len(), 1);
        assert_eq!(definitions[0].link_count, 1);

        let workflow = parse("#+TODO: TODO | DONE\n").workflow;
        let mut next = 0u64;
        let mut allocate = || {
            next += 1;
            format!("00000000-0000-7000-8000-{next:012}")
        };
        let instanced = instance_template(
            &definitions[0],
            &workflow,
            "tasks.org",
            "Drawer links",
            None,
            &mut allocate,
        )
        .unwrap();
        assert_eq!(instanced.links.len(), 1);
        assert!(
            instanced
                .payload
                .contains(":NOTE: [[id:outside]] and [[id:local-root]]\n")
        );
        assert!(
            instanced
                .payload
                .contains("- Ref [[id:outside]] and [[id:local-child]]\n")
        );
        assert!(
            instanced
                .payload
                .contains("See [[id:outside]] and [[id:local-root]]\n")
        );
        assert!(
            instanced
                .payload
                .contains("Body [[id:00000000-0000-7000-8000-000000000002][child]]\n")
        );

        assert!(collect_id_links("* Note\nLocal Variables:\n# [[id:outside]]\nEnd:\n").is_empty());
        assert!(
            collect_id_links("* Note\n# Local Variables:\n# [[id:outside]]\n# End:\n").is_empty()
        );

        let unclosed_drawer_in_quote = wrap_template(
            "note",
            "* Note\n#+BEGIN_QUOTE\n:CUSTOM:\n#+END_QUOTE\n#+FILETAGS: :injected:\n",
        );
        let error = parse_template_file(TEMPLATE_FILE, &unclosed_drawer_in_quote).unwrap_err();
        assert!(
            error.message.contains("unsupported file directive"),
            "{error}"
        );
    }

    #[test]
    fn add_drawer_properties_inserts_newline_after_planning_line_at_eof() {
        for eol in ["\n", "\r\n"] {
            let payload = format!("* TODO Plan{eol}SCHEDULED: <2026-12-28 Mon>");
            let definition = TemplateDefinition {
                path: TEMPLATE_FILE.to_owned(),
                id: "tpl-eof".to_owned(),
                key: None,
                kind: TemplateKind::Task,
                title: "Plan".to_owned(),
                line: 1,
                byte_start: 0,
                payload,
                payload_line: 1,
                payload_byte_start: 0,
                node_count: 1,
                link_count: 0,
            };
            let workflow = parse("#+TODO: TODO | DONE\n").workflow;
            let mut allocate = || "00000000-0000-7000-8000-000000000001".to_owned();
            let instanced = instance_template(
                &definition,
                &workflow,
                "tasks.org",
                "Plan",
                None,
                &mut allocate,
            )
            .unwrap();
            assert_eq!(
                instanced.payload,
                format!(
                    "* TODO Plan{eol}SCHEDULED: <2026-12-28 Mon>{eol}:PROPERTIES:{eol}:ID: 00000000-0000-7000-8000-000000000001{eol}:EXP_TYPE: task{eol}:END:{eol}"
                )
            );
        }
    }
}
