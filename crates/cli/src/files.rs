use std::{
    fs,
    io::Write,
    path::{Component, Path, PathBuf},
};

use serde::Serialize;

use crate::exit::CliError;

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FilesRequest {
    pub vault: PathBuf,
    pub excludes: Vec<PathBuf>,
}

impl FilesRequest {
    pub fn vault_display(&self) -> String {
        self.vault.display().to_string()
    }

    pub fn excludes_display(&self) -> Vec<String> {
        self.excludes
            .iter()
            .map(|path| path.display().to_string())
            .collect()
    }
}

#[derive(Debug, Eq, PartialEq, Serialize)]
pub struct FilesReport {
    pub vault: String,
    pub excludes: Vec<String>,
    pub files: Vec<String>,
}

pub fn is_excluded(relative: &Path, excludes: &[PathBuf]) -> bool {
    excludes.iter().any(|exclude| relative.starts_with(exclude))
}

pub fn ensure_not_excluded(relative: &Path, excludes: &[PathBuf]) -> Result<(), CliError> {
    if is_excluded(relative, excludes) {
        return Err(CliError::validation(format!(
            "path is excluded from the vault: {}",
            relative.display()
        )));
    }
    Ok(())
}

pub fn normalize_exclude(path: PathBuf) -> Result<PathBuf, CliError> {
    if path.is_absolute()
        || path
            .components()
            .any(|component| component == Component::ParentDir)
    {
        return Err(CliError::validation(format!(
            "exclusion must be a relative path inside the vault: {}",
            path.display()
        )));
    }
    Ok(path.strip_prefix(".").unwrap_or(&path).to_owned())
}

pub fn discover_vault(request: &FilesRequest) -> Result<Vec<PathBuf>, CliError> {
    discover_vault_matching(request, false)
}

pub fn discover_diagnostic_files(request: &FilesRequest) -> Result<Vec<PathBuf>, CliError> {
    discover_vault_matching(request, true)
}

fn discover_vault_matching(
    request: &FilesRequest,
    include_conflict_copies: bool,
) -> Result<Vec<PathBuf>, CliError> {
    let metadata = fs::symlink_metadata(&request.vault).map_err(|error| {
        CliError::io(format!(
            "cannot inspect vault {}: {error}",
            request.vault.display()
        ))
    })?;
    if !metadata.is_dir() {
        return Err(CliError::io(format!(
            "vault {} is not a directory",
            request.vault.display()
        )));
    }

    discover(&request.vault, &request.excludes, include_conflict_copies)
}

pub fn run(request: &FilesRequest) -> Result<FilesReport, CliError> {
    let files = discover_vault(request)?;
    Ok(FilesReport {
        vault: request.vault_display(),
        excludes: request.excludes_display(),
        files: files
            .into_iter()
            .map(|path| path.display().to_string())
            .collect(),
    })
}

pub fn write_human(writer: &mut impl Write, report: &FilesReport) -> Result<(), CliError> {
    for file in &report.files {
        writeln!(writer, "{file}")
            .map_err(|error| CliError::io(format!("cannot list files: {error}")))?;
    }
    Ok(())
}

fn discover(
    root: &Path,
    excludes: &[PathBuf],
    include_conflict_copies: bool,
) -> Result<Vec<PathBuf>, CliError> {
    let mut pending = vec![PathBuf::new()];
    let mut files = Vec::new();
    while let Some(parent) = pending.pop() {
        let directory = root.join(&parent);
        let entries = fs::read_dir(&directory).map_err(|error| {
            CliError::io(format!(
                "cannot read directory {}: {error}",
                directory.display()
            ))
        })?;
        for entry in entries {
            let entry = entry.map_err(|error| {
                CliError::io(format!(
                    "cannot read entry in {}: {error}",
                    directory.display()
                ))
            })?;
            let name = entry.file_name();
            let relative = parent.join(&name);
            if name == ".git" || is_excluded(&relative, excludes) {
                continue;
            }
            let kind = entry.file_type().map_err(|error| {
                CliError::io(format!(
                    "cannot inspect {}: {error}",
                    entry.path().display()
                ))
            })?;
            if kind.is_dir() {
                pending.push(relative);
            } else if kind.is_file()
                && (relative.extension().is_some_and(|ext| ext == "org")
                    || (include_conflict_copies
                        && exponential_org::is_syncthing_conflict_copy(
                            &relative.to_string_lossy(),
                        )))
            {
                files.push(relative);
            }
        }
    }
    files.sort();
    Ok(files)
}
