use crate::Text;

#[derive(Debug, PartialEq, Eq)]
pub struct IdLink<'a> {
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

pub(crate) fn id_links(mut text: Text<'_>) -> impl Iterator<Item = IdLink<'_>> {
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
            if !escaped && target.value[..target_end].starts_with("id:") && target_end > 3 {
                let target = target.slice(3..target_end);
                if !target.value.chars().any(char::is_whitespace) {
                    return Some(IdLink {
                        source: candidate.slice(0..len),
                        target,
                        description,
                    });
                }
            }
        }
        None
    })
}
