use std::path::PathBuf;
use std::sync::atomic::{AtomicUsize, Ordering};

use exponential_core::{Query, QueryGroup, QueryGroupKey, QueryParseErrorKind, SavedQuery};
use exponential_index::{Index, IndexError, local_date_from_ymd};

static NEXT_ID: AtomicUsize = AtomicUsize::new(0);

struct TempDb(PathBuf);

impl TempDb {
    fn new(label: &str) -> Self {
        let id = NEXT_ID.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "exponential-index-query-{}-{}-{id}",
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

const VAULT_ORG: &str = "\
:PROPERTIES:
:ID: proj-query
:EXP_SCHEMA: 1
:EXP_TYPE: project
:END:
#+TITLE: Query fixture
#+TODO: TODO ACTIVE | DONE

* TODO [#A] Ship parser :work:rust:
SCHEDULED: <2026-12-17 Thu> DEADLINE: <2026-12-19 Sat> CLOSED: [2026-12-19 Sat]
:PROPERTIES:
:ID: task-today
:END:
Notes about solar panels and indexes.

* ACTIVE [#B] Timed deadline :work:
DEADLINE: <2026-12-22 Tue 09:30> CLOSED: [2026-12-17 Thu]
:PROPERTIES:
:ID: task-soon
:END:
Notes about solar panels.

* TODO Later deadline :work:
SCHEDULED: <2026-12-19 Sat 14:00> DEADLINE: <2026-12-29 Tue> CLOSED: [2026-12-25 Fri]
:PROPERTIES:
:ID: task-later
:END:

* TODO No deadline :work:
:PROPERTIES:
:ID: task-unscheduled
:END:

* Custom kind
:PROPERTIES:
:ID: custom-1
:EXP_TYPE: story
:END:

* Solar note
:PROPERTIES:
:ID: note-solar
:END:
Background on solar panels.

* Archive bucket :ARCHIVE:
** TODO Archived task :work:
DEADLINE: <2026-12-22 Tue>
:PROPERTIES:
:ID: task-archived
:END:
Mentions solar panels too.
";

fn ids_of(nodes: Vec<exponential_index::IndexedNode>) -> Vec<String> {
    nodes.into_iter().filter_map(|node| node.id).collect()
}

#[test]
fn filters_sort_and_relative_dates_match_core_semantics_across_file_and_memory_indexes() {
    let db = TempDb::new("filters");
    let files = [("vault.org", VAULT_ORG)];
    let mut file_index = Index::open(&db.0).unwrap();
    file_index.rebuild(files).unwrap();
    let mem_index = Index::from_files(files).unwrap();
    let today = local_date_from_ymd(2026, 12, 19).unwrap();

    for (query, expected) in [
        ("deadline:today", vec!["task-today"]),
        ("deadline:+7d archived:false", vec!["task-soon"]),
        ("scheduled:-7d", vec!["task-today"]),
        ("scheduled:today", vec!["task-later"]),
        ("archived:true", vec!["task-archived"]),
        (
            "kind:task state:TODO tag:work tag:rust priority:A",
            vec!["task-today"],
        ),
        ("kind:note", vec!["note-solar"]),
        (
            "kind:task archived:false sort:-deadline",
            vec!["task-later", "task-soon", "task-today", "task-unscheduled"],
        ),
        ("closed:today", vec!["task-today"]),
        ("closed:-7d", vec!["task-soon"]),
        ("closed:+7d", vec!["task-later"]),
        (
            "filter:(closed:today OR closed:-7d) archived:false",
            vec!["task-today", "task-soon"],
        ),
        (
            "kind:task archived:false filter:(state:TODO OR state:ACTIVE)",
            vec!["task-later", "task-unscheduled", "task-today", "task-soon"],
        ),
        (
            "kind:task archived:false filter:(NOT state:TODO)",
            vec!["task-soon"],
        ),
    ] {
        let file_res = file_index.query_str(query, today).unwrap();
        let mem_res = mem_index.query_str(query, today).unwrap();
        assert_eq!(file_res, mem_res, "query: {query}");
        assert_eq!(ids_of(file_res.flat().unwrap()), expected, "query: {query}");
    }
}

#[test]
fn grouped_filters_preserve_group_order_and_unknown_kind_semantics() {
    let index = Index::from_files([("vault.org", VAULT_ORG)]).unwrap();
    let today = local_date_from_ymd(2026, 12, 19).unwrap();

    let groups = index
        .query_str(
            "kind:task archived:false filter:(state:TODO OR state:ACTIVE) group:state sort:-title",
            today,
        )
        .unwrap()
        .groups()
        .unwrap();
    assert_eq!(
        ids_of(groups[&QueryGroupKey::State("TODO".into())].clone()),
        vec!["task-today", "task-unscheduled", "task-later"]
    );
    assert_eq!(
        ids_of(groups[&QueryGroupKey::State("ACTIVE".into())].clone()),
        vec!["task-soon"]
    );
    assert_eq!(groups.len(), 2);

    let unknown = index
        .query_str(
            "archived:false filter:(kind:note OR kind:project) sort:title",
            today,
        )
        .unwrap()
        .flat()
        .unwrap();
    assert_eq!(ids_of(unknown), vec!["proj-query", "note-solar"]);
}

#[test]
fn fts_text_terms_combine_with_structured_filters_and_grouping() {
    let index = Index::from_files([("vault.org", VAULT_ORG)]).unwrap();
    let today = local_date_from_ymd(2026, 12, 19).unwrap();

    let groups = index
        .query_str(
            "\"solar panels\" archived:false group:state sort:-title",
            today,
        )
        .unwrap()
        .groups()
        .unwrap();

    assert_eq!(
        ids_of(groups[&QueryGroupKey::State("TODO".into())].clone()),
        vec!["task-today"]
    );
    assert_eq!(
        ids_of(groups[&QueryGroupKey::State("ACTIVE".into())].clone()),
        vec!["task-soon"]
    );
    assert_eq!(
        ids_of(groups[&QueryGroupKey::Missing].clone()),
        vec!["note-solar"]
    );
    assert_eq!(groups.len(), 3);

    let err = index.query_str("unknown:value", today).unwrap_err();
    assert!(matches!(
        err,
        IndexError::InvalidQuery(parse_err)
            if matches!(parse_err.kind, QueryParseErrorKind::UnknownClause { ref key } if key == "unknown")
    ));

    let blank_text = Query {
        text: vec!["   ".into()],
        saved: SavedQuery {
            group: Some(QueryGroup::State),
            ..SavedQuery::default()
        },
    };
    assert!(
        index
            .query(&blank_text, today)
            .unwrap()
            .groups()
            .unwrap()
            .is_empty()
    );
}

#[test]
fn duplicate_ids_evaluate_archive_status_independently() {
    let active = "* TODO Active copy\n:PROPERTIES:\n:ID: dup\n:END:\n";
    let archived = "* TODO Archived copy :ARCHIVE:\n:PROPERTIES:\n:ID: dup\n:END:\n";
    let index = Index::from_files([("a.org", active), ("b.org", archived)]).unwrap();
    let today = local_date_from_ymd(2026, 12, 19).unwrap();

    let only_archived = index
        .query_str("archived:true", today)
        .unwrap()
        .flat()
        .unwrap();
    assert_eq!(
        only_archived
            .iter()
            .map(|node| node.title.as_str())
            .collect::<Vec<_>>(),
        ["Archived copy"]
    );

    let only_active = index
        .query_str("archived:false", today)
        .unwrap()
        .flat()
        .unwrap();
    assert_eq!(
        only_active
            .iter()
            .map(|node| node.title.as_str())
            .collect::<Vec<_>>(),
        ["Active copy"]
    );
}

#[test]
fn terminal_filter_uses_declared_workflow_terminal_metadata() {
    let source = "\
#+TITLE: Custom terminal
#+TODO: OPEN WAITING | SHIPPED
* OPEN Open task
* WAITING Active wait
* SHIPPED Shipped task
";
    let index = Index::from_files([("custom.org", source)]).unwrap();
    let today = local_date_from_ymd(2026, 12, 19).unwrap();
    let open = index
        .query_str("terminal:false", today)
        .unwrap()
        .flat()
        .unwrap();
    assert_eq!(
        open.iter()
            .map(|node| node.title.as_str())
            .collect::<Vec<_>>(),
        ["Active wait", "Open task"]
    );
    let terminal = index
        .query_str("terminal:true", today)
        .unwrap()
        .flat()
        .unwrap();
    assert_eq!(
        terminal
            .iter()
            .map(|node| node.title.as_str())
            .collect::<Vec<_>>(),
        ["Shipped task"]
    );
    let waiting = index
        .query_str("state:WAITING terminal:false", today)
        .unwrap()
        .flat()
        .unwrap();
    assert_eq!(
        waiting
            .iter()
            .map(|node| node.title.as_str())
            .collect::<Vec<_>>(),
        ["Active wait"]
    );
}

#[test]
fn malformed_multibyte_timestamps_and_nul_search_terms_do_not_panic_or_fail() {
    let source = "\
* TODO Bad timestamps
SCHEDULED: <2026-12-☃> DEADLINE: <☃026-12-20>
CLOSED: [2026-12-☃]
:PROPERTIES:
:ID: bad-ts
:END:
* TODO Valid task
DEADLINE: <2026-12-19 Sat>
:PROPERTIES:
:ID: good-ts
:END:
";
    let index = Index::from_files([("dates.org", source)]).unwrap();
    let today = local_date_from_ymd(2026, 12, 19).unwrap();

    let all = index
        .query_str("archived:false", today)
        .unwrap()
        .flat()
        .unwrap();
    assert_eq!(all.len(), 2);

    let due_today = index
        .query_str("deadline:today", today)
        .unwrap()
        .flat()
        .unwrap();
    assert_eq!(
        due_today
            .iter()
            .map(|node| node.title.as_str())
            .collect::<Vec<_>>(),
        ["Valid task"]
    );

    assert!(index.search("Valid\0task").unwrap().is_empty());
    assert!(
        index
            .search_terms(&["Valid\0task".to_owned()])
            .unwrap()
            .is_empty()
    );
    assert!(
        index
            .query_str("Valid\0task", today)
            .unwrap()
            .flat()
            .unwrap()
            .is_empty()
    );
}
