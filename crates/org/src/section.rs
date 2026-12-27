use crate::links::{attachment_links, id_links, relationship};
use crate::regions::{Region, regions};
use crate::{AttachmentLink, IdLink, Relationship, Text};

#[derive(Debug, PartialEq, Eq)]
pub struct Section<'a> {
    /// The node's body, excluding the headline and all descendant headlines.
    pub source: Text<'a>,
    pub planning: Vec<Planning<'a>>,
    pub properties: Option<Properties<'a>>,
    pub logbooks: Vec<Text<'a>>,
    pub state_logs: Vec<Text<'a>>,
    pub clocks: Vec<Clock<'a>>,
    pub checkboxes: Vec<Checkbox<'a>>,
    pub progress: Vec<Progress<'a>>,
    pub links: Vec<IdLink<'a>>,
    pub attachments: Vec<AttachmentLink<'a>>,
    pub relationships: Vec<Relationship>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Properties<'a> {
    pub source: Text<'a>,
    pub entries: Vec<Property<'a>>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Property<'a> {
    pub source: Text<'a>,
    pub name: Text<'a>,
    pub value: Text<'a>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PlanningKind {
    Scheduled,
    Deadline,
    Closed,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Planning<'a> {
    pub source: Text<'a>,
    pub kind: PlanningKind,
    pub timestamp: Text<'a>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Clock<'a> {
    pub source: Text<'a>,
    pub start: Text<'a>,
    pub end: Option<Text<'a>>,
    pub elapsed: Option<Text<'a>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CheckboxState {
    Unchecked,
    Partial,
    Checked,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Checkbox<'a> {
    pub source: Text<'a>,
    pub marker: Text<'a>,
    pub state: CheckboxState,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Progress<'a> {
    pub source: Text<'a>,
}

pub(crate) fn parse_section<'a>(
    source: Text<'a>,
    title: Option<Text<'a>>,
    body: &[Region<'a>],
) -> Section<'a> {
    let planning = match (title, body.first()) {
        (Some(_), Some(Region::Line(line))) => planning(*line).unwrap_or_default(),
        _ => Vec::new(),
    };
    let property_at = if title.is_some() {
        usize::from(!planning.is_empty())
    } else {
        body.iter()
            .take_while(|region| header_padding(region))
            .count()
    };
    let properties = body.get(property_at).and_then(|region| properties(*region));
    let mut section = Section {
        source,
        planning,
        properties,
        logbooks: Vec::new(),
        state_logs: Vec::new(),
        clocks: Vec::new(),
        checkboxes: Vec::new(),
        progress: title.into_iter().flat_map(progress).collect(),
        links: title.into_iter().flat_map(id_links).collect(),
        attachments: title.into_iter().flat_map(attachment_links).collect(),
        relationships: Vec::new(),
    };
    for region in body {
        match *region {
            Region::Line(line) => section.read_line(line),
            Region::Drawer { source, name, body } if name.eq_ignore_ascii_case("LOGBOOK") => {
                section.logbooks.push(source);
                section
                    .state_logs
                    .extend(regions(body).filter_map(|region| match region {
                        Region::Line(line)
                            if line.trim_start().as_str().starts_with("- State ") =>
                        {
                            Some(line)
                        }
                        _ => None,
                    }));
                section
                    .clocks
                    .extend(regions(body).filter_map(|region| match region {
                        Region::Line(line) => clock(line),
                        _ => None,
                    }));
            }
            _ => {}
        }
    }
    section
}

impl<'a> Section<'a> {
    fn read_line(&mut self, line: Text<'a>) {
        let trimmed = line.trim_start();
        if comment(trimmed.value)
            || trimmed.value.starts_with("#+")
            || trimmed
                .value
                .strip_prefix(':')
                .is_some_and(|rest| rest.is_empty() || rest.starts_with([' ', '\t']))
        {
            return;
        }
        if let Some(clock) = clock(line) {
            self.clocks.push(clock);
            return;
        }
        let relationship = relationship(line);
        for link in id_links(line) {
            if let Some((kind, rhs)) = relationship
                && rhs == link.source
            {
                self.relationships.push(Relationship {
                    kind,
                    link: self.links.len(),
                });
            }
            self.links.push(link);
        }
        self.attachments.extend(attachment_links(line));
        self.progress.extend(progress(line));
        if let Some(checkbox) = checkbox(line) {
            self.checkboxes.push(checkbox);
        }
    }
}

fn header_padding(region: &Region<'_>) -> bool {
    matches!(region, Region::Line(line) if line.trim().value.is_empty() || comment(line.trim_start().value))
}

fn comment(line: &str) -> bool {
    line == "#" || line.starts_with("# ") || line.starts_with("#\t")
}

fn properties(region: Region<'_>) -> Option<Properties<'_>> {
    let Region::Drawer { source, name, body } = region else {
        return None;
    };
    if !name.eq_ignore_ascii_case("PROPERTIES") {
        return None;
    }
    let entries = body
        .lines()
        .filter(|(_, line)| !line.trim().value.is_empty())
        .map(|(_, line)| property(line))
        .collect::<Option<_>>()?;
    Some(Properties { source, entries })
}

pub(crate) fn property(source: Text<'_>) -> Option<Property<'_>> {
    let line = source.trim_start();
    let (name, value) = line.value.strip_prefix(':')?.split_once(':')?;
    if name.is_empty()
        || name.chars().any(char::is_whitespace)
        || !(value.is_empty() || value.starts_with([' ', '\t']))
    {
        return None;
    }
    Some(Property {
        source,
        name: line.slice(1..1 + name.len()),
        value: line.tail(name.len() + 2).trim(),
    })
}

pub(crate) fn planning(line: Text<'_>) -> Option<Vec<Planning<'_>>> {
    let mut rest = line.trim();
    let mut entries = Vec::new();
    while !rest.value.is_empty() {
        let (key, _) = rest.value.split_once(':')?;
        let kind = match key {
            "SCHEDULED" => PlanningKind::Scheduled,
            "DEADLINE" => PlanningKind::Deadline,
            "CLOSED" => PlanningKind::Closed,
            _ => return None,
        };
        let start = rest.tail(key.len() + 1).trim_start();
        let (first, after) = timestamp(start, kind != PlanningKind::Closed)?;
        let (stamp, after) = if kind != PlanningKind::Closed && after.value.starts_with("--") {
            let (_, after_end) = timestamp(after.tail(2), true)?;
            (start.slice(0..after_end.start - start.start), after_end)
        } else {
            (first, after)
        };
        entries.push(Planning {
            source: rest.slice(0..after.start - rest.start),
            kind,
            timestamp: stamp,
        });
        if !after.value.is_empty() && !after.value.starts_with([' ', '\t']) {
            return None;
        }
        rest = after.trim_start();
    }
    Some(entries)
}

fn timestamp(text: Text<'_>, active: bool) -> Option<(Text<'_>, Text<'_>)> {
    let (open, close) = if active { ('<', '>') } else { ('[', ']') };
    let rest = text.value.strip_prefix(open)?;
    let end = rest.find([open, close])?;
    let date = rest.get(..10)?.as_bytes();
    if rest.as_bytes()[end] != close as u8
        || end < 10
        || !date.iter().enumerate().all(|(index, &byte)| {
            if matches!(index, 4 | 7) {
                byte == b'-'
            } else {
                byte.is_ascii_digit()
            }
        })
        || (end > 10 && !matches!(rest.as_bytes()[10], b' ' | b'\t'))
    {
        return None;
    }
    Some((text.slice(0..end + 2), text.tail(end + 2)))
}

pub(crate) fn clock(source: Text<'_>) -> Option<Clock<'_>> {
    let line = source.trim();
    line.value.strip_prefix("CLOCK:")?;
    let (start, rest) = timestamp(line.tail(6).trim_start(), false)?;
    let mut clock = Clock {
        source,
        start,
        end: None,
        elapsed: None,
    };
    if !rest.value.is_empty() {
        rest.value.strip_prefix("--")?;
        let (end, rest) = timestamp(rest.tail(2), false)?;
        clock.end = Some(end);
        let rest = rest.trim_start();
        if !rest.value.is_empty() {
            rest.value.strip_prefix("=>")?;
            let elapsed = rest.tail(2).trim();
            if elapsed.value.is_empty() {
                return None;
            }
            clock.elapsed = Some(elapsed);
        }
    }
    Some(clock)
}

fn checkbox(source: Text<'_>) -> Option<Checkbox<'_>> {
    let line = source.trim_start();
    let bullet = line.word();
    if !matches!(bullet.value, "-" | "+")
        && !(bullet.value == "*" && source.start != line.start)
        && !bullet.value.strip_suffix(['.', ')']).is_some_and(digits)
    {
        return None;
    }
    let rest = line.tail(bullet.value.len()).trim_start();
    rest.value.get(..3)?;
    let marker = rest.slice(0..3);
    let state = match marker.value {
        "[ ]" => CheckboxState::Unchecked,
        "[-]" => CheckboxState::Partial,
        "[X]" => CheckboxState::Checked,
        _ => return None,
    };
    let tail = rest.tail(3).value;
    (tail.is_empty() || tail.starts_with([' ', '\t'])).then_some(Checkbox {
        source,
        marker,
        state,
    })
}

fn progress(mut text: Text<'_>) -> impl Iterator<Item = Progress<'_>> {
    std::iter::from_fn(move || {
        while let Some(open) = text.value.find('[') {
            let candidate = text.tail(open);
            let inside = candidate.tail(1);
            let end = inside.value.find(['[', ']'])?;
            if inside.value.as_bytes()[end] == b'[' {
                text = inside;
                continue;
            }
            text = inside.tail(end + 1);
            let value = &inside.value[..end];
            if value.strip_suffix('%').is_some_and(digits)
                || value
                    .split_once('/')
                    .is_some_and(|(a, b)| digits(a) && digits(b))
            {
                return Some(Progress {
                    source: candidate.slice(0..end + 2),
                });
            }
        }
        None
    })
}

fn digits(text: &str) -> bool {
    !text.is_empty() && text.bytes().all(|byte| byte.is_ascii_digit())
}

pub fn timestamp_has_repeater(raw: &str) -> bool {
    raw.split("--").any(|part| {
        let Some(inner) = part
            .trim()
            .strip_prefix('<')
            .and_then(|rest| rest.strip_suffix('>'))
        else {
            return false;
        };
        let Some(tail) = inner.get(10..) else {
            return false;
        };
        tail.split_whitespace()
            .any(|token| token.starts_with('+') || token.starts_with(".+"))
    })
}
