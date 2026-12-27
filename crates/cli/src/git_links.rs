use std::{
    collections::{BTreeMap, HashSet},
    fs::{self, OpenOptions},
    io::Write as _,
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use exponential_org::FileRevision;
use serde::{Deserialize, Serialize};

use crate::{
    exit::CliError,
    files::FilesRequest,
    git::{
        CommitSnapshot, DEFAULT_MAX_COMMITS, GitCommit, GitRef, HeadInfo, MAX_COMMITS_LIMIT,
        MAX_MESSAGE_BYTES, MAX_SUBJECT_CHARS, RefKind, RefSnapshot, Repo,
    },
    vault::LoadedVault,
};

const CACHE_SCHEMA_VERSION: u32 = 1;
const CACHE_KIND: &str = "git-link-cache";
const MAX_CACHE_BYTES: usize = 16 * 1024 * 1024;
const MAX_LINKS: usize = 500;
const MAX_DIAGNOSTICS: usize = 500;
const MAX_MATCHES: usize = 50;
const MAX_OCCURRENCES: usize = 200;
const MAX_WORD_BYTES: usize = 256;
const MAX_SEGMENTS: usize = 32;
const MAX_CANDIDATE_BYTES: usize = 96;
const MAX_KEY_PREFIX_BYTES: usize = 32;
const MAX_KEY_DIGITS: usize = 12;
const MAX_SELECTOR_BYTES: usize = 256;
static NEXT_CACHE_TEMP: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct GitLinksRequest {
    pub files: FilesRequest,
    pub repo: Option<PathBuf>,
    pub cache: Option<PathBuf>,
    pub refresh: bool,
    pub task: Option<String>,
    pub max_commits: usize,
}

impl GitLinksRequest {
    pub fn new(files: FilesRequest) -> Self {
        Self {
            files,
            repo: None,
            cache: None,
            refresh: false,
            task: None,
            max_commits: DEFAULT_MAX_COMMITS,
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, Ord, PartialEq, PartialOrd, Serialize)]
pub struct LinkTarget {
    pub node_id: Option<String>,
    pub exp_key: Option<String>,
    pub path: String,
    pub line: usize,
    pub title: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct GitLinkRecord {
    pub kind: String,
    pub reference: String,
    pub commit: String,
    pub short_commit: String,
    pub timestamp: Option<i64>,
    pub subject: String,
    pub token: String,
    pub intent: Option<String>,
    pub confidence: String,
    pub target: LinkTarget,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct GitDiagnostic {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub selector: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reference: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub commit: Option<String>,
    pub matches: Vec<LinkTarget>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct LookupReport {
    pub selector: String,
    pub status: &'static str,
    pub matches: Vec<LinkTarget>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct CacheReport {
    pub mode: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub schema_version: Option<u32>,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct RepoReport {
    pub path: String,
    pub head: HeadInfo,
    pub branch_count: usize,
    pub tag_count: usize,
    pub empty_repository: bool,
}

#[derive(Clone, Debug, Eq, PartialEq, Serialize)]
pub struct ScanReport {
    pub commits: usize,
    pub max_commits: usize,
    pub history_truncated: bool,
    pub refs: usize,
    pub refs_truncated: bool,
    pub non_utf8_refs: usize,
    pub non_utf8_commits: usize,
    pub skipped_tokens: usize,
    pub truncated: bool,
}

#[derive(Clone, Debug, Serialize)]
pub struct GitLinksReport {
    pub vault: String,
    pub excludes: Vec<String>,
    pub repository: RepoReport,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub lookup: Option<LookupReport>,
    pub cache: CacheReport,
    pub count: usize,
    pub links: Vec<GitLinkRecord>,
    pub diagnostics: Vec<GitDiagnostic>,
    pub scan: ScanReport,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum Intent {
    Closing,
    Contributing,
    Relation,
    Skip,
}

impl Intent {
    const fn as_str(self) -> &'static str {
        match self {
            Self::Closing => "closing",
            Self::Contributing => "contributing",
            Self::Relation => "relation",
            Self::Skip => "skip",
        }
    }

    const fn rank(self) -> u8 {
        match self {
            Self::Closing => 3,
            Self::Contributing => 2,
            Self::Relation => 1,
            Self::Skip => 0,
        }
    }
}

#[derive(Clone, Debug)]
struct Occurrence {
    start: usize,
    end: usize,
    token: String,
    targets: Vec<LinkTarget>,
}

#[derive(Clone, Debug)]
struct VaultView {
    nodes: Vec<LinkTarget>,
    by_token: BTreeMap<String, Vec<LinkTarget>>,
}

impl VaultView {
    fn load(vault: &LoadedVault) -> Result<Self, CliError> {
        let raw = vault
            .index()
            .all_nodes()
            .map_err(|error| vault.map_index_error(error))?;
        let mut nodes = Vec::new();
        let mut by_token: BTreeMap<String, Vec<LinkTarget>> = BTreeMap::new();
        for node in raw {
            if node.id.is_none() && node.exp_key.is_none() {
                continue;
            }
            let line = vault.line_number(&node.path, node.byte_start);
            let target = LinkTarget {
                node_id: node.id.clone(),
                exp_key: node.exp_key.clone(),
                path: node.path,
                line,
                title: node.title,
            };
            for token in [&target.node_id, &target.exp_key]
                .into_iter()
                .flatten()
                .filter(|token| !token.is_empty())
            {
                let targets = by_token.entry(token.clone()).or_default();
                if !targets.contains(&target) {
                    targets.push(target.clone());
                }
            }
            nodes.push(target);
        }
        for targets in by_token.values_mut() {
            sort_targets(targets);
        }
        sort_targets(&mut nodes);
        Ok(Self { nodes, by_token })
    }

    fn resolve(&self, selector: &str) -> Vec<LinkTarget> {
        let mut matches: Vec<LinkTarget> = self
            .nodes
            .iter()
            .filter(|target| {
                target.node_id.as_deref() == Some(selector)
                    || target.exp_key.as_deref() == Some(selector)
            })
            .cloned()
            .collect();
        sort_targets(&mut matches);
        matches
    }
}

fn sort_targets(targets: &mut [LinkTarget]) {
    targets.sort_by(|left, right| {
        left.path
            .cmp(&right.path)
            .then_with(|| left.line.cmp(&right.line))
            .then_with(|| left.node_id.cmp(&right.node_id))
            .then_with(|| left.exp_key.cmp(&right.exp_key))
            .then_with(|| left.title.cmp(&right.title))
    });
}

#[derive(Clone, Debug, Serialize, Deserialize)]
struct CacheFile {
    schema_version: u32,
    kind: String,
    repo: String,
    fingerprint: String,
    commits: Vec<GitCommit>,
    history_truncated: bool,
    non_utf8_commits: usize,
}

struct Builder {
    links: Vec<GitLinkRecord>,
    diagnostics: Vec<GitDiagnostic>,
    skipped: usize,
    truncated: bool,
}

impl Builder {
    fn new() -> Self {
        Self {
            links: Vec::new(),
            diagnostics: Vec::new(),
            skipped: 0,
            truncated: false,
        }
    }

    fn push_link(&mut self, link: GitLinkRecord) {
        if self.links.len() >= MAX_LINKS {
            self.truncated = true;
            return;
        }
        self.links.push(link);
    }

    fn push_diagnostic(&mut self, diagnostic: GitDiagnostic) {
        if self.diagnostics.len() >= MAX_DIAGNOSTICS {
            self.truncated = true;
            return;
        }
        self.diagnostics.push(diagnostic);
    }

    fn note_skipped(&mut self, count: usize) {
        self.skipped = self.skipped.saturating_add(count);
    }

    fn note_truncated(&mut self) {
        self.truncated = true;
    }
}

pub fn run_git_links(request: &GitLinksRequest) -> Result<GitLinksReport, CliError> {
    if !(1..=MAX_COMMITS_LIMIT).contains(&request.max_commits) {
        return Err(CliError::validation(format!(
            "max commits must be between 1 and {MAX_COMMITS_LIMIT}"
        )));
    }
    if let Some(task) = &request.task {
        validate_selector(task, "task")?;
    }

    let vault = LoadedVault::open(&request.files)?;
    let vault_root = fs::canonicalize(&request.files.vault).map_err(|error| {
        CliError::io(format!(
            "cannot resolve vault {}: {error}",
            request.files.vault.display()
        ))
    })?;
    let vault_view = VaultView::load(&vault)?;
    let repo_path = request
        .repo
        .clone()
        .unwrap_or_else(|| request.files.vault.clone());
    let repo = Repo::open(&repo_path)?;
    let cache_target = request
        .cache
        .as_deref()
        .map(|path| validate_cache_path(path, &vault_root, &repo))
        .transpose()?;

    let head = repo.head()?;
    let refs = repo.refs()?;
    let fingerprint = cache_fingerprint(repo.root(), &head, &refs, request.max_commits);
    let mut cache_report = CacheReport {
        mode: "disabled",
        path: cache_target.as_ref().map(|path| path.display().to_string()),
        reason: None,
        schema_version: cache_target.as_ref().map(|_| CACHE_SCHEMA_VERSION),
    };

    let mut cached_commits: Option<CommitSnapshot> = None;
    let mut rebuild_reason: Option<&'static str> = None;
    if let Some(target) = &cache_target {
        if request.refresh {
            rebuild_reason = Some("forced");
        } else {
            match read_cache(target) {
                Ok(CacheRead::Hit(cache))
                    if cache.schema_version == CACHE_SCHEMA_VERSION
                        && cache.kind == CACHE_KIND
                        && cache.repo == repo.root().display().to_string()
                        && cache.fingerprint == fingerprint
                        && valid_cached_commits(&cache.commits, request.max_commits) =>
                {
                    cache_report.mode = "hit";
                    cached_commits = Some(CommitSnapshot {
                        commits: cache.commits,
                        truncated: cache.history_truncated,
                        non_utf8: cache.non_utf8_commits,
                    });
                }
                Ok(CacheRead::Hit(_)) => rebuild_reason = Some("stale"),
                Ok(CacheRead::Invalid) => rebuild_reason = Some("invalid"),
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => {
                    rebuild_reason = Some("missing");
                }
                Err(_) => rebuild_reason = Some("invalid"),
            }
        }
        if cached_commits.is_none() {
            cache_report.mode = "rebuilt";
            cache_report.reason = Some(rebuild_reason.unwrap_or("invalid"));
        }
    }

    let commits = match cached_commits {
        Some(snapshot) => snapshot,
        None => {
            let snapshot = repo.commits(request.max_commits, &head, &refs)?;
            if let Some(target) = &cache_target {
                let cache = CacheFile {
                    schema_version: CACHE_SCHEMA_VERSION,
                    kind: CACHE_KIND.to_owned(),
                    repo: repo.root().display().to_string(),
                    fingerprint: fingerprint.clone(),
                    commits: snapshot.commits.clone(),
                    history_truncated: snapshot.truncated,
                    non_utf8_commits: snapshot.non_utf8,
                };
                let encoded = encode_cache(&cache)?;
                if encoded.len() > MAX_CACHE_BYTES {
                    cache_report.mode = "omitted";
                    cache_report.reason = Some("oversize");
                } else {
                    write_cache(target, &encoded)?;
                }
            }
            snapshot
        }
    };

    let mut builder = Builder::new();
    for reference in &refs.refs {
        process_ref(&mut builder, &vault_view, reference);
    }
    for commit in &commits.commits {
        process_commit(&mut builder, &vault_view, commit);
    }

    if refs.truncated || commits.truncated || builder.truncated {
        builder.note_truncated();
    }

    let mut links = std::mem::take(&mut builder.links);
    let mut diagnostics = std::mem::take(&mut builder.diagnostics);
    links.sort_by(|left, right| {
        left.target
            .cmp(&right.target)
            .then_with(|| left.kind.cmp(&right.kind))
            .then_with(|| left.reference.cmp(&right.reference))
            .then_with(|| left.commit.cmp(&right.commit))
            .then_with(|| left.token.cmp(&right.token))
    });
    diagnostics.sort_by(|left, right| {
        left.code
            .cmp(&right.code)
            .then_with(|| left.token.cmp(&right.token))
            .then_with(|| left.reference.cmp(&right.reference))
            .then_with(|| left.commit.cmp(&right.commit))
            .then_with(|| left.message.cmp(&right.message))
    });

    let lookup = apply_lookup(
        request.task.as_deref(),
        &vault_view,
        &mut links,
        &mut diagnostics,
    );

    let branch_count = refs
        .refs
        .iter()
        .filter(|reference| reference.kind == RefKind::Branch)
        .count();
    let tag_count = refs
        .refs
        .iter()
        .filter(|reference| reference.kind == RefKind::Tag)
        .count();
    let count = links.len();
    let scan = ScanReport {
        commits: commits.commits.len(),
        max_commits: request.max_commits,
        history_truncated: commits.truncated,
        refs: refs.refs.len(),
        refs_truncated: refs.truncated,
        non_utf8_refs: refs.non_utf8,
        non_utf8_commits: commits.non_utf8,
        skipped_tokens: builder.skipped,
        truncated: builder.truncated,
    };
    Ok(GitLinksReport {
        vault: request.files.vault_display(),
        excludes: request.files.excludes_display(),
        repository: RepoReport {
            path: repo.root().display().to_string(),
            empty_repository: head.unborn && refs.empty,
            head,
            branch_count,
            tag_count,
        },
        lookup,
        cache: cache_report,
        count,
        links,
        diagnostics,
        scan,
    })
}

fn apply_lookup(
    selector: Option<&str>,
    vault: &VaultView,
    links: &mut Vec<GitLinkRecord>,
    diagnostics: &mut Vec<GitDiagnostic>,
) -> Option<LookupReport> {
    let selector = selector?;
    let matches = vault.resolve(selector);
    match matches.len() {
        0 => {
            links.clear();
            diagnostics.clear();
            diagnostics.push(GitDiagnostic {
                code: "missing_target".into(),
                message: format!("no vault node matches selector {selector:?}"),
                token: None,
                selector: Some(selector.to_owned()),
                kind: Some("lookup".into()),
                reference: None,
                commit: None,
                matches: Vec::new(),
            });
            Some(LookupReport {
                selector: selector.to_owned(),
                status: "missing",
                matches: Vec::new(),
            })
        }
        1 => {
            let selected = &matches[0];
            links.retain(|link| &link.target == selected);
            let selector_tokens: HashSet<&str> = [&selected.node_id, &selected.exp_key]
                .into_iter()
                .flatten()
                .map(String::as_str)
                .collect();
            diagnostics.retain(|diagnostic| {
                diagnostic
                    .token
                    .as_deref()
                    .is_some_and(|token| selector_tokens.contains(token))
                    || diagnostic.matches.iter().any(|target| target == selected)
            });
            Some(LookupReport {
                selector: selector.to_owned(),
                status: "matched",
                matches,
            })
        }
        _ => {
            links.clear();
            diagnostics.clear();
            diagnostics.push(GitDiagnostic {
                code: "ambiguous_target".into(),
                message: format!(
                    "selector {selector:?} matches {} vault nodes",
                    matches.len()
                ),
                token: None,
                selector: Some(selector.to_owned()),
                kind: Some("lookup".into()),
                reference: None,
                commit: None,
                matches: bounded_matches(&matches),
            });
            Some(LookupReport {
                selector: selector.to_owned(),
                status: "ambiguous",
                matches: bounded_matches(&matches),
            })
        }
    }
}

fn process_ref(builder: &mut Builder, vault: &VaultView, reference: &GitRef) {
    let (occurrences, truncated) = scan_occurrences(&reference.name, vault);
    if truncated {
        builder.note_truncated();
    }
    let mut tokens: BTreeMap<String, Vec<LinkTarget>> = BTreeMap::new();
    for occurrence in occurrences {
        tokens.entry(occurrence.token).or_insert(occurrence.targets);
    }
    let short_commit: String = reference.commit.chars().take(7).collect();
    for (token, targets) in tokens {
        emit_match(
            builder,
            reference.kind.as_str(),
            &reference.name,
            &reference.commit,
            &short_commit,
            reference.timestamp,
            &reference.subject,
            &token,
            None,
            targets,
        );
    }
}

fn process_commit(builder: &mut Builder, vault: &VaultView, commit: &GitCommit) {
    let (occurrences, truncated) = scan_occurrences(&commit.message, vault);
    if truncated {
        builder.note_truncated();
    }
    if occurrences.is_empty() {
        return;
    }
    let decisions = classify_occurrences(&commit.message, &occurrences);
    let mut tokens: BTreeMap<String, Vec<LinkTarget>> = BTreeMap::new();
    let mut intents: BTreeMap<String, Option<Intent>> = BTreeMap::new();
    let mut skipped: HashSet<String> = HashSet::new();
    for (occurrence, decision) in occurrences.into_iter().zip(decisions) {
        match decision {
            Some(Intent::Skip) => {
                skipped.insert(occurrence.token.clone());
            }
            Some(intent) => {
                tokens
                    .entry(occurrence.token.clone())
                    .or_insert(occurrence.targets);
                let best = intents.entry(occurrence.token).or_insert(None);
                if best.is_none_or(|current| intent.rank() > current.rank()) {
                    *best = Some(intent);
                }
            }
            None => {
                tokens.entry(occurrence.token).or_insert(occurrence.targets);
            }
        }
    }
    builder.note_skipped(skipped.len());
    for token in skipped {
        tokens.remove(&token);
        intents.remove(&token);
    }
    for (token, targets) in tokens {
        let intent = intents.get(&token).copied().flatten();
        emit_match(
            builder,
            "commit",
            &commit.short_sha,
            &commit.sha,
            &commit.short_sha,
            commit.timestamp,
            &commit.subject,
            &token,
            intent,
            targets,
        );
    }
}

#[allow(clippy::too_many_arguments)]
fn emit_match(
    builder: &mut Builder,
    kind: &str,
    reference: &str,
    commit: &str,
    short_commit: &str,
    timestamp: Option<i64>,
    subject: &str,
    token: &str,
    intent: Option<Intent>,
    targets: Vec<LinkTarget>,
) {
    match targets.len() {
        0 => builder.push_diagnostic(GitDiagnostic {
            code: "unknown_target".into(),
            message: format!("token {token:?} does not match any vault node"),
            token: Some(token.to_owned()),
            selector: None,
            kind: Some(kind.to_owned()),
            reference: Some(reference.to_owned()),
            commit: Some(commit.to_owned()),
            matches: Vec::new(),
        }),
        1 => builder.push_link(GitLinkRecord {
            kind: kind.to_owned(),
            reference: reference.to_owned(),
            commit: commit.to_owned(),
            short_commit: short_commit.to_owned(),
            timestamp,
            subject: subject.to_owned(),
            token: token.to_owned(),
            intent: intent.map(|intent| intent.as_str().to_owned()),
            confidence: "exact".into(),
            target: targets.into_iter().next().unwrap(),
        }),
        count => builder.push_diagnostic(GitDiagnostic {
            code: "ambiguous_target".into(),
            message: format!("token {token:?} matches {count} vault nodes"),
            token: Some(token.to_owned()),
            selector: None,
            kind: Some(kind.to_owned()),
            reference: Some(reference.to_owned()),
            commit: Some(commit.to_owned()),
            matches: bounded_matches(&targets),
        }),
    }
}

fn bounded_matches(targets: &[LinkTarget]) -> Vec<LinkTarget> {
    targets.iter().take(MAX_MATCHES).cloned().collect()
}

fn scan_occurrences(text: &str, vault: &VaultView) -> (Vec<Occurrence>, bool) {
    let bytes = text.as_bytes();
    let mut occurrences = Vec::new();
    let mut truncated = false;
    let mut cursor = 0usize;
    while cursor < bytes.len() {
        while cursor < bytes.len() && !is_word_byte(bytes[cursor]) {
            cursor += 1;
        }
        if cursor >= bytes.len() {
            break;
        }
        let start = cursor;
        while cursor < bytes.len() && is_word_byte(bytes[cursor]) {
            cursor += 1;
        }
        let end = cursor;
        if end - start > MAX_WORD_BYTES {
            truncated = true;
            continue;
        }
        let segments = split_segments(&bytes[start..end]);
        if segments.len() > MAX_SEGMENTS {
            truncated = true;
        }
        let segment_count = segments.len().min(MAX_SEGMENTS);
        let mut candidates = Vec::new();
        for first in 0..segment_count {
            for last in first..segment_count {
                let candidate_start = start + segments[first].0;
                let candidate_end = start + segments[last].1;
                if candidate_end - candidate_start > MAX_CANDIDATE_BYTES {
                    break;
                }
                let candidate = &text[candidate_start..candidate_end];
                let targets = if let Some(targets) = vault.by_token.get(candidate) {
                    targets.clone()
                } else if looks_like_task_key(candidate) {
                    Vec::new()
                } else {
                    continue;
                };
                candidates.push(Occurrence {
                    start: candidate_start,
                    end: candidate_end,
                    token: candidate.to_owned(),
                    targets,
                });
            }
        }
        candidates.sort_by(|left, right| {
            left.targets
                .is_empty()
                .cmp(&right.targets.is_empty())
                .then_with(|| (right.end - right.start).cmp(&(left.end - left.start)))
                .then_with(|| left.start.cmp(&right.start))
        });
        let mut selected: Vec<Occurrence> = Vec::new();
        for candidate in candidates {
            if selected
                .iter()
                .any(|existing| candidate.start < existing.end && existing.start < candidate.end)
            {
                continue;
            }
            selected.push(candidate);
        }
        selected.sort_by_key(|occurrence| occurrence.start);
        for occurrence in selected {
            if occurrences.len() >= MAX_OCCURRENCES {
                truncated = true;
                break;
            }
            occurrences.push(occurrence);
        }
        if occurrences.len() >= MAX_OCCURRENCES {
            truncated = true;
            break;
        }
    }
    (occurrences, truncated)
}

fn is_word_byte(byte: u8) -> bool {
    byte.is_ascii_alphanumeric() || byte == b'-' || byte == b'_'
}

fn split_segments(word: &[u8]) -> Vec<(usize, usize)> {
    let mut segments = Vec::new();
    let mut start = 0usize;
    for (index, byte) in word.iter().enumerate() {
        if *byte == b'-' {
            if start < index {
                segments.push((start, index));
            }
            start = index + 1;
        }
    }
    if start < word.len() {
        segments.push((start, word.len()));
    }
    segments
}

fn looks_like_task_key(candidate: &str) -> bool {
    let Some((prefix, suffix)) = candidate.split_once('-') else {
        return false;
    };
    if prefix.is_empty() || prefix.len() > MAX_KEY_PREFIX_BYTES {
        return false;
    }
    let prefix_bytes = prefix.as_bytes();
    if !prefix_bytes[0].is_ascii_uppercase()
        || !prefix_bytes
            .iter()
            .all(|byte| byte.is_ascii_uppercase() || byte.is_ascii_digit())
    {
        return false;
    }
    if suffix.is_empty() || suffix.len() > MAX_KEY_DIGITS {
        return false;
    }
    suffix.bytes().all(|byte| byte.is_ascii_digit())
}

fn classify_occurrences(message: &str, occurrences: &[Occurrence]) -> Vec<Option<Intent>> {
    let mut decisions = vec![None; occurrences.len()];
    for (start, end) in clauses(message) {
        let magic = magic_words(message, start, end);
        if magic.is_empty() {
            continue;
        }
        for (index, occurrence) in occurrences.iter().enumerate() {
            if occurrence.start < start || occurrence.start >= end {
                continue;
            }
            if let Some((_, intent)) = magic
                .iter()
                .rev()
                .find(|(position, _)| *position <= occurrence.start)
            {
                decisions[index] = Some(*intent);
            }
        }
    }
    decisions
}

fn clauses(message: &str) -> Vec<(usize, usize)> {
    let bytes = message.as_bytes();
    let mut result = Vec::new();
    let mut start = 0usize;
    let mut index = 0usize;
    while index < bytes.len() {
        let byte = bytes[index];
        let sentence_end =
            byte == b'.' && (index + 1 == bytes.len() || bytes[index + 1].is_ascii_whitespace());
        if matches!(byte, b'\n' | b'\r' | b';') || sentence_end {
            if start < index {
                result.push((start, index));
            }
            start = index + 1;
        }
        index += 1;
    }
    if start < bytes.len() {
        result.push((start, bytes.len()));
    }
    result
}

fn magic_words(message: &str, start: usize, end: usize) -> Vec<(usize, Intent)> {
    let words = ascii_words(message, start, end);
    let mut magic = Vec::new();
    for index in 0..words.len() {
        let word = words[index].1.as_str();
        if closing_word(word) {
            magic.push((words[index].0, Intent::Closing));
        } else if contributing_word(word) {
            magic.push((words[index].0, Intent::Contributing));
        } else if skip_word(word) {
            magic.push((words[index].0, Intent::Skip));
        }
        if let Some(next) = words.get(index + 1).map(|entry| entry.1.as_str()) {
            let intent = match (word, next) {
                ("part", "of")
                | ("contribute", "to")
                | ("contributes", "to")
                | ("contribute", "toward")
                | ("contributes", "towards") => Some(Intent::Contributing),
                ("relates", "to") | ("related", "to") => Some(Intent::Relation),
                _ => None,
            };
            if let Some(intent) = intent {
                magic.push((words[index].0, intent));
            }
        }
    }
    magic.sort_by_key(|entry| entry.0);
    magic
}

fn ascii_words(message: &str, start: usize, end: usize) -> Vec<(usize, String)> {
    let bytes = message.as_bytes();
    let mut words = Vec::new();
    let mut index = start;
    while index < end {
        if !bytes[index].is_ascii_alphabetic() {
            index += 1;
            continue;
        }
        let word_start = index;
        while index < end && bytes[index].is_ascii_alphabetic() {
            index += 1;
        }
        let word = bytes[word_start..index]
            .iter()
            .map(|byte| byte.to_ascii_lowercase() as char)
            .collect();
        words.push((word_start, word));
    }
    words
}

fn closing_word(word: &str) -> bool {
    matches!(
        word,
        "fix"
            | "fixes"
            | "fixed"
            | "fixing"
            | "close"
            | "closes"
            | "closed"
            | "closing"
            | "resolve"
            | "resolves"
            | "resolved"
            | "resolving"
            | "complete"
            | "completes"
            | "completed"
            | "completing"
            | "implement"
            | "implements"
            | "implemented"
            | "implementing"
    )
}

fn contributing_word(word: &str) -> bool {
    matches!(word, "ref" | "refs" | "references" | "toward" | "towards")
}

fn skip_word(word: &str) -> bool {
    matches!(
        word,
        "skip" | "skips" | "skipped" | "skipping" | "ignore" | "ignores" | "ignored" | "ignoring"
    )
}

fn validate_selector(value: &str, name: &str) -> Result<(), CliError> {
    if value.is_empty() || value.len() > MAX_SELECTOR_BYTES {
        return Err(CliError::validation(format!(
            "{name} must be 1–{MAX_SELECTOR_BYTES} UTF-8 bytes"
        )));
    }
    if value.trim() != value {
        return Err(CliError::validation(format!("{name} must be trimmed")));
    }
    if value.chars().any(char::is_control) {
        return Err(CliError::validation(format!(
            "{name} must not contain control characters"
        )));
    }
    Ok(())
}

fn validate_cache_path(path: &Path, vault_root: &Path, repo: &Repo) -> Result<PathBuf, CliError> {
    if path.as_os_str().is_empty() {
        return Err(CliError::validation("cache path must not be empty"));
    }
    let Some(file_name) = path.file_name() else {
        return Err(CliError::validation("cache path must name a file"));
    };
    if let Ok(metadata) = fs::symlink_metadata(path) {
        if metadata.file_type().is_symlink() {
            return Err(CliError::validation(
                "cache path must not be a symbolic link",
            ));
        }
        if metadata.is_dir() {
            return Err(CliError::validation(
                "cache path must be a file, not a directory",
            ));
        }
        if !metadata.is_file() {
            return Err(CliError::validation("cache path must be a regular file"));
        }
    }
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let resolved_parent = fs::canonicalize(parent).map_err(|error| {
        CliError::io(format!(
            "cannot resolve cache directory {}: {error}",
            parent.display()
        ))
    })?;
    let resolved = resolved_parent.join(file_name);
    if resolved.starts_with(vault_root) || repo.contains_path(&resolved) {
        return Err(CliError::validation(
            "git link cache must be outside the vault and repository (worktree, git directory and common git directory)",
        ));
    }
    Ok(resolved)
}

fn cache_fingerprint(
    repo: &Path,
    head: &HeadInfo,
    refs: &RefSnapshot,
    max_commits: usize,
) -> String {
    let mut bytes = Vec::new();
    bytes.extend_from_slice(repo.as_os_str().as_encoded_bytes());
    bytes.push(0);
    bytes.extend_from_slice(head.branch.as_deref().unwrap_or("").as_bytes());
    bytes.push(0);
    bytes.extend_from_slice(head.commit.as_deref().unwrap_or("").as_bytes());
    bytes.push(u8::from(head.detached));
    bytes.push(u8::from(head.unborn));
    bytes.extend_from_slice(&(max_commits as u64).to_le_bytes());
    bytes.push(u8::from(refs.truncated));
    for reference in &refs.refs {
        bytes.extend_from_slice(reference.kind.as_str().as_bytes());
        bytes.push(0);
        bytes.extend_from_slice(reference.name.as_bytes());
        bytes.push(0);
        bytes.extend_from_slice(reference.commit.as_bytes());
        bytes.push(b'\n');
    }
    FileRevision::from_bytes(&bytes).to_string()
}

enum CacheRead {
    Hit(CacheFile),
    Invalid,
}

fn read_cache(path: &Path) -> Result<CacheRead, std::io::Error> {
    let metadata = fs::symlink_metadata(path)?;
    if !metadata.is_file() || metadata.len() > MAX_CACHE_BYTES as u64 {
        return Ok(CacheRead::Invalid);
    }
    let bytes = fs::read(path)?;
    if bytes.len() > MAX_CACHE_BYTES {
        return Ok(CacheRead::Invalid);
    }
    match serde_json::from_slice::<CacheFile>(&bytes) {
        Ok(cache) => Ok(CacheRead::Hit(cache)),
        Err(_) => Ok(CacheRead::Invalid),
    }
}

fn valid_cached_commits(commits: &[GitCommit], max_commits: usize) -> bool {
    if commits.len() > max_commits {
        return false;
    }
    commits.iter().all(|commit| {
        !commit.sha.is_empty()
            && commit.sha.len() <= 128
            && !commit.short_sha.is_empty()
            && commit.short_sha.len() <= 64
            && commit.subject.chars().count() <= MAX_SUBJECT_CHARS
            && commit.message.len() <= MAX_MESSAGE_BYTES
            && !commit.subject.chars().any(char::is_control)
            && commit
                .message
                .chars()
                .all(|character| character == '\n' || !character.is_control())
    })
}

fn encode_cache(cache: &CacheFile) -> Result<Vec<u8>, CliError> {
    let mut bytes = serde_json::to_vec(cache)
        .map_err(|error| CliError::io(format!("cannot encode git link cache: {error}")))?;
    bytes.push(b'\n');
    Ok(bytes)
}

fn write_cache(path: &Path, bytes: &[u8]) -> Result<(), CliError> {
    let file_name = path
        .file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "cache".into());
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or_default();
    let sequence = NEXT_CACHE_TEMP.fetch_add(1, Ordering::Relaxed);
    let temporary = path.with_file_name(format!(
        ".{file_name}.tmp-{}-{nonce}-{sequence}",
        std::process::id()
    ));
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let write_result = (|| -> std::io::Result<()> {
        let mut file = options.open(&temporary)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        Ok(())
    })();
    if let Err(error) = write_result {
        let _ = fs::remove_file(&temporary);
        return Err(CliError::io(format!(
            "cannot write git link cache {}: {error}",
            temporary.display()
        )));
    }
    fs::rename(&temporary, path).map_err(|error| {
        let _ = fs::remove_file(&temporary);
        CliError::io(format!(
            "cannot replace git link cache {}: {error}",
            path.display()
        ))
    })
}

pub fn write_human(
    writer: &mut impl std::io::Write,
    report: &GitLinksReport,
) -> Result<(), CliError> {
    let write_err = |error| CliError::io(format!("cannot write git link output: {error}"));
    let head = match (
        &report.repository.head.branch,
        &report.repository.head.commit,
    ) {
        (Some(branch), Some(commit)) => format!("{branch} @ {}", &commit[..commit.len().min(12)]),
        (None, Some(commit)) => format!("detached @ {}", &commit[..commit.len().min(12)]),
        (Some(branch), None) => format!("{branch} (unborn)"),
        (None, None) => "unborn".into(),
    };
    writeln!(
        writer,
        "Repository: {} ({head}; {} branches, {} tags)",
        report.repository.path, report.repository.branch_count, report.repository.tag_count
    )
    .map_err(write_err)?;
    match (report.cache.mode, &report.cache.path, report.cache.reason) {
        ("disabled", _, _) => writeln!(writer, "Cache: disabled").map_err(write_err)?,
        (mode, Some(path), Some(reason)) => {
            writeln!(writer, "Cache: {mode} ({reason}) {path}").map_err(write_err)?
        }
        (mode, Some(path), None) => writeln!(writer, "Cache: {mode} {path}").map_err(write_err)?,
        (mode, None, _) => writeln!(writer, "Cache: {mode}").map_err(write_err)?,
    }
    if let Some(lookup) = &report.lookup {
        writeln!(writer, "Lookup: {} ({})", lookup.selector, lookup.status).map_err(write_err)?;
    }
    writeln!(writer, "Links ({}):", report.links.len()).map_err(write_err)?;
    for link in &report.links {
        let ident = link
            .target
            .exp_key
            .as_deref()
            .or(link.target.node_id.as_deref())
            .unwrap_or("-");
        let intent = link
            .intent
            .as_deref()
            .map(|intent| format!(" [{intent}]"))
            .unwrap_or_default();
        writeln!(
            writer,
            "  {} {} {} -> {} {} ({}){}",
            link.kind,
            link.reference,
            link.short_commit,
            ident,
            link.target.title,
            format_args!("{}:{}", link.target.path, link.target.line),
            intent
        )
        .map_err(write_err)?;
    }
    writeln!(writer, "Diagnostics ({}):", report.diagnostics.len()).map_err(write_err)?;
    for diagnostic in &report.diagnostics {
        writeln!(writer, "  {}: {}", diagnostic.code, diagnostic.message).map_err(write_err)?;
        for target in &diagnostic.matches {
            let ident = target
                .exp_key
                .as_deref()
                .or(target.node_id.as_deref())
                .unwrap_or("-");
            writeln!(
                writer,
                "    {} {} ({})",
                ident,
                target.title,
                format_args!("{}:{}", target.path, target.line)
            )
            .map_err(write_err)?;
        }
    }
    if report.scan.truncated {
        writeln!(
            writer,
            "Output or scan truncated; see CLI reference for limits."
        )
        .map_err(write_err)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_cache_uses_private_atomic_temp_files_and_file_revision_fingerprints() {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let dir = std::env::temp_dir().join(format!(
            "exp-git-links-cache-{}-{nonce}",
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        let cache = dir.join("links.json");

        write_cache(&cache, b"{\"v\":1}\n").unwrap();
        write_cache(&cache, b"{\"v\":2}\n").unwrap();
        assert_eq!(fs::read(&cache).unwrap(), b"{\"v\":2}\n");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::symlink_metadata(&cache).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }
        let entries: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .map(|entry| entry.unwrap().file_name())
            .collect();
        assert_eq!(entries.len(), 1);

        let head = HeadInfo {
            branch: Some("master".into()),
            commit: Some("0123456789abcdef".into()),
            detached: false,
            unborn: false,
        };
        let refs = RefSnapshot {
            refs: Vec::new(),
            truncated: false,
            empty: false,
            non_utf8: 0,
        };
        let fp1 = cache_fingerprint(Path::new("/repo"), &head, &refs, 100);
        let fp2 = cache_fingerprint(Path::new("/repo"), &head, &refs, 101);
        assert!(exponential_commands::is_full_revision(&fp1), "{fp1}");
        assert_ne!(fp1, fp2);

        let _ = fs::remove_dir_all(&dir);
    }
}
