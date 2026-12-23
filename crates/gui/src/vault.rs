use std::fmt;
use std::fs;
use std::io;
use std::path::{Path, PathBuf};

#[derive(Clone, Debug, Eq, PartialEq)]
pub(crate) struct VaultAccess {
    pub(crate) root: PathBuf,
    pub(crate) lock_dir: PathBuf,
}

#[derive(Debug)]
pub enum VaultAccessError {
    NotDirectory {
        path: PathBuf,
    },
    LockDirNotDirectory {
        path: PathBuf,
    },
    LockDirInsideVault {
        lock_dir: PathBuf,
        vault: PathBuf,
    },
    LockDirectoryUnavailable {
        vault: PathBuf,
    },
    Io {
        path: PathBuf,
        operation: &'static str,
        source: io::Error,
    },
}

impl fmt::Display for VaultAccessError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::NotDirectory { path } => write!(f, "vault {} is not a directory", path.display()),
            Self::LockDirNotDirectory { path } => {
                write!(f, "lock directory {} is not a directory", path.display())
            }
            Self::LockDirInsideVault { lock_dir, vault } => write!(
                f,
                "lock directory {} must be outside the vault {}",
                lock_dir.display(),
                vault.display()
            ),
            Self::LockDirectoryUnavailable { vault } => write!(
                f,
                "cannot place a device-local lock directory outside the vault {}; pass --lock-dir PATH",
                vault.display()
            ),
            Self::Io {
                path,
                operation,
                source,
            } => write!(f, "cannot {operation} {}: {source}", path.display()),
        }
    }
}

impl std::error::Error for VaultAccessError {}

pub(crate) fn open_access(
    vault: &Path,
    requested_lock_dir: Option<&Path>,
) -> Result<VaultAccess, VaultAccessError> {
    let root =
        fs::canonicalize(vault).map_err(|source| io_error(vault, "resolve vault", source))?;
    if !fs::metadata(&root)
        .map_err(|source| io_error(&root, "inspect vault", source))?
        .is_dir()
    {
        return Err(VaultAccessError::NotDirectory {
            path: vault.to_path_buf(),
        });
    }
    let lock_dir = match requested_lock_dir {
        Some(path) => validate_lock_dir(path, &root)?,
        None => default_lock_dir(&root)?,
    };
    Ok(VaultAccess { root, lock_dir })
}

fn validate_lock_dir(path: &Path, vault: &Path) -> Result<PathBuf, VaultAccessError> {
    let lock_dir = fs::canonicalize(path)
        .map_err(|source| io_error(path, "resolve lock directory", source))?;
    if !fs::metadata(&lock_dir)
        .map_err(|source| io_error(&lock_dir, "inspect lock directory", source))?
        .is_dir()
    {
        return Err(VaultAccessError::LockDirNotDirectory {
            path: path.to_path_buf(),
        });
    }
    if lock_dir.starts_with(vault) {
        return Err(VaultAccessError::LockDirInsideVault {
            lock_dir,
            vault: vault.to_path_buf(),
        });
    }
    Ok(lock_dir)
}

fn default_lock_dir(vault: &Path) -> Result<PathBuf, VaultAccessError> {
    let key = vault_key(vault);
    let mut candidates = Vec::new();
    if let Some(base) = state_base() {
        candidates.push(base.join("exponential").join("locks").join(&key));
    }
    candidates.push(std::env::temp_dir().join("exponential-locks").join(&key));
    for candidate in candidates {
        match prepare_default_lock_dir(&candidate, vault) {
            Ok(path) => return Ok(path),
            Err(VaultAccessError::LockDirInsideVault { .. }) => continue,
            Err(error) => return Err(error),
        }
    }
    Err(VaultAccessError::LockDirectoryUnavailable {
        vault: vault.to_path_buf(),
    })
}

fn state_base() -> Option<PathBuf> {
    if let Some(value) = std::env::var_os("XDG_STATE_HOME").filter(|value| !value.is_empty()) {
        let path = PathBuf::from(value);
        if path.is_absolute() {
            return Some(path);
        }
    }
    std::env::var_os("HOME")
        .filter(|value| !value.is_empty())
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
        .map(|path| path.join(".local").join("state"))
}

fn prepare_default_lock_dir(candidate: &Path, vault: &Path) -> Result<PathBuf, VaultAccessError> {
    let resolved_before_create = resolve_with_existing_ancestor(candidate)?;
    if resolved_before_create.starts_with(vault) {
        return Err(VaultAccessError::LockDirInsideVault {
            lock_dir: resolved_before_create,
            vault: vault.to_path_buf(),
        });
    }
    create_private_dir(candidate)
        .map_err(|source| io_error(candidate, "create lock directory", source))?;
    let resolved = fs::canonicalize(candidate)
        .map_err(|source| io_error(candidate, "resolve lock directory", source))?;
    if resolved.starts_with(vault) {
        return Err(VaultAccessError::LockDirInsideVault {
            lock_dir: resolved,
            vault: vault.to_path_buf(),
        });
    }
    if !fs::metadata(&resolved)
        .map_err(|source| io_error(&resolved, "inspect lock directory", source))?
        .is_dir()
    {
        return Err(VaultAccessError::LockDirNotDirectory { path: resolved });
    }
    Ok(resolved)
}

fn resolve_with_existing_ancestor(path: &Path) -> Result<PathBuf, VaultAccessError> {
    let mut existing = path;
    while fs::symlink_metadata(existing).is_err() {
        existing = existing.parent().ok_or_else(|| {
            io_error(
                path,
                "resolve lock directory",
                io::Error::other("no existing ancestor"),
            )
        })?;
    }
    let canonical = fs::canonicalize(existing)
        .map_err(|source| io_error(existing, "resolve lock directory", source))?;
    let suffix = path.strip_prefix(existing).map_err(|_| {
        io_error(
            path,
            "resolve lock directory",
            io::Error::other("unexpected ancestor"),
        )
    })?;
    Ok(canonical.join(suffix))
}

#[cfg(unix)]
fn create_private_dir(path: &Path) -> io::Result<()> {
    use std::os::unix::fs::DirBuilderExt;

    fs::DirBuilder::new()
        .recursive(true)
        .mode(0o700)
        .create(path)
}

#[cfg(not(unix))]
fn create_private_dir(path: &Path) -> io::Result<()> {
    fs::create_dir_all(path)
}

fn vault_key(path: &Path) -> String {
    let mut hash: u64 = 0xcbf2_9ce4_8422_2325;
    for &byte in path.as_os_str().as_encoded_bytes() {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    format!("{hash:016x}")
}

fn io_error(path: &Path, operation: &'static str, source: io::Error) -> VaultAccessError {
    VaultAccessError::Io {
        path: path.to_path_buf(),
        operation,
        source,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rejects_lock_directories_inside_the_vault() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path().join("vault");
        let nested = vault.join("locks");
        fs::create_dir_all(&nested).unwrap();
        let error = open_access(&vault, Some(&nested)).unwrap_err();
        assert!(matches!(error, VaultAccessError::LockDirInsideVault { .. }));
        assert!(error.to_string().contains("must be outside the vault"));
    }

    #[test]
    fn accepts_existing_lock_directory_outside_the_vault() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path().join("vault");
        let locks = root.path().join("locks");
        fs::create_dir_all(&vault).unwrap();
        fs::create_dir_all(&locks).unwrap();
        let access = open_access(&vault, Some(&locks)).unwrap();
        assert_eq!(access.root, fs::canonicalize(&vault).unwrap());
        assert_eq!(access.lock_dir, fs::canonicalize(&locks).unwrap());
    }

    #[test]
    fn default_lock_directory_is_device_local_and_outside_the_vault() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path().join("vault");
        fs::create_dir_all(&vault).unwrap();
        let canonical_vault = fs::canonicalize(&vault).unwrap();
        let key = vault_key(&canonical_vault);
        assert_eq!(key.len(), 16);
        let candidate = root.path().join("state/exponential/locks").join(&key);
        let prepared = prepare_default_lock_dir(&candidate, &canonical_vault).unwrap();
        assert!(prepared.starts_with(fs::canonicalize(root.path()).unwrap()));
        assert!(!prepared.starts_with(&canonical_vault));
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            assert_eq!(
                fs::metadata(&prepared).unwrap().permissions().mode() & 0o777,
                0o700
            );
        }
    }

    #[test]
    fn default_lock_falls_back_when_state_base_is_inside_the_vault() {
        let root = tempfile::tempdir().unwrap();
        let vault = root.path().join("vault");
        fs::create_dir_all(&vault).unwrap();
        let canonical_vault = fs::canonicalize(&vault).unwrap();
        let inside = vault.join("state/exponential/locks/x");
        assert!(matches!(
            prepare_default_lock_dir(&inside, &canonical_vault),
            Err(VaultAccessError::LockDirInsideVault { .. })
        ));
        assert!(!vault.join("state/exponential/locks/x").exists());
    }
}
