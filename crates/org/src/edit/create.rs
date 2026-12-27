use crate::{Workflow, parse};

use super::EditError;

pub struct AppendCapture {
    pub source: String,
    pub state: &'static str,
    pub created: bool,
}

pub fn append_task(source: &str, state: &str, title: &str, id: &str) -> Result<String, EditError> {
    if source.starts_with('\u{feff}') {
        return Err(EditError::Unsupported(
            "cannot create a task in a file with a UTF-8 BOM",
        ));
    }
    if has_lone_cr(source) {
        return Err(EditError::Unsupported(
            "cannot create a task in a file with lone CR line endings",
        ));
    }
    if source.lines().any(is_local_variables_line) {
        return Err(EditError::Unsupported(
            "cannot create a task in a file with a # Local Variables: footer",
        ));
    }
    if title.trim().is_empty()
        || title.trim() != title
        || title.contains(['\r', '\n', '\0'])
        || title.starts_with("* ")
        || title.split([' ', '\t']).next() == Some("COMMENT")
        || title.starts_with("[#")
    {
        return Err(EditError::Invalid("invalid task title"));
    }
    let before_headlines = parse(source).headlines.len();
    let eol = eol_at_eof(source);
    let mut output = source.to_owned();
    if !output.is_empty() && !output.ends_with(eol) {
        output.push_str(eol);
    }
    output.push_str("* ");
    output.push_str(state);
    output.push(' ');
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
    if created.level != 1
        || created.keyword.map(|value| value.as_str()) != Some(state)
        || created.title.as_str() != title
        || created.priority.is_some()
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
    if title.is_empty() || title.trim() != title || title.contains('\0') {
        return Err(EditError::Invalid(
            "capture title must be nonempty, trimmed and contain no NUL",
        ));
    }
    check_capture_source(source)?;
    let document = parse(source);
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
    let eol = line_ending_at_eof(source);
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

fn check_capture_source(source: &str) -> Result<(), EditError> {
    if source.starts_with('\u{feff}') {
        return Err(EditError::Unsupported("capture file contains a UTF-8 BOM"));
    }
    if source.lines().any(|line| line.contains('\r')) {
        return Err(EditError::Unsupported(
            "capture file contains unsupported lone CR line endings",
        ));
    }
    if source.lines().any(|line| {
        let trimmed = line.trim_start();
        trimmed.starts_with('#')
            && trimmed[1..]
                .trim_start()
                .to_ascii_lowercase()
                .starts_with("local variables:")
    }) {
        return Err(EditError::Unsupported(
            "capture file contains a Local Variables footer",
        ));
    }
    Ok(())
}

fn has_lone_cr(source: &str) -> bool {
    let bytes = source.as_bytes();
    bytes
        .iter()
        .enumerate()
        .any(|(index, &byte)| byte == b'\r' && bytes.get(index + 1) != Some(&b'\n'))
}

fn is_local_variables_line(line: &str) -> bool {
    let line = line.trim_start_matches([' ', '\t']);
    let line = line.strip_prefix('#').map_or(line, str::trim_start);
    line.trim_end().eq_ignore_ascii_case("Local Variables:")
}

fn eol_at_eof(source: &str) -> &'static str {
    match source.rfind('\n') {
        Some(pos) if pos > 0 && source.as_bytes()[pos - 1] == b'\r' => "\r\n",
        _ => "\n",
    }
}

fn line_ending_at_eof(source: &str) -> &'static str {
    if let Some(pos) = source.rfind('\n')
        && pos > 0
        && source.as_bytes()[pos - 1] == b'\r'
    {
        return "\r\n";
    }
    "\n"
}
