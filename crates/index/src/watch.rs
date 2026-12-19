use std::fs;
use std::path::{Component, Path, PathBuf};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, TryRecvError};
use std::time::{Duration, Instant};

use notify::{Event, EventKind, RecommendedWatcher, RecursiveMode, Watcher};

use crate::Index;
use crate::sync::{
    self, ReconcileMode, ReconcileReport, SyncError, VaultConfig, is_excluded, resolve_git_dir,
    validate_vault_root,
};

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
struct WatchSignal {
    needs_reconcile: bool,
    needs_full_verify: bool,
    missed_events: bool,
}

impl WatchSignal {
    fn merge(&mut self, other: Self) {
        self.needs_reconcile |= other.needs_reconcile;
        self.needs_full_verify |= other.needs_full_verify;
        self.missed_events |= other.missed_events;
    }

    fn mode(self) -> ReconcileMode {
        if self.needs_full_verify || self.missed_events {
            ReconcileMode::FullVerify
        } else {
            ReconcileMode::Fast
        }
    }
}

pub struct VaultWatcher {
    config: VaultConfig,
    canonical_root: PathBuf,
    external_git_dir: Option<PathBuf>,
    receiver: Receiver<notify::Result<Event>>,
    _watcher: Option<RecommendedWatcher>,
    rescan_requested: bool,
    disconnected: bool,
}

impl VaultWatcher {
    pub fn new(config: VaultConfig) -> Result<Self, SyncError> {
        validate_vault_root(config.root())?;
        let canonical_root =
            fs::canonicalize(config.root()).unwrap_or_else(|_| config.root().to_path_buf());

        let (tx, rx) = mpsc::channel();
        let mut watcher = notify::recommended_watcher(move |event| {
            let _ = tx.send(event);
        })?;
        watcher.watch(config.root(), RecursiveMode::Recursive)?;

        let mut external_git_dir = None;
        if let Some(git_dir) = resolve_git_dir(config.root()) {
            let canonical_git = fs::canonicalize(&git_dir).unwrap_or(git_dir);
            if !canonical_git.starts_with(&canonical_root) {
                watcher.watch(&canonical_git, RecursiveMode::Recursive)?;
                external_git_dir = Some(canonical_git);
            }
        }

        Ok(Self {
            config,
            canonical_root,
            external_git_dir,
            receiver: rx,
            _watcher: Some(watcher),
            rescan_requested: false,
            disconnected: false,
        })
    }

    pub fn config(&self) -> &VaultConfig {
        &self.config
    }

    pub fn request_rescan(&mut self) {
        self.rescan_requested = true;
    }

    pub fn poll_reconcile(
        &mut self,
        index: &mut Index,
    ) -> Result<Option<ReconcileReport>, SyncError> {
        let signal = self.drain_pending();
        if !signal.needs_reconcile {
            return Ok(None);
        }
        self.run_reconcile(index, signal.mode()).map(Some)
    }

    pub fn wait_and_reconcile(
        &mut self,
        index: &mut Index,
        timeout: Duration,
    ) -> Result<Option<ReconcileReport>, SyncError> {
        let initial = self.drain_pending();
        if initial.needs_reconcile {
            return self.run_reconcile(index, initial.mode()).map(Some);
        }

        let deadline = Instant::now() + timeout;
        loop {
            let now = Instant::now();
            if now >= deadline {
                return Ok(None);
            }
            match self.receiver.recv_timeout(deadline - now) {
                Ok(item) => {
                    let mut signal = self.classify_event(&item);
                    signal.merge(self.drain_pending());
                    if signal.needs_reconcile {
                        return self.run_reconcile(index, signal.mode()).map(Some);
                    }
                }
                Err(RecvTimeoutError::Timeout) => return Ok(None),
                Err(RecvTimeoutError::Disconnected) => {
                    if self.disconnected {
                        return Ok(None);
                    }
                    self.disconnected = true;
                    return self
                        .run_reconcile(index, ReconcileMode::FullVerify)
                        .map(Some);
                }
            }
        }
    }

    pub fn force_reconcile(&mut self, index: &mut Index) -> Result<ReconcileReport, SyncError> {
        let _ = self.drain_pending();
        self.run_reconcile(index, ReconcileMode::FullVerify)
    }

    fn run_reconcile(
        &mut self,
        index: &mut Index,
        mode: ReconcileMode,
    ) -> Result<ReconcileReport, SyncError> {
        match sync::reconcile_vault_with_mode(index, &self.config, mode) {
            Ok(report) => {
                self.rescan_requested = false;
                Ok(report)
            }
            Err(err) => {
                self.rescan_requested = true;
                Err(err)
            }
        }
    }

    fn drain_pending(&mut self) -> WatchSignal {
        let mut signal = WatchSignal::default();
        if self.rescan_requested {
            signal.needs_reconcile = true;
            signal.needs_full_verify = true;
        }
        loop {
            match self.receiver.try_recv() {
                Ok(item) => signal.merge(self.classify_event(&item)),
                Err(TryRecvError::Empty) => break,
                Err(TryRecvError::Disconnected) => {
                    if !self.disconnected {
                        self.disconnected = true;
                        signal.needs_reconcile = true;
                        signal.needs_full_verify = true;
                        signal.missed_events = true;
                    }
                    break;
                }
            }
        }
        signal
    }

    fn classify_event(&self, item: &notify::Result<Event>) -> WatchSignal {
        let Ok(event) = item else {
            return WatchSignal {
                needs_reconcile: true,
                needs_full_verify: true,
                missed_events: true,
            };
        };

        if event.need_rescan() {
            return WatchSignal {
                needs_reconcile: true,
                needs_full_verify: true,
                missed_events: true,
            };
        }

        if matches!(event.kind, EventKind::Access(_)) {
            return WatchSignal::default();
        }

        if event.paths.is_empty() {
            return WatchSignal {
                needs_reconcile: true,
                needs_full_verify: true,
                missed_events: true,
            };
        }

        let mut signal = WatchSignal::default();
        for path in &event.paths {
            signal.merge(self.classify_path(path));
        }
        signal
    }

    fn classify_path(&self, path: &Path) -> WatchSignal {
        if let Some(git_dir) = &self.external_git_dir
            && path.starts_with(git_dir)
        {
            return WatchSignal {
                needs_reconcile: true,
                needs_full_verify: true,
                missed_events: false,
            };
        }

        let relative = path
            .strip_prefix(&self.canonical_root)
            .or_else(|_| path.strip_prefix(self.config.root()));

        let Ok(relative) = relative else {
            return WatchSignal {
                needs_reconcile: true,
                needs_full_verify: true,
                missed_events: false,
            };
        };

        if matches!(
            relative.components().next(),
            Some(Component::Normal(name)) if name == ".git"
        ) {
            return WatchSignal {
                needs_reconcile: true,
                needs_full_verify: true,
                missed_events: false,
            };
        }

        if is_excluded(relative, self.config.excludes()) {
            return WatchSignal::default();
        }

        let is_existing_non_org_file = fs::symlink_metadata(path)
            .map(|meta| meta.is_file())
            .unwrap_or(false)
            && relative.extension().is_none_or(|ext| ext != "org");
        if is_existing_non_org_file {
            return WatchSignal::default();
        }

        WatchSignal {
            needs_reconcile: true,
            needs_full_verify: true,
            missed_events: false,
        }
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::sync::mpsc;

    use notify::event::{AccessKind, CreateKind, EventAttributes, Flag, ModifyKind};
    use notify::{Error as NotifyError, Event, EventKind};

    use super::{VaultWatcher, WatchSignal};
    use crate::sync::VaultConfig;

    fn test_watcher(
        root: PathBuf,
        excludes: &[&str],
    ) -> (VaultWatcher, mpsc::Sender<notify::Result<Event>>) {
        let config = VaultConfig::new(&root).with_excludes(excludes).unwrap();
        let (tx, rx) = mpsc::channel();
        let watcher = VaultWatcher {
            config,
            canonical_root: root,
            external_git_dir: None,
            receiver: rx,
            _watcher: None,
            rescan_requested: false,
            disconnected: false,
        };
        (watcher, tx)
    }

    #[test]
    fn classifies_rescan_errors_git_events_and_exclusions() {
        let root = PathBuf::from("/vault");
        let (watcher, _tx) = test_watcher(root.clone(), &["archive"]);

        let mut rescan = Event::new(EventKind::Any);
        rescan.attrs = EventAttributes::new();
        rescan.attrs.set_flag(Flag::Rescan);
        assert_eq!(
            watcher.classify_event(&Ok(rescan)),
            WatchSignal {
                needs_reconcile: true,
                needs_full_verify: true,
                missed_events: true,
            }
        );

        let err_signal = watcher.classify_event(&Err(NotifyError::generic("queue overflow")));
        assert!(err_signal.needs_reconcile);
        assert!(err_signal.needs_full_verify);
        assert!(err_signal.missed_events);

        let access = Event::new(EventKind::Access(AccessKind::Any)).add_path(root.join("a.org"));
        assert_eq!(watcher.classify_event(&Ok(access)), WatchSignal::default());

        let excluded =
            Event::new(EventKind::Create(CreateKind::File)).add_path(root.join("archive/old.org"));
        assert_eq!(
            watcher.classify_event(&Ok(excluded)),
            WatchSignal::default()
        );

        let git_head =
            Event::new(EventKind::Modify(ModifyKind::Any)).add_path(root.join(".git/HEAD"));
        assert_eq!(
            watcher.classify_event(&Ok(git_head)),
            WatchSignal {
                needs_reconcile: true,
                needs_full_verify: true,
                missed_events: false,
            }
        );

        let org_save =
            Event::new(EventKind::Modify(ModifyKind::Any)).add_path(root.join("tasks.org"));
        assert_eq!(
            watcher.classify_event(&Ok(org_save)),
            WatchSignal {
                needs_reconcile: true,
                needs_full_verify: true,
                missed_events: false,
            }
        );
    }

    #[test]
    fn channel_disconnect_triggers_full_verify_once() {
        let root = PathBuf::from("/vault");
        let (mut watcher, tx) = test_watcher(root, &[]);
        drop(tx);

        let first = watcher.drain_pending();
        assert!(first.needs_reconcile);
        assert!(first.needs_full_verify);
        assert!(first.missed_events);

        let second = watcher.drain_pending();
        assert_eq!(second, WatchSignal::default());
    }

    #[test]
    fn rescan_flag_and_watcher_error_recover_same_size_same_mtime_edits() {
        let dir =
            std::env::temp_dir().join(format!("exponential-watch-rescan-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let file_path = dir.join("note.org");
        let v1 = "* TODO First\n:PROPERTIES:\n:ID: n1\n:END:\n";
        let v2 = "* DONE Secnd\n:PROPERTIES:\n:ID: n1\n:END:\n";
        let v3 = "* TODO Third\n:PROPERTIES:\n:ID: n1\n:END:\n";
        assert_eq!(v1.len(), v2.len());
        assert_eq!(v1.len(), v3.len());

        std::fs::write(&file_path, v1).unwrap();
        let mtime = std::fs::metadata(&file_path).unwrap().modified().unwrap();

        let (mut watcher, tx) = test_watcher(dir.clone(), &[]);
        let mut index = crate::Index::open_in_memory().unwrap();
        index.reconcile_vault(watcher.config()).unwrap();

        std::fs::write(&file_path, v2).unwrap();
        std::fs::File::options()
            .write(true)
            .open(&file_path)
            .unwrap()
            .set_modified(mtime)
            .unwrap();

        let mut rescan = Event::new(EventKind::Any);
        rescan.attrs = EventAttributes::new();
        rescan.attrs.set_flag(Flag::Rescan);
        tx.send(Ok(rescan)).unwrap();

        let report = watcher.poll_reconcile(&mut index).unwrap().unwrap();
        assert_eq!(report.modified, ["note.org"]);
        assert_eq!(index.nodes_by_id("n1").unwrap()[0].title, "Secnd");

        std::fs::write(&file_path, v3).unwrap();
        std::fs::File::options()
            .write(true)
            .open(&file_path)
            .unwrap()
            .set_modified(mtime)
            .unwrap();
        tx.send(Err(NotifyError::generic("overflow"))).unwrap();

        let report = watcher.poll_reconcile(&mut index).unwrap().unwrap();
        assert_eq!(report.modified, ["note.org"]);
        assert_eq!(index.nodes_by_id("n1").unwrap()[0].title, "Third");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn save_event_detects_same_size_same_mtime_edit() {
        let dir =
            std::env::temp_dir().join(format!("exponential-watch-save-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("note.org");
        std::fs::write(&path, "* TODO First\n:PROPERTIES:\n:ID: n1\n:END:\n").unwrap();
        let mtime = std::fs::metadata(&path).unwrap().modified().unwrap();
        let (mut watcher, tx) = test_watcher(dir.clone(), &[]);
        let mut index = crate::Index::open_in_memory().unwrap();
        index.reconcile_vault(watcher.config()).unwrap();

        std::fs::write(&path, "* DONE Secnd\n:PROPERTIES:\n:ID: n1\n:END:\n").unwrap();
        std::fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(mtime)
            .unwrap();
        tx.send(Ok(
            Event::new(EventKind::Modify(ModifyKind::Any)).add_path(path)
        ))
        .unwrap();

        let report = watcher.poll_reconcile(&mut index).unwrap().unwrap();
        assert_eq!(report.modified, ["note.org"]);
        assert_eq!(index.nodes_by_id("n1").unwrap()[0].title, "Secnd");
        std::fs::remove_dir_all(dir).unwrap();
    }
}
