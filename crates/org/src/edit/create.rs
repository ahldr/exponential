use crate::regions::local_variables;
use crate::{Document, Workflow, parse};

use super::{EditError, check_structure, line_ending_at};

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
    let priority = match priority {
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
    let before_headlines = before.headlines.len();
    let eol = line_ending_at(source, source.len(), "\n");
    let mut output = source.to_owned();
    if !output.is_empty() && !output.ends_with(eol) {
        output.push_str(eol);
    }
    output.push_str("* ");
    output.push_str(state);
    output.push(' ');
    if let Some(letter) = priority {
        output.push_str("[#");
        output.push(letter);
        output.push_str("] ");
    }
    output.push_str(title);
    output.push_str(eol);
    output.push_str(":PROPERTIES:");
    output.push_str(eol);
    output.push_str(":ID: ");
    output.push_str(id);
    output.push_str(eol);
    output.push_str(":EXP_TYPE: task");
    output.push_str(eol);
    output.push_str(":END:");
    output.push_str(eol);
    let document = parse(&output);
    if document.headlines.len() != before_headlines + 1 {
        return Err(EditError::Invalid(
            "created task was not parsed as a new headline",
        ));
    }
    let Some(created) = document.headlines.last() else {
        return Err(EditError::Unsupported("created task missing from source"));
    };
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
    if created.level != 1
        || created.keyword.map(|value| value.as_str()) != Some(state)
        || created.title.as_str() != title
        || !priority_matches
        || !created.tags.is_empty()
        || !has_expected_properties
    {
        return Err(EditError::Invalid(
            "title would be interpreted as another Org headline field",
        ));
    }
    Ok(output)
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
