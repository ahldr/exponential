use std::path::PathBuf;

use serde::Serialize;

use crate::{
    exit::CliError, files::FilesRequest, git::Repo, git_links::LinkTarget, vault::LoadedVault,
};

const MAX_SELECTOR_BYTES: usize = 256;
const MAX_IDENTIFIER_BYTES: usize = 128;
const MAX_SLUG_BYTES: usize = 64;
const MAX_TITLE_SLUG_BYTES: usize = 48;
const MAX_BRANCH_BYTES: usize = 255;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CopyBranchRequest {
    pub files: FilesRequest,
    pub selector: String,
    pub slug: Option<String>,
    pub repo: Option<PathBuf>,
}

#[derive(Clone, Debug, Serialize)]
pub struct CopyBranchReport {
    pub vault: String,
    pub excludes: Vec<String>,
    pub branch: String,
    pub identifier: String,
    pub identifier_source: &'static str,
    pub slug: String,
    pub task: LinkTarget,
}

pub fn run_copy_branch(request: &CopyBranchRequest) -> Result<CopyBranchReport, CliError> {
    validate_selector(&request.selector)?;
    let vault = LoadedVault::open(&request.files)?;
    let node = vault.resolve_node(&request.selector)?;
    let (identifier, identifier_source) =
        match node.exp_key.as_deref().filter(|key| !key.is_empty()) {
            Some(key) => (key.to_owned(), "exp_key"),
            None => (
                node.id
                    .clone()
                    .ok_or_else(|| CliError::validation("target has neither EXP_KEY nor ID"))?,
                "id",
            ),
        };
    validate_identifier(&identifier, identifier_source)?;
    let slug = match request.slug.as_deref() {
        Some(slug) => validate_explicit_slug(slug)?,
        None => derive_slug(&node.title),
    };
    let branch = format!("{identifier}-{slug}");
    validate_branch_name(&branch)?;
    if let Some(repo_path) = &request.repo {
        let repo = Repo::open(repo_path)?;
        if repo.branch_exists(&branch)? {
            return Err(CliError::conflict(format!(
                "local branch already exists: {branch}"
            )));
        }
    }
    let line = vault.line_number(&node.path, node.byte_start);
    Ok(CopyBranchReport {
        vault: request.files.vault_display(),
        excludes: request.files.excludes_display(),
        branch,
        identifier,
        identifier_source,
        slug,
        task: LinkTarget {
            node_id: node.id,
            exp_key: node.exp_key,
            path: node.path,
            line,
            title: node.title,
        },
    })
}

pub fn write_human(
    writer: &mut impl std::io::Write,
    report: &CopyBranchReport,
) -> Result<(), CliError> {
    writeln!(writer, "{}", report.branch)
        .map_err(|error| CliError::io(format!("cannot write branch name: {error}")))
}

fn validate_selector(value: &str) -> Result<(), CliError> {
    if value.is_empty() || value.len() > MAX_SELECTOR_BYTES {
        return Err(CliError::validation(format!(
            "selector must be 1–{MAX_SELECTOR_BYTES} UTF-8 bytes"
        )));
    }
    if value.trim() != value {
        return Err(CliError::validation("selector must be trimmed"));
    }
    if value.chars().any(char::is_control) {
        return Err(CliError::validation(
            "selector must not contain control characters",
        ));
    }
    Ok(())
}

fn validate_identifier(value: &str, source: &str) -> Result<(), CliError> {
    if value.is_empty() || value.len() > MAX_IDENTIFIER_BYTES {
        return Err(CliError::validation(format!(
            "{source} must be 1–{MAX_IDENTIFIER_BYTES} UTF-8 bytes"
        )));
    }
    if !valid_branch_component(value) {
        return Err(CliError::validation(format!(
            "task {source} cannot form a Git branch name: {value:?}"
        )));
    }
    Ok(())
}

fn validate_explicit_slug(value: &str) -> Result<String, CliError> {
    if value.is_empty() || value.len() > MAX_SLUG_BYTES {
        return Err(CliError::validation(format!(
            "slug must be 1–{MAX_SLUG_BYTES} UTF-8 bytes"
        )));
    }
    if value.trim() != value {
        return Err(CliError::validation("slug must be trimmed"));
    }
    if !valid_branch_component(value) {
        return Err(CliError::validation(format!(
            "slug is not a safe branch component: {value:?}"
        )));
    }
    Ok(value.to_owned())
}

fn valid_branch_component(value: &str) -> bool {
    let bytes = value.as_bytes();
    let Some(first) = bytes.first() else {
        return false;
    };
    let Some(last) = bytes.last() else {
        return false;
    };
    first.is_ascii_alphanumeric()
        && last.is_ascii_alphanumeric()
        && !value.contains("..")
        && !value.contains("@{")
        && bytes
            .iter()
            .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.'))
}

fn derive_slug(title: &str) -> String {
    let mut slug = String::new();
    let mut pending_separator = false;
    for character in title.chars() {
        if character.is_ascii_alphanumeric() {
            if slug.len() >= MAX_TITLE_SLUG_BYTES {
                break;
            }
            if pending_separator && !slug.is_empty() {
                if slug.len() + 1 >= MAX_TITLE_SLUG_BYTES {
                    break;
                }
                slug.push('-');
            }
            pending_separator = false;
            slug.push(character.to_ascii_lowercase());
        } else {
            pending_separator = true;
        }
    }
    while slug.ends_with('-') {
        slug.pop();
    }
    if slug.len() > MAX_TITLE_SLUG_BYTES {
        slug.truncate(MAX_TITLE_SLUG_BYTES);
        while slug.ends_with('-') {
            slug.pop();
        }
    }
    if slug.is_empty() { "task".into() } else { slug }
}

fn validate_branch_name(branch: &str) -> Result<(), CliError> {
    if branch.is_empty() || branch.len() > MAX_BRANCH_BYTES {
        return Err(CliError::validation(format!(
            "branch name must be 1–{MAX_BRANCH_BYTES} UTF-8 bytes"
        )));
    }
    if branch.starts_with('-')
        || branch.ends_with('.')
        || branch.ends_with(".lock")
        || branch.contains("..")
        || branch.contains("@{")
        || branch == "@"
        || branch.chars().any(|character| {
            !character.is_ascii_graphic()
                || matches!(character, '~' | '^' | ':' | '?' | '*' | '[' | '\\' | '/')
        })
    {
        return Err(CliError::validation(format!(
            "invalid Git branch name: {branch:?}"
        )));
    }
    Ok(())
}
