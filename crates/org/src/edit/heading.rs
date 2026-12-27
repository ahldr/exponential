use crate::outline::{heading_fields, tag_group};
use crate::{Headline, Priority, Text, Workflow};

use super::{Edit, EditError, Patch, single_line};

pub(super) fn patch(
    heading: &Headline<'_>,
    workflow: &Workflow<'_>,
    edit: Edit<'_>,
) -> Result<Patch, EditError> {
    if matches!(workflow, Workflow::Unsupported)
        || heading.title.value.is_empty()
        || (heading.priority.is_none() && heading.title.value.starts_with("[#"))
    {
        return Err(EditError::Unsupported("ambiguous headline fields"));
    }

    let mut keyword = heading.keyword.map(Text::as_str);
    let mut priority = heading.priority.map(|(priority, _)| priority);
    let mut title = heading.title.value;
    let mut tags: Vec<_> = heading.tags.iter().map(|tag| tag.value).collect();
    let patch = match edit {
        Edit::Title(value) => {
            single_line(value)?;
            title = value;
            Patch::replace(heading.title, value)
        }
        Edit::Keyword(value) => {
            if workflow.terminal(value).is_none() || value == "COMMENT" {
                return Err(EditError::Invalid("expected a supported workflow keyword"));
            }
            keyword = Some(value);
            match heading.keyword {
                Some(field) => Patch::replace(field, value),
                None => {
                    let at = heading.priority.map_or(heading.title, |(_, field)| field);
                    Patch::insert(at.start, format!("{value} "))
                }
            }
        }
        Edit::Priority(value) => {
            priority = Some(value);
            let marker = match value {
                Priority::High => "[#A]",
                Priority::Normal => "[#B]",
                Priority::Low => "[#C]",
            };
            match heading.priority {
                Some((_, field)) => Patch::replace(field, marker),
                None => Patch::insert(heading.title.start, format!("{marker} ")),
            }
        }
        Edit::Tags(value) => {
            tags = tag_group(Text { start: 0, value })
                .into_iter()
                .map(Text::as_str)
                .collect();
            if !value.is_empty() && tags.is_empty() {
                return Err(EditError::Invalid(
                    "expected a colon-delimited Org tag group",
                ));
            }
            match (heading.tags.first(), heading.tags.last()) {
                (Some(_), Some(last)) if value.is_empty() => Patch::replace(
                    heading.source.slice(
                        heading.title.span().end - heading.source.start
                            ..last.span().end - heading.source.start + 1,
                    ),
                    "",
                ),
                (Some(first), Some(last)) => Patch::replace(
                    heading.source.slice(
                        first.start - heading.source.start - 1
                            ..last.span().end - heading.source.start + 1,
                    ),
                    value,
                ),
                _ if value.is_empty() => Patch::insert(heading.title.span().end, String::new()),
                _ => Patch::insert(heading.title.span().end, format!(" {value}")),
            }
        }
        _ => unreachable!("not a headline edit"),
    };

    let mut candidate = heading.source.value.to_owned();
    candidate.replace_range(
        patch.span.start - heading.source.start..patch.span.end - heading.source.start,
        &patch.replacement,
    );
    let fields = heading_fields(
        Text {
            start: 0,
            value: &candidate,
        },
        heading.level,
        workflow,
    );
    if fields.keyword.map(Text::as_str) != keyword
        || fields.priority.map(|(priority, _)| priority) != priority
        || fields.title.value != title
        || fields.title.word().value == "COMMENT"
        || (fields.priority.is_none() && fields.title.value.starts_with("[#"))
        || !fields.tags.into_iter().map(Text::as_str).eq(tags)
    {
        return Err(EditError::Invalid(
            "replacement changes another headline field",
        ));
    }
    Ok(patch)
}
