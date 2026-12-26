use crate::Text;

#[derive(Debug, PartialEq, Eq)]
pub enum Workflow<'a> {
    Default,
    Declared(Vec<WorkflowKeyword<'a>>),
    Unsupported,
}

#[derive(Debug, PartialEq, Eq)]
pub struct WorkflowKeyword<'a> {
    pub token: Text<'a>,
    pub name: Text<'a>,
    pub terminal: bool,
}

impl<'a> Workflow<'a> {
    pub(crate) fn from_declarations(declarations: &[(Text<'_>, Text<'a>)]) -> Self {
        match declarations {
            [] => Self::Default,
            [(key, value)] if key.value.eq_ignore_ascii_case("TODO") => sequence(*value)
                .map(Self::Declared)
                .unwrap_or(Self::Unsupported),
            _ => Self::Unsupported,
        }
    }

    pub fn declaration(&self) -> Option<String> {
        match self {
            Self::Default => Some("#+TODO: TODO | DONE\n".to_owned()),
            Self::Declared(keywords) => {
                let active = keywords
                    .iter()
                    .filter(|keyword| !keyword.terminal)
                    .map(|keyword| keyword.name.as_str())
                    .collect::<Vec<_>>()
                    .join(" ");
                let terminal = keywords
                    .iter()
                    .filter(|keyword| keyword.terminal)
                    .map(|keyword| keyword.name.as_str())
                    .collect::<Vec<_>>()
                    .join(" ");
                Some(format!("#+TODO: {active} | {terminal}\n"))
            }
            Self::Unsupported => None,
        }
    }

    pub fn terminal(&self, name: &str) -> Option<bool> {
        match self {
            Self::Default => match name {
                "TODO" => Some(false),
                "DONE" => Some(true),
                _ => None,
            },
            Self::Declared(keywords) => keywords
                .iter()
                .find(|keyword| keyword.name.value == name)
                .map(|keyword| keyword.terminal),
            Self::Unsupported => None,
        }
    }
}

fn sequence(value: Text<'_>) -> Option<Vec<WorkflowKeyword<'_>>> {
    let mut rest = value.trim();
    let mut keywords: Vec<WorkflowKeyword<'_>> = Vec::new();
    let mut separator = false;
    while !rest.value.is_empty() {
        let token = rest.word();
        rest = rest.tail(token.value.len()).trim_start();
        if token.value == "|" {
            if separator || rest.value.is_empty() {
                return None;
            }
            separator = true;
            continue;
        }
        let name = keyword_name(token)?;
        if keywords
            .iter()
            .any(|keyword| keyword.name.value == name.value)
        {
            return None;
        }
        keywords.push(WorkflowKeyword {
            token,
            name,
            terminal: separator,
        });
    }
    let last = keywords.last_mut()?;
    if !separator {
        last.terminal = true;
    }
    Some(keywords)
}

fn keyword_name(token: Text<'_>) -> Option<Text<'_>> {
    let name = match token.value.split_once('(') {
        Some((name, suffix)) if valid_suffix(suffix.strip_suffix(')')?) => name,
        Some(_) => return None,
        None => token.value,
    };
    (!name.is_empty() && !name.contains(['(', ')', '|'])).then(|| token.slice(0..name.len()))
}

fn valid_suffix(suffix: &str) -> bool {
    let mut chars = suffix.chars();
    let Some(first) = chars.next() else {
        return false;
    };
    let logging = if matches!(first, '!' | '@' | '/') {
        suffix
    } else if !first.is_whitespace() && !matches!(first, '(' | ')' | '|') {
        chars.as_str()
    } else {
        return false;
    };
    matches!(logging, "" | "!" | "@")
        || logging.split_once('/').is_some_and(|(entry, exit)| {
            matches!(entry, "" | "!" | "@") && matches!(exit, "!" | "@")
        })
}
