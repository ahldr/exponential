use std::collections::BTreeSet;
use std::fs::{self, File};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant, SystemTime};

use exponential_index::{
    Index, ReconcileMode, ReconcileReport, Renamed, VaultConfig, VaultWatcher, discover_org_files,
    reconcile_vault, reconcile_vault_with_mode,
};

static NEXT_ID: AtomicUsize = AtomicUsize::new(0);

struct TempDir(PathBuf);

impl TempDir {
    fn new(label: &str) -> Self {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "exponential-sync-{}-{}-{id}",
            label,
            std::process::id()
        ));
        fs::create_dir_all(&dir).unwrap();
        Self(dir)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDir {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

type VaultSnapshot = Vec<(PathBuf, Vec<u8>, SystemTime)>;

fn snapshot_tree(root: &Path) -> VaultSnapshot {
    fn walk(root: &Path, dir: &Path, out: &mut VaultSnapshot) {
        for entry in fs::read_dir(dir).unwrap() {
            let entry = entry.unwrap();
            let path = entry.path();
            let meta = fs::symlink_metadata(&path).unwrap();
            if meta.is_dir() {
                walk(root, &path, out);
            } else if meta.is_file() {
                out.push((
                    path.strip_prefix(root).unwrap().to_owned(),
                    fs::read(&path).unwrap(),
                    meta.modified().unwrap(),
                ));
            }
        }
    }

    let mut out = Vec::new();
    walk(root, root, &mut out);
    out.sort_by(|left, right| left.0.cmp(&right.0));
    out
}

fn assert_matches_fresh_rebuild(index: &Index, config: &VaultConfig, search_terms: &[&str]) {
    let paths = discover_org_files(config).unwrap();
    let loaded: Vec<(String, String)> = paths
        .iter()
        .map(|rel| {
            let full = config.root().join(rel);
            (rel.clone(), fs::read_to_string(full).unwrap())
        })
        .collect();
    let fresh = Index::from_files(
        loaded
            .iter()
            .map(|(path, source)| (path.as_str(), source.as_str())),
    )
    .unwrap();

    let all_reconciled = index.all_nodes().unwrap();
    let all_fresh = fresh.all_nodes().unwrap();
    assert_eq!(all_reconciled, all_fresh);

    let ids: BTreeSet<String> = all_fresh
        .iter()
        .filter_map(|node| node.id.clone())
        .collect();
    for id in &ids {
        assert_eq!(index.children(id).unwrap(), fresh.children(id).unwrap());
        assert_eq!(index.backlinks(id).unwrap(), fresh.backlinks(id).unwrap());
        assert_eq!(
            index.outgoing_links(id).unwrap(),
            fresh.outgoing_links(id).unwrap()
        );
    }

    for rel in &paths {
        assert_eq!(
            index.nodes_in_file(rel).unwrap(),
            fresh.nodes_in_file(rel).unwrap()
        );
        assert_eq!(
            index.attachments_in_file(rel).unwrap(),
            fresh.attachments_in_file(rel).unwrap()
        );
    }

    for term in search_terms {
        assert_eq!(index.search(term).unwrap(), fresh.search(term).unwrap());
    }
}

fn write_preserving_mtime(path: &Path, content: &str, mtime: SystemTime) {
    fs::write(path, content).unwrap();
    let file = File::options().write(true).open(path).unwrap();
    file.set_modified(mtime).unwrap();
}

fn wait_for_change(
    watcher: &mut VaultWatcher,
    index: &mut Index,
    timeout: Duration,
) -> ReconcileReport {
    let deadline = Instant::now() + timeout;
    loop {
        let now = Instant::now();
        assert!(
            now < deadline,
            "timed out waiting for watcher to report vault changes"
        );
        if let Some(report) = watcher.wait_and_reconcile(index, deadline - now).unwrap()
            && report.has_changes()
        {
            return report;
        }
    }
}

const PROJECT_V1: &str = "\
:PROPERTIES:
:ID: proj-1
:EXP_SCHEMA: 1
:EXP_TYPE: project
:END:
#+TITLE: Launch
#+TODO: TODO ACTIVE | DONE

* TODO Build rocket
:PROPERTIES:
:ID: task-1
:END:
Depends on: [[id:note-1][Design doc]]
Mentions tungsten nozzles.
";

const NOTE_ORG: &str = "\
:PROPERTIES:
:ID: note-1
:EXP_SCHEMA: 1
:EXP_TYPE: note
:END:
#+TITLE: Design doc
[[attachment:diagram.png]]
";

const OBSOLETE_ORG: &str = "\
* TODO Drop me
:PROPERTIES:
:ID: task-drop
:END:
Obsolete zeppelin plans.
";

#[test]
fn offline_replicas_preserve_conflict_then_converge_after_manual_resolution() {
    let left = TempDir::new("replica-left");
    let right = TempDir::new("replica-right");
    let backup = TempDir::new("replica-conflict-backup");
    let base = "* TODO Shared\n:PROPERTIES:\n:ID: shared\n:END:\nOriginal plan.\n";
    let left_edit = base.replace("Original plan.", "Left offline plan.");
    let right_edit = base.replace("Original plan.", "Right offline plan.");
    let resolved = base.replace("Original plan.", "Left offline plan.\nRight offline plan.");
    let copy = "tasks.sync-conflict-20261219-120000-DEVICE.org";
    let configs = [
        VaultConfig::new(left.path()),
        VaultConfig::new(right.path()),
    ];
    let mut indexes = [
        Index::open_in_memory().unwrap(),
        Index::open_in_memory().unwrap(),
    ];

    for (vault, index) in [left.path(), right.path()].into_iter().zip(&mut indexes) {
        fs::write(vault.join("tasks.org"), base).unwrap();
        index.reconcile_vault(&VaultConfig::new(vault)).unwrap();
    }

    fs::write(left.path().join("tasks.org"), &left_edit).unwrap();
    fs::write(right.path().join("tasks.org"), &right_edit).unwrap();
    fs::write(
        left.path().join("left.org"),
        "* TODO Left addition\n:PROPERTIES:\n:ID: left\n:END:\n[[id:shared]]\n",
    )
    .unwrap();
    fs::write(
        right.path().join("right.org"),
        "* TODO Right addition\n:PROPERTIES:\n:ID: right\n:END:\n[[id:shared]]\n",
    )
    .unwrap();
    for (index, config) in indexes.iter_mut().zip(&configs) {
        index.reconcile_vault(config).unwrap();
    }
    assert_eq!(indexes[0].search("Left offline").unwrap().len(), 1);
    assert_eq!(indexes[1].search("Right offline").unwrap().len(), 1);

    // Simulate file replication, retaining the losing version as a conflict copy.
    for vault in [left.path(), right.path()] {
        fs::write(vault.join("tasks.org"), &left_edit).unwrap();
        fs::write(vault.join(copy), &right_edit).unwrap();
    }
    fs::copy(left.path().join("left.org"), right.path().join("left.org")).unwrap();
    fs::copy(
        right.path().join("right.org"),
        left.path().join("right.org"),
    )
    .unwrap();
    let findings = exponential_org::diagnose(&[("tasks.org", &left_edit), (copy, &right_edit)]);
    assert!(
        findings
            .iter()
            .any(|d| d.path == copy && d.message == "Syncthing conflict copy")
    );
    assert_eq!(
        findings
            .iter()
            .filter(|d| d.message.contains("duplicate ID"))
            .count(),
        2
    );
    for (index, config) in indexes.iter_mut().zip(&configs) {
        index
            .reconcile_vault_with_mode(config, ReconcileMode::FullVerify)
            .unwrap();
        assert_eq!(index.nodes_by_id("shared").unwrap().len(), 2);
        assert_matches_fresh_rebuild(index, config, &["Left", "Right"]);
    }

    // The operator retains exact source versions outside both active vaults.
    fs::copy(
        left.path().join("tasks.org"),
        backup.path().join("left.org"),
    )
    .unwrap();
    fs::copy(left.path().join(copy), backup.path().join("right.org")).unwrap();
    for vault in [left.path(), right.path()] {
        fs::write(vault.join("tasks.org"), &resolved).unwrap();
        fs::remove_file(vault.join(copy)).unwrap();
    }
    assert_eq!(
        fs::read(backup.path().join("left.org")).unwrap(),
        left_edit.as_bytes()
    );
    assert_eq!(
        fs::read(backup.path().join("right.org")).unwrap(),
        right_edit.as_bytes()
    );
    for (index, config) in indexes.iter_mut().zip(&configs) {
        index
            .reconcile_vault_with_mode(config, ReconcileMode::FullVerify)
            .unwrap();
        assert_eq!(index.nodes_by_id("shared").unwrap().len(), 1);
        assert_eq!(index.backlinks("shared").unwrap().len(), 2);
        assert_eq!(index.search("Left offline").unwrap().len(), 1);
        assert_eq!(index.search("Right offline").unwrap().len(), 1);
        assert_matches_fresh_rebuild(index, config, &["Left", "Right", "Original"]);
    }
    assert_eq!(
        indexes[0].all_nodes().unwrap(),
        indexes[1].all_nodes().unwrap()
    );
    assert_eq!(
        indexes[0].backlinks("shared").unwrap(),
        indexes[1].backlinks("shared").unwrap()
    );
}

#[test]
fn reconcile_detects_saves_renames_deletes_and_exclusions_matching_fresh_rebuild() {
    let vault = TempDir::new("reconcile-vault");
    let db_dir = TempDir::new("reconcile-db");
    let outside = TempDir::new("reconcile-outside");

    fs::create_dir_all(vault.path().join("archive")).unwrap();
    fs::create_dir_all(vault.path().join(".git")).unwrap();
    fs::write(vault.path().join("project.org"), PROJECT_V1).unwrap();
    fs::write(vault.path().join("note.org"), NOTE_ORG).unwrap();
    fs::write(vault.path().join("obsolete.org"), OBSOLETE_ORG).unwrap();
    fs::write(vault.path().join("archive/ignored.org"), "* TODO Skip\n").unwrap();
    fs::write(vault.path().join(".git/ignored.org"), "* TODO Git decoy\n").unwrap();
    fs::write(vault.path().join("readme.txt"), "not an org file\n").unwrap();

    #[cfg(unix)]
    {
        fs::write(outside.path().join("linked.org"), "* TODO Outside link\n").unwrap();
        std::os::unix::fs::symlink(
            outside.path().join("linked.org"),
            vault.path().join("symlink.org"),
        )
        .unwrap();
    }

    let config = VaultConfig::new(vault.path())
        .with_excludes(["./archive"])
        .unwrap();
    let mut index = Index::open(db_dir.path().join("index.sqlite")).unwrap();

    let before = snapshot_tree(vault.path());
    let first = reconcile_vault(&mut index, &config).unwrap();
    assert_eq!(
        first,
        ReconcileReport {
            added: vec![
                "note.org".to_owned(),
                "obsolete.org".to_owned(),
                "project.org".to_owned(),
            ],
            modified: Vec::new(),
            removed: Vec::new(),
            renamed: Vec::new(),
            unchanged: 0,
            checkout_changed: false,
        }
    );
    assert_eq!(snapshot_tree(vault.path()), before);
    assert_matches_fresh_rebuild(&index, &config, &["tungsten", "zeppelin", "Design"]);

    let noop = reconcile_vault(&mut index, &config).unwrap();
    assert!(!noop.has_changes());
    assert_eq!(noop.unchanged, 3);

    // Apply a save, a rename into a subdirectory, a delete, an addition, and ignored edits.
    let updated_project = PROJECT_V1.replace("tungsten nozzles", "ceramic thrusters");
    fs::write(vault.path().join("project.org"), updated_project).unwrap();
    fs::create_dir_all(vault.path().join("docs")).unwrap();
    fs::rename(
        vault.path().join("note.org"),
        vault.path().join("docs/design.org"),
    )
    .unwrap();
    fs::remove_file(vault.path().join("obsolete.org")).unwrap();
    fs::write(
        vault.path().join("added.org"),
        "* TODO New task\n:PROPERTIES:\n:ID: task-new\n:END:\nLinks [[id:note-1]].\n",
    )
    .unwrap();
    fs::write(
        vault.path().join("archive/ignored.org"),
        "* DONE Still skipped\n",
    )
    .unwrap();
    fs::write(vault.path().join("readme.txt"), "changed non-org file\n").unwrap();

    let after_edits = snapshot_tree(vault.path());
    let second = index.reconcile_vault(&config).unwrap();
    assert_eq!(
        second,
        ReconcileReport {
            added: vec!["added.org".to_owned()],
            modified: vec!["project.org".to_owned()],
            removed: vec!["obsolete.org".to_owned()],
            renamed: vec![Renamed {
                from: "note.org".to_owned(),
                to: "docs/design.org".to_owned(),
            }],
            unchanged: 0,
            checkout_changed: false,
        }
    );
    assert_eq!(snapshot_tree(vault.path()), after_edits);
    assert!(index.search("tungsten").unwrap().is_empty());
    assert!(index.search("zeppelin").unwrap().is_empty());
    assert_eq!(index.search("ceramic").unwrap().len(), 1);
    assert_eq!(
        index.nodes_by_id("note-1").unwrap()[0].path,
        "docs/design.org"
    );
    assert_eq!(index.backlinks("note-1").unwrap().len(), 2);
    assert_matches_fresh_rebuild(
        &index,
        &config,
        &["tungsten", "ceramic", "zeppelin", "Design"],
    );
}

#[test]
fn incremental_subtree_edits_moves_and_deletions_match_fresh_scans() {
    let vault = TempDir::new("subtree-changes");
    let source = vault.path().join("source.org");
    let destination = vault.path().join("destination.org");
    let source_parent = "* TODO Source\n:PROPERTIES:\n:ID: source\n:END:\n";
    let destination_parent = "* TODO Destination\n:PROPERTIES:\n:ID: destination\n:END:\n";
    let subtree = "** TODO Original\n:PROPERTIES:\n:ID: moving\n:END:\n[[id:destination]]\n*** TODO Child\n:PROPERTIES:\n:ID: child\n:END:\n";
    fs::write(&source, format!("{source_parent}{subtree}")).unwrap();
    fs::write(&destination, destination_parent).unwrap();
    let config = VaultConfig::new(vault.path());
    let mut index = Index::open_in_memory().unwrap();
    index.reconcile_vault(&config).unwrap();
    assert_matches_fresh_rebuild(&index, &config, &["Original", "Revised"]);

    let edited = subtree.replace("Original", "Revised");
    fs::write(&source, format!("{source_parent}{edited}")).unwrap();
    index.reconcile_vault(&config).unwrap();
    assert!(index.search("Original").unwrap().is_empty());
    assert_eq!(index.search("Revised").unwrap().len(), 1);
    assert_matches_fresh_rebuild(&index, &config, &["Original", "Revised"]);

    let source_before = fs::read_to_string(&source).unwrap();
    let destination_before = fs::read_to_string(&destination).unwrap();
    let moved = exponential_org::refile_subtree_to(
        &source_before,
        &source_before,
        exponential_org::EditTarget::Id("moving"),
        &destination_before,
        &destination_before,
        exponential_org::EditTarget::Id("destination"),
    )
    .unwrap();
    assert_eq!(moved.source, source_parent);
    assert_eq!(moved.destination, format!("{destination_parent}{edited}"));
    fs::write(&source, moved.source).unwrap();
    fs::write(&destination, moved.destination).unwrap();
    index.reconcile_vault(&config).unwrap();
    assert!(index.children("source").unwrap().is_empty());
    assert_eq!(
        index.children("destination").unwrap()[0].id.as_deref(),
        Some("moving")
    );
    assert_eq!(
        index.children("moving").unwrap()[0].id.as_deref(),
        Some("child")
    );
    assert_eq!(
        index.nodes_by_id("moving").unwrap()[0].path,
        "destination.org"
    );
    assert_eq!(index.backlinks("destination").unwrap().len(), 1);
    assert_matches_fresh_rebuild(&index, &config, &["Original", "Revised"]);

    fs::write(&destination, destination_parent).unwrap();
    index.reconcile_vault(&config).unwrap();
    assert!(index.nodes_by_id("moving").unwrap().is_empty());
    assert!(index.nodes_by_id("child").unwrap().is_empty());
    assert!(index.backlinks("destination").unwrap().is_empty());
    assert!(index.search("Revised").unwrap().is_empty());
    assert_matches_fresh_rebuild(&index, &config, &["Original", "Revised"]);
}

#[test]
fn reconcile_detects_checkout_changes_even_when_size_and_mtime_stay_identical() {
    let vault = TempDir::new("checkout-vault");
    let db_dir = TempDir::new("checkout-db");

    fs::create_dir_all(vault.path().join(".git/refs/heads")).unwrap();
    fs::write(vault.path().join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
    fs::write(
        vault.path().join(".git/refs/heads/main"),
        "1111111111111111111111111111111111111111\n",
    )
    .unwrap();

    let v1 = "* TODO Alpha\n:PROPERTIES:\n:ID: t-1\n:END:\n";
    let v2 = "* DONE Beta!\n:PROPERTIES:\n:ID: t-1\n:END:\n";
    let v3 = "* TODO Gamma\n:PROPERTIES:\n:ID: t-1\n:END:\n";
    assert_eq!(v1.len(), v2.len());
    assert_eq!(v1.len(), v3.len());

    let tasks_path = vault.path().join("tasks.org");
    fs::write(&tasks_path, v1).unwrap();
    let orig_mtime = fs::metadata(&tasks_path).unwrap().modified().unwrap();

    let config = VaultConfig::new(vault.path());
    let mut index = Index::open(db_dir.path().join("index.sqlite")).unwrap();
    let initial = reconcile_vault(&mut index, &config).unwrap();
    assert_eq!(initial.added, ["tasks.org"]);
    assert!(!initial.checkout_changed);

    // Same-size, same-mtime edit without Git change: Fast skips it, FullVerify catches it.
    write_preserving_mtime(&tasks_path, v2, orig_mtime);
    let fast_skip = reconcile_vault(&mut index, &config).unwrap();
    assert!(!fast_skip.has_changes());
    assert_eq!(index.nodes_by_id("t-1").unwrap()[0].title, "Alpha");

    let full = reconcile_vault_with_mode(&mut index, &config, ReconcileMode::FullVerify).unwrap();
    assert_eq!(full.modified, ["tasks.org"]);
    assert!(!full.checkout_changed);
    assert_eq!(index.nodes_by_id("t-1").unwrap()[0].title, "Beta!");

    // Same-size, same-mtime edit accompanied by a Git branch switch (.git/HEAD change):
    // regular Fast reconcile detects checkout_changed and verifies content hashes.
    write_preserving_mtime(&tasks_path, v3, orig_mtime);
    fs::write(vault.path().join(".git/HEAD"), "ref: refs/heads/feature\n").unwrap();
    fs::write(
        vault.path().join(".git/refs/heads/feature"),
        "2222222222222222222222222222222222222222\n",
    )
    .unwrap();

    let checkout_report = reconcile_vault(&mut index, &config).unwrap();
    assert!(checkout_report.checkout_changed);
    assert_eq!(checkout_report.modified, ["tasks.org"]);
    assert_eq!(index.nodes_by_id("t-1").unwrap()[0].title, "Gamma");
    assert_matches_fresh_rebuild(&index, &config, &["Alpha", "Beta", "Gamma"]);

    // Same-branch ref advance (e.g., git reset / git pull) also triggers checkout_changed.
    write_preserving_mtime(&tasks_path, v1, orig_mtime);
    fs::write(
        vault.path().join(".git/refs/heads/feature"),
        "3333333333333333333333333333333333333333\n",
    )
    .unwrap();

    let ref_report = reconcile_vault(&mut index, &config).unwrap();
    assert!(ref_report.checkout_changed);
    assert_eq!(ref_report.modified, ["tasks.org"]);
    assert_eq!(index.nodes_by_id("t-1").unwrap()[0].title, "Alpha");
    assert_matches_fresh_rebuild(&index, &config, &["Alpha", "Gamma"]);
}

#[test]
fn watcher_recovers_missed_events_and_tracks_live_filesystem_changes() {
    let vault = TempDir::new("watch-vault");
    let db_dir = TempDir::new("watch-db");

    fs::create_dir_all(vault.path().join(".git/refs/heads")).unwrap();
    fs::write(vault.path().join(".git/HEAD"), "ref: refs/heads/main\n").unwrap();
    fs::write(
        vault.path().join(".git/refs/heads/main"),
        "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa\n",
    )
    .unwrap();

    let a_v1 = "* TODO Alpha\n:PROPERTIES:\n:ID: id-a\n:END:\n";
    let a_v2 = "* TODO Bravo\n:PROPERTIES:\n:ID: id-a\n:END:\n";
    let a_v3 = "* DONE Delta\n:PROPERTIES:\n:ID: id-a\n:END:\n";
    let a_v4 = "* TODO Omega\n:PROPERTIES:\n:ID: id-a\n:END:\n";
    assert_eq!(a_v3.len(), a_v4.len());

    fs::write(vault.path().join("a.org"), a_v1).unwrap();
    fs::write(
        vault.path().join("b.org"),
        "* TODO Movable\n:PROPERTIES:\n:ID: id-b\n:END:\n",
    )
    .unwrap();
    fs::write(
        vault.path().join("c.org"),
        "* TODO Removable\n:PROPERTIES:\n:ID: id-c\n:END:\n",
    )
    .unwrap();

    let config = VaultConfig::new(vault.path());
    let mut index = Index::open(db_dir.path().join("index.sqlite")).unwrap();
    reconcile_vault(&mut index, &config).unwrap();

    // Missed event: edit occurs before the watcher starts.
    fs::write(vault.path().join("a.org"), a_v2).unwrap();

    let mut watcher = VaultWatcher::new(config.clone()).unwrap();
    watcher.request_rescan();
    let rescan_report = watcher
        .poll_reconcile(&mut index)
        .unwrap()
        .expect("rescan must reconcile");
    assert_eq!(rescan_report.modified, ["a.org"]);
    assert_eq!(index.nodes_by_id("id-a").unwrap()[0].title, "Bravo");
    assert_matches_fresh_rebuild(&index, &config, &["Alpha", "Bravo", "Movable"]);

    // Drain any initial watcher startup noise before triggering live edits.
    let _ = watcher.force_reconcile(&mut index).unwrap();
    assert!(watcher.poll_reconcile(&mut index).unwrap().is_none());

    let timeout = Duration::from_secs(5);

    // Live save.
    fs::write(vault.path().join("a.org"), a_v3).unwrap();
    let save_report = wait_for_change(&mut watcher, &mut index, timeout);
    assert_eq!(save_report.modified, ["a.org"]);
    assert_eq!(index.nodes_by_id("id-a").unwrap()[0].title, "Delta");
    assert_matches_fresh_rebuild(&index, &config, &["Bravo", "Delta"]);

    // Live rename.
    fs::rename(vault.path().join("b.org"), vault.path().join("b_moved.org")).unwrap();
    let rename_report = wait_for_change(&mut watcher, &mut index, timeout);
    assert_eq!(
        rename_report.renamed,
        vec![Renamed {
            from: "b.org".to_owned(),
            to: "b_moved.org".to_owned(),
        }]
    );
    assert_eq!(index.nodes_by_id("id-b").unwrap()[0].path, "b_moved.org");
    assert_matches_fresh_rebuild(&index, &config, &["Delta", "Movable"]);

    // Live delete.
    fs::remove_file(vault.path().join("c.org")).unwrap();
    let delete_report = wait_for_change(&mut watcher, &mut index, timeout);
    assert_eq!(delete_report.removed, ["c.org"]);
    assert!(index.nodes_by_id("id-c").unwrap().is_empty());
    assert_matches_fresh_rebuild(&index, &config, &["Removable", "Movable"]);

    // Live Git checkout switch with preserved size and mtime.
    let a_path = vault.path().join("a.org");
    let a_mtime = fs::metadata(&a_path).unwrap().modified().unwrap();
    write_preserving_mtime(&a_path, a_v4, a_mtime);
    fs::write(
        vault.path().join(".git/refs/heads/topic"),
        "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\n",
    )
    .unwrap();
    fs::write(vault.path().join(".git/HEAD"), "ref: refs/heads/topic\n").unwrap();
    let checkout_report = wait_for_change(&mut watcher, &mut index, timeout);
    assert!(checkout_report.checkout_changed);
    assert_eq!(checkout_report.modified, ["a.org"]);
    assert_eq!(index.nodes_by_id("id-a").unwrap()[0].title, "Omega");
    assert_matches_fresh_rebuild(&index, &config, &["Delta", "Omega"]);
}

#[test]
fn cross_file_move_reconciles_like_a_fresh_file_rebuild() {
    use exponential_org::{EditTarget, MoveEndpoint, WriteCoordinator, read_revision};

    let vault = TempDir::new("move-vault");
    let state = TempDir::new("move-state");
    let source = vault.path().join("source.org");
    let destination = vault.path().join("destination.org");
    fs::write(&source, "* TODO Move\n:PROPERTIES:\n:ID: move-id\n:END:\n").unwrap();
    fs::write(
        &destination,
        "* Destination\n:PROPERTIES:\n:ID: destination-id\n:END:\n",
    )
    .unwrap();
    let config = VaultConfig::new(vault.path());
    let mut index = Index::open_in_memory().unwrap();
    index.reconcile_vault(&config).unwrap();
    let coordinator = WriteCoordinator::new(state.path());
    coordinator
        .move_subtree_checked(
            MoveEndpoint {
                path: &source,
                revision: read_revision(&source).unwrap().revision,
                target: EditTarget::Id("move-id"),
            },
            MoveEndpoint {
                path: &destination,
                revision: read_revision(&destination).unwrap().revision,
                target: EditTarget::Id("destination-id"),
            },
        )
        .unwrap();
    index.reconcile_vault(&config).unwrap();
    assert_matches_fresh_rebuild(&index, &config, &["Move"]);
    let nodes = index.all_nodes().unwrap();
    assert_eq!(
        nodes
            .iter()
            .filter(|node| node.id.as_deref() == Some("move-id"))
            .count(),
        1
    );
}
