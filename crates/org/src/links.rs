use crate::Text;

#[derive(Debug, PartialEq, Eq)]
pub struct IdLink<'a> {
    pub source: Text<'a>,
    pub target: Text<'a>,
    pub description: Option<Text<'a>>,
}

#[derive(Debug, PartialEq, Eq)]
pub struct AttachmentLink<'a> {
    pub source: Text<'a>,
    pub target: Text<'a>,
    pub description: Option<Text<'a>>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RelationshipKind {
    DependsOn,
    RelatedTo,
    DuplicateOf,
    ContributesTo,
    PartOf,
}

#[derive(Debug, PartialEq, Eq)]
pub struct Relationship {
    pub kind: RelationshipKind,
    /// Index into the owning section's `links`.
    pub link: usize,
}

pub(crate) fn relationship(line: Text<'_>) -> Option<(RelationshipKind, Text<'_>)> {
    let (label, _) = line.value.split_once(':')?;
    let kind = match label {
        "Depends on" => RelationshipKind::DependsOn,
        "Related to" => RelationshipKind::RelatedTo,
        "Duplicate of" => RelationshipKind::DuplicateOf,
        "Contributes to" => RelationshipKind::ContributesTo,
        "Part of" => RelationshipKind::PartOf,
        _ => return None,
    };
    Some((kind, line.tail(label.len() + 1).trim()))
}

struct BracketLink<'a> {
    source: Text<'a>,
    target: Text<'a>,
    description: Option<Text<'a>>,
}

fn bracket_links(mut text: Text<'_>) -> impl Iterator<Item = BracketLink<'_>> {
    std::iter::from_fn(move || {
        while let Some(open) = text.value.find("[[") {
            let escaped = text.value.as_bytes()[..open]
                .iter()
                .rev()
                .take_while(|&&byte| byte == b'\\')
                .count()
                % 2
                != 0;
            let candidate = text.tail(open);
            let target = candidate.tail(2);
            let target_end = target.value.find(['[', ']'])?;
            let tail = target.tail(target_end);
            let (len, description) = if tail.value.starts_with("]]") {
                (target_end + 4, None)
            } else if tail.value.starts_with("][") {
                let description = tail.tail(2);
                let end = description.value.find("]]")?;
                (target_end + end + 6, Some(description.slice(0..end)))
            } else {
                text = target;
                continue;
            };
            text = candidate.tail(len);
            if !escaped {
                return Some(BracketLink {
                    source: candidate.slice(0..len),
                    target: target.slice(0..target_end),
                    description,
                });
            }
        }
        None
    })
}

pub(crate) fn id_links(text: Text<'_>) -> impl Iterator<Item = IdLink<'_>> {
    bracket_links(text).filter_map(|link| {
        if !link.target.value.starts_with("id:") || link.target.value.len() <= 3 {
            return None;
        }
        let target = link.target.tail(3);
        if target.value.chars().any(char::is_whitespace) {
            return None;
        }
        Some(IdLink {
            source: link.source,
            target,
            description: link.description,
        })
    })
}

pub(crate) fn attachment_links(text: Text<'_>) -> impl Iterator<Item = AttachmentLink<'_>> {
    const PREFIX: &str = "attachment:";
    bracket_links(text).filter_map(|link| {
        if !link.target.value.starts_with(PREFIX) {
            return None;
        }
        let target = link.target.tail(PREFIX.len());
        if target.value.trim().is_empty() {
            return None;
        }
        Some(AttachmentLink {
            source: link.source,
            target,
            description: link.description,
        })
    })
}
