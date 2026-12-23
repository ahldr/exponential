use std::collections::HashSet;
use std::fmt;
use std::fs;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use exponential_core::{EntityKind, LocalDate, LocalDateTime, LocalTime, PlanningTime};
use exponential_org::{Document, Headline, PlanningKind, Priority, Section, parse};

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Node {
    pub id: String,
    pub persistent_id: Option<String>,
    pub path: String,
    pub byte_start: usize,
    pub title: String,
    pub status: Option<String>,
    pub is_terminal: Option<bool>,
    pub key: String,
    pub kind: Option<EntityKind>,
    pub priority: Option<char>,
    pub tags: Vec<String>,
    pub archived: bool,
    pub scheduled: Option<PlanningTime>,
    pub deadline: Option<PlanningTime>,
    pub rank: Option<String>,
    pub body: String,
    pub level: usize,
    pub epic: String,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct LoadedSource {
    pub title: String,
    pub badge: &'static str,
    pub file_count: usize,
    pub files: Vec<(String, String)>,
    pub nodes: Vec<Node>,
}

impl LoadedSource {
    pub fn from_files(
        title: String,
        badge: &'static str,
        mut files: Vec<(String, String)>,
    ) -> Self {
        files.sort_by(|left, right| left.0.cmp(&right.0));
        let file_count = files.len();
        let nodes = parse_org_files(
            files
                .iter()
                .map(|(path, source)| (path.as_str(), source.as_str())),
        );
        Self {
            title,
            badge,
            file_count,
            files,
            nodes,
        }
    }
}

#[derive(Debug)]
pub enum VaultLoadError {
    NotADirectory {
        path: PathBuf,
    },
    Io {
        path: PathBuf,
        source: std::io::Error,
    },
}

impl fmt::Display for VaultLoadError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotADirectory { path } => {
                write!(f, "vault {} is not a directory", path.display())
            }
            Self::Io { path, source } => {
                write!(f, "cannot read vault path {}: {source}", path.display())
            }
        }
    }
}

impl std::error::Error for VaultLoadError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::NotADirectory { .. } => None,
            Self::Io { source, .. } => Some(source),
        }
    }
}

pub fn parse_snapshot(source: &str) -> LoadedSource {
    LoadedSource {
        title: "Backlog".to_owned(),
        badge: "LOCAL PREVIEW  ·  READ ONLY",
        file_count: 1,
        files: vec![("TODO.org".to_owned(), source.to_owned())],
        nodes: parse_document("TODO.org", source, false),
    }
}

pub fn parse_org_files<'a>(files: impl IntoIterator<Item = (&'a str, &'a str)>) -> Vec<Node> {
    let mut entries: Vec<(&'a str, &'a str)> = files.into_iter().collect();
    entries.sort_by(|left, right| left.0.cmp(right.0));
    let multi_file = entries.len() > 1;
    let mut nodes = Vec::new();
    for (path, source) in entries {
        nodes.extend(parse_document(path, source, multi_file));
    }
    nodes
}

pub fn load_vault(root: &Path) -> Result<LoadedSource, VaultLoadError> {
    let metadata = fs::symlink_metadata(root).map_err(|source| VaultLoadError::Io {
        path: root.to_path_buf(),
        source,
    })?;
    if !metadata.is_dir() {
        return Err(VaultLoadError::NotADirectory {
            path: root.to_path_buf(),
        });
    }

    let relative_files = discover_org_files(root)?;
    let mut contents = Vec::with_capacity(relative_files.len());
    for relative in relative_files {
        let full_path = root.join(&relative);
        let text = fs::read_to_string(&full_path).map_err(|source| VaultLoadError::Io {
            path: full_path,
            source,
        })?;
        let normalized = relative
            .iter()
            .map(|part| part.to_string_lossy())
            .collect::<Vec<_>>()
            .join("/");
        contents.push((normalized, text));
    }

    let file_count = contents.len();
    let nodes = parse_org_files(
        contents
            .iter()
            .map(|(path, source)| (path.as_str(), source.as_str())),
    );
    let title = root
        .file_name()
        .and_then(|name| name.to_str())
        .filter(|name| !name.is_empty())
        .unwrap_or("Vault")
        .to_owned();

    Ok(LoadedSource {
        title,
        badge: "VAULT",
        file_count,
        files: contents,
        nodes,
    })
}

pub fn today_utc() -> LocalDate {
    let Ok(duration) = SystemTime::now().duration_since(UNIX_EPOCH) else {
        return LocalDate::from_day_number(0);
    };
    let days = i32::try_from(duration.as_secs() / 86_400).unwrap_or(0);
    LocalDate::from_day_number(days)
}

pub fn local_date_from_ymd(year: i32, month: u8, day: u8) -> Option<LocalDate> {
    if !(1..=12).contains(&month) || day == 0 || day > days_in_month(year, month) {
        return None;
    }
    let y = i64::from(year) - i64::from(month <= 2);
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let m = i64::from(month);
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + i64::from(day) - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    let days = i32::try_from(era * 146_097 + doe - 719_468).ok()?;
    Some(LocalDate::from_day_number(days))
}

fn discover_org_files(root: &Path) -> Result<Vec<PathBuf>, VaultLoadError> {
    let mut pending = vec![PathBuf::new()];
    let mut files = Vec::new();
    while let Some(parent) = pending.pop() {
        let directory = root.join(&parent);
        let entries = fs::read_dir(&directory).map_err(|source| VaultLoadError::Io {
            path: directory.clone(),
            source,
        })?;
        for entry in entries {
            let entry = entry.map_err(|source| VaultLoadError::Io {
                path: directory.clone(),
                source,
            })?;
            let name = entry.file_name();
            if name == ".git" {
                continue;
            }
            let relative = parent.join(&name);
            let kind = entry.file_type().map_err(|source| VaultLoadError::Io {
                path: entry.path(),
                source,
            })?;
            if kind.is_dir() {
                pending.push(relative);
            } else if kind.is_file() && relative.extension().is_some_and(|ext| ext == "org") {
                files.push(relative);
            }
        }
    }
    files.sort();
    Ok(files)
}

fn parse_document(path: &str, source: &str, multi_file: bool) -> Vec<Node> {
    let document = parse(source);
    let file_title = document
        .titles
        .first()
        .map(|title| title.as_str())
        .unwrap_or("");
    let file_tags = dedupe_tags(document.file_tags.iter().map(|tag| tag.as_str()));
    let mut current_epic = String::new();

    let mut nodes: Vec<Node> = document
        .headlines
        .iter()
        .enumerate()
        .map(|(index, headline)| {
            let status = headline.keyword.map(|kw| kw.as_str().to_owned());
            let is_terminal = headline
                .keyword
                .and_then(|kw| document.workflow.terminal(kw.as_str()));
            let kind = match property(&headline.section, "EXP_TYPE") {
                Some(explicit) => EntityKind::parse(explicit),
                None => Some(if status.is_some() {
                    EntityKind::Task
                } else {
                    EntityKind::Note
                }),
            };
            if headline.level == 1 {
                if kind != Some(EntityKind::Task) {
                    current_epic = headline.title.as_str().to_owned();
                } else {
                    current_epic.clear();
                }
            }
            let epic = if !current_epic.is_empty() {
                current_epic.clone()
            } else if !file_title.is_empty() {
                file_title.to_owned()
            } else if multi_file {
                path.to_owned()
            } else {
                "Backlog".to_owned()
            };
            let tags = effective_tags(&document, index, &file_tags);
            let archived = tags.iter().any(|tag| tag == "ARCHIVE");
            let byte_start = headline.source.span().start;
            let persistent_id = property(&headline.section, "ID").map(str::to_owned);
            let id = persistent_id
                .clone()
                .unwrap_or_else(|| format!("source:{path}:{byte_start}"));
            let priority = headline
                .priority
                .map(|(priority, _)| priority_char(priority));
            let scheduled = planning_value(&headline.section, PlanningKind::Scheduled)
                .and_then(parse_org_timestamp);
            let deadline = planning_value(&headline.section, PlanningKind::Deadline)
                .and_then(parse_org_timestamp);

            Node {
                id,
                persistent_id,
                path: path.to_owned(),
                byte_start,
                title: headline.title.as_str().to_owned(),
                status,
                is_terminal,
                key: property(&headline.section, "EXP_KEY")
                    .unwrap_or_default()
                    .to_owned(),
                kind,
                priority,
                tags,
                archived,
                scheduled,
                deadline,
                rank: property(&headline.section, "EXP_RANK").map(str::to_owned),
                body: headline.section.source.as_str().to_owned(),
                level: headline.level,
                epic,
            }
        })
        .collect();

    if let Some(id) = property(&document.preamble, "ID") {
        let tags = file_tags;
        nodes.insert(
            0,
            Node {
                id: id.to_owned(),
                persistent_id: Some(id.to_owned()),
                path: path.to_owned(),
                byte_start: document.preamble.source.span().start,
                title: if file_title.is_empty() {
                    path.to_owned()
                } else {
                    file_title.to_owned()
                },
                status: None,
                is_terminal: None,
                key: property(&document.preamble, "EXP_KEY")
                    .unwrap_or_default()
                    .to_owned(),
                kind: property(&document.preamble, "EXP_TYPE").and_then(EntityKind::parse),
                priority: None,
                archived: tags.iter().any(|tag| tag == "ARCHIVE"),
                tags,
                scheduled: None,
                deadline: None,
                rank: property(&document.preamble, "EXP_RANK").map(str::to_owned),
                body: document.preamble.source.as_str().to_owned(),
                level: 0,
                epic: if !file_title.is_empty() {
                    file_title.to_owned()
                } else if multi_file {
                    path.to_owned()
                } else {
                    "Backlog".to_owned()
                },
            },
        );
    }

    nodes
}

fn effective_tags(document: &Document<'_>, index: usize, file_tags: &[String]) -> Vec<String> {
    let mut chain = Vec::new();
    let mut cursor = Some(index);
    while let Some(current) = cursor {
        chain.push(&document.headlines[current]);
        cursor = document.headlines[current].parent;
    }
    chain.reverse();
    let iter = file_tags.iter().map(String::as_str).chain(
        chain
            .into_iter()
            .flat_map(|headline: &Headline<'_>| headline.tags.iter().map(|tag| tag.as_str())),
    );
    dedupe_tags(iter)
}

fn dedupe_tags<'a>(tags: impl IntoIterator<Item = &'a str>) -> Vec<String> {
    let mut seen = HashSet::new();
    let mut out = Vec::new();
    for tag in tags {
        if seen.insert(tag) {
            out.push(tag.to_owned());
        }
    }
    out
}

fn property<'a>(section: &Section<'a>, name: &str) -> Option<&'a str> {
    section
        .properties
        .as_ref()?
        .entries
        .iter()
        .find(|entry| entry.name.as_str().eq_ignore_ascii_case(name))
        .map(|entry| entry.value.as_str())
        .filter(|value| !value.is_empty())
}

fn planning_value<'a>(section: &Section<'a>, kind: PlanningKind) -> Option<&'a str> {
    section
        .planning
        .iter()
        .find(|entry| entry.kind == kind)
        .map(|entry| entry.timestamp.as_str())
}

fn priority_char(priority: Priority) -> char {
    match priority {
        Priority::High => 'A',
        Priority::Normal => 'B',
        Priority::Low => 'C',
    }
}

fn parse_org_timestamp(raw: &str) -> Option<PlanningTime> {
    let rest = raw.trim().strip_prefix('<')?;
    let end = rest.find('>')?;
    let inner = &rest[..end];
    let date = parse_ymd(inner.get(..10)?)?;
    let tail = &inner[10..];
    if tail.is_empty() {
        return Some(PlanningTime::Date(date));
    }
    if !tail.starts_with([' ', '\t']) {
        return None;
    }
    for token in tail.split_whitespace() {
        if looks_like_time(token) {
            let time = parse_hh_mm(&token[..5])?;
            return Some(PlanningTime::DateTime(LocalDateTime { date, time }));
        }
    }
    Some(PlanningTime::Date(date))
}

fn parse_ymd(slice: &str) -> Option<LocalDate> {
    let bytes = slice.as_bytes();
    if bytes.len() != 10 || !slice.is_ascii() || bytes[4] != b'-' || bytes[7] != b'-' {
        return None;
    }
    let year = parse_digits(&slice[0..4])? as i32;
    let month = parse_digits(&slice[5..7])? as u8;
    let day = parse_digits(&slice[8..10])? as u8;
    local_date_from_ymd(year, month, day)
}

fn looks_like_time(token: &str) -> bool {
    let bytes = token.as_bytes();
    bytes.len() >= 5
        && bytes[0].is_ascii_digit()
        && bytes[1].is_ascii_digit()
        && bytes[2] == b':'
        && bytes[3].is_ascii_digit()
        && bytes[4].is_ascii_digit()
        && (bytes.len() == 5 || bytes[5] == b'-')
}

fn parse_hh_mm(slice: &str) -> Option<LocalTime> {
    let hour = parse_digits(&slice[0..2])?;
    let minute = parse_digits(&slice[3..5])?;
    if hour >= 24 || minute >= 60 {
        return None;
    }
    LocalTime::from_minutes((hour * 60 + minute) as u16)
}

fn parse_digits(slice: &str) -> Option<u32> {
    if slice.is_empty() || !slice.bytes().all(|byte| byte.is_ascii_digit()) {
        return None;
    }
    slice.parse::<u32>().ok()
}

fn days_in_month(year: i32, month: u8) -> u8 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => {
            if is_leap_year(year) {
                29
            } else {
                28
            }
        }
        _ => 0,
    }
}

fn is_leap_year(year: i32) -> bool {
    (year.rem_euclid(4) == 0 && year.rem_euclid(100) != 0) || year.rem_euclid(400) == 0
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

    #[test]
    fn malformed_unicode_timestamps_are_ignored() {
        assert_eq!(parse_org_timestamp("<2026-12-☃>"), None);
        assert_eq!(parse_org_timestamp("<☃026-12-20>"), None);
    }

    #[test]
    fn invalid_dates_and_times_are_ignored() {
        assert_eq!(parse_org_timestamp("<2026-02-29>"), None);
        assert_eq!(parse_org_timestamp("<2026-12-20 Sun 24:00>"), None);
        assert_eq!(parse_org_timestamp("<2026-12-20 Sun 09:60>"), None);
        assert_eq!(
            parse_org_timestamp("<2026-12-20 Sun ☃>"),
            Some(PlanningTime::Date(
                local_date_from_ymd(2026, 12, 20).unwrap()
            ))
        );
    }

    fn make_temp_dir(label: &str) -> PathBuf {
        let id = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "exponential-gui-{label}-{}-{id}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn parses_effective_tags_archive_rank_priority_and_timestamps() {
        let org = "\
#+TITLE: Personal
#+FILETAGS: :home:
#+TODO: INBOX TODO ACTIVE | DONE

* Focus :deep:
:PROPERTIES:
:ID: epic-focus
:EXP_TYPE: epic
:END:
** INBOX [#A] Triage mail :ops:
SCHEDULED: <2026-12-20 Sun 09:30> DEADLINE: <2026-12-24 Thu>
:PROPERTIES:
:ID: task-mail
:EXP_KEY: INB-1
:EXP_RANK: 0010
:END:
** TODO Archived item :ARCHIVE:
:PROPERTIES:
:ID: task-archived
:END:
** TODO Unknown kind item
:PROPERTIES:
:ID: node-unknown
:EXP_TYPE: custom_kind
:END:
";
        let loaded = parse_snapshot(org);
        assert_eq!(loaded.nodes.len(), 4);

        let mail = &loaded.nodes[1];
        assert_eq!(mail.kind, Some(EntityKind::Task));
        assert_eq!(mail.status.as_deref(), Some("INBOX"));
        assert_eq!(mail.is_terminal, Some(false));
        assert_eq!(mail.priority, Some('A'));
        assert_eq!(mail.tags, ["home", "deep", "ops"]);
        assert!(!mail.archived);
        assert_eq!(mail.rank.as_deref(), Some("0010"));
        assert_eq!(mail.epic, "Focus");
        assert_eq!(
            mail.scheduled,
            Some(PlanningTime::DateTime(LocalDateTime {
                date: local_date_from_ymd(2026, 12, 20).unwrap(),
                time: LocalTime::from_minutes(9 * 60 + 30).unwrap(),
            }))
        );
        assert_eq!(
            mail.deadline,
            Some(PlanningTime::Date(
                local_date_from_ymd(2026, 12, 24).unwrap()
            ))
        );

        assert!(loaded.nodes[2].archived);
        assert_eq!(loaded.nodes[3].kind, None);
    }

    #[test]
    fn load_vault_reads_org_files_in_order_and_skips_git_and_symlinks() {
        let root = make_temp_dir("vault");
        let sub = root.join("sub");
        let git = root.join(".git");
        fs::create_dir_all(&sub).unwrap();
        fs::create_dir_all(&git).unwrap();

        fs::write(root.join("b.org"), "* TODO Beta\n").unwrap();
        fs::write(
            sub.join("a.org"),
            "#+TODO: INBOX TODO | DONE\n* INBOX Alpha\n",
        )
        .unwrap();
        fs::write(root.join("notes.txt"), "* TODO Ignored\n").unwrap();
        fs::write(git.join("hook.org"), "* TODO Git ignored\n").unwrap();

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            symlink(root.join("b.org"), root.join("linked.org")).unwrap();
            symlink(&sub, root.join("linked_dir")).unwrap();
        }

        let loaded = load_vault(&root).unwrap();
        assert_eq!(loaded.file_count, 2);
        let paths: Vec<&str> = loaded.nodes.iter().map(|node| node.path.as_str()).collect();
        assert_eq!(paths, ["b.org", "sub/a.org"]);
        assert_eq!(loaded.nodes[0].title, "Beta");
        assert_eq!(loaded.nodes[1].title, "Alpha");

        fs::remove_dir_all(&root).unwrap();
    }
}
