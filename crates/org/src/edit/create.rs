use crate::regions::local_variables;
use crate::{Document, Headline, Workflow, parse};

use super::{EditError, EditTarget, check_structure, line_ending_at, resolve_headline};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TaskPlacement<'a> {
    EndOfFile,
    After(&'a str),
    Before(&'a str),
    LastChild(&'a str),
}

pub struct AppendCapture {
    pub source: String,
    pub state: &'static str,
    pub created: bool,
}

pub fn append_task(source: &str, state: &str, title: &str, id: &str) -> Result<String, EditError> {
    append_task_with_priority(source, state, title, id, None)
}

pub fn append_task_with_priority(
    source: &str,
    state: &str,
    title: &str,
    id: &str,
    priority: Option<&str>,
) -> Result<String, EditError> {
    insert_task_with_placement(source, TaskPlacement::EndOfFile, state, title, id, priority)
}

pub fn insert_task_with_placement(
    source: &str,
    placement: TaskPlacement<'_>,
    state: &str,
    title: &str,
    id: &str,
    priority: Option<&str>,
) -> Result<String, EditError> {
    let priority_letter = validate_task(source, title, priority)?;
    let before = parse(source);
    let before_headlines = before.headlines.len();
    let (output, created_index, anchor_id) = match placement {
        TaskPlacement::EndOfFile => {
            let eol = line_ending_at(source, source.len(), "\n");
            let mut output = source.to_owned();
            if !output.is_empty() && !output.ends_with(eol) {
                output.push_str(eol);
            }
            output.push_str(&task_block(1, state, title, id, priority_letter, eol));
            (output, before_headlines, None)
        }
        TaskPlacement::After(anchor)
        | TaskPlacement::Before(anchor)
        | TaskPlacement::LastChild(anchor) => {
            let anchor_idx = resolve_headline(&before, EditTarget::Id(anchor))?;
            let anchor_headline = &before.headlines[anchor_idx];
            let level = match placement {
                TaskPlacement::LastChild(_) => anchor_headline.level + 1,
                _ => anchor_headline.level,
            };
            let (insert_at, created_index) = match placement {
                TaskPlacement::Before(_) => (anchor_headline.source.span().start, anchor_idx),
                _ => {
                    let end = before.headlines[anchor_idx + 1..]
                        .iter()
                        .position(|headline| headline.level <= anchor_headline.level)
                        .map_or(before.headlines.len(), |offset| anchor_idx + 1 + offset);
                    (anchor_headline.subtree.span().end, end)
                }
            };
            let eol = line_ending_at(source, insert_at, "\n");
            let mut output = String::with_capacity(source.len() + 256);
            output.push_str(&source[..insert_at]);
            if insert_at > 0 && !source[..insert_at].ends_with('\n') {
                output.push_str(eol);
            }
            output.push_str(&task_block(level, state, title, id, priority_letter, eol));
            output.push_str(&source[insert_at..]);
            (output, created_index, Some(anchor))
        }
    };
    let document = parse(&output);
    if document.headlines.len() != before_headlines + 1 {
        return Err(EditError::Invalid(
            "created task was not parsed as a new headline",
        ));
    }
    let created = document
        .headlines
        .get(created_index)
        .ok_or(EditError::Unsupported("created task missing from source"))?;
    validate_created_headline(created, state, title, id, priority_letter)?;
    if let Some(anchor) = anchor_id {
        validate_placement(&document, created_index, anchor, placement)?;
    }
    Ok(output)
}

fn validate_task(
    source: &str,
    title: &str,
    priority: Option<&str>,
) -> Result<Option<char>, EditError> {
    let priority_letter = match priority {
        None => None,
        Some("A") => Some('A'),
        Some("B") => Some('B'),
        Some("C") => Some('C'),
        Some(_) => return Err(EditError::Invalid("invalid task priority")),
    };
    let before = parse(source);
    check_append_source(&before)?;
    if title.trim().is_empty()
        || title.trim() != title
        || title.contains(['\r', '\n', '\0'])
        || title.starts_with("* ")
        || title.split([' ', '\t']).next() == Some("COMMENT")
        || title.starts_with("[#")
    {
        return Err(EditError::Invalid("invalid task title"));
    }
    Ok(priority_letter)
}

fn task_block(
    level: usize,
    state: &str,
    title: &str,
    id: &str,
    priority: Option<char>,
    eol: &str,
) -> String {
    let mut block = String::new();
    for _ in 0..level {
        block.push('*');
    }
    block.push(' ');
    block.push_str(state);
    block.push(' ');
    if let Some(letter) = priority {
        block.push_str("[#");
        block.push(letter);
        block.push_str("] ");
    }
    block.push_str(title);
    block.push_str(eol);
    block.push_str(":PROPERTIES:");
    block.push_str(eol);
    block.push_str(":ID: ");
    block.push_str(id);
    block.push_str(eol);
    block.push_str(":EXP_TYPE: task");
    block.push_str(eol);
    block.push_str(":END:");
    block.push_str(eol);
    block
}

fn validate_created_headline(
    created: &Headline<'_>,
    state: &str,
    title: &str,
    id: &str,
    priority: Option<char>,
) -> Result<(), EditError> {
    let has_expected_properties = created.section.properties.as_ref().is_some_and(|drawer| {
        matches!(
            drawer.entries.as_slice(),
            [first, second]
                if first.name.as_str() == "ID"
                    && first.value.as_str() == id
                    && second.name.as_str() == "EXP_TYPE"
                    && second.value.as_str() == "task"
        )
    });
    let priority_matches = match (created.priority.as_ref(), priority) {
        (None, None) => true,
        (Some((value, _)), Some(letter)) => {
            *value
                == match letter {
                    'A' => crate::Priority::High,
                    'B' => crate::Priority::Normal,
                    'C' => crate::Priority::Low,
                    _ => return Err(EditError::Invalid("invalid task priority")),
                }
        }
        _ => false,
    };
    if created.keyword.map(|value| value.as_str()) != Some(state)
        || created.title.as_str() != title
        || !priority_matches
        || !created.tags.is_empty()
        || !has_expected_properties
    {
        return Err(EditError::Invalid(
            "title would be interpreted as another Org headline field",
        ));
    }
    Ok(())
}

fn validate_placement(
    document: &Document<'_>,
    created_index: usize,
    anchor: &str,
    placement: TaskPlacement<'_>,
) -> Result<(), EditError> {
    let anchor_index = resolve_headline(document, EditTarget::Id(anchor))?;
    let created = &document.headlines[created_index];
    let anchor_headline = &document.headlines[anchor_index];
    let parent_matches = match placement {
        TaskPlacement::Before(_) => created_index + 1 == anchor_index,
        TaskPlacement::After(_) => created_index > anchor_index,
        TaskPlacement::LastChild(_) => created.parent == Some(anchor_index),
        TaskPlacement::EndOfFile => true,
    };
    if !parent_matches {
        return Err(EditError::Invalid(
            "created task was not placed relative to the anchor",
        ));
    }
    if matches!(placement, TaskPlacement::LastChild(_)) {
        let stop = document.headlines[anchor_index + 1..]
            .iter()
            .position(|headline| headline.level <= anchor_headline.level)
            .map_or(document.headlines.len(), |offset| anchor_index + 1 + offset);
        if created_index + 1 != stop {
            return Err(EditError::Invalid(
                "created sub-task was not the last child of the anchor",
            ));
        }
        return Ok(());
    }
    if created.level != anchor_headline.level || created.parent != anchor_headline.parent {
        return Err(EditError::Invalid(
            "created sibling was not at the same depth and parent",
        ));
    }
    if matches!(placement, TaskPlacement::After(_)) {
        let stop = document.headlines[anchor_index + 1..]
            .iter()
            .position(|headline| headline.level <= anchor_headline.level)
            .map_or(document.headlines.len(), |offset| anchor_index + 1 + offset);
        if created_index != stop {
            return Err(EditError::Invalid(
                "created sibling was not immediately after the anchor subtree",
            ));
        }
    }
    Ok(())
}

pub fn append_capture(source: &str, title: &str) -> Result<AppendCapture, EditError> {
    if title.is_empty() || title.trim() != title || title.contains(['\r', '\n', '\0']) {
        return Err(EditError::Invalid(
            "capture title must be nonempty, trimmed, single-line and contain no NUL",
        ));
    }
    let document = parse(source);
    check_append_source(&document)?;
    let state = match &document.workflow {
        Workflow::Default => "TODO",
        Workflow::Declared(_) if document.workflow.terminal("INBOX") == Some(false) => "INBOX",
        Workflow::Declared(_) if document.workflow.terminal("TODO") == Some(false) => "TODO",
        Workflow::Declared(_) => {
            return Err(EditError::Unsupported(
                "capture file workflow must declare active INBOX or TODO",
            ));
        }
        Workflow::Unsupported => {
            return Err(EditError::Unsupported(
                "capture file has an unsupported workflow declaration",
            ));
        }
    };
    let eol = line_ending_at(source, source.len(), "\n");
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
        return Err(EditError::Invalid(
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
    Ok(AppendCapture {
        source: if already_present {
            source.to_owned()
        } else {
            updated
        },
        state,
        created: !already_present,
    })
}

fn check_append_source(doc: &Document<'_>) -> Result<(), EditError> {
    check_structure(doc)?;
    if doc
        .source
        .lines()
        .any(|(_, line)| local_variables(line.value))
    {
        return Err(EditError::Unsupported(
            "cannot append to a file with a Local Variables footer",
        ));
    }
    Ok(())
}
