use std::collections::{BTreeMap, HashMap, HashSet};
use std::fmt;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::{Connection, OptionalExtension, params};

use crate::hash::sha256_hex;
use crate::ingest::{self, FileStamp};
use crate::{Index, IndexError};

const GIT_FINGERPRINT_KEY: &str = "git_fingerprint";
const MAX_GIT_INDEX_HASH_BYTES: u64 = 4 * 1024 * 1024;

#[derive(Debug)]
pub enum SyncError {
    Index(IndexError),
    Io { path: PathBuf, source: io::Error },
    InvalidVault { path: PathBuf },
    InvalidExclusion { path: PathBuf },
    NonUtf8Path { path: PathBuf },
    Watch(notify::Error),
}

impl fmt::Display for SyncError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Index(source) => write!(f, "{source}"),
            Self::Io { path, source } => {
                write!(f, "failed to read {}: {source}", path.display())
            }
            Self::InvalidVault { path } => {
                write!(f, "vault {} is not a directory", path.display())
            }
            Self::InvalidExclusion { path } => write!(
                f,
                "exclusion must be a relative path inside the vault: {}",
                path.display()
            ),
            Self::NonUtf8Path { path } => {
                write!(f, "non-UTF-8 path inside vault: {}", path.display())
            }
            Self::Watch(source) => write!(f, "filesystem watcher error: {source}"),
        }
    }
}

impl std::error::Error for SyncError {
    fn source(&self) -> Option<&(dyn std::error::Error + 'static)> {
        match self {
            Self::Index(source) => Some(source),
            Self::Io { source, .. } => Some(source),
            Self::Watch(source) => Some(source),
            Self::InvalidVault { .. }
            | Self::InvalidExclusion { .. }
            | Self::NonUtf8Path { .. } => None,
        }
    }
}

impl From<IndexError> for SyncError {
    fn from(source: IndexError) -> Self {
        Self::Index(source)
    }
}

impl From<rusqlite::Error> for SyncError {
    fn from(source: rusqlite::Error) -> Self {
        Self::Index(IndexError::Sqlite(source))
    }
}

impl From<notify::Error> for SyncError {
    fn from(source: notify::Error) -> Self {
        Self::Watch(source)
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct VaultConfig {
    root: PathBuf,
    excludes: Vec<PathBuf>,
}

impl VaultConfig {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self {
            root: root.into(),
            excludes: Vec::new(),
        }
    }

    pub fn with_excludes<I, P>(mut self, excludes: I) -> Result<Self, SyncError>
    where
        I: IntoIterator<Item = P>,
        P: Into<PathBuf>,
    {
        let mut normalized = Vec::new();
        for exclude in excludes {
            normalized.push(normalize_exclude(exclude.into())?);
        }
        self.excludes = normalized;
        Ok(self)
    }

    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn excludes(&self) -> &[PathBuf] {
        &self.excludes
    }
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub enum ReconcileMode {
    #[default]
    Fast,
    FullVerify,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Renamed {
    pub from: String,
    pub to: String,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ReconcileReport {
    pub added: Vec<String>,
    pub modified: Vec<String>,
    pub removed: Vec<String>,
    pub renamed: Vec<Renamed>,
    pub unchanged: usize,
    pub checkout_changed: bool,
}

impl ReconcileReport {
    pub fn has_changes(&self) -> bool {
        !self.added.is_empty()
            || !self.modified.is_empty()
            || !self.removed.is_empty()
            || !self.renamed.is_empty()
            || self.checkout_changed
    }
}

#[derive(Clone, Debug)]
struct StoredFile {
    size: Option<i64>,
    mtime_secs: Option<i64>,
    mtime_nanos: Option<i64>,
    content_hash: String,
}

struct DiskFile {
    source: String,
    stamp: FileStamp,
}

struct MetadataUpdate {
    path: String,
    size: i64,
    mtime_secs: i64,
    mtime_nanos: i64,
}

struct ReconcilePlan {
    added: Vec<(String, DiskFile)>,
    modified: Vec<(String, DiskFile)>,
    removed: Vec<String>,
    renamed: Vec<(String, String, DiskFile)>,
    metadata_updates: Vec<MetadataUpdate>,
    unchanged: usize,
    checkout_changed: bool,
    git_fingerprint: Option<String>,
}

impl ReconcilePlan {
    fn needs_db_write(&self) -> bool {
        !self.removed.is_empty()
            || !self.renamed.is_empty()
            || !self.added.is_empty()
            || !self.modified.is_empty()
            || !self.metadata_updates.is_empty()
            || self.git_fingerprint.is_some()
    }
}

pub fn discover_org_files(config: &VaultConfig) -> Result<Vec<String>, SyncError> {
    let entries = discover_entries(config)?;
    Ok(entries.into_iter().map(|(rel, _)| rel).collect())
}

pub fn reconcile_vault(
    index: &mut Index,
    config: &VaultConfig,
) -> Result<ReconcileReport, SyncError> {
    reconcile_vault_with_mode(index, config, ReconcileMode::Fast)
}

pub fn reconcile_vault_with_mode(
    index: &mut Index,
    config: &VaultConfig,
    mode: ReconcileMode,
) -> Result<ReconcileReport, SyncError> {
    let plan = plan_reconcile(&index.conn, config, mode)?;
    apply_reconcile_plan(&mut index.conn, &plan)?;
    Ok(ReconcileReport {
        added: plan.added.into_iter().map(|(path, _)| path).collect(),
        modified: plan.modified.into_iter().map(|(path, _)| path).collect(),
        removed: plan.removed,
        renamed: plan
            .renamed
            .into_iter()
            .map(|(from, to, _)| Renamed { from, to })
            .collect(),
        unchanged: plan.unchanged,
        checkout_changed: plan.checkout_changed,
    })
}

fn plan_reconcile(
    conn: &Connection,
    config: &VaultConfig,
    mode: ReconcileMode,
) -> Result<ReconcilePlan, SyncError> {
    let discovered = discover_entries(config)?;
    let current_git_fp = git_checkout_fingerprint(config.root());
    let indexed = load_indexed_files(conn)?;
    let previous_git_fp = load_sync_meta(conn, GIT_FINGERPRINT_KEY)?;

    let checkout_changed = previous_git_fp
        .as_deref()
        .is_some_and(|prev| prev != current_git_fp);
    let verify_all = mode == ReconcileMode::FullVerify || checkout_changed;

    let mut discovered_paths = HashSet::with_capacity(discovered.len());
    let mut candidate_added: Vec<(String, DiskFile)> = Vec::new();
    let mut modified: Vec<(String, DiskFile)> = Vec::new();
    let mut metadata_updates: Vec<MetadataUpdate> = Vec::new();
    let mut unchanged = 0usize;

    for (rel_path, full_path) in discovered {
        let Some(meta) = read_file_meta(&full_path)? else {
            continue;
        };
        if !meta.file_type().is_file() {
            continue;
        }
        discovered_paths.insert(rel_path.clone());

        let (size, mtime_secs, mtime_nanos) = file_metadata_tuple(&full_path, &meta)?;
        match indexed.get(&rel_path) {
            None => {
                if let Some(disk_file) = read_disk_file(&full_path, size, mtime_secs, mtime_nanos)?
                {
                    candidate_added.push((rel_path, disk_file));
                } else {
                    discovered_paths.remove(&rel_path);
                }
            }
            Some(stored) => {
                let metadata_matches = stored.size == Some(size)
                    && stored.mtime_secs == Some(mtime_secs)
                    && stored.mtime_nanos == Some(mtime_nanos);
                if !verify_all && metadata_matches {
                    unchanged += 1;
                    continue;
                }
                let Some(disk_file) = read_disk_file(&full_path, size, mtime_secs, mtime_nanos)?
                else {
                    discovered_paths.remove(&rel_path);
                    continue;
                };
                if disk_file.stamp.content_hash == stored.content_hash {
                    unchanged += 1;
                    if !metadata_matches {
                        metadata_updates.push(MetadataUpdate {
                            path: rel_path,
                            size,
                            mtime_secs,
                            mtime_nanos,
                        });
                    }
                } else {
                    modified.push((rel_path, disk_file));
                }
            }
        }
    }

    let candidate_removed: Vec<(String, String)> = indexed
        .into_iter()
        .filter(|(path, _)| !discovered_paths.contains(path))
        .map(|(path, stored)| (path, stored.content_hash))
        .collect();

    let mut paired = pair_renames(candidate_removed, candidate_added);
    paired
        .renamed
        .sort_by(|left, right| (&left.0, &left.1).cmp(&(&right.0, &right.1)));
    paired.added.sort_by(|left, right| left.0.cmp(&right.0));
    modified.sort_by(|left, right| left.0.cmp(&right.0));
    paired.removed.sort();

    let git_fingerprint =
        (previous_git_fp.as_deref() != Some(current_git_fp.as_str())).then_some(current_git_fp);

    Ok(ReconcilePlan {
        added: paired.added,
        modified,
        removed: paired.removed,
        renamed: paired.renamed,
        metadata_updates,
        unchanged,
        checkout_changed,
        git_fingerprint,
    })
}

fn apply_reconcile_plan(conn: &mut Connection, plan: &ReconcilePlan) -> Result<(), SyncError> {
    if !plan.needs_db_write() {
        return Ok(());
    }
    let tx = conn.transaction()?;
    for path in &plan.removed {
        ingest::remove_file(&tx, path)?;
    }
    for (from, to, disk_file) in &plan.renamed {
        ingest::remove_file(&tx, from)?;
        ingest::index_file_with_stamp(&tx, to, &disk_file.source, &disk_file.stamp)?;
    }
    for (path, disk_file) in &plan.added {
        ingest::index_file_with_stamp(&tx, path, &disk_file.source, &disk_file.stamp)?;
    }
    for (path, disk_file) in &plan.modified {
        ingest::index_file_with_stamp(&tx, path, &disk_file.source, &disk_file.stamp)?;
    }
    for update in &plan.metadata_updates {
        ingest::update_file_metadata(
            &tx,
            &update.path,
            update.size,
            update.mtime_secs,
            update.mtime_nanos,
        )?;
    }
    if let Some(git_fp) = &plan.git_fingerprint {
        tx.execute(
            "INSERT INTO sync_meta (key, value) VALUES (?1, ?2)
             ON CONFLICT(key) DO UPDATE SET value = excluded.value",
            params![GIT_FINGERPRINT_KEY, git_fp],
        )?;
    }
    tx.commit()?;
    Ok(())
}

struct PairedChanges {
    renamed: Vec<(String, String, DiskFile)>,
    added: Vec<(String, DiskFile)>,
    removed: Vec<String>,
}

fn pair_renames(
    candidate_removed: Vec<(String, String)>,
    candidate_added: Vec<(String, DiskFile)>,
) -> PairedChanges {
    let mut removed_counts: HashMap<&str, usize> = HashMap::new();
    for (_, hash) in &candidate_removed {
        *removed_counts.entry(hash.as_str()).or_insert(0) += 1;
    }
    let mut added_counts: HashMap<&str, usize> = HashMap::new();
    for (_, file) in &candidate_added {
        *added_counts
            .entry(file.stamp.content_hash.as_str())
            .or_insert(0) += 1;
    }

    let unique_hashes: HashSet<String> = removed_counts
        .iter()
        .filter(|&(&hash, &removed_count)| removed_count == 1 && added_counts.get(hash) == Some(&1))
        .map(|(&hash, _)| hash.to_owned())
        .collect();

    let mut matched_removed: HashMap<String, String> = HashMap::new();
    let mut remaining_removed = Vec::new();
    for (path, hash) in candidate_removed {
        if unique_hashes.contains(&hash) {
            matched_removed.insert(hash, path);
        } else {
            remaining_removed.push(path);
        }
    }

    let mut renamed = Vec::new();
    let mut remaining_added = Vec::new();
    for (path, file) in candidate_added {
        if let Some(from) = matched_removed.remove(&file.stamp.content_hash) {
            renamed.push((from, path, file));
        } else {
            remaining_added.push((path, file));
        }
    }

    PairedChanges {
        renamed,
        added: remaining_added,
        removed: remaining_removed,
    }
}

fn normalize_exclude(path: PathBuf) -> Result<PathBuf, SyncError> {
    let mut normalized = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Normal(part) => normalized.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(SyncError::InvalidExclusion { path });
            }
        }
    }
    if normalized.as_os_str().is_empty() {
        return Err(SyncError::InvalidExclusion { path });
    }
    Ok(normalized)
}

pub(crate) fn validate_vault_root(root: &Path) -> Result<(), SyncError> {
    let metadata = fs::symlink_metadata(root).map_err(|source| SyncError::Io {
        path: root.to_path_buf(),
        source,
    })?;
    if !metadata.is_dir() {
        return Err(SyncError::InvalidVault {
            path: root.to_path_buf(),
        });
    }
    Ok(())
}

fn discover_entries(config: &VaultConfig) -> Result<Vec<(String, PathBuf)>, SyncError> {
    validate_vault_root(config.root())?;

    let mut pending = vec![PathBuf::new()];
    let mut files = Vec::new();
    while let Some(parent) = pending.pop() {
        let directory = config.root().join(&parent);
        let entries = fs::read_dir(&directory).map_err(|source| SyncError::Io {
            path: directory.clone(),
            source,
        })?;
        for entry in entries {
            let entry = entry.map_err(|source| SyncError::Io {
                path: directory.clone(),
                source,
            })?;
            let name = entry.file_name();
            let relative = parent.join(&name);
            if name == ".git" || is_excluded(&relative, config.excludes()) {
                continue;
            }
            let kind = entry.file_type().map_err(|source| SyncError::Io {
                path: entry.path(),
                source,
            })?;
            if kind.is_dir() {
                pending.push(relative);
            } else if kind.is_file() && relative.extension().is_some_and(|ext| ext == "org") {
                let rel_key = normalize_relative_key(&relative)?;
                files.push((rel_key, entry.path()));
            }
        }
    }
    files.sort_by(|left, right| left.0.cmp(&right.0));
    Ok(files)
}

pub(crate) fn is_excluded(relative: &Path, excludes: &[PathBuf]) -> bool {
    excludes.iter().any(|exclude| relative.starts_with(exclude))
}

fn normalize_relative_key(relative: &Path) -> Result<String, SyncError> {
    let mut parts = Vec::new();
    for component in relative.components() {
        if let Component::Normal(part) = component {
            let text = part.to_str().ok_or_else(|| SyncError::NonUtf8Path {
                path: relative.to_path_buf(),
            })?;
            parts.push(text);
        }
    }
    Ok(parts.join("/"))
}

fn read_file_meta(path: &Path) -> Result<Option<fs::Metadata>, SyncError> {
    match fs::symlink_metadata(path) {
        Ok(meta) => Ok(Some(meta)),
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(source) => Err(SyncError::Io {
            path: path.to_path_buf(),
            source,
        }),
    }
}

fn read_disk_file(
    path: &Path,
    size: i64,
    mtime_secs: i64,
    mtime_nanos: i64,
) -> Result<Option<DiskFile>, SyncError> {
    match fs::read_to_string(path) {
        Ok(source) => {
            let content_hash = sha256_hex(source.as_bytes());
            Ok(Some(DiskFile {
                stamp: FileStamp {
                    size,
                    mtime_secs: Some(mtime_secs),
                    mtime_nanos: Some(mtime_nanos),
                    content_hash,
                },
                source,
            }))
        }
        Err(err) if err.kind() == io::ErrorKind::NotFound => Ok(None),
        Err(source) => Err(SyncError::Io {
            path: path.to_path_buf(),
            source,
        }),
    }
}

fn file_metadata_tuple(path: &Path, meta: &fs::Metadata) -> Result<(i64, i64, i64), SyncError> {
    let modified = meta.modified().map_err(|source| SyncError::Io {
        path: path.to_path_buf(),
        source,
    })?;
    let (secs, nanos) = encode_system_time(modified);
    Ok((meta.len() as i64, secs, nanos))
}

fn encode_system_time(time: SystemTime) -> (i64, i64) {
    match time.duration_since(UNIX_EPOCH) {
        Ok(duration) => (
            duration.as_secs() as i64,
            i64::from(duration.subsec_nanos()),
        ),
        Err(err) => {
            let duration = err.duration();
            if duration.subsec_nanos() == 0 {
                (-(duration.as_secs() as i64), 0)
            } else {
                (
                    -(duration.as_secs() as i64) - 1,
                    1_000_000_000 - i64::from(duration.subsec_nanos()),
                )
            }
        }
    }
}

fn load_indexed_files(conn: &Connection) -> Result<BTreeMap<String, StoredFile>, SyncError> {
    let mut stmt =
        conn.prepare("SELECT path, size, mtime_secs, mtime_nanos, content_hash FROM files")?;
    let rows = stmt.query_map([], |row| {
        Ok((
            row.get::<_, String>(0)?,
            StoredFile {
                size: row.get(1)?,
                mtime_secs: row.get(2)?,
                mtime_nanos: row.get(3)?,
                content_hash: row.get(4)?,
            },
        ))
    })?;
    let mut map = BTreeMap::new();
    for entry in rows {
        let (path, stored) = entry?;
        map.insert(path, stored);
    }
    Ok(map)
}

fn load_sync_meta(conn: &Connection, key: &str) -> Result<Option<String>, SyncError> {
    let value = conn
        .query_row(
            "SELECT value FROM sync_meta WHERE key = ?1",
            params![key],
            |row| row.get::<_, String>(0),
        )
        .optional()?;
    Ok(value)
}

pub(crate) fn resolve_git_dir(root: &Path) -> Option<PathBuf> {
    let dot_git = root.join(".git");
    let meta = fs::symlink_metadata(&dot_git).ok()?;
    if meta.is_dir() {
        return Some(dot_git);
    }
    if meta.is_file() {
        let content = fs::read_to_string(&dot_git).ok()?;
        let raw = content.trim().strip_prefix("gitdir:")?.trim();
        let candidate = Path::new(raw);
        let resolved = if candidate.is_absolute() {
            candidate.to_path_buf()
        } else {
            root.join(candidate)
        };
        if resolved.is_dir() {
            return Some(resolved);
        }
    }
    None
}

fn git_common_dir(git_dir: &Path) -> PathBuf {
    let commondir_path = git_dir.join("commondir");
    if let Ok(raw) = fs::read_to_string(commondir_path) {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            let candidate = Path::new(trimmed);
            return if candidate.is_absolute() {
                candidate.to_path_buf()
            } else {
                git_dir.join(candidate)
            };
        }
    }
    git_dir.to_path_buf()
}

fn git_checkout_fingerprint(root: &Path) -> String {
    let Some(git_dir) = resolve_git_dir(root) else {
        return String::new();
    };
    let common_dir = git_common_dir(&git_dir);

    let mut material = Vec::new();
    let head_bytes = fs::read(git_dir.join("HEAD")).ok();
    append_tagged(&mut material, b"HEAD", head_bytes.as_deref());

    if let Some(ref_name) = head_bytes
        .as_deref()
        .and_then(|bytes| std::str::from_utf8(bytes).ok())
        .and_then(|text| text.trim().strip_prefix("ref:"))
        .map(str::trim)
        .filter(|name| !name.is_empty())
    {
        let loose = fs::read(git_dir.join(ref_name))
            .or_else(|_| fs::read(common_dir.join(ref_name)))
            .ok();
        append_tagged(&mut material, b"REF", loose.as_deref());
        if loose.is_none() {
            let packed = read_packed_ref(&common_dir.join("packed-refs"), ref_name);
            append_tagged(&mut material, b"PACKED", packed.as_deref());
        }
    }

    let index_path = git_dir.join("index");
    if let Ok(meta) = fs::symlink_metadata(&index_path)
        && meta.is_file()
    {
        let (secs, nanos) = meta.modified().map(encode_system_time).unwrap_or((0, 0));
        material.extend_from_slice(b"INDEX_META\0");
        material.extend_from_slice(&meta.len().to_be_bytes());
        material.extend_from_slice(&secs.to_be_bytes());
        material.extend_from_slice(&nanos.to_be_bytes());
        if meta.len() <= MAX_GIT_INDEX_HASH_BYTES {
            let bytes = fs::read(&index_path).ok();
            append_tagged(&mut material, b"INDEX_BYTES", bytes.as_deref());
        }
    }

    sha256_hex(&material)
}

fn append_tagged(buf: &mut Vec<u8>, tag: &[u8], payload: Option<&[u8]>) {
    buf.extend_from_slice(tag);
    buf.push(0);
    match payload {
        Some(bytes) => {
            buf.push(1);
            buf.extend_from_slice(&(bytes.len() as u64).to_be_bytes());
            buf.extend_from_slice(bytes);
        }
        None => buf.push(0),
    }
}

fn read_packed_ref(packed_refs: &Path, ref_name: &str) -> Option<Vec<u8>> {
    let contents = fs::read_to_string(packed_refs).ok()?;
    for line in contents.lines() {
        if line.starts_with('#') || line.starts_with('^') {
            continue;
        }
        if let Some((oid, name)) = line.split_once(' ')
            && name.trim() == ref_name
        {
            return Some(oid.as_bytes().to_vec());
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::time::{Duration, UNIX_EPOCH};

    use super::{DiskFile, SyncError, VaultConfig, encode_system_time, pair_renames};
    use crate::ingest::FileStamp;

    fn disk(source: &str) -> DiskFile {
        DiskFile {
            stamp: FileStamp::from_source(source),
            source: source.to_owned(),
        }
    }

    #[test]
    fn pairs_only_unique_one_to_one_renames() {
        let unique = disk("* TODO Move me\n");
        let dup_a = disk("* TODO Identical\n");
        let dup_b = disk("* TODO Identical\n");
        let fresh = disk("* TODO Brand new\n");

        let removed = vec![
            ("old.org".to_owned(), unique.stamp.content_hash.clone()),
            ("dup1.org".to_owned(), dup_a.stamp.content_hash.clone()),
            ("gone.org".to_owned(), "deadbeef".to_owned()),
        ];
        let added = vec![
            ("new.org".to_owned(), unique),
            ("copy1.org".to_owned(), dup_a),
            ("copy2.org".to_owned(), dup_b),
            ("fresh.org".to_owned(), fresh),
        ];

        let paired = pair_renames(removed, added);
        assert_eq!(paired.renamed.len(), 1);
        assert_eq!(paired.renamed[0].0, "old.org");
        assert_eq!(paired.renamed[0].1, "new.org");

        let added_paths: Vec<_> = paired.added.iter().map(|(p, _)| p.as_str()).collect();
        assert_eq!(added_paths, ["copy1.org", "copy2.org", "fresh.org"]);
        assert_eq!(paired.removed, ["dup1.org", "gone.org"]);
    }

    #[test]
    fn rejects_invalid_exclusions_and_normalizes_relative_paths() {
        let cfg = VaultConfig::new("vault")
            .with_excludes(["./archive", "nested/./skip/"])
            .unwrap();
        assert_eq!(
            cfg.excludes(),
            &[PathBuf::from("archive"), PathBuf::from("nested/skip")]
        );

        assert!(matches!(
            VaultConfig::new("vault").with_excludes(["../escape"]),
            Err(SyncError::InvalidExclusion { .. })
        ));
        assert!(matches!(
            VaultConfig::new("vault").with_excludes(["/abs/path"]),
            Err(SyncError::InvalidExclusion { .. })
        ));
        for empty in ["", ".", "./", "././."] {
            assert!(
                matches!(
                    VaultConfig::new("vault").with_excludes([empty]),
                    Err(SyncError::InvalidExclusion { .. })
                ),
                "accepted empty/root exclusion {empty:?}"
            );
        }
    }

    #[test]
    fn encodes_pre_and_post_epoch_system_times() {
        let post = UNIX_EPOCH + Duration::new(1_700_000_000, 123_456_789);
        assert_eq!(encode_system_time(post), (1_700_000_000, 123_456_789));

        let pre_whole = UNIX_EPOCH - Duration::new(10, 0);
        assert_eq!(encode_system_time(pre_whole), (-10, 0));

        let pre_frac = UNIX_EPOCH - Duration::new(0, 250_000_000);
        assert_eq!(encode_system_time(pre_frac), (-1, 750_000_000));
    }
}
