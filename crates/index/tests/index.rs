use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

use exponential_index::{Index, IndexError};
use exponential_org::RelationshipKind;

static NEXT_ID: AtomicUsize = AtomicUsize::new(0);

struct TempDb(PathBuf);

impl TempDb {
    fn new(label: &str) -> Self {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "exponential-index-{}-{}-{id}",
            label,
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        Self(dir.join("index.sqlite"))
    }
}

impl Drop for TempDb {
    fn drop(&mut self) {
        if let Some(parent) = self.0.parent() {
            let _ = std::fs::remove_dir_all(parent);
        }
    }
}

const PROJECT_ORG: &str = "\
:PROPERTIES:
:ID: proj-1
:EXP_SCHEMA: 1
:EXP_TYPE: project
:EXP_ENERGY: medium
:END:
#+TITLE: Launch
#+TODO: TODO ACTIVE | DONE
#+FILETAGS: :work:

* Grouping heading :group:
** Epic Alpha
:PROPERTIES:
:ID: epic-1
:EXP_TYPE: epic
:END:
*** TODO [#A] Ranked late :local:
:PROPERTIES:
:ID: task-late
:EXP_KEY: EXP-42
:EXP_RANK: b
:END:
Depends on: [[id:task-early][Early step]]
See also [[id:epic-1][Epic note]].

*** ACTIVE Ranked early
:PROPERTIES:
:ID: task-early
:EXP_RANK: B
:EXP_ENERGY: high
:END:
Body mentioning quantum widgets.
";

const STANDALONE_ORG: &str = "\
:PROPERTIES:
:EXP_SCHEMA: 1
:END:
#+TITLE: Extracted task
#+TODO: TODO ACTIVE | DONE

* TODO External child
:PROPERTIES:
:ID: task-ext
:EXP_PARENT: epic-1
:END:
Links back to [[id:task-early]].
";

#[test]
fn rebuild_after_deleting_database_recovers_identical_hierarchy_order_and_backlinks() {
    let db = TempDb::new("rebuild");
    let files = [
        ("project.org", PROJECT_ORG),
        ("standalone.org", STANDALONE_ORG),
    ];

    let mut index = Index::open(&db.0).unwrap();
    index.rebuild(files).unwrap();

    let children = index.children("epic-1").unwrap();
    let child_ids: Vec<_> = children.iter().filter_map(|n| n.id.as_deref()).collect();
    assert_eq!(child_ids, ["task-early", "task-late", "task-ext"]);

    let late = &children[1];
    assert_eq!(late.parent_id.as_deref(), Some("epic-1"));
    assert!(!late.parent_is_external);
    assert_eq!(late.tags, ["work", "group", "local"]);
    assert_eq!(late.energy.as_deref(), Some("medium"));
    assert_eq!(late.priority, Some('A'));

    let ext = &children[2];
    assert_eq!(ext.parent_id.as_deref(), Some("epic-1"));
    assert!(ext.parent_is_external);
    assert!(ext.tags.is_empty());
    assert_eq!(ext.energy, None);

    let ancestors: Vec<_> = index
        .ancestors("task-ext")
        .unwrap()
        .into_iter()
        .filter_map(|n| n.id)
        .collect();
    assert_eq!(ancestors, ["epic-1", "proj-1"]);

    let epic_backlinks = index.backlinks("epic-1").unwrap();
    assert_eq!(epic_backlinks.len(), 1);
    assert_eq!(
        epic_backlinks[0].source_node_id.as_deref(),
        Some("task-late")
    );
    assert_eq!(epic_backlinks[0].relationship, None);

    let early_backlinks = index.backlinks("task-early").unwrap();
    assert_eq!(early_backlinks.len(), 2);
    assert_eq!(
        early_backlinks[0].source_node_id.as_deref(),
        Some("task-late")
    );
    assert_eq!(
        early_backlinks[0].relationship,
        Some(RelationshipKind::DependsOn)
    );
    assert_eq!(index.outgoing_links("task-late").unwrap().len(), 2);
    assert_eq!(index.nodes_in_file("standalone.org").unwrap().len(), 1);
    assert_eq!(
        early_backlinks[1].source_node_id.as_deref(),
        Some("task-ext")
    );
    assert_eq!(early_backlinks[1].relationship, None);

    let snapshot_nodes = index.all_nodes().unwrap();
    let snapshot_search = index.search("quantum").unwrap();
    drop(index);

    std::fs::remove_file(&db.0).unwrap();

    let mut rebuilt = Index::open(&db.0).unwrap();
    rebuilt.rebuild(files).unwrap();
    assert_eq!(rebuilt.all_nodes().unwrap(), snapshot_nodes);
    assert_eq!(rebuilt.children("epic-1").unwrap(), children);
    assert_eq!(rebuilt.backlinks("task-early").unwrap(), early_backlinks);
    assert_eq!(rebuilt.search("quantum").unwrap(), snapshot_search);
}

#[test]
fn fts_search_matches_fields_handles_punctuation_and_syncs_file_updates() {
    let db = TempDb::new("fts");
    let mut index = Index::open(&db.0).unwrap();
    index.index_file("project.org", PROJECT_ORG).unwrap();

    assert_eq!(
        index.search("EXP-42").unwrap()[0].id.as_deref(),
        Some("task-late")
    );
    assert_eq!(
        index.search("quantum widgets").unwrap()[0].id.as_deref(),
        Some("task-early")
    );
    assert_eq!(
        index.search("local").unwrap()[0].id.as_deref(),
        Some("task-late")
    );
    assert!(index.search("   ").unwrap().is_empty());
    assert!(
        index
            .search("\"unclosed (foo:bar) -baz")
            .unwrap()
            .is_empty()
    );

    let updated = PROJECT_ORG.replace("quantum widgets", "solar panels");
    index.index_file("project.org", &updated).unwrap();
    assert!(index.search("quantum").unwrap().is_empty());
    assert_eq!(
        index.search("solar").unwrap()[0].id.as_deref(),
        Some("task-early")
    );

    index.remove_file("project.org").unwrap();
    assert!(index.all_nodes().unwrap().is_empty());
    assert!(index.search("solar").unwrap().is_empty());
    assert!(index.backlinks("task-early").unwrap().is_empty());
}

#[test]
fn duplicate_ids_remain_observable_and_external_parent_cycles_terminate() {
    let db = TempDb::new("edge");
    let mut index = Index::open(&db.0).unwrap();
    let a = "* TODO One\n:PROPERTIES:\n:ID: dup\n:END:\n";
    let b = "* TODO Two\n:PROPERTIES:\n:ID: dup\n:END:\n";
    let cyc_a = "* TODO CycA\n:PROPERTIES:\n:ID: cyc-a\n:EXP_PARENT: cyc-b\n:END:\n";
    let cyc_b = "* TODO CycB\n:PROPERTIES:\n:ID: cyc-b\n:EXP_PARENT: cyc-a\n:END:\n";
    index
        .rebuild([
            ("a.org", a),
            ("b.org", b),
            ("cyc_a.org", cyc_a),
            ("cyc_b.org", cyc_b),
        ])
        .unwrap();

    assert_eq!(index.nodes_by_id("dup").unwrap().len(), 2);
    assert!(matches!(
        index.ancestors("dup"),
        Err(IndexError::AmbiguousId(id)) if id == "dup"
    ));

    let chain: Vec<_> = index
        .ancestors("cyc-a")
        .unwrap()
        .into_iter()
        .filter_map(|n| n.id)
        .collect();
    assert_eq!(chain, ["cyc-b"]);
}

#[test]
fn indexes_backlog_snapshot_for_search_and_backlinks() {
    let db = TempDb::new("backlog");
    let mut index = Index::open(&db.0).unwrap();
    index
        .index_file("TODO.org", include_str!("../../../TODO.org"))
        .unwrap();

    let hits = index.search("SQLite").unwrap();
    assert!(
        hits.iter()
            .any(|node| node.exp_key.as_deref() == Some("IDX-1"))
    );

    let core_1_backlinks = index
        .backlinks("01a28f40-cd26-7769-b37d-4f8fe6964db1")
        .unwrap();
    assert!(core_1_backlinks.len() >= 5);
    assert!(
        core_1_backlinks
            .iter()
            .all(|link| link.relationship == Some(RelationshipKind::DependsOn))
    );
}

#[test]
fn in_memory_index_matches_file_backed_queries() {
    let db = TempDb::new("in-memory-parity");
    let files = [
        ("project.org", PROJECT_ORG),
        ("standalone.org", STANDALONE_ORG),
    ];

    let mut file_index = Index::open(&db.0).unwrap();
    file_index.rebuild(files).unwrap();

    let empty = Index::open_in_memory().unwrap();
    assert!(empty.all_nodes().unwrap().is_empty());

    let mem_index = Index::from_files(files).unwrap();

    assert_eq!(
        mem_index.all_nodes().unwrap(),
        file_index.all_nodes().unwrap()
    );
    assert_eq!(
        mem_index.nodes_in_file("project.org").unwrap(),
        file_index.nodes_in_file("project.org").unwrap()
    );
    assert_eq!(
        mem_index.nodes_in_file("standalone.org").unwrap(),
        file_index.nodes_in_file("standalone.org").unwrap()
    );
    assert_eq!(
        mem_index.nodes_by_id("task-early").unwrap(),
        file_index.nodes_by_id("task-early").unwrap()
    );
    assert_eq!(
        mem_index.children("epic-1").unwrap(),
        file_index.children("epic-1").unwrap()
    );
    assert_eq!(
        mem_index.ancestors("task-ext").unwrap(),
        file_index.ancestors("task-ext").unwrap()
    );
    assert_eq!(
        mem_index.backlinks("task-early").unwrap(),
        file_index.backlinks("task-early").unwrap()
    );
    assert_eq!(
        mem_index.backlinks("epic-1").unwrap(),
        file_index.backlinks("epic-1").unwrap()
    );
    assert_eq!(
        mem_index.outgoing_links("task-late").unwrap(),
        file_index.outgoing_links("task-late").unwrap()
    );
    for query in ["quantum", "EXP-42", "local"] {
        assert_eq!(
            mem_index.search(query).unwrap(),
            file_index.search(query).unwrap()
        );
    }
}

#[cfg(unix)]
mod read_only_checkout {
    use std::fs::{self, Permissions};
    use std::os::unix::fs::{MetadataExt, PermissionsExt};
    use std::path::{Path, PathBuf};
    use std::sync::atomic::Ordering;
    use std::time::SystemTime;

    use super::{Index, NEXT_ID, PROJECT_ORG, STANDALONE_ORG, TempDb};

    type Snapshot = Vec<(PathBuf, Vec<u8>, u64, SystemTime)>;

    struct ReadOnlyVault(PathBuf);

    impl ReadOnlyVault {
        fn new(label: &str) -> Self {
            let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
            let dir = std::env::temp_dir().join(format!(
                "exponential-index-ro-{}-{}-{id}",
                label,
                std::process::id()
            ));
            fs::create_dir_all(&dir).unwrap();
            Self(dir)
        }

        fn snapshot(&self) -> Snapshot {
            fn walk(root: &Path, dir: &Path, entries: &mut Snapshot) {
                for entry in fs::read_dir(dir).unwrap() {
                    let entry = entry.unwrap();
                    let path = entry.path();
                    let meta = fs::symlink_metadata(&path).unwrap();
                    if meta.is_dir() {
                        walk(root, &path, entries);
                    } else if meta.is_file() {
                        entries.push((
                            path.strip_prefix(root).unwrap().to_owned(),
                            fs::read(&path).unwrap(),
                            meta.ino(),
                            meta.modified().unwrap(),
                        ));
                    }
                }
            }

            let mut entries = Vec::new();
            walk(&self.0, &self.0, &mut entries);
            entries.sort_by(|left, right| left.0.cmp(&right.0));
            entries
        }

        fn set_read_only(&self) {
            fn lock(dir: &Path) {
                for entry in fs::read_dir(dir).unwrap() {
                    let path = entry.unwrap().path();
                    if path.is_dir() {
                        lock(&path);
                    } else {
                        fs::set_permissions(&path, Permissions::from_mode(0o444)).unwrap();
                    }
                }
                fs::set_permissions(dir, Permissions::from_mode(0o555)).unwrap();
            }

            lock(&self.0);
        }
    }

    impl Drop for ReadOnlyVault {
        fn drop(&mut self) {
            fn unlock(dir: &Path) {
                let _ = fs::set_permissions(dir, Permissions::from_mode(0o755));
                if let Ok(entries) = fs::read_dir(dir) {
                    for entry in entries.flatten() {
                        let path = entry.path();
                        if path.is_dir() {
                            unlock(&path);
                        } else {
                            let _ = fs::set_permissions(&path, Permissions::from_mode(0o644));
                        }
                    }
                }
            }

            unlock(&self.0);
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn indexing_read_only_checkout_in_memory_writes_no_files_and_preserves_bytes() {
        let vault = ReadOnlyVault::new("checkout");
        let nested = vault.0.join("nested");
        fs::create_dir(&nested).unwrap();
        fs::write(vault.0.join("project.org"), PROJECT_ORG).unwrap();
        fs::write(nested.join("standalone.org"), STANDALONE_ORG).unwrap();
        fs::write(nested.join("notes.txt"), b"keep untouched\r\n").unwrap();

        let before = vault.snapshot();
        vault.set_read_only();

        let project_src = fs::read_to_string(vault.0.join("project.org")).unwrap();
        let standalone_src = fs::read_to_string(nested.join("standalone.org")).unwrap();
        let loaded = [
            ("project.org", project_src.as_str()),
            ("nested/standalone.org", standalone_src.as_str()),
        ];

        let mem_index = Index::from_files(loaded).unwrap();

        let db = TempDb::new("ro-compare");
        let mut file_index = Index::open(&db.0).unwrap();
        file_index.rebuild(loaded).unwrap();

        assert_eq!(
            mem_index.all_nodes().unwrap(),
            file_index.all_nodes().unwrap()
        );
        assert_eq!(
            mem_index.children("epic-1").unwrap(),
            file_index.children("epic-1").unwrap()
        );
        assert_eq!(
            mem_index.ancestors("task-ext").unwrap(),
            file_index.ancestors("task-ext").unwrap()
        );
        assert_eq!(
            mem_index.backlinks("task-early").unwrap(),
            file_index.backlinks("task-early").unwrap()
        );
        assert_eq!(
            mem_index.search("quantum").unwrap(),
            file_index.search("quantum").unwrap()
        );
        assert_eq!(vault.snapshot(), before);
    }
}
