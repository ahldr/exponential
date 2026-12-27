use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};

use exponential_index::VaultConfig;
use exponential_org::FileRevision;
use serde_json::Value;

use crate::preview::render_preview;
use crate::spec::Spec;
use crate::vault::{Snapshot, read_vault_files};
use crate::{CommandError, Plan, plan_in_snapshot};

pub const SNAPSHOT_CACHE_MAX_FILES: usize = 4096;
pub const SNAPSHOT_CACHE_MAX_SOURCE_BYTES: usize = 32 * 1024 * 1024;

pub struct SnapshotCache {
    limits: CacheLimits,
    state: Mutex<CacheState>,
}

#[derive(Clone, Copy)]
struct CacheLimits {
    max_files: usize,
    max_source_bytes: usize,
}

#[derive(Default)]
struct CacheState {
    generation: u64,
    serial: u64,
    entry: Option<CachedSnapshot>,
}

struct CachedSnapshot {
    root: PathBuf,
    revisions: std::collections::BTreeMap<String, FileRevision>,
    source_bytes: usize,
    snapshot: Arc<Snapshot>,
}

struct WriteUpdate<'a> {
    path: &'a str,
    before: &'a str,
    before_revision: FileRevision,
    after: &'a str,
    after_revision: FileRevision,
}

impl Default for SnapshotCache {
    fn default() -> Self {
        Self::new()
    }
}

impl SnapshotCache {
    pub fn new() -> Self {
        Self::with_limits(MAX_FILES, MAX_SOURCE_BYTES)
    }

    pub(crate) fn with_limits(max_files: usize, max_source_bytes: usize) -> Self {
        Self {
            limits: CacheLimits {
                max_files,
                max_source_bytes,
            },
            state: Mutex::new(CacheState::default()),
        }
    }

    fn lock(&self) -> MutexGuard<'_, CacheState> {
        match self.state.lock() {
            Ok(state) => state,
            Err(poisoned) => poisoned.into_inner(),
        }
    }

    pub fn snapshot(&self, vault: &VaultConfig) -> Result<Arc<Snapshot>, CommandError> {
        let disk = read_vault_files(vault)?;
        let root = vault.root().to_path_buf();
        let source_bytes = disk.source_bytes;
        let file_count = disk.files.len();
        let cacheable =
            file_count <= self.limits.max_files && source_bytes <= self.limits.max_source_bytes;
        let (seen_generation, seen_serial) = {
            let mut state = self.lock();
            if let Some(entry) = &state.entry
                && entry.root == root
                && entry.source_bytes == source_bytes
                && entry.revisions == disk.revisions
            {
                return Ok(Arc::clone(&entry.snapshot));
            }
            if !cacheable && state.entry.take().is_some() {
                state.generation = state.generation.wrapping_add(1);
                state.serial = state.serial.wrapping_add(1);
            }
            (state.generation, state.serial)
        };
        let snapshot = Arc::new(Snapshot::from_disk(disk));
        if !cacheable {
            return Ok(snapshot);
        }
        let mut state = self.lock();
        if state.generation != seen_generation {
            if let Some(entry) = &state.entry
                && entry.root == root
                && entry.source_bytes == source_bytes
                && entry.revisions == snapshot.revisions
            {
                return Ok(Arc::clone(&entry.snapshot));
            }
            return Ok(snapshot);
        }
        if let Some(entry) = &state.entry
            && entry.root == root
            && entry.source_bytes == source_bytes
            && entry.revisions == snapshot.revisions
        {
            return Ok(Arc::clone(&entry.snapshot));
        }
        if state.serial != seen_serial {
            return Ok(snapshot);
        }
        state.entry = Some(CachedSnapshot {
            root,
            revisions: snapshot.revisions.clone(),
            source_bytes,
            snapshot: Arc::clone(&snapshot),
        });
        state.serial = state.serial.wrapping_add(1);
        Ok(snapshot)
    }

    pub fn plan(&self, vault: &VaultConfig, spec: &Spec) -> Result<Plan, CommandError> {
        let snapshot = self.snapshot(vault)?;
        let base = snapshot.base_revisions();
        plan_in_snapshot(&snapshot, spec, &base)
    }

    pub fn preview(&self, vault: &VaultConfig, spec: &Spec) -> Result<Value, CommandError> {
        let plan = self.plan(vault, spec)?;
        render_preview(&plan)
    }

    pub fn invalidate(&self) {
        let mut state = match self.state.lock() {
            Ok(state) => state,
            Err(poisoned) => poisoned.into_inner(),
        };
        state.entry = None;
        state.generation = state.generation.wrapping_add(1);
        state.serial = state.serial.wrapping_add(1);
    }

    pub fn update_after_plan(&self, vault: &VaultConfig, plan: &Plan) {
        if plan.move_pair().is_some() {
            self.invalidate();
            return;
        }
        let updates: Vec<WriteUpdate<'_>> = plan
            .files
            .iter()
            .filter(|file| file.changed())
            .map(|file| WriteUpdate {
                path: &file.path,
                before: &file.before,
                before_revision: file.before_revision,
                after: &file.after,
                after_revision: file.after_revision,
            })
            .collect();
        if updates.is_empty() {
            return;
        }
        self.apply_write_updates(vault, &updates);
    }

    fn apply_write_updates(&self, vault: &VaultConfig, updates: &[WriteUpdate<'_>]) {
        let mut state = match self.state.lock() {
            Ok(state) => state,
            Err(poisoned) => poisoned.into_inner(),
        };
        state.generation = state.generation.wrapping_add(1);
        let Some(mut entry) = state.entry.take() else {
            state.serial = state.serial.wrapping_add(1);
            return;
        };
        if entry.root != vault.root() {
            state.serial = state.serial.wrapping_add(1);
            return;
        }
        let matches = updates.iter().all(|update| {
            entry.snapshot.revision(update.path).ok() == Some(update.before_revision)
                && entry.snapshot.file(update.path).ok() == Some(update.before)
        });
        if !matches {
            state.serial = state.serial.wrapping_add(1);
            return;
        }
        let mut source_bytes = entry.source_bytes;
        for update in updates {
            source_bytes = source_bytes
                .saturating_sub(update.before.len())
                .saturating_add(update.after.len());
        }
        if source_bytes > self.limits.max_source_bytes {
            state.serial = state.serial.wrapping_add(1);
            return;
        }
        let snapshot = Arc::make_mut(&mut entry.snapshot);
        snapshot.update_files(
            updates
                .iter()
                .map(|update| (update.path, update.after.to_owned(), update.after_revision)),
        );
        entry.revisions = snapshot.revisions.clone();
        entry.source_bytes = source_bytes;
        state.entry = Some(entry);
        state.serial = state.serial.wrapping_add(1);
    }
}

const MAX_FILES: usize = SNAPSHOT_CACHE_MAX_FILES;
const MAX_SOURCE_BYTES: usize = SNAPSHOT_CACHE_MAX_SOURCE_BYTES;

#[cfg(test)]
mod tests {
    use std::fs;
    use std::path::PathBuf;
    use std::process;
    use std::sync::Arc;

    use exponential_index::VaultConfig;

    use super::*;

    struct TempVault(PathBuf);

    impl TempVault {
        fn new(name: &str) -> Self {
            let root =
                std::env::temp_dir().join(format!("exp-snapshot-cache-{name}-{}", process::id()));
            let _ = fs::remove_dir_all(&root);
            fs::create_dir_all(root.join("vault")).unwrap();
            Self(root)
        }

        fn config(&self) -> VaultConfig {
            VaultConfig::new(fs::canonicalize(self.0.join("vault")).unwrap())
        }

        fn write(&self, relative: &str, source: &str) {
            fs::write(self.0.join("vault").join(relative), source).unwrap();
        }

        fn path(&self, relative: &str) -> PathBuf {
            self.0.join("vault").join(relative)
        }
    }

    impl Drop for TempVault {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn revision(source: &str) -> String {
        FileRevision::from_bytes(source.as_bytes()).to_string()
    }

    #[test]
    fn snapshot_reuses_unchanged_files_and_revalidates_content_paths_and_roots() {
        let cache = SnapshotCache::new();
        let first = TempVault::new("content");
        let second = TempVault::new("other-root");
        let source = "* TODO Alpha\n:PROPERTIES:\n:ID: alpha\n:END:\n";
        first.write("a.org", source);
        second.write("a.org", "* TODO Alpha\n:PROPERTIES:\n:ID: alpha\n:END:\n");

        let config = first.config();
        let initial = cache.snapshot(&config).unwrap();
        let reused = cache.snapshot(&config).unwrap();
        assert!(Arc::ptr_eq(&initial, &reused));
        assert_eq!(initial.nodes_by_id("alpha").len(), 1);

        let same_size_edit = "* TODO Bravo\n:PROPERTIES:\n:ID: alpha\n:END:\n";
        assert_eq!(same_size_edit.len(), source.len());
        let modified = fs::metadata(first.path("a.org"))
            .unwrap()
            .modified()
            .unwrap();
        first.write("a.org", same_size_edit);
        fs::OpenOptions::new()
            .write(true)
            .open(first.path("a.org"))
            .unwrap()
            .set_modified(modified)
            .unwrap();
        let edited = cache.snapshot(&config).unwrap();
        assert!(!Arc::ptr_eq(&initial, &edited));
        assert_eq!(edited.file("a.org").unwrap(), same_size_edit);
        assert_eq!(
            edited.revision("a.org").unwrap().to_string(),
            revision(same_size_edit)
        );

        first.write("b.org", "* TODO Beta\n:PROPERTIES:\n:ID: beta\n:END:\n");
        let added = cache.snapshot(&config).unwrap();
        assert_eq!(added.nodes_by_id("beta").len(), 1);
        assert_eq!(added.nodes_by_id("alpha").len(), 1);

        fs::rename(first.path("b.org"), first.path("c.org")).unwrap();
        let renamed = cache.snapshot(&config).unwrap();
        assert!(renamed.file("b.org").is_err());
        assert_eq!(renamed.nodes_by_id("beta")[0].path, "c.org");

        fs::remove_file(first.path("c.org")).unwrap();
        let removed = cache.snapshot(&config).unwrap();
        assert!(removed.nodes_by_id("beta").is_empty());

        let other = cache.snapshot(&second.config()).unwrap();
        assert!(!Arc::ptr_eq(&removed, &other));
        assert_eq!(other.file("a.org").unwrap(), source);
        assert_eq!(other.nodes_by_id("alpha")[0].path, "a.org");
        let other_reused = cache.snapshot(&second.config()).unwrap();
        assert!(Arc::ptr_eq(&other, &other_reused));
    }

    #[test]
    fn zero_write_preview_and_cache_update_match_a_fresh_snapshot() {
        let cache = SnapshotCache::new();
        let vault = TempVault::new("plan");
        let before = "* TODO [#B] Alpha\n:PROPERTIES:\n:ID: alpha\n:END:\n";
        vault.write("tasks.org", before);
        let config = vault.config();
        let spec = crate::parse_spec(
            "node.set_priority",
            Some(serde_json::json!({
                "id": "alpha",
                "priority": "high",
                "expected_revisions": {"tasks.org": revision(before)},
            })),
        )
        .unwrap();
        let reuse_before = cache.snapshot(&config).unwrap();
        let preview = cache.preview(&config, &spec).unwrap();
        assert_eq!(preview["changed"], true);
        assert_eq!(fs::read_to_string(vault.path("tasks.org")).unwrap(), before);
        let reused = cache.snapshot(&config).unwrap();
        assert!(Arc::ptr_eq(&reuse_before, &reused));
        let plan = cache.plan(&config, &spec).unwrap();
        let after = "* TODO [#A] Alpha\n:PROPERTIES:\n:ID: alpha\n:END:\n";
        vault.write("tasks.org", after);
        cache.update_after_plan(&config, &plan);
        let updated = cache.snapshot(&config).unwrap();
        let fresh = Snapshot::load(&config).unwrap();
        assert_eq!(updated.file("tasks.org").unwrap(), after);
        assert_eq!(
            updated.revision("tasks.org").unwrap().to_string(),
            revision(after)
        );
        assert_eq!(updated.nodes_by_id("alpha"), fresh.nodes_by_id("alpha"));
        assert_eq!(updated.all_nodes(), fresh.all_nodes());
        assert!(!Arc::ptr_eq(&reused, &updated));
    }

    #[test]
    fn cache_invalidation_and_limits_leave_no_stale_entry() {
        let cache = SnapshotCache::with_limits(1, 1024);
        let vault = TempVault::new("bounds");
        let source = "* TODO Alpha\n:PROPERTIES:\n:ID: alpha\n:END:\n";
        vault.write("a.org", source);
        let config = vault.config();
        let cached = cache.snapshot(&config).unwrap();
        assert!(Arc::ptr_eq(&cached, &cache.snapshot(&config).unwrap()));

        cache.invalidate();
        let rebuilt = cache.snapshot(&config).unwrap();
        assert!(!Arc::ptr_eq(&cached, &rebuilt));

        vault.write("b.org", "* TODO Beta\n:PROPERTIES:\n:ID: beta\n:END:\n");
        let first = cache.snapshot(&config).unwrap();
        let second = cache.snapshot(&config).unwrap();
        assert!(!Arc::ptr_eq(&first, &second));

        cache.invalidate();
        assert!(!Arc::ptr_eq(&second, &cache.snapshot(&config).unwrap()));
        let bytes_cache = SnapshotCache::with_limits(10, 16);
        assert!(!Arc::ptr_eq(
            &bytes_cache.snapshot(&config).unwrap(),
            &bytes_cache.snapshot(&config).unwrap()
        ));
    }

    #[test]
    fn poisoned_cache_lock_recovers_cached_reads_and_writes() {
        let cache = SnapshotCache::new();
        let vault = TempVault::new("poison");
        let source = "* TODO Alpha\n:PROPERTIES:\n:ID: alpha\n:END:\n";
        vault.write("a.org", source);
        let config = vault.config();
        let before = cache.snapshot(&config).unwrap();
        let poisoned = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let _guard = cache.state.lock().unwrap();
            panic!("poison planning cache lock");
        }));
        assert!(poisoned.is_err());
        assert!(Arc::ptr_eq(&before, &cache.snapshot(&config).unwrap()));
        let spec = crate::parse_spec(
            "node.set_priority",
            Some(serde_json::json!({
                "id": "alpha",
                "priority": "high",
                "expected_revisions": {"a.org": revision(source)},
            })),
        )
        .unwrap();
        assert_eq!(cache.preview(&config, &spec).unwrap()["changed"], true);
        let plan = cache.plan(&config, &spec).unwrap();
        let after = "* TODO [#A] Alpha\n:PROPERTIES:\n:ID: alpha\n:END:\n";
        vault.write("a.org", after);
        cache.update_after_plan(&config, &plan);
        assert_eq!(
            cache.snapshot(&config).unwrap().file("a.org").unwrap(),
            after
        );
        cache.invalidate();
        assert_eq!(
            cache.snapshot(&config).unwrap().file("a.org").unwrap(),
            after
        );
    }
}
