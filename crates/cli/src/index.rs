use std::{
    fs,
    io::{self, Write},
    path::{Path, PathBuf},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use exponential_index::Index;
use serde::Serialize;

use crate::{
    exit::CliError,
    files::{self, FilesRequest},
    output::OutputFormat,
};

static NEXT_TEMP: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct IndexRebuildRequest {
    pub files: FilesRequest,
    pub index: PathBuf,
}

#[derive(Serialize)]
pub struct IndexRebuildReport {
    vault: String,
    excludes: Vec<String>,
    index: String,
    files: usize,
    nodes: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    backup_leftover: Option<String>,
}

pub fn rebuild(request: &IndexRebuildRequest) -> Result<IndexRebuildReport, CliError> {
    let vault = fs::canonicalize(&request.files.vault).map_err(|error| {
        CliError::io(format!(
            "cannot resolve vault {}: {error}",
            request.files.vault.display()
        ))
    })?;
    if !vault.is_dir() {
        return Err(CliError::io(format!(
            "vault {} is not a directory",
            request.files.vault.display()
        )));
    }
    let requested_name = request
        .index
        .file_name()
        .ok_or_else(|| CliError::validation("index path must name a file"))?;
    let parent = request
        .index
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let canonical_parent = fs::canonicalize(parent).map_err(|error| {
        CliError::io(format!(
            "cannot resolve index directory {}: {error}",
            parent.display()
        ))
    })?;
    if !canonical_parent.is_dir() {
        return Err(CliError::validation(format!(
            "index directory is not a directory: {}",
            parent.display()
        )));
    }
    if canonical_parent.starts_with(&vault) {
        return Err(CliError::validation("index path must be outside the vault"));
    }
    let target = canonical_parent.join(requested_name);
    if let Ok(metadata) = fs::symlink_metadata(&target)
        && !metadata.file_type().is_file()
    {
        return Err(CliError::validation(format!(
            "index path must be a regular file: {}",
            target.display()
        )));
    }

    let paths = files::discover_vault(&request.files)?;
    let mut loaded = Vec::with_capacity(paths.len());
    for relative in paths {
        let relative_text = relative.to_str().ok_or_else(|| {
            CliError::io(format!(
                "non-UTF-8 path inside vault: {}",
                relative.display()
            ))
        })?;
        let full = vault.join(&relative);
        let source = fs::read_to_string(&full)
            .map_err(|error| CliError::io(format!("cannot read {}: {error}", full.display())))?;
        loaded.push((relative_text.replace('\\', "/"), source));
    }
    let nonce = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    let sequence = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
    let temp = canonical_parent.join(format!(
        ".exp-index-{}-{nonce}-{sequence}.tmp",
        std::process::id()
    ));
    let result = rebuild_temp(&temp, &target, &loaded);
    if result.is_err() {
        let _ = fs::remove_file(&temp);
        for suffix in ["-journal", "-wal", "-shm"] {
            let mut sidecar = temp.as_os_str().to_os_string();
            sidecar.push(suffix);
            let _ = fs::remove_file(PathBuf::from(sidecar));
        }
    }
    let (nodes, backup_leftover) = result?;
    Ok(IndexRebuildReport {
        vault: request.files.vault_display(),
        excludes: request.files.excludes_display(),
        index: target.display().to_string(),
        files: loaded.len(),
        nodes,
        backup_leftover,
    })
}

fn rebuild_temp(
    temp: &Path,
    target: &Path,
    loaded: &[(String, String)],
) -> Result<(usize, Option<String>), CliError> {
    let nodes = build_verified_temp(temp, loaded)?;
    let backup_leftover = publish_index(
        temp,
        target,
        |parent| fs::File::open(parent)?.sync_all(),
        |path| fs::remove_file(path),
    )?;
    Ok((nodes, backup_leftover))
}

fn build_verified_temp(temp: &Path, loaded: &[(String, String)]) -> Result<usize, CliError> {
    let mut index =
        Index::open(temp).map_err(|error| CliError::io(format!("cannot create index: {error}")))?;
    index
        .rebuild(
            loaded
                .iter()
                .map(|(path, source)| (path.as_str(), source.as_str())),
        )
        .map_err(|error| CliError::io(format!("cannot rebuild index: {error}")))?;
    let nodes = index
        .all_nodes()
        .map_err(|error| CliError::io(format!("cannot read rebuilt index: {error}")))?
        .len();
    drop(index);
    let reopened = Index::open(temp)
        .map_err(|error| CliError::io(format!("cannot verify temporary index: {error}")))?;
    let verified = reopened
        .all_nodes()
        .map_err(|error| CliError::io(format!("cannot verify temporary index: {error}")))?
        .len();
    if verified != nodes {
        return Err(CliError::io(
            "rebuilt temporary index verification count mismatch",
        ));
    }
    drop(reopened);
    let file = fs::File::open(temp)
        .map_err(|error| CliError::io(format!("cannot open rebuilt index: {error}")))?;
    file.sync_all()
        .map_err(|error| CliError::io(format!("cannot sync rebuilt index: {error}")))?;
    Ok(nodes)
}

fn publish_index(
    temp: &Path,
    target: &Path,
    sync_parent: impl Fn(&Path) -> io::Result<()>,
    remove_backup: impl Fn(&Path) -> io::Result<()>,
) -> Result<Option<String>, CliError> {
    let parent = target.parent().ok_or_else(|| {
        CliError::io(format!(
            "index target has no parent directory: {}",
            target.display()
        ))
    })?;
    let backup = fs::symlink_metadata(target).ok().map(|_| {
        let mut path = temp.as_os_str().to_os_string();
        path.push(".bak");
        PathBuf::from(path)
    });
    if let Some(backup) = &backup {
        fs::hard_link(target, backup).map_err(|error| {
            CliError::io(format!(
                "cannot preserve previous index {}: {error}",
                target.display()
            ))
        })?;
    }
    if let Err(error) = fs::rename(temp, target) {
        if let Some(backup) = &backup {
            let _ = fs::remove_file(backup);
        }
        return Err(CliError::io(format!(
            "cannot publish index {}: {error}",
            target.display()
        )));
    }
    if let Err(error) = sync_parent(parent) {
        let restore = match &backup {
            Some(backup) => {
                fs::rename(backup, target).map_err(|restore_error| restore_error.to_string())
            }
            None => fs::remove_file(target).map_err(|restore_error| restore_error.to_string()),
        };
        let _ = sync_parent(parent);
        return Err(CliError::io(match restore {
            Ok(()) => format!(
                "cannot sync index directory {}: {error}; previous index preserved",
                parent.display()
            ),
            Err(restore_error) => format!(
                "cannot sync index directory {}: {error}; restoring previous index failed: {restore_error}",
                parent.display()
            ),
        }));
    }
    if let Some(backup) = backup
        && let Err(error) = remove_backup(&backup)
    {
        return Ok(Some(format!(
            "index published but backup {} could not be removed: {error}",
            backup.display()
        )));
    }
    Ok(None)
}

pub fn write_result(
    writer: &mut impl Write,
    format: OutputFormat,
    report: &IndexRebuildReport,
) -> Result<(), CliError> {
    match format {
        OutputFormat::Json => crate::output::write_success(writer, "index-rebuild", report),
        OutputFormat::Human => {
            writeln!(
                writer,
                "{}: rebuilt {} file(s), {} node(s) at {}",
                report.vault, report.files, report.nodes, report.index
            )
            .map_err(|error| CliError::io(format!("cannot report index rebuild: {error}")))?;
            if let Some(leftover) = &report.backup_leftover {
                writeln!(writer, "warning: {leftover}").map_err(|error| {
                    CliError::io(format!("cannot report index rebuild: {error}"))
                })?;
            }
            Ok(())
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    static NEXT_TEMP: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

    fn temp_root(label: &str) -> PathBuf {
        let sequence = NEXT_TEMP.fetch_add(1, Ordering::Relaxed);
        let path = std::env::temp_dir().join(format!(
            "exp-index-{label}-{}-{sequence}",
            std::process::id()
        ));
        fs::create_dir_all(&path).unwrap();
        path
    }

    #[test]
    fn publish_restores_previous_index_when_parent_sync_fails() {
        let root = temp_root("publish-rollback");
        let target = root.join("index.sqlite");
        let temp = root.join(".index.tmp");
        fs::write(&target, b"previous index bytes").unwrap();
        fs::write(&temp, b"new index bytes").unwrap();
        let error = publish_index(
            &temp,
            &target,
            |_| Err(io::Error::other("sync failed")),
            |_| Ok(()),
        );
        assert!(error.is_err());
        assert!(
            error
                .unwrap_err()
                .message()
                .contains("previous index preserved")
        );
        assert_eq!(fs::read(&target).unwrap(), b"previous index bytes");
        assert!(!temp.exists());
        let mut backup = temp.as_os_str().to_os_string();
        backup.push(".bak");
        assert!(!PathBuf::from(backup).exists());

        fs::write(&temp, b"new index bytes").unwrap();
        assert!(
            publish_index(&temp, &target, |_| Ok(()), |path| fs::remove_file(path))
                .unwrap()
                .is_none()
        );
        assert_eq!(fs::read(&target).unwrap(), b"new index bytes");
        assert!(!temp.exists());

        let fresh = root.join("fresh.sqlite");
        let temp = root.join(".fresh.tmp");
        fs::write(&temp, b"fresh index bytes").unwrap();
        assert!(
            publish_index(
                &temp,
                &fresh,
                |_| Err(io::Error::other("sync failed")),
                |path| fs::remove_file(path),
            )
            .is_err()
        );
        assert!(!fresh.exists());

        fs::write(&temp, b"cleanup index bytes").unwrap();
        let leftover = publish_index(
            &temp,
            &target,
            |_| Ok(()),
            |_| Err(io::Error::other("cleanup failed")),
        )
        .unwrap()
        .unwrap();
        assert!(leftover.contains("cleanup failed"));
        assert_eq!(fs::read(&target).unwrap(), b"cleanup index bytes");
        let mut backup = temp.as_os_str().to_os_string();
        backup.push(".bak");
        let backup = PathBuf::from(backup);
        assert!(backup.exists());
        let _ = fs::remove_file(backup);
        let _ = fs::remove_dir_all(root);
    }
}
