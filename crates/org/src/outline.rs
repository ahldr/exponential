use std::fmt;

use crate::regions::{Region, regions};
use crate::section::parse_section;
use crate::{PlanningKind, Section, Text, Workflow};

#[derive(Debug, PartialEq, Eq)]
pub struct Document<'a> {
    pub source: Text<'a>,
    pub titles: Vec<Text<'a>>,
    pub file_tags: Vec<Text<'a>>,
    pub workflow: Workflow<'a>,
    pub preamble: Section<'a>,
    pub headlines: Vec<Headline<'a>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ExpTypeError;

impl fmt::Display for ExpTypeError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str("ambiguous duplicate or additive EXP_TYPE property")
    }
}

impl std::error::Error for ExpTypeError {}

#[derive(Debug, PartialEq, Eq)]
pub struct Headline<'a> {
    /// The headline line, excluding its line ending.
    pub source: Text<'a>,
    pub subtree: Text<'a>,
    pub level: usize,
    /// Index of the nearest shallower headline in `Document::headlines`.
    pub parent: Option<usize>,
    pub keyword: Option<Text<'a>>,
    pub priority: Option<(Priority, Text<'a>)>,
    pub title: Text<'a>,
    pub tags: Vec<Text<'a>>,
    pub section: Section<'a>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Priority {
    High,
    Normal,
    Low,
}

/// Read the schema-v1 outline subset without executing or rewriting anything.
pub fn parse(input: &str) -> Document<'_> {
    let source = Text {
        start: 0,
        value: input,
    };
    let regions: Vec<_> = regions(source).collect();
    let metadata = file_metadata(&regions);
    let mut headings = regions
        .iter()
        .enumerate()
        .filter_map(|(index, region)| {
            let Region::Line(line) = *region else {
                return None;
            };
            heading_level(line.value).map(|level| (index, line, level))
        })
        .peekable();
    let (preamble_end, first_heading) = headings
        .peek()
        .map_or((regions.len(), input.len()), |(index, line, _)| {
            (*index, line.start)
        });
    let mut document = Document {
        source,
        titles: metadata.titles,
        file_tags: metadata.tags,
        workflow: metadata.workflow,
        preamble: parse_section(
            source.slice(0..first_heading),
            None,
            &regions[..preamble_end],
        ),
        headlines: Vec::new(),
    };
    let mut ancestors: Vec<usize> = Vec::new();
    while let Some((index, line, level)) = headings.next() {
        while let Some(&ancestor) = ancestors.last() {
            let parent = &mut document.headlines[ancestor];
            if parent.level < level {
                break;
            }
            parent.subtree = source.slice(parent.source.start..line.start);
            ancestors.pop();
        }
        let (body_end, next_heading) = headings
            .peek()
            .map_or((regions.len(), input.len()), |(index, line, _)| {
                (*index, line.start)
            });
        let body_start = after_line(input, line);
        let heading = parse_heading(
            line,
            level,
            ancestors.last().copied(),
            source.slice(line.start..input.len()),
            source.slice(body_start..next_heading),
            &regions[index + 1..body_end],
            &document.workflow,
        );
        ancestors.push(document.headlines.len());
        document.headlines.push(heading);
    }
    document
}

fn heading_level(line: &str) -> Option<usize> {
    let level = line.bytes().take_while(|&byte| byte == b'*').count();
    (level > 0 && line[level..].starts_with([' ', '\t'])).then_some(level)
}

fn after_line(source: &str, line: Text<'_>) -> usize {
    let end = line.span().end;
    if source[end..].starts_with("\r\n") {
        end + 2
    } else {
        end + usize::from(source[end..].starts_with('\n'))
    }
}

struct Metadata<'a> {
    titles: Vec<Text<'a>>,
    tags: Vec<Text<'a>>,
    workflow: Workflow<'a>,
}

fn file_metadata<'a>(regions: &[Region<'a>]) -> Metadata<'a> {
    let mut titles = Vec::new();
    let mut tags = Vec::new();
    let mut declarations = Vec::new();
    for region in regions {
        let Region::Line(line) = *region else {
            continue;
        };
        let Some((key, value)) = directive(line) else {
            continue;
        };
        if key.value.eq_ignore_ascii_case("TITLE") {
            titles.push(value);
        } else if key.value.eq_ignore_ascii_case("FILETAGS") {
            tags.extend(tag_group(value));
        } else if ["TODO", "SEQ_TODO", "TYP_TODO"]
            .iter()
            .any(|name| key.value.eq_ignore_ascii_case(name))
        {
            declarations.push((key, value));
        }
    }
    Metadata {
        titles,
        tags,
        workflow: Workflow::from_declarations(&declarations),
    }
}

pub(crate) fn directive(line: Text<'_>) -> Option<(Text<'_>, Text<'_>)> {
    let (key, _) = line.value.strip_prefix("#+")?.split_once(':')?;
    Some((
        line.slice(2..key.len() + 2),
        line.tail(key.len() + 3).trim(),
    ))
}

pub(crate) fn tag_group(text: Text<'_>) -> Vec<Text<'_>> {
    let Some(inner) = text
        .value
        .strip_prefix(':')
        .and_then(|text| text.strip_suffix(':'))
    else {
        return Vec::new();
    };
    let mut start = 1;
    let mut tags = Vec::new();
    for tag in inner.split(':') {
        if tag.is_empty()
            || !(tag == "exp-views"
                || tag
                    .chars()
                    .all(|ch| ch.is_alphanumeric() || matches!(ch, '_' | '@' | '#' | '%')))
        {
            return Vec::new();
        }
        tags.push(text.slice(start..start + tag.len()));
        start += tag.len() + 1;
    }
    tags
}

fn parse_heading<'a>(
    source: Text<'a>,
    level: usize,
    parent: Option<usize>,
    subtree: Text<'a>,
    body_source: Text<'a>,
    body: &[Region<'a>],
    workflow: &Workflow<'_>,
) -> Headline<'a> {
    let HeadingFields {
        keyword,
        priority,
        title,
        tags,
    } = heading_fields(source, level, workflow);
    Headline {
        source,
        subtree,
        level,
        parent,
        keyword,
        priority,
        title,
        tags,
        section: parse_section(body_source, Some(title), body),
    }
}

pub(crate) struct HeadingFields<'a> {
    pub keyword: Option<Text<'a>>,
    pub priority: Option<(Priority, Text<'a>)>,
    pub title: Text<'a>,
    pub tags: Vec<Text<'a>>,
}

pub(crate) fn heading_fields<'a>(
    source: Text<'a>,
    level: usize,
    workflow: &Workflow<'_>,
) -> HeadingFields<'a> {
    let mut rest = source.tail(level).trim();
    let word = rest.word();
    let keyword = workflow.terminal(word.value).map(|_| word);
    if keyword.is_some() {
        rest = rest.tail(word.value.len()).trim_start();
    }
    let marker = rest.word();
    let priority = match marker.value {
        "[#A]" => Some(Priority::High),
        "[#B]" => Some(Priority::Normal),
        "[#C]" => Some(Priority::Low),
        _ => None,
    }
    .map(|priority| (priority, marker));
    if priority.is_some() {
        rest = rest.tail(marker.value.len()).trim_start();
    }
    let tags_start = rest.value.rfind([' ', '\t']).map_or(0, |index| index + 1);
    let tags = tag_group(rest.tail(tags_start));
    let title = if tags.is_empty() {
        rest
    } else {
        rest.slice(0..tags_start).trim()
    };
    HeadingFields {
        keyword,
        priority,
        title,
        tags,
    }
}

impl Headline<'_> {
    pub fn exp_type(&self) -> Result<Option<&str>, ExpTypeError> {
        let Some(drawer) = &self.section.properties else {
            return Ok(None);
        };
        let mut explicit = None;
        for field in &drawer.entries {
            let base = field.name.as_str().trim_end_matches('+');
            if base.eq_ignore_ascii_case("EXP_TYPE") {
                if !field.name.as_str().eq_ignore_ascii_case("EXP_TYPE") || explicit.is_some() {
                    return Err(ExpTypeError);
                }
                explicit = Some(field.value.as_str());
            }
        }
        Ok(explicit)
    }

    pub fn has_habit_style(&self) -> bool {
        let Some(drawer) = &self.section.properties else {
            return false;
        };
        drawer.entries.iter().any(|field| {
            let base = field.name.as_str().trim_end_matches('+');
            base.eq_ignore_ascii_case("STYLE")
                && field
                    .value
                    .as_str()
                    .split_whitespace()
                    .any(|word| word.eq_ignore_ascii_case("habit"))
        })
    }

    pub fn has_repeating_planning(&self) -> bool {
        self.section.planning.iter().any(|item| {
            matches!(item.kind, PlanningKind::Scheduled | PlanningKind::Deadline)
                && crate::timestamp_has_repeater(item.timestamp.as_str())
        })
    }
}
