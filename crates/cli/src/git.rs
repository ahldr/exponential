use std::{
    collections::HashSet,
    fs,
    io::Read,
    path::{Path, PathBuf},
    process::{Command, Stdio},
};

use serde::{Deserialize, Serialize};

use crate::exit::CliError;

pub const DEFAULT_MAX_COMMITS: usize = 500;
pub const MAX_COMMITS_LIMIT: usize = 2000;
pub const MAX_REFS: usize = 2000;
pub const MAX_SUBJECT_CHARS: usize = 512;
pub const MAX_MESSAGE_BYTES: usize = 8192;
const MAX_SMALL_OUTPUT_BYTES: usize = 256 * 1024;
const MAX_REFS_OUTPUT_BYTES: usize = 4 * 1024 * 1024;
const MAX_LOG_OUTPUT_BYTES: usize = 16 * 1024 * 1024;
const MAX_STDERR_BYTES: usize = 64 * 1024;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum RefKind {
    Branch,
    Tag,
}

impl RefKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Branch => "branch",
            Self::Tag => "tag",
        }
    }
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct HeadInfo {
    pub branch: Option<String>,
    pub commit: Option<String>,
    pub detached: bool,
    pub unborn: bool,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct GitRef {
    pub kind: RefKind,
    pub name: String,
    pub commit: String,
    pub timestamp: Option<i64>,
    pub subject: String,
}

#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
pub struct GitCommit {
    pub sha: String,
    pub short_sha: String,
    pub timestamp: Option<i64>,
    pub subject: String,
    pub message: String,
}

#[derive(Clone, Debug)]
pub struct RefSnapshot {
    pub refs: Vec<GitRef>,
    pub truncated: bool,
    pub non_utf8: usize,
    pub empty: bool,
}

#[derive(Clone, Debug)]
pub struct CommitSnapshot {
    pub commits: Vec<GitCommit>,
    pub truncated: bool,
    pub non_utf8: usize,
}

pub struct Repo {
    root: PathBuf,
    containment: Vec<PathBuf>,
}

impl Repo {
    pub fn open(path: &Path) -> Result<Self, CliError> {
        let metadata = fs::metadata(path).map_err(|error| {
            CliError::io(format!(
                "cannot inspect repository {}: {error}",
                path.display()
            ))
        })?;
        if !metadata.is_dir() {
            return Err(CliError::validation(format!(
                "repository path is not a directory: {}",
                path.display()
            )));
        }
        let root = fs::canonicalize(path).map_err(|error| {
            CliError::io(format!(
                "cannot resolve repository {}: {error}",
                path.display()
            ))
        })?;
        let probe = run_git_at(&root, &["rev-parse", "--git-dir"], MAX_SMALL_OUTPUT_BYTES)?;
        if !probe.success {
            return Err(CliError::validation(format!(
                "not a local Git repository: {} ({})",
                path.display(),
                probe.stderr.trim()
            )));
        }
        let bare_output = run_git_at(
            &root,
            &["rev-parse", "--is-bare-repository"],
            MAX_SMALL_OUTPUT_BYTES,
        )?;
        if !bare_output.success {
            return Err(git_failure("inspect repository type", &bare_output));
        }
        let bare = String::from_utf8_lossy(&bare_output.stdout).trim() == "true";
        let inside_output = run_git_at(
            &root,
            &["rev-parse", "--is-inside-work-tree"],
            MAX_SMALL_OUTPUT_BYTES,
        )?;
        if !inside_output.success {
            return Err(git_failure("inspect worktree state", &inside_output));
        }
        let inside_worktree = String::from_utf8_lossy(&inside_output.stdout).trim() == "true";
        let mut containment = vec![root.clone()];
        if !bare && inside_worktree {
            let worktree = run_git_at(
                &root,
                &["rev-parse", "--show-toplevel"],
                MAX_SMALL_OUTPUT_BYTES,
            )?;
            if !worktree.success {
                return Err(git_failure("resolve worktree root", &worktree));
            }
            containment.push(resolve_git_path(&root, &worktree.stdout, "worktree root")?);
        }
        let git_dir = run_git_at(
            &root,
            &["rev-parse", "--absolute-git-dir"],
            MAX_SMALL_OUTPUT_BYTES,
        )?;
        if !git_dir.success {
            return Err(git_failure("resolve git directory", &git_dir));
        }
        containment.push(resolve_git_path(&root, &git_dir.stdout, "git directory")?);
        let common_dir = run_git_at(
            &root,
            &["rev-parse", "--path-format=absolute", "--git-common-dir"],
            MAX_SMALL_OUTPUT_BYTES,
        )?;
        if !common_dir.success {
            return Err(git_failure("resolve common git directory", &common_dir));
        }
        containment.push(resolve_git_path(
            &root,
            &common_dir.stdout,
            "common git directory",
        )?);
        let worktrees = run_git_at(
            &root,
            &["worktree", "list", "--porcelain"],
            MAX_SMALL_OUTPUT_BYTES,
        )?;
        if worktrees.success {
            for line in String::from_utf8_lossy(&worktrees.stdout).lines() {
                if let Some(path) = line.strip_prefix("worktree ")
                    && !path.is_empty()
                    && let Ok(path) = fs::canonicalize(path)
                {
                    containment.push(path);
                }
            }
        }
        containment.sort();
        containment.dedup();
        Ok(Self { root, containment })
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn contains_path(&self, path: &Path) -> bool {
        self.containment.iter().any(|root| path.starts_with(root))
    }

    pub fn head(&self) -> Result<HeadInfo, CliError> {
        let symbolic = run_git_at(
            &self.root,
            &["symbolic-ref", "--quiet", "--short", "HEAD"],
            MAX_SMALL_OUTPUT_BYTES,
        )?;
        let branch = if symbolic.success {
            let value = String::from_utf8_lossy(&symbolic.stdout).trim().to_owned();
            (!value.is_empty()).then_some(value)
        } else {
            None
        };
        let resolved = run_git_at(
            &self.root,
            &["rev-parse", "--verify", "--quiet", "HEAD^{commit}"],
            MAX_SMALL_OUTPUT_BYTES,
        )?;
        let commit = if resolved.success {
            let value = String::from_utf8_lossy(&resolved.stdout).trim().to_owned();
            (!value.is_empty()).then_some(value)
        } else {
            None
        };
        let detached = commit.is_some() && branch.is_none();
        let unborn = commit.is_none();
        Ok(HeadInfo {
            branch,
            detached,
            unborn,
            commit,
        })
    }

    pub fn refs(&self) -> Result<RefSnapshot, CliError> {
        let count = (MAX_REFS + 1).to_string();
        let format = "%(refname)%00%(objectname)%00%(*objectname)%00%(objecttype)%00%(*objecttype)%00%(committerdate:unix)%00%(subject)";
        let output = run_git_at(
            &self.root,
            &[
                "for-each-ref",
                "--count",
                &count,
                &format!("--format={format}"),
                "refs/heads",
                "refs/tags",
            ],
            MAX_REFS_OUTPUT_BYTES,
        )?;
        if !output.success {
            return Err(git_failure("list refs", &output));
        }
        let mut refs = Vec::new();
        let mut non_utf8 = 0usize;
        for line in output.stdout.split(|byte| *byte == b'\n') {
            if line.is_empty() {
                continue;
            }
            let mut fields = line.split(|byte| *byte == 0);
            let (
                Some(refname),
                Some(object),
                Some(peeled),
                Some(object_type),
                Some(peeled_type),
                Some(date),
                Some(subject),
            ) = (
                fields.next(),
                fields.next(),
                fields.next(),
                fields.next(),
                fields.next(),
                fields.next(),
                fields.next(),
            )
            else {
                continue;
            };
            if fields.next().is_some() {
                continue;
            }
            let mut invalid_utf8 = false;
            let refname_text = decode_bytes(refname, &mut invalid_utf8);
            let subject_text = sanitize_subject(&decode_bytes(subject, &mut invalid_utf8));
            let object_type_text = decode_bytes(object_type, &mut invalid_utf8);
            let peeled_type_text = decode_bytes(peeled_type, &mut invalid_utf8);
            let commit = if object_type_text == "commit" {
                decode_bytes(object, &mut invalid_utf8)
            } else if object_type_text == "tag" && peeled_type_text == "commit" {
                decode_bytes(peeled, &mut invalid_utf8)
            } else {
                continue;
            };
            let (kind, name) = if let Some(name) = refname_text.strip_prefix("refs/heads/") {
                (RefKind::Branch, name)
            } else if let Some(name) = refname_text.strip_prefix("refs/tags/") {
                (RefKind::Tag, name)
            } else {
                continue;
            };
            if name.is_empty() || commit.is_empty() {
                continue;
            }
            let timestamp = decode_bytes(date, &mut invalid_utf8)
                .trim()
                .parse::<i64>()
                .ok();
            if invalid_utf8 {
                non_utf8 += 1;
            }
            refs.push(GitRef {
                kind,
                name: name.to_owned(),
                commit,
                timestamp,
                subject: truncate_chars(&subject_text, MAX_SUBJECT_CHARS),
            });
        }
        let refs_truncated = output.truncated || refs.len() > MAX_REFS;
        if refs.len() > MAX_REFS {
            refs.truncate(MAX_REFS);
        }
        let empty = refs.is_empty() && !refs_truncated;
        refs.sort_by(|left, right| {
            left.kind
                .as_str()
                .cmp(right.kind.as_str())
                .then_with(|| left.name.cmp(&right.name))
                .then_with(|| left.commit.cmp(&right.commit))
        });
        Ok(RefSnapshot {
            refs,
            truncated: refs_truncated,
            non_utf8,
            empty,
        })
    }

    pub fn commits(
        &self,
        max_commits: usize,
        head: &HeadInfo,
        refs: &RefSnapshot,
    ) -> Result<CommitSnapshot, CliError> {
        if head.commit.is_none() && refs.empty {
            return Ok(CommitSnapshot {
                commits: Vec::new(),
                truncated: false,
                non_utf8: 0,
            });
        }
        let requested = max_commits.saturating_add(1).to_string();
        let format = "--format=%H%x1f%h%x1f%at%x1f%s%x1f%B";
        let mut seen = HashSet::new();
        let mut revisions = Vec::new();
        if let Some(commit) = &head.commit
            && seen.insert(commit.as_str())
        {
            revisions.push(commit.as_str());
        }
        for reference in &refs.refs {
            if seen.insert(reference.commit.as_str()) {
                revisions.push(reference.commit.as_str());
            }
        }
        if revisions.is_empty() {
            return Ok(CommitSnapshot {
                commits: Vec::new(),
                truncated: false,
                non_utf8: 0,
            });
        }
        let mut args = vec![
            "log",
            "--no-color",
            "--no-show-signature",
            "--date-order",
            "-z",
            "--max-count",
            &requested,
            format,
        ];
        args.extend(revisions);
        let output = run_git_at(&self.root, &args, MAX_LOG_OUTPUT_BYTES)?;
        if !output.success {
            return Err(git_failure("read commits", &output));
        }
        let mut commits = Vec::new();
        let mut non_utf8 = 0usize;
        for record in output.stdout.split(|byte| *byte == 0) {
            if record.is_empty() {
                continue;
            }
            let mut fields = record.splitn(5, |byte| *byte == 0x1f);
            let (Some(sha), Some(short_sha), Some(date), Some(subject), Some(message)) = (
                fields.next(),
                fields.next(),
                fields.next(),
                fields.next(),
                fields.next(),
            ) else {
                continue;
            };
            let mut invalid_utf8 = false;
            let sha = decode_bytes(sha, &mut invalid_utf8);
            let short_sha = decode_bytes(short_sha, &mut invalid_utf8);
            if sha.is_empty() || short_sha.is_empty() {
                continue;
            }
            let timestamp = decode_bytes(date, &mut invalid_utf8)
                .trim()
                .parse::<i64>()
                .ok();
            let subject = sanitize_subject(&decode_bytes(subject, &mut invalid_utf8));
            let message = sanitize_message(&decode_bytes(message, &mut invalid_utf8));
            if invalid_utf8 {
                non_utf8 += 1;
            }
            commits.push(GitCommit {
                sha,
                short_sha,
                timestamp,
                subject: truncate_chars(&subject, MAX_SUBJECT_CHARS),
                message: truncate_bytes(&message, MAX_MESSAGE_BYTES),
            });
        }
        let mut truncated = output.truncated;
        if commits.len() > max_commits {
            commits.truncate(max_commits);
            truncated = true;
        }
        Ok(CommitSnapshot {
            commits,
            truncated,
            non_utf8,
        })
    }

    pub fn branch_exists(&self, branch: &str) -> Result<bool, CliError> {
        let expected = format!("refs/heads/{branch}");
        let output = run_git_at(
            &self.root,
            &["for-each-ref", "--format=%(refname)", &expected],
            MAX_SMALL_OUTPUT_BYTES,
        )?;
        if !output.success {
            return Err(git_failure("inspect local branches", &output));
        }
        Ok(output
            .stdout
            .split(|byte| *byte == b'\n')
            .any(|line| line == expected.as_bytes()))
    }
}

struct GitOutput {
    stdout: Vec<u8>,
    stderr: String,
    success: bool,
    truncated: bool,
}

fn run_git_at(root: &Path, args: &[&str], max_stdout: usize) -> Result<GitOutput, CliError> {
    let mut command = Command::new("git");
    command
        .env_clear()
        .arg("--no-optional-locks")
        .arg("-c")
        .arg("maintenance.auto=false")
        .arg("-c")
        .arg("gc.auto=0")
        .arg("-C")
        .arg(root)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("GIT_OPTIONAL_LOCKS", "0")
        .env("GIT_PAGER", "cat")
        .env("PAGER", "cat")
        .env("LC_ALL", "C")
        .env("GIT_ALLOW_PROTOCOL", "")
        .env("GIT_NO_LAZY_FETCH", "1")
        .env("GIT_CONFIG_NOSYSTEM", "1");
    if let Some(path) = std::env::var_os("PATH") {
        command.env("PATH", path);
    }
    run_bounded_command(command, root, max_stdout)
}

fn run_bounded_command(
    mut command: Command,
    root: &Path,
    max_stdout: usize,
) -> Result<GitOutput, CliError> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command.spawn().map_err(|error| {
        CliError::io(format!(
            "cannot run local git for {}: {error}",
            root.display()
        ))
    })?;
    let (read_result, stdout, stderr, status_result, truncated) = std::thread::scope(|scope| {
        let stderr_reader = child
            .stderr
            .take()
            .map(|pipe| scope.spawn(move || read_bounded_stderr(pipe, MAX_STDERR_BYTES)));
        let mut stdout = Vec::new();
        let read_result = match child.stdout.take() {
            Some(mut pipe) => pipe
                .by_ref()
                .take((max_stdout as u64).saturating_add(1))
                .read_to_end(&mut stdout),
            None => Ok(0),
        };
        let truncated = stdout.len() > max_stdout;
        if truncated {
            stdout.truncate(max_stdout);
        }
        if truncated || read_result.is_err() {
            let _ = child.kill();
        }
        let status_result = child.wait();
        if status_result.is_err() {
            let _ = child.kill();
            let _ = child.wait();
        }
        let stderr = stderr_reader
            .map(|handle| handle.join().unwrap_or_default())
            .unwrap_or_default();
        (read_result, stdout, stderr, status_result, truncated)
    });
    read_result.map_err(|error| CliError::io(format!("cannot read git output: {error}")))?;
    let status =
        status_result.map_err(|error| CliError::io(format!("cannot wait for git: {error}")))?;
    Ok(GitOutput {
        stdout,
        stderr: String::from_utf8_lossy(&stderr).trim().to_owned(),
        success: status.success() || truncated,
        truncated,
    })
}

fn read_bounded_stderr(mut pipe: impl Read, limit: usize) -> Vec<u8> {
    let mut kept = Vec::new();
    let mut buffer = [0u8; 8192];
    loop {
        match pipe.read(&mut buffer) {
            Ok(0) => break,
            Ok(read) => {
                let remaining = limit.saturating_sub(kept.len());
                if remaining > 0 {
                    kept.extend_from_slice(&buffer[..remaining.min(read)]);
                }
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(_) => break,
        }
    }
    kept
}

fn git_failure(action: &str, output: &GitOutput) -> CliError {
    CliError::io(format!(
        "local git could not {action}: {}",
        if output.stderr.is_empty() {
            "command failed"
        } else {
            &output.stderr
        }
    ))
}

fn resolve_git_path(root: &Path, raw: &[u8], label: &str) -> Result<PathBuf, CliError> {
    let text = String::from_utf8_lossy(raw).trim().to_owned();
    if text.is_empty() {
        return Err(CliError::io(format!("local git returned an empty {label}")));
    }
    let path = PathBuf::from(text);
    let path = if path.is_absolute() {
        path
    } else {
        root.join(path)
    };
    fs::canonicalize(&path).map_err(|error| {
        CliError::io(format!(
            "cannot resolve local git {label} {}: {error}",
            path.display()
        ))
    })
}

fn sanitize_subject(value: &str) -> String {
    value
        .chars()
        .map(|character| {
            if character.is_control() {
                ' '
            } else {
                character
            }
        })
        .collect()
}

fn sanitize_message(value: &str) -> String {
    let mut sanitized = String::with_capacity(value.len());
    for character in value.chars() {
        if matches!(character, '\n' | '\r') {
            sanitized.push('\n');
        } else if character.is_control() {
            sanitized.push(' ');
        } else {
            sanitized.push(character);
        }
    }
    sanitized
}

fn decode_bytes(raw: &[u8], invalid_utf8: &mut bool) -> String {
    match std::str::from_utf8(raw) {
        Ok(value) => value.to_owned(),
        Err(_) => {
            *invalid_utf8 = true;
            String::from_utf8_lossy(raw).into_owned()
        }
    }
}

pub fn truncate_chars(value: &str, max_chars: usize) -> String {
    if value.chars().count() <= max_chars {
        return value.to_owned();
    }
    value.chars().take(max_chars).collect()
}

pub fn truncate_bytes(value: &str, max_bytes: usize) -> String {
    if value.len() <= max_bytes {
        return value.to_owned();
    }
    let mut end = max_bytes;
    while end > 0 && !value.is_char_boundary(end) {
        end -= 1;
    }
    value[..end].to_owned()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{sync::mpsc, time::Duration};

    #[test]
    fn drains_large_stderr_and_truncates_large_stdout_without_deadlock() {
        let (done, waited) = mpsc::channel();
        let worker = std::thread::spawn(move || {
            let mut command = Command::new("/bin/sh");
            command.args([
                "-c",
                "i=0; while [ $i -lt 4096 ]; do printf 'eeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee' >&2; i=$((i+1)); done; i=0; while [ $i -lt 1024 ]; do printf 'oooooooooooooooooooooooooooooooooooooooooooooooooooooooooooooooo'; i=$((i+1)); done",
            ]);
            let _ = done.send(run_bounded_command(command, Path::new("."), 4096));
        });
        let output = waited
            .recv_timeout(Duration::from_secs(10))
            .expect("bounded command did not finish within watchdog timeout")
            .unwrap();
        worker.join().unwrap();
        assert!(output.truncated);
        assert_eq!(output.stdout.len(), 4096);
        assert!(output.stdout.iter().all(|&byte| byte == b'o'));
        assert_eq!(output.stderr.len(), MAX_STDERR_BYTES);
        assert!(output.stderr.bytes().all(|byte| byte == b'e'));
    }
}
