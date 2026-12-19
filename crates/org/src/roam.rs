use std::collections::HashSet;
use std::fmt;

use crate::Section;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RoamAliasError {
    UnterminatedQuote { offset: usize },
    UnterminatedEscape { offset: usize },
    InvalidEscape { offset: usize, escape: char },
    UnexpectedQuote { offset: usize },
    UnexpectedTrailingChars { offset: usize },
    EmptyAlias { offset: usize },
}

impl fmt::Display for RoamAliasError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match *self {
            Self::UnterminatedQuote { offset } => {
                write!(f, "unterminated quote in ROAM_ALIASES at byte {offset}")
            }
            Self::UnterminatedEscape { offset } => {
                write!(f, "incomplete escape in ROAM_ALIASES at byte {offset}")
            }
            Self::InvalidEscape { offset, escape } => {
                write!(
                    f,
                    "invalid escape '\\{escape}' in ROAM_ALIASES at byte {offset}"
                )
            }
            Self::UnexpectedQuote { offset } => {
                write!(f, "unexpected quote in ROAM_ALIASES at byte {offset}")
            }
            Self::UnexpectedTrailingChars { offset } => {
                write!(
                    f,
                    "unexpected characters after closing quote in ROAM_ALIASES at byte {offset}"
                )
            }
            Self::EmptyAlias { offset } => {
                write!(f, "empty quoted alias in ROAM_ALIASES at byte {offset}")
            }
        }
    }
}

impl std::error::Error for RoamAliasError {}

pub fn parse_roam_aliases(value: &str) -> Result<Vec<String>, RoamAliasError> {
    let mut aliases = Vec::new();
    let mut cursor = 0;

    while let Some(offset) = value[cursor..].find(|ch: char| !ch.is_whitespace()) {
        cursor += offset;
        if value[cursor..].starts_with('"') {
            let (alias, next) = parse_quoted_alias(value, cursor)?;
            aliases.push(alias);
            cursor = next;
        } else {
            let (alias, next) = parse_bare_alias(value, cursor)?;
            aliases.push(alias);
            cursor = next;
        }
    }

    Ok(aliases)
}

pub fn section_roam_aliases(section: &Section<'_>) -> Vec<String> {
    let Some(drawer) = section.properties.as_ref() else {
        return Vec::new();
    };
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for entry in &drawer.entries {
        let name = entry.name.as_str();
        if !name.eq_ignore_ascii_case("ROAM_ALIASES") && !name.eq_ignore_ascii_case("ROAM_ALIASES+")
        {
            continue;
        }
        let Ok(parsed) = parse_roam_aliases(entry.value.as_str()) else {
            continue;
        };
        for alias in parsed {
            if seen.insert(alias.clone()) {
                out.push(alias);
            }
        }
    }
    out
}

fn parse_quoted_alias(input: &str, start: usize) -> Result<(String, usize), RoamAliasError> {
    let mut alias = String::new();
    let mut chars = input[start + 1..].char_indices();

    while let Some((rel, ch)) = chars.next() {
        let abs = start + 1 + rel;
        match ch {
            '"' => {
                let end = abs + 1;
                if end < input.len() && !input[end..].starts_with(char::is_whitespace) {
                    return Err(RoamAliasError::UnexpectedTrailingChars { offset: end });
                }
                if alias.trim().is_empty() {
                    return Err(RoamAliasError::EmptyAlias { offset: start });
                }
                return Ok((alias, end));
            }
            '\\' => match chars.next() {
                Some((_, escaped @ ('"' | '\\'))) => alias.push(escaped),
                Some((_, other)) => {
                    return Err(RoamAliasError::InvalidEscape {
                        offset: abs,
                        escape: other,
                    });
                }
                None => return Err(RoamAliasError::UnterminatedEscape { offset: abs }),
            },
            _ => alias.push(ch),
        }
    }

    Err(RoamAliasError::UnterminatedQuote { offset: start })
}

fn parse_bare_alias(input: &str, start: usize) -> Result<(String, usize), RoamAliasError> {
    for (rel, ch) in input[start..].char_indices() {
        if ch == '"' {
            return Err(RoamAliasError::UnexpectedQuote {
                offset: start + rel,
            });
        }
        if ch.is_whitespace() {
            let end = start + rel;
            return Ok((input[start..end].to_owned(), end));
        }
    }
    Ok((input[start..].to_owned(), input.len()))
}
