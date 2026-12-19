use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicUsize, Ordering};

use exponential_index::{
    AttachmentPathError, Index, ReferenceMatchKind, ReferenceResolution, local_date_from_ymd,
    resolve_attachment_path,
};
use exponential_org::RelationshipKind;

static NEXT_ID: AtomicUsize = AtomicUsize::new(0);

struct TempDb(PathBuf);

impl TempDb {
    fn new(label: &str) -> Self {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "exponential-index-roam-{}-{}-{id}",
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

#[test]
fn resolves_file_and_headline_ids_titles_aliases_and_diagnoses_ambiguity() {
    let alpha_org = "\
:PROPERTIES:
:ID: file-alpha
:EXP_SCHEMA: 1
:ROAM_ALIASES: \"Project Alpha\" alpha-1 \"Core Platform\"
:END:
#+TITLE: Core Platform

* Architecture Note
:PROPERTIES:
:ID: head-arch
:ROAM_ALIASES: \"System Design\" shared-alias
:END:
Details on modular boundaries.
";

    let beta_org = "\
:PROPERTIES:
:ID: file-beta
:ROAM_ALIASES: \"Architecture Note\" shared-alias
:END:
#+TITLE: Beta Notes

* First duplicate
:PROPERTIES:
:ID: dup-id
:END:
";

    let gamma_org = "\
* Second duplicate
:PROPERTIES:
:ID: dup-id
:END:
";

    let files = [
        ("alpha.org", alpha_org),
        ("beta.org", beta_org),
        ("gamma.org", gamma_org),
    ];
    let mut index = Index::from_files(files).unwrap();
    let today = local_date_from_ymd(2026, 12, 19).unwrap();

    let by_file_id = index.resolve_reference("file-alpha").unwrap();
    assert!(matches!(
        by_file_id,
        ReferenceResolution::Resolved(ref m)
            if m.kind == ReferenceMatchKind::Id
                && m.node.id.as_deref() == Some("file-alpha")
                && m.node.aliases == ["Project Alpha", "alpha-1", "Core Platform"]
    ));

    let by_self_title = index.resolve_reference("Core Platform").unwrap();
    assert!(matches!(
        by_self_title,
        ReferenceResolution::Resolved(ref m)
            if m.kind == ReferenceMatchKind::Title
                && m.node.id.as_deref() == Some("file-alpha")
    ));

    let by_file_alias = index.resolve_reference("Project Alpha").unwrap();
    assert!(matches!(
        by_file_alias,
        ReferenceResolution::Resolved(ref m)
            if m.kind == ReferenceMatchKind::Alias
                && m.node.id.as_deref() == Some("file-alpha")
    ));

    let by_head_id = index.resolve_reference("head-arch").unwrap();
    assert!(matches!(
        by_head_id,
        ReferenceResolution::Resolved(ref m)
            if m.kind == ReferenceMatchKind::Id && m.node.level == 1
    ));
    let by_head_alias = index.resolve_reference("System Design").unwrap();
    assert!(matches!(
        by_head_alias,
        ReferenceResolution::Resolved(ref m)
            if m.kind == ReferenceMatchKind::Alias && m.node.id.as_deref() == Some("head-arch")
    ));

    assert_eq!(
        index.resolve_id("Project Alpha").unwrap(),
        ReferenceResolution::Missing {
            query: "Project Alpha".into()
        }
    );
    assert!(matches!(
        index.resolve_id("file-alpha").unwrap(),
        ReferenceResolution::Resolved(ref m) if m.kind == ReferenceMatchKind::Id
    ));

    let fts_hits = index.search("Project Alpha").unwrap();
    assert_eq!(fts_hits.len(), 1);
    assert_eq!(fts_hits[0].id.as_deref(), Some("file-alpha"));

    let query_hits = index
        .query_str("\"System Design\"", today)
        .unwrap()
        .flat()
        .unwrap();
    assert_eq!(query_hits.len(), 1);
    assert_eq!(query_hits[0].id.as_deref(), Some("head-arch"));

    let dup_id = index.resolve_reference("dup-id").unwrap();
    let ReferenceResolution::Ambiguous { query, matches } = dup_id else {
        panic!("expected ambiguous duplicate ID");
    };
    assert_eq!(query, "dup-id");
    assert_eq!(matches.len(), 2);
    assert!(
        matches
            .iter()
            .all(|item| item.kind == ReferenceMatchKind::Id)
    );
    assert_eq!(
        matches
            .iter()
            .map(|item| item.node.path.as_str())
            .collect::<Vec<_>>(),
        ["beta.org", "gamma.org"]
    );

    let shared_alias_nodes = index.nodes_by_alias("shared-alias").unwrap();
    assert_eq!(
        shared_alias_nodes
            .iter()
            .filter_map(|n| n.id.as_deref())
            .collect::<Vec<_>>(),
        ["head-arch", "file-beta"]
    );
    let dup_alias = index.resolve_reference("shared-alias").unwrap();
    assert!(matches!(
        dup_alias,
        ReferenceResolution::Ambiguous { ref matches, .. } if matches.len() == 2
    ));

    let collision = index.resolve_reference("Architecture Note").unwrap();
    let ReferenceResolution::Ambiguous { matches, .. } = collision else {
        panic!("expected title/alias collision to be ambiguous");
    };
    assert_eq!(matches.len(), 2);
    assert_eq!(matches[0].kind, ReferenceMatchKind::Title);
    assert_eq!(matches[0].node.id.as_deref(), Some("head-arch"));
    assert_eq!(matches[1].kind, ReferenceMatchKind::Alias);
    assert_eq!(matches[1].node.id.as_deref(), Some("file-beta"));

    index.remove_file("beta.org").unwrap();
    assert!(matches!(
        index.resolve_reference("Architecture Note").unwrap(),
        ReferenceResolution::Resolved(ref m)
            if m.kind == ReferenceMatchKind::Title && m.node.id.as_deref() == Some("head-arch")
    ));
    assert!(matches!(
        index.resolve_reference("dup-id").unwrap(),
        ReferenceResolution::Resolved(ref m) if m.node.path == "gamma.org"
    ));
    assert_eq!(index.nodes_by_alias("shared-alias").unwrap().len(), 1);
}

#[test]
fn backlinks_and_outgoing_links_span_file_and_headline_nodes_excluding_exp_parent() {
    let hub_org = "\
:PROPERTIES:
:ID: file-hub
:EXP_SCHEMA: 1
:EXP_TYPE: project
:END:
#+TITLE: Knowledge Hub

Overview referencing [[id:head-note][Research note]] and [[id:file-leaf]].
";

    let leaf_org = "\
:PROPERTIES:
:ID: file-leaf
:EXP_PARENT: file-hub
:END:
#+TITLE: Extracted Epic

* Research note
:PROPERTIES:
:ID: head-note
:END:
Depends on: [[id:file-hub][Hub overview]]
Also see [[id:file-hub]].
";

    let external_task_org = "\
* TODO Detached task
:PROPERTIES:
:ID: task-ext
:EXP_PARENT: head-note
:END:
No body links here.
";

    let index = Index::from_files([
        ("hub.org", hub_org),
        ("leaf.org", leaf_org),
        ("task.org", external_task_org),
    ])
    .unwrap();

    let hub_out = index.outgoing_links("file-hub").unwrap();
    assert_eq!(hub_out.len(), 2);
    assert_eq!(hub_out[0].target_id, "head-note");
    assert_eq!(hub_out[0].description.as_deref(), Some("Research note"));
    assert_eq!(hub_out[1].target_id, "file-leaf");
    assert_eq!(hub_out[1].description, None);

    let head_backlinks = index.backlinks("head-note").unwrap();
    assert_eq!(head_backlinks.len(), 1);
    assert_eq!(
        head_backlinks[0].source_node_id.as_deref(),
        Some("file-hub")
    );
    assert_eq!(head_backlinks[0].source_title, "Knowledge Hub");
    assert_eq!(
        head_backlinks[0].description.as_deref(),
        Some("Research note")
    );
    assert_eq!(index.children("head-note").unwrap().len(), 1);
    assert!(index.outgoing_links("task-ext").unwrap().is_empty());

    let hub_backlinks = index.backlinks("file-hub").unwrap();
    assert_eq!(hub_backlinks.len(), 2);
    assert!(
        hub_backlinks
            .iter()
            .all(|link| link.source_node_id.as_deref() == Some("head-note"))
    );
    assert_eq!(
        hub_backlinks[0].description.as_deref(),
        Some("Hub overview")
    );
    assert_eq!(
        hub_backlinks[0].relationship,
        Some(RelationshipKind::DependsOn)
    );
    assert_eq!(hub_backlinks[1].description, None);
    assert_eq!(hub_backlinks[1].relationship, None);
    assert!(index.outgoing_links("file-leaf").unwrap().is_empty());
}

#[test]
fn extracts_and_resolves_attachments_for_file_and_headline_nodes() {
    let custom_dir_org = "\
:PROPERTIES:
:ID: 01file-custom
:DIR: assets/spec
:END:
#+TITLE: Spec with custom dir

File attachment [[attachment:overview.pdf][Spec overview]].

* Inherited headline
:PROPERTIES:
:ID: 01head-inherit
:END:
Uses inherited [[attachment:diagrams/arch.svg]].

** Overridden headline
:PROPERTIES:
:ID: 01head-override
:ATTACH_DIR: local/files
:END:
Uses local [[attachment:notes.md][Local notes]] and bad [[attachment:../secret.txt]].

*** Child of override
:PROPERTIES:
:ID: 01head-grandchild
:END:
Inherits [[attachment:child.png]].
";

    let default_id_org = "\
:PROPERTIES:
:ID: 01a28f40-file
:END:
#+TITLE: Default attach layout

File default [[attachment:cover.jpg]].

* External child headline
:PROPERTIES:
:ID: 01a28f40-head
:EXP_PARENT: 01file-custom
:END:
Does not inherit DIR across EXP_PARENT: [[attachment:report.pdf][Report]].
";

    let files = [
        ("docs/spec.org", custom_dir_org),
        ("notes/default.org", default_id_org),
    ];

    let vault = Path::new("/vault");
    let attach_root = Path::new("/vault/data");

    let mem_index = Index::from_files(files).unwrap();
    let db = TempDb::new("attach");
    {
        let legacy = rusqlite::Connection::open(&db.0).unwrap();
        legacy
            .execute_batch(
                "CREATE TABLE files (path TEXT PRIMARY KEY);
                 PRAGMA user_version = 1;",
            )
            .unwrap();
    }
    let mut file_index = Index::open(&db.0).unwrap();
    file_index.rebuild(files).unwrap();

    for source_id in [
        "01file-custom",
        "01head-inherit",
        "01head-override",
        "01head-grandchild",
        "01a28f40-file",
        "01a28f40-head",
    ] {
        assert_eq!(
            mem_index.attachments_of(source_id).unwrap(),
            file_index.attachments_of(source_id).unwrap()
        );
    }

    let file_att = &mem_index.attachments_of("01file-custom").unwrap()[0];
    assert_eq!(file_att.description.as_deref(), Some("Spec overview"));
    assert_eq!(file_att.attach_dir.as_deref(), Some("assets/spec"));
    assert_eq!(
        resolve_attachment_path(file_att, vault, attach_root).unwrap(),
        Path::new("/vault/docs/assets/spec/overview.pdf")
    );

    let inherited_att = &mem_index.attachments_of("01head-inherit").unwrap()[0];
    assert_eq!(
        resolve_attachment_path(inherited_att, vault, attach_root).unwrap(),
        Path::new("/vault/docs/assets/spec/diagrams/arch.svg")
    );

    let override_atts = mem_index.attachments_of("01head-override").unwrap();
    assert_eq!(override_atts.len(), 2);
    assert_eq!(override_atts[0].description.as_deref(), Some("Local notes"));
    assert_eq!(
        resolve_attachment_path(&override_atts[0], vault, attach_root).unwrap(),
        Path::new("/vault/docs/local/files/notes.md")
    );
    assert_eq!(
        resolve_attachment_path(&override_atts[1], vault, attach_root),
        Err(AttachmentPathError::PathTraversal)
    );

    let grandchild_att = &mem_index.attachments_of("01head-grandchild").unwrap()[0];
    assert_eq!(
        resolve_attachment_path(grandchild_att, vault, attach_root).unwrap(),
        Path::new("/vault/docs/local/files/child.png")
    );

    let default_file_att = &mem_index.attachments_of("01a28f40-file").unwrap()[0];
    assert_eq!(default_file_att.attach_dir, None);
    assert_eq!(
        resolve_attachment_path(default_file_att, vault, attach_root).unwrap(),
        Path::new("/vault/data/01/a28f40-file/cover.jpg")
    );

    let default_head_att = &mem_index.attachments_of("01a28f40-head").unwrap()[0];
    assert_eq!(default_head_att.attach_dir, None);
    assert_eq!(default_head_att.description.as_deref(), Some("Report"));
    assert_eq!(
        resolve_attachment_path(default_head_att, vault, attach_root).unwrap(),
        Path::new("/vault/data/01/a28f40-head/report.pdf")
    );

    assert_eq!(
        mem_index
            .attachments_in_file("docs/spec.org")
            .unwrap()
            .len(),
        5
    );
}
