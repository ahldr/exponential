use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
    process::Command,
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use exponential_core::LocalDate;
use exponential_index::{Backlink, Index, IndexedNode, IndexedQueryResults};
use serde_json::{Value, json};

const TODO_ORG_BYTES: &[u8] = include_bytes!("../../../TODO.org");
const FIX_1_ID: &str = "01a28f40-cd26-7769-b37d-4f8b6913302a";
const FIX_2_ID: &str = "01a28f40-cd26-7769-b37d-4f8cdc76359c";
const FIX_3_ID: &str = "01a28f40-cd26-7769-b37d-4f8d93f5eeea";
const IDX_1_ID: &str = "01a28f40-cd26-7769-b37d-4f9fabad5cc3";
const DOGFOOD_EPIC_ID: &str = "01a28f40-cd26-7769-b37d-4f88fd963a78";
const TODAY: &str = "2026-12-27";

const VIEWS_ORG: &str = "\
#+TITLE: Saved views
* Views :exp-views:
:PROPERTIES:
:ID: views
:EXP_TYPE: note
:END:

** Open tasks
:PROPERTIES:
:ID: view-open-tasks
:EXP_TYPE: note
:EXP_VIEW_SCOPE: tasks
:EXP_VIEW_QUERY: kind:task filter:(state:TODO OR state:ACTIVE)
:EXP_VIEW_LAYOUT: list
:EXP_VIEW_GROUPING: none
:EXP_VIEW_ORDERING: title
:EXP_VIEW_DIRECTION: asc
:EXP_VIEW_DISPLAY: priority,deadline
:END:

** Projects roadmap
:PROPERTIES:
:ID: view-projects
:EXP_TYPE: note
:EXP_VIEW_SCOPE: projects
:EXP_VIEW_QUERY: kind:project archived:false
:EXP_VIEW_LAYOUT: timeline
:EXP_VIEW_GROUPING: none
:EXP_VIEW_ORDERING: manual
:EXP_VIEW_DIRECTION: asc
:EXP_VIEW_DISPLAY: id,project,deadline
:EXP_VIEW_ZOOM: quarter
:END:
";

static COUNTER: AtomicU64 = AtomicU64::new(0);

struct TempWorkspace {
    root: PathBuf,
    vault: PathBuf,
    index: PathBuf,
}

impl TempWorkspace {
    fn new() -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "exp-reopen-index-{}-{nonce}-{seq}",
            std::process::id()
        ));
        let vault = root.join("vault");
        let state = root.join("state");
        fs::create_dir_all(&vault).unwrap();
        fs::create_dir(&state).unwrap();
        fs::write(vault.join("TODO.org"), TODO_ORG_BYTES).unwrap();
        fs::write(vault.join("views.org"), VIEWS_ORG).unwrap();
        Self {
            root,
            vault,
            index: state.join("index.sqlite"),
        }
    }

    fn snapshot_vault(&self) -> Vec<(PathBuf, Vec<u8>)> {
        fn walk(root: &Path, dir: &Path, files: &mut Vec<(PathBuf, Vec<u8>)>) {
            for entry in fs::read_dir(dir).unwrap() {
                let entry = entry.unwrap();
                let path = entry.path();
                let metadata = fs::symlink_metadata(&path).unwrap();
                if metadata.is_dir() {
                    walk(root, &path, files);
                } else if metadata.is_file() {
                    files.push((
                        path.strip_prefix(root).unwrap().to_owned(),
                        fs::read(&path).unwrap(),
                    ));
                }
            }
        }

        let mut files = Vec::new();
        walk(&self.vault, &self.vault, &mut files);
        files.sort_by(|left, right| left.0.cmp(&right.0));
        files
    }
}

impl Drop for TempWorkspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn run_exp_json(vault: &Path, args: &[&str]) -> Value {
    let output = Command::new(env!("CARGO_BIN_EXE_exp"))
        .args(args)
        .arg("--vault")
        .arg(vault)
        .arg("--json")
        .output()
        .unwrap();
    assert_eq!(
        output.status.code(),
        Some(0),
        "command {args:?} failed: stdout={}, stderr={}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(
        output.stderr.is_empty(),
        "unexpected stderr for {args:?}: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let payload: Value = serde_json::from_slice(&output.stdout).unwrap_or_else(|error| {
        panic!(
            "invalid JSON for {args:?}: {error}: {}",
            String::from_utf8_lossy(&output.stdout)
        )
    });
    assert_eq!(payload["schema_version"], 1);
    assert_eq!(payload["ok"], true);
    payload
}

fn read_cli_outputs(vault: &Path) -> BTreeMap<&'static str, Value> {
    let cases: [(&str, &[&str]); 12] = [
        ("files", &["files"]),
        ("list", &["list", "--today", TODAY]),
        ("show", &["show", "FIX-1"]),
        ("search", &["search", "SQLite"]),
        (
            "query-open",
            &["query", "kind:task state:TODO sort:title", "--today", TODAY],
        ),
        (
            "query-grouped",
            &[
                "query",
                "archived:false group:state sort:title",
                "--today",
                TODAY,
            ],
        ),
        (
            "query-saved-tasks",
            &[
                "query",
                "kind:task filter:(state:TODO OR state:ACTIVE)",
                "--today",
                TODAY,
            ],
        ),
        (
            "query-saved-projects",
            &["query", "kind:project archived:false", "--today", TODAY],
        ),
        ("summary", &["summary"]),
        ("context", &["context", "FIX-1"]),
        ("views", &["views"]),
        ("validate", &["validate"]),
    ];
    let mut outputs = BTreeMap::new();
    for (name, args) in cases {
        outputs.insert(name, run_exp_json(vault, args));
    }
    outputs
}

fn assert_project_state(outputs: &BTreeMap<&'static str, Value>) {
    let files = outputs["files"]["data"]["files"].as_array().unwrap();
    assert_eq!(
        files,
        &vec![Value::from("TODO.org"), Value::from("views.org")]
    );

    let list_nodes = outputs["list"]["data"]["nodes"].as_array().unwrap();
    assert!(list_nodes.len() > 50);
    assert!(
        list_nodes
            .iter()
            .any(|node| node["id"] == FIX_3_ID && node["exp_key"] == "FIX-3")
    );
    let open_nodes = outputs["query-open"]["data"]["nodes"].as_array().unwrap();
    assert!(!open_nodes.is_empty());
    assert!(open_nodes.iter().all(|node| node["keyword"] == "TODO"));
    let grouped = outputs["query-grouped"]["data"]["groups"]
        .as_array()
        .unwrap();
    assert!(grouped.len() >= 3);
    assert!(grouped.iter().any(|group| group["label"] == "DONE"));
    assert!(
        !outputs["query-saved-tasks"]["data"]["nodes"]
            .as_array()
            .unwrap()
            .is_empty()
    );
    assert_eq!(
        outputs["query-saved-projects"]["data"]["count"].as_u64(),
        Some(1)
    );

    let views = outputs["views"]["data"]["views"].as_array().unwrap();
    assert_eq!(views.len(), 2);
    assert_eq!(outputs["views"]["data"]["diagnostics"], json!([]));
    assert!(outputs["validate"]["data"]["valid"].as_bool().unwrap());

    let search_nodes = outputs["search"]["data"]["nodes"].as_array().unwrap();
    assert!(
        search_nodes
            .iter()
            .any(|node| node["id"] == IDX_1_ID && node["exp_key"] == "IDX-1")
    );

    let context = &outputs["context"]["data"];
    let ancestors = context["ancestors"].as_array().unwrap();
    assert_eq!(ancestors.len(), 2);
    assert_eq!(ancestors[0]["id"], DOGFOOD_EPIC_ID);
    let outgoing = context["outgoing_links"].as_array().unwrap();
    assert!(
        outgoing
            .iter()
            .any(|link| link["relationship"] == "depends_on")
    );
    let backlinks = context["backlinks"].as_array().unwrap();
    for expected_key in ["FIX-2", "FIX-3"] {
        assert!(backlinks.iter().any(|link| {
            link["source_exp_key"] == expected_key && link["relationship"] == "depends_on"
        }));
    }
    assert!(
        backlinks
            .iter()
            .any(|link| link["source_node_id"] == FIX_2_ID)
    );
}

#[derive(Debug, PartialEq)]
struct IndexSnapshot {
    nodes: Vec<IndexedNode>,
    children: BTreeMap<String, Vec<IndexedNode>>,
    ancestors: BTreeMap<String, Vec<IndexedNode>>,
    backlinks: BTreeMap<String, Vec<Backlink>>,
    outgoing_links: BTreeMap<String, Vec<Backlink>>,
    search: Vec<IndexedNode>,
    query: IndexedQueryResults,
}

fn capture_index(index_path: &Path) -> IndexSnapshot {
    let index = Index::open(index_path).unwrap();
    let nodes = index.all_nodes().unwrap();
    let mut children = BTreeMap::new();
    let mut ancestors = BTreeMap::new();
    let mut backlinks = BTreeMap::new();
    let mut outgoing_links = BTreeMap::new();
    for id in nodes.iter().filter_map(|node| node.id.clone()) {
        children.insert(id.clone(), index.children(&id).unwrap());
        ancestors.insert(id.clone(), index.ancestors(&id).unwrap());
        backlinks.insert(id.clone(), index.backlinks(&id).unwrap());
        outgoing_links.insert(id.clone(), index.outgoing_links(&id).unwrap());
    }
    let search = index.search("SQLite").unwrap();
    let today = LocalDate::from_ymd(2026, 12, 27).unwrap();
    let query = index.query_str("kind:task sort:title", today).unwrap();
    IndexSnapshot {
        nodes,
        children,
        ancestors,
        backlinks,
        outgoing_links,
        search,
        query,
    }
}

fn assert_and_capture_index(
    vault: &Path,
    index_path: &Path,
    outputs: &BTreeMap<&'static str, Value>,
) -> IndexSnapshot {
    let index_arg = index_path.to_string_lossy().into_owned();
    let report = run_exp_json(vault, &["index", "rebuild", "--index", &index_arg]);
    assert_eq!(report["command"], "index-rebuild");
    assert_eq!(report["data"]["files"], 2);
    let list_count = outputs["list"]["data"]["count"].as_u64().unwrap();
    assert_eq!(report["data"]["nodes"].as_u64(), Some(list_count));
    let snapshot = capture_index(index_path);
    assert_eq!(snapshot.nodes.len() as u64, list_count);
    assert!(
        snapshot
            .nodes
            .iter()
            .any(|node| node.id.as_deref() == Some(FIX_3_ID))
    );
    assert!(
        snapshot
            .search
            .iter()
            .any(|node| node.id.as_deref() == Some(IDX_1_ID))
    );
    let epic_children = snapshot.children.get(DOGFOOD_EPIC_ID).unwrap();
    let dogfood_child_ids: Vec<_> = epic_children
        .iter()
        .filter_map(|node| node.exp_key.as_deref())
        .collect();
    assert!(dogfood_child_ids.contains(&"FIX-1"));
    assert!(dogfood_child_ids.contains(&"FIX-2"));
    assert!(dogfood_child_ids.contains(&"FIX-3"));
    let fix_1_backlinks = snapshot.backlinks.get(FIX_1_ID).unwrap();
    assert!(fix_1_backlinks.iter().any(|link| {
        link.source_node_id.as_deref() == Some(FIX_3_ID)
            && link.relationship == Some(exponential_org::RelationshipKind::DependsOn)
    }));
    assert!(!snapshot.outgoing_links.get(FIX_1_ID).unwrap().is_empty());
    let IndexedQueryResults::Flat(task_nodes) = &snapshot.query else {
        panic!("expected flat query results");
    };
    assert!(
        task_nodes
            .iter()
            .any(|node| node.id.as_deref() == Some(FIX_3_ID))
    );
    snapshot
}

#[test]
fn deleting_the_index_and_rebuilding_restores_identical_project_query_view_and_relationship_results()
 {
    let workspace = TempWorkspace::new();
    let before = workspace.snapshot_vault();
    assert_eq!(
        before
            .iter()
            .map(|(path, _)| path.as_path())
            .collect::<Vec<_>>(),
        vec![Path::new("TODO.org"), Path::new("views.org")]
    );

    let baseline = read_cli_outputs(&workspace.vault);
    assert_project_state(&baseline);
    assert_eq!(workspace.snapshot_vault(), before);

    let first_index = assert_and_capture_index(&workspace.vault, &workspace.index, &baseline);
    assert_eq!(workspace.snapshot_vault(), before);

    let index_arg = workspace.index.to_string_lossy().into_owned();
    let first_report = run_exp_json(
        &workspace.vault,
        &["index", "rebuild", "--index", &index_arg],
    );
    let before_delete = read_cli_outputs(&workspace.vault);
    assert_eq!(before_delete, baseline);
    assert_eq!(workspace.snapshot_vault(), before);
    fs::remove_file(&workspace.index).unwrap();
    for suffix in ["-journal", "-wal", "-shm"] {
        let mut sidecar = workspace.index.as_os_str().to_os_string();
        sidecar.push(suffix);
        let sidecar = PathBuf::from(sidecar);
        if sidecar.exists() {
            fs::remove_file(sidecar).unwrap();
        }
    }
    assert!(!workspace.index.exists());
    assert_eq!(
        fs::read_dir(workspace.index.parent().unwrap())
            .unwrap()
            .count(),
        0
    );
    assert_eq!(workspace.snapshot_vault(), before);

    let after_delete = read_cli_outputs(&workspace.vault);
    assert_eq!(after_delete, baseline);
    assert_eq!(workspace.snapshot_vault(), before);

    let rebuilt = assert_and_capture_index(&workspace.vault, &workspace.index, &baseline);
    assert_eq!(rebuilt, first_index);
    let second_report = run_exp_json(
        &workspace.vault,
        &["index", "rebuild", "--index", &index_arg],
    );
    assert_eq!(second_report["data"], first_report["data"]);
    assert_eq!(workspace.snapshot_vault(), before);

    let after_rebuild = read_cli_outputs(&workspace.vault);
    assert_eq!(after_rebuild, baseline);
    assert_eq!(workspace.snapshot_vault(), before);
}
