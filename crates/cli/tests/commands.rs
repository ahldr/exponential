use std::{
    fs,
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
    process::{Command, Output},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use exponential_index::Index;
use exponential_org::FileRevision;
use serde_json::{Value, json};

static COUNTER: AtomicU64 = AtomicU64::new(0);

struct Fixture {
    root: PathBuf,
}

impl Fixture {
    fn new(label: &str) -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
        let root =
            std::env::temp_dir().join(format!("exp-{label}-{}-{nonce}-{seq}", std::process::id()));
        fs::create_dir_all(root.join("vault")).unwrap();
        fs::DirBuilder::new()
            .mode(0o700)
            .create(root.join("locks"))
            .unwrap();
        Self { root }
    }

    fn vault(&self) -> PathBuf {
        self.root.join("vault")
    }

    fn locks(&self) -> PathBuf {
        self.root.join("locks")
    }

    fn write(&self, relative: &str, contents: &str) -> PathBuf {
        let path = self.vault().join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(&path, contents).unwrap();
        path
    }

    fn read(&self, relative: &str) -> String {
        fs::read_to_string(self.vault().join(relative)).unwrap()
    }

    fn exp(&self, args: &[&str]) -> Output {
        Command::new(env!("CARGO_BIN_EXE_exp"))
            .current_dir(&self.root)
            .args(args)
            .output()
            .unwrap()
    }

    fn json(&self, args: &[&str]) -> (Option<i32>, Value, Output) {
        let mut full = args.to_vec();
        full.push("--json");
        let output = self.exp(&full);
        let code = output.status.code();
        let value: Value = serde_json::from_slice(&output.stdout).unwrap_or_else(|error| {
            panic!(
                "invalid JSON for {full:?}: {error}: stdout={} stderr={}",
                String::from_utf8_lossy(&output.stdout),
                String::from_utf8_lossy(&output.stderr)
            )
        });
        (code, value, output)
    }

    fn snapshot(&self) -> Vec<(PathBuf, Vec<u8>)> {
        fn walk(root: &Path, dir: &Path, files: &mut Vec<(PathBuf, Vec<u8>)>) {
            for entry in fs::read_dir(dir).unwrap() {
                let path = entry.unwrap().path();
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
        walk(&self.vault(), &self.vault(), &mut files);
        files.sort_by(|left, right| left.0.cmp(&right.0));
        files
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn revision(contents: &str) -> String {
    FileRevision::from_bytes(contents.as_bytes()).to_string()
}

fn history_vault_key(vault: &Path) -> String {
    let canonical = vault.canonicalize().unwrap();
    let bytes = canonical.as_os_str().as_encoded_bytes();
    let mut key = String::from("os-bytes-v1:");
    for byte in bytes {
        key.push_str(&format!("{byte:02x}"));
    }
    key
}

fn forged_history_entry(before: &str, after: &str) -> Value {
    json!({
        "schema_version": 2,
        "vault": "",
        "next_token": 2,
        "undo": [{
            "token": "undo-1",
            "files": [{
                "path": "tasks.org",
                "before_bytes": before,
                "after_bytes": after,
                "before_revision": revision(before),
                "after_revision": revision(after),
            }],
        }],
        "redo": [],
    })
}

fn write_history_bytes(lock_dir: &Path, bytes: &[u8]) {
    let path = lock_dir.join("cli-history.json");
    fs::write(&path, bytes).unwrap();
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(&path, fs::Permissions::from_mode(0o600)).unwrap();
    }
}

fn write_history_document(lock_dir: &Path, document: &Value) {
    write_history_bytes(lock_dir, &serde_json::to_vec(document).unwrap());
}

fn reconstruct(before: &str, hunks: &[Value]) -> String {
    let mut out = String::new();
    let mut cursor = 0usize;
    for hunk in hunks {
        let before_start = hunk["before_start"].as_u64().unwrap() as usize;
        let before_end = hunk["before_end"].as_u64().unwrap() as usize;
        out.push_str(&before[cursor..before_start]);
        out.push_str(hunk["after"].as_str().unwrap());
        cursor = before_end;
    }
    out.push_str(&before[cursor..]);
    out
}

#[test]
fn validate_is_read_only_and_reports_deterministic_findings() {
    let fixture = Fixture::new("validate");
    let clean = "* TODO Clean\n:PROPERTIES:\n:ID: clean\n:END:\n";
    fixture.write("tasks.org", clean);
    let before = fixture.snapshot();

    let (code, payload, output) = fixture.json(&["validate", "--vault", "vault"]);
    assert_eq!(code, Some(0));
    assert!(output.stderr.is_empty());
    assert_eq!(payload["command"], "validate");
    assert_eq!(payload["ok"], true);
    assert_eq!(payload["data"]["valid"], true);
    assert_eq!(payload["data"]["count"], 0);
    assert_eq!(payload["data"]["diagnostics"], json!([]));
    assert_eq!(fixture.snapshot(), before);
    let human = fixture.exp(&["validate", "--vault", "vault"]);
    assert_eq!(human.status.code(), Some(0));
    assert_eq!(String::from_utf8(human.stdout).unwrap(), "valid\n");

    fixture.write(
        "other.org",
        "* TODO Duplicate\n:PROPERTIES:\n:ID: clean\n:END:\n<<<<<<< HEAD\n",
    );
    fixture.write(
        "templates.org",
        "* Broken template\n:PROPERTIES:\n:ID: tpl\n:EXP_TYPE: note\n:EXP_TEMPLATE: task\n:END:\nNo block\n",
    );
    let invalid_before = fixture.snapshot();
    let (code, first, output) = fixture.json(&["validate", "--vault", "vault"]);
    assert_eq!(code, Some(3));
    assert!(output.stderr.is_empty());
    assert_eq!(first["command"], "validate");
    assert_eq!(first["ok"], false);
    assert_eq!(first["error"]["code"], "validation_error");
    assert_eq!(first["error"]["exit_code"], 3);
    assert_eq!(first["data"]["valid"], false);
    let diagnostics = first["data"]["diagnostics"].as_array().unwrap();
    assert!(diagnostics.len() >= 3, "{first}");
    assert_eq!(first["data"]["count"], diagnostics.len());
    let messages: Vec<&str> = diagnostics
        .iter()
        .map(|entry| entry["message"].as_str().unwrap())
        .collect();
    assert!(
        messages
            .iter()
            .any(|message| message == &"Git conflict marker")
    );
    assert!(
        messages
            .iter()
            .any(|message| message.contains("duplicate ID"))
    );
    assert!(
        messages
            .iter()
            .any(|message| message.contains("BEGIN_EXAMPLE")),
        "{messages:?}"
    );
    let (_, second, _) = fixture.json(&["validate", "--vault", "vault"]);
    assert_eq!(first, second);
    assert_eq!(fixture.snapshot(), invalid_before);

    let human = fixture.exp(&["validate", "--vault", "vault"]);
    assert_eq!(human.status.code(), Some(3));
    let text = String::from_utf8(human.stdout).unwrap();
    assert!(text.contains("other.org:"));
    assert!(text.contains("Git conflict marker"));
    assert!(text.contains("templates.org:"));
}

#[test]
fn index_rebuild_creates_a_disposable_index_outside_the_vault() {
    let fixture = Fixture::new("index");
    let tasks =
        "* TODO Alpha\n:PROPERTIES:\n:ID: alpha\n:EXP_KEY: A-1\n:END:\nBody quantum widget\n";
    let notes = "* Note Beta\n:PROPERTIES:\n:ID: beta\n:END:\n";
    fixture.write("tasks.org", tasks);
    fixture.write("notes.org", notes);
    fixture.write(
        "excluded/skip.org",
        "* TODO Skip\n:PROPERTIES:\n:ID: skip\n:END:\n",
    );
    let before = fixture.snapshot();
    let index_path = fixture.root.join("state-index.sqlite");
    let index_arg = index_path.to_string_lossy().into_owned();

    let (code, payload, output) = fixture.json(&[
        "index",
        "rebuild",
        "--vault",
        "vault",
        "--exclude",
        "excluded",
        "--index",
        &index_arg,
    ]);
    assert_eq!(code, Some(0), "{output:?}");
    assert!(output.stderr.is_empty());
    assert_eq!(payload["command"], "index-rebuild");
    assert_eq!(payload["ok"], true);
    assert_eq!(payload["data"]["files"], 2);
    let nodes = payload["data"]["nodes"].as_u64().unwrap();
    assert_eq!(fixture.snapshot(), before);
    let index = Index::open(&index_path).unwrap();
    assert_eq!(index.all_nodes().unwrap().len() as u64, nodes);
    assert_eq!(index.nodes_by_id("alpha").unwrap()[0].title, "Alpha");
    assert_eq!(
        index.search("quantum").unwrap()[0].id.as_deref(),
        Some("alpha")
    );
    assert!(index.nodes_by_id("skip").unwrap().is_empty());
    drop(index);

    fs::remove_file(&index_path).unwrap();
    let (code, again, _) = fixture.json(&[
        "index-rebuild",
        "--vault",
        "vault",
        "--exclude",
        "excluded",
        "--index",
        &index_arg,
    ]);
    assert_eq!(code, Some(0));
    assert_eq!(again["data"], payload["data"]);
    let reopened = Index::open(&index_path).unwrap();
    assert_eq!(reopened.all_nodes().unwrap().len() as u64, nodes);
    assert_eq!(fixture.snapshot(), before);

    fs::write(&index_path, b"corrupt previous index").unwrap();
    let (code, replaced, _) = fixture.json(&[
        "index",
        "rebuild",
        "--vault",
        "vault",
        "--exclude",
        "excluded",
        "--index",
        &index_arg,
    ]);
    assert_eq!(code, Some(0));
    assert_eq!(replaced["data"]["nodes"], payload["data"]["nodes"]);
    let recovered = Index::open(&index_path).unwrap();
    assert_eq!(recovered.all_nodes().unwrap().len() as u64, nodes);
    assert_eq!(recovered.nodes_by_id("alpha").unwrap()[0].title, "Alpha");
    assert_eq!(fixture.snapshot(), before);

    let directory_target = fixture.root.join("index-dir");
    fs::create_dir(&directory_target).unwrap();
    let directory_arg = directory_target.to_string_lossy().into_owned();
    let (code, refused, _) = fixture.json(&[
        "index",
        "rebuild",
        "--vault",
        "vault",
        "--index",
        &directory_arg,
    ]);
    assert_eq!(code, Some(3));
    assert_eq!(refused["ok"], false);
    assert!(
        refused["error"]["message"]
            .as_str()
            .unwrap()
            .contains("regular file")
    );
    assert!(directory_target.is_dir());

    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let victim = fixture.root.join("victim.bin");
        fs::write(&victim, b"victim bytes").unwrap();
        let link = fixture.root.join("linked-index.sqlite");
        symlink(&victim, &link).unwrap();
        let link_arg = link.to_string_lossy().into_owned();
        let (code, refused, _) =
            fixture.json(&["index", "rebuild", "--vault", "vault", "--index", &link_arg]);
        assert_eq!(code, Some(3));
        assert_eq!(refused["ok"], false);
        assert!(
            refused["error"]["message"]
                .as_str()
                .unwrap()
                .contains("regular file")
        );
        assert_eq!(fs::read(&victim).unwrap(), b"victim bytes");
        assert!(link.symlink_metadata().unwrap().file_type().is_symlink());
    }

    let inside = fixture.vault().join("inside.sqlite");
    let inside_arg = inside.to_string_lossy().into_owned();
    let (code, refused, output) = fixture.json(&[
        "index",
        "rebuild",
        "--vault",
        "vault",
        "--index",
        &inside_arg,
    ]);
    assert_eq!(code, Some(3));
    assert!(output.stderr.is_empty());
    assert_eq!(refused["ok"], false);
    assert_eq!(refused["error"]["code"], "validation_error");
    assert!(
        refused["error"]["message"]
            .as_str()
            .unwrap()
            .contains("outside the vault")
    );
    assert!(!inside.exists());
    assert_eq!(fixture.snapshot(), before);
}

const PREVIEW_FILE: &str = "* TODO [#B] Task\r\n:PROPERTIES:\r\n:ID: task\r\n:END:\r\nOld body\r\n";

#[test]
fn preview_returns_exact_hunks_without_writing_or_creating_locks() {
    let fixture = Fixture::new("preview");
    fixture.write("tasks.org", PREVIEW_FILE);
    let before = fixture.snapshot();
    let rev = revision(PREVIEW_FILE);
    let priority_params = json!({
        "id": "task",
        "priority": "high",
        "expected_revisions": {"tasks.org": rev},
    })
    .to_string();
    let (code, payload, output) = fixture.json(&[
        "preview",
        "--vault",
        "vault",
        "node.set_priority",
        &priority_params,
    ]);
    assert_eq!(code, Some(0), "{output:?}");
    assert!(output.stderr.is_empty());
    assert_eq!(payload["command"], "preview");
    assert_eq!(payload["ok"], true);
    assert_eq!(payload["data"]["command"], "node.set_priority");
    assert_eq!(payload["data"]["changed"], true);
    let file = &payload["data"]["files"][0];
    assert_eq!(file["path"], "tasks.org");
    assert_eq!(file["revision"], rev);
    let expected = PREVIEW_FILE.replace("[#B]", "[#A]");
    assert_eq!(file["after_revision"], revision(&expected));
    assert_eq!(file["changed"], true);
    assert_eq!(
        reconstruct(PREVIEW_FILE, file["hunks"].as_array().unwrap()),
        expected
    );
    assert_eq!(fixture.snapshot(), before);
    assert_eq!(fs::read_dir(fixture.locks()).unwrap().count(), 0);

    let body = "New body\nsecond line\n";
    let params = json!({
        "id": "task",
        "body": body,
        "expected_revisions": {"tasks.org": rev},
    })
    .to_string();
    let (code, payload, _) =
        fixture.json(&["preview", "--vault", "vault", "node.edit_body", &params]);
    assert_eq!(code, Some(0));
    let expected_body =
        "* TODO [#B] Task\r\n:PROPERTIES:\r\n:ID: task\r\n:END:\r\nNew body\r\nsecond line\r\n";
    let file = &payload["data"]["files"][0];
    assert_eq!(file["after_revision"], revision(expected_body));
    assert_eq!(
        reconstruct(PREVIEW_FILE, file["hunks"].as_array().unwrap()),
        expected_body
    );
    assert_eq!(fixture.snapshot(), before);

    let unchanged = json!({
        "id": "task",
        "priority": "medium",
        "expected_revisions": {"tasks.org": rev},
    })
    .to_string();
    let (code, payload, _) = fixture.json(&[
        "preview",
        "--vault",
        "vault",
        "node.set_priority",
        &unchanged,
    ]);
    assert_eq!(code, Some(0));
    assert_eq!(payload["data"]["changed"], false);
    assert_eq!(payload["data"]["files"][0]["hunks"], json!([]));

    let human = fixture.exp(&[
        "preview",
        "--vault",
        "vault",
        "node.set_priority",
        &priority_params,
    ]);
    assert_eq!(human.status.code(), Some(0));
    let human = String::from_utf8(human.stdout).unwrap();
    assert!(human.contains("node.set_priority: changed"));
    assert!(human.contains("tasks.org:"));
    assert!(human.contains("-* TODO [#B] Task"));
    assert!(human.contains("+* TODO [#A] Task"));

    let bad = fixture.json(&[
        "preview",
        "--vault",
        "vault",
        "node.set_priority",
        r#"{"id":"task","priority":"urgent","expected_revisions":{"tasks.org":"stale"}}"#,
    ]);
    assert_eq!(bad.0, Some(3));
    assert_eq!(bad.1["ok"], false);
    assert_eq!(bad.1["error"]["code"], "validation_error");
    let unknown = fixture.json(&["preview", "--vault", "vault", "node.nope", "{}"]);
    assert_eq!(unknown.0, Some(3));
    assert!(
        unknown.1["error"]["message"]
            .as_str()
            .unwrap()
            .contains("unregistered command method")
    );
    let retry = json!({
        "id": "task",
        "priority": "high",
        "expected_revisions": {"tasks.org": rev},
        "retry_key": "not-allowed-in-preview",
    })
    .to_string();
    let rejected = fixture.json(&["preview", "--vault", "vault", "node.set_priority", &retry]);
    assert_eq!(rejected.0, Some(3));
    assert_eq!(fixture.snapshot(), before);
    let excluded = fixture.json(&[
        "preview",
        "--vault",
        "vault",
        "--exclude",
        "other.org",
        "node.set_priority",
        &priority_params,
    ]);
    assert_eq!(excluded.0, Some(2));
    assert_eq!(excluded.1["error"]["code"], "usage_error");
    assert_eq!(fixture.snapshot(), before);
}

#[cfg(target_os = "macos")]
#[test]
fn apply_and_history_support_exact_bytes_undo_redo_and_conflicts() {
    let fixture = Fixture::new("apply-undo");
    const BEFORE: &str = "#+TITLE: Keep\r\n* TODO [#B] Task :old:\r\n:PROPERTIES:\r\n:ID: task\r\n:EXTRA: keep\r\n:END:\r\nBody line\r\n- [ ] One\r\n- [ ] Two\r\n";
    fixture.write("tasks.org", BEFORE);
    let base = revision(BEFORE);
    let high = json!({
        "id": "task",
        "priority": "high",
        "expected_revisions": {"tasks.org": base},
    })
    .to_string();
    let (code, payload, output) =
        fixture.json(&["apply", "vault", "locks", "node.set_priority", &high]);
    assert_eq!(code, Some(0), "{output:?}");
    assert!(output.stderr.is_empty());
    assert_eq!(payload["command"], "apply");
    assert_eq!(payload["ok"], true);
    assert_eq!(payload["data"]["changed"], true);
    assert_eq!(payload["data"]["actor"], "exp-cli");
    let token = payload["data"]["undo_token"].as_str().unwrap().to_owned();
    assert!(token.starts_with("undo-"));
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        for name in ["cli-history.json", "cli-history.lock"] {
            let mode = fs::metadata(fixture.locks().join(name))
                .unwrap()
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o600, "unexpected permissions for {name}");
        }
    }
    let after = BEFORE.replace("[#B]", "[#A]");
    assert_eq!(fixture.read("tasks.org"), after);
    let rev_after = revision(&after);
    assert_eq!(payload["data"]["revision"], rev_after);
    assert_eq!(payload["data"]["files"][0]["before_revision"], base);
    assert_eq!(payload["data"]["files"][0]["after_revision"], rev_after);

    let stale = json!({
        "id": "task",
        "priority": "low",
        "expected_revisions": {"tasks.org": base},
    })
    .to_string();
    let (code, stale_payload, _) =
        fixture.json(&["apply", "vault", "locks", "node.set_priority", &stale]);
    assert_eq!(code, Some(5));
    assert_eq!(stale_payload["ok"], false);
    assert_eq!(stale_payload["error"]["code"], "conflict");
    assert_eq!(fixture.read("tasks.org"), after);

    let (code, undone, _) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(0));
    assert_eq!(undone["command"], "undo");
    assert_eq!(undone["data"]["changed"], true);
    assert_eq!(undone["data"]["files"][0]["before_revision"], rev_after);
    assert_eq!(undone["data"]["files"][0]["after_revision"], base);
    assert_eq!(fixture.read("tasks.org"), BEFORE);

    let (code, no_redo_cleared, _) = fixture.json(&[
        "apply",
        "vault",
        "locks",
        "node.set_priority",
        &json!({
            "id": "task",
            "priority": "medium",
            "expected_revisions": {"tasks.org": base},
        })
        .to_string(),
    ]);
    assert_eq!(code, Some(0));
    assert_eq!(no_redo_cleared["data"]["changed"], false);
    assert!(no_redo_cleared["data"]["undo_token"].is_null());
    assert_eq!(fixture.read("tasks.org"), BEFORE);
    let (code, redone, _) = fixture.json(&["redo", "vault", "locks"]);
    assert_eq!(code, Some(0));
    assert_eq!(redone["command"], "redo");
    assert_eq!(fixture.read("tasks.org"), after);

    let (code, new_mutation, _) = fixture.json(&[
        "apply",
        "vault",
        "locks",
        "node.set_rank",
        &json!({
            "id": "task",
            "rank": "a1",
            "expected_revisions": {"tasks.org": rev_after},
        })
        .to_string(),
    ]);
    assert_eq!(code, Some(0));
    assert!(new_mutation["data"]["changed"].as_bool().unwrap());
    let ranked = fixture.read("tasks.org");
    assert_eq!(
        ranked,
        after.replace(":EXTRA: keep\r\n", ":EXTRA: keep\r\n:EXP_RANK: a1\r\n")
    );
    let (code, nothing_to_redo, _) = fixture.json(&["redo", "vault", "locks"]);
    assert_eq!(code, Some(3));
    assert_eq!(nothing_to_redo["error"]["code"], "validation_error");
    assert!(
        nothing_to_redo["error"]["message"]
            .as_str()
            .unwrap()
            .contains("nothing to redo")
    );
    assert_eq!(fixture.read("tasks.org"), ranked);

    let (code, undone_rank, _) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(0));
    assert!(undone_rank["data"]["changed"].as_bool().unwrap());
    assert_eq!(fixture.read("tasks.org"), after);

    fixture.write("tasks.org", &format!("{after}# external\r\n"));
    let external = fixture.read("tasks.org");
    let (code, refused, _) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(5));
    assert_eq!(refused["error"]["code"], "conflict");
    assert!(
        refused["error"]["message"]
            .as_str()
            .unwrap()
            .contains("tasks.org")
    );
    assert_eq!(fixture.read("tasks.org"), external);

    let (code, invalid, _) = fixture.json(&[
        "apply",
        "vault",
        "locks",
        "node.edit_title",
        &json!({
            "id": "task",
            "expected_revision": revision(&external),
            "title": "Bad\nTitle",
        })
        .to_string(),
    ]);
    assert_eq!(code, Some(3));
    assert_eq!(invalid["error"]["code"], "validation_error");
    assert_eq!(fixture.read("tasks.org"), external);
}

#[cfg(target_os = "macos")]
#[test]
fn batch_evaluates_evolving_revisions_translates_offsets_and_groups_undo() {
    let fixture = Fixture::new("batch");
    const BEFORE: &str = "* TODO [#B] Task :old:\r\n:PROPERTIES:\r\n:ID: task\r\n:END:\r\nBody\r\n- [ ] One\r\n- [ ] Two\r\n\r\n* TODO Other\r\n:PROPERTIES:\r\n:ID: other\r\n:END:\r\n";
    fixture.write("tasks.org", BEFORE);
    let base = revision(BEFORE);
    let offset = BEFORE.find("- [ ] One").unwrap();
    let items = json!([
        {
            "method": "node.set_tags",
            "params": {
                "id": "task",
                "tags": ["old", "new"],
                "expected_revisions": {"tasks.org": base},
            },
        },
        {
            "method": "node.toggle_checklist",
            "params": {
                "id": "task",
                "offset": offset,
                "expected_revisions": {"tasks.org": base},
            },
        },
        {
            "method": "node.set_priority",
            "params": {
                "id": "other",
                "priority": "low",
                "expected_revisions": {"tasks.org": base},
            },
        },
        {
            "method": "node.set_workflow_state",
            "params": {
                "id": "task",
                "state": "BOGUS",
                "expected_revisions": {"tasks.org": base},
            },
        },
        {
            "method": "node.set_effort",
            "params": {
                "id": "task",
                "effort": "1:30",
                "expected_revisions": {"tasks.org": base},
            },
        },
    ])
    .to_string();
    let batch_path = fixture.root.join("batch.json");
    fs::write(&batch_path, &items).unwrap();
    let batch_arg = format!("@{}", batch_path.display());
    let (code, payload, output) = fixture.json(&["batch", "vault", "locks", &batch_arg]);
    assert_eq!(code, Some(3), "{output:?}");
    assert!(output.stderr.is_empty());
    assert_eq!(payload["command"], "batch");
    assert_eq!(payload["ok"], true);
    assert_eq!(payload["data"]["changed"], true);
    assert_eq!(payload["data"]["stopped"], false);
    let results = payload["data"]["results"].as_array().unwrap();
    let statuses: Vec<&str> = results
        .iter()
        .map(|result| result["status"].as_str().unwrap())
        .collect();
    assert_eq!(
        statuses,
        ["applied", "applied", "applied", "rejected", "applied"]
    );
    assert_eq!(results[3]["method"], "node.set_workflow_state");
    assert_eq!(results[3]["error"]["code"], "validation_error");
    assert_eq!(results[3]["error"]["exit_code"], 3);
    assert!(results[0]["result"]["id"] == "task");
    assert!(payload["data"]["undo_token"].is_string());
    let after = fixture.read("tasks.org");
    let expected = BEFORE
        .replace(":old:", ":old:new:")
        .replace("- [ ] One", "- [X] One")
        .replace("* TODO Other", "* TODO [#C] Other")
        .replace(":ID: task\r\n", ":ID: task\r\n:EFFORT: 1:30\r\n");
    assert_eq!(after, expected);
    let (code, undone, _) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(0));
    assert_eq!(undone["data"]["files"][0]["path"], "tasks.org");
    assert_eq!(fixture.read("tasks.org"), BEFORE);
    let (code, _redone, _) = fixture.json(&["redo", "vault", "locks"]);
    assert_eq!(code, Some(0));
    assert_eq!(fixture.read("tasks.org"), after);
    let (code, redone_again, _) = fixture.json(&["redo", "vault", "locks"]);
    assert_eq!(code, Some(3));
    assert!(
        redone_again["error"]["message"]
            .as_str()
            .unwrap()
            .contains("nothing to redo")
    );
}

#[cfg(target_os = "macos")]
#[test]
fn batch_stops_on_revision_conflict_continues_non_conflicts_and_rejects_mixed_moves() {
    let fixture = Fixture::new("batch-stop");
    const BEFORE: &str = "* TODO [#B] Task\n:PROPERTIES:\n:ID: task\n:END:\n\n* TODO Other\n:PROPERTIES:\n:ID: other\n:END:\n";
    fixture.write("tasks.org", BEFORE);
    let base = revision(BEFORE);
    let stale = revision("stale");
    let items = json!([
        {
            "method": "node.set_priority",
            "params": {
                "id": "task",
                "priority": "high",
                "expected_revisions": {"tasks.org": base},
            },
        },
        {
            "method": "node.set_tags",
            "params": {
                "id": "task",
                "tags": ["new"],
                "expected_revisions": {"tasks.org": stale},
            },
        },
        {
            "method": "node.set_rank",
            "params": {
                "id": "task",
                "rank": "a1",
                "expected_revisions": {"tasks.org": base},
            },
        },
    ])
    .to_string();
    let (code, payload, _) = fixture.json(&["batch", "vault", "locks", &items]);
    assert_eq!(code, Some(5));
    assert_eq!(payload["ok"], true);
    assert_eq!(payload["data"]["changed"], true);
    assert_eq!(payload["data"]["stopped"], true);
    let results = payload["data"]["results"].as_array().unwrap();
    assert_eq!(results[0]["status"], "applied");
    assert_eq!(results[1]["status"], "rejected");
    assert_eq!(results[1]["method"], "node.set_tags");
    assert_eq!(results[1]["error"]["code"], "conflict");
    assert_eq!(results[1]["error"]["exit_code"], 5);
    assert!(
        results[1]["error"]["message"]
            .as_str()
            .unwrap()
            .contains("tasks.org changed")
    );
    assert_eq!(results[2]["status"], "skipped");
    assert_eq!(results[2]["reason"], "stopped after revision conflict");
    let after = BEFORE.replace("[#B]", "[#A]");
    assert_eq!(fixture.read("tasks.org"), after);
    let (code, _undone, _) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(0));
    assert_eq!(fixture.read("tasks.org"), BEFORE);

    let human = fixture.exp(&[
        "batch",
        "vault",
        "locks",
        &json!([{
            "method": "node.set_priority",
            "params": {
                "id": "task",
                "priority": "low",
                "expected_revisions": {"tasks.org": stale},
            },
        }])
        .to_string(),
    ]);
    assert_eq!(human.status.code(), Some(5));
    let human = String::from_utf8(human.stdout).unwrap();
    assert!(human.contains("0 rejected node.set_priority: conflict:"));
    assert!(human.contains("changed: false; stopped: true"));

    const ONE: &str = "* TODO Move\n:PROPERTIES:\n:ID: move\n:END:\n";
    const TWO: &str = "* Destination\n:PROPERTIES:\n:ID: dest\n:END:\n";
    fixture.write("one.org", ONE);
    fixture.write("two.org", TWO);
    let one = revision(ONE);
    let two = revision(TWO);
    let mixed = json!([
        {
            "method": "node.set_priority",
            "params": {
                "id": "move",
                "priority": "high",
                "expected_revisions": {"one.org": one},
            },
        },
        {
            "method": "node.set_parent",
            "params": {
                "id": "move",
                "parent": "dest",
                "expected_revisions": {"one.org": one, "two.org": two},
            },
        },
    ])
    .to_string();
    let (code, rejected, _) = fixture.json(&["batch", "vault", "locks", &mixed]);
    assert_eq!(code, Some(3));
    assert_eq!(rejected["ok"], false);
    assert_eq!(rejected["error"]["code"], "validation_error");
    assert!(
        rejected["error"]["message"]
            .as_str()
            .unwrap()
            .contains("cross-file move")
    );
    assert_eq!(fixture.read("one.org"), ONE);
    assert_eq!(fixture.read("two.org"), TWO);

    let too_many = json!(
        (0..65)
            .map(|_| json!({
                "method": "node.set_rank",
                "params": {
                    "id": "move",
                    "rank": "a1",
                    "expected_revisions": {"one.org": one},
                },
            }))
            .collect::<Vec<_>>()
    )
    .to_string();
    let (code, rejected, _) = fixture.json(&["batch", "vault", "locks", &too_many]);
    assert_eq!(code, Some(3));
    assert!(
        rejected["error"]["message"]
            .as_str()
            .unwrap()
            .contains("1 to 64 items")
    );
    assert_eq!(fixture.read("one.org"), ONE);
}

#[cfg(target_os = "macos")]
#[test]
fn named_mutation_commands_record_history_for_undo() {
    let fixture = Fixture::new("named-history");
    const BEFORE: &str = "* TODO Old\n:PROPERTIES:\n:ID: task\n:END:\n";
    fixture.write("tasks.org", BEFORE);
    let rev = revision(BEFORE);
    let output = fixture.exp(&[
        "edit-title",
        "vault",
        "locks",
        "task",
        &rev,
        "New",
        "--json",
    ]);
    assert_eq!(output.status.code(), Some(0), "{output:?}");
    assert_eq!(
        fixture.read("tasks.org"),
        "* TODO New\n:PROPERTIES:\n:ID: task\n:END:\n"
    );
    let (code, undone, _) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(0));
    assert_eq!(undone["command"], "undo");
    assert_eq!(fixture.read("tasks.org"), BEFORE);
    let (code, redone, _) = fixture.json(&["redo", "vault", "locks"]);
    assert_eq!(code, Some(0));
    assert_eq!(redone["command"], "redo");
    assert_eq!(
        fixture.read("tasks.org"),
        "* TODO New\n:PROPERTIES:\n:ID: task\n:END:\n"
    );
}

#[cfg(not(target_os = "macos"))]
#[test]
fn generic_commands_refuse_writes_when_metadata_safety_is_unavailable() {
    let fixture = Fixture::new("generic-nonmac");
    const BEFORE: &str = "* TODO Task\n:PROPERTIES:\n:ID: task\n:END:\n";
    fixture.write("tasks.org", BEFORE);
    let params = json!({
        "id": "task",
        "priority": "high",
        "expected_revisions": {"tasks.org": revision(BEFORE)},
    })
    .to_string();
    let (code, payload, _) =
        fixture.json(&["apply", "vault", "locks", "node.set_priority", &params]);
    assert_eq!(code, Some(4));
    assert!(
        payload["error"]["message"]
            .as_str()
            .unwrap()
            .contains("metadata-safe replacement is unavailable")
    );
    assert_eq!(fixture.read("tasks.org"), BEFORE);
    let (code, undo, _) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(3));
    assert!(
        undo["error"]["message"]
            .as_str()
            .unwrap()
            .contains("nothing to undo")
    );
}

#[cfg(target_os = "macos")]
#[test]
fn web_command_parity_covers_create_capture_fields_relations_archive_and_delete() {
    let fixture = Fixture::new("web-parity");
    const BEFORE: &str = "#+TODO: INBOX TODO NEXT | DONE CANCELLED\r\n* INBOX Existing\r\n:PROPERTIES:\r\n:ID: existing\r\n:END:\r\n";
    fixture.write("tasks.org", BEFORE);
    let base = revision(BEFORE);
    let created_id = "0190f0f0-0000-7000-8000-0000000000aa";
    let revisions = json!({"tasks.org": base});
    let items = json!([
        {
            "method": "node.create",
            "params": {"path": "tasks.org", "state": "TODO", "title": "Created", "id": created_id, "expected_revisions": revisions}
        },
        {
            "method": "inbox.capture",
            "params": {"path": "tasks.org", "title": "Captured", "expected_revisions": revisions}
        },
        {
            "method": "node.set_workflow_state",
            "params": {"id": created_id, "state": "NEXT", "expected_revisions": revisions}
        },
        {
            "method": "node.complete",
            "params": {"id": created_id, "state": "DONE", "expected_revisions": revisions, "completed_at": "2026-12-27 12:00"}
        },
        {
            "method": "node.reopen",
            "params": {"id": created_id, "state": "TODO", "expected_revisions": revisions, "completed_at": "2026-12-27 12:00"}
        },
        {
            "method": "node.set_tags",
            "params": {"id": "existing", "tags": ["work", "urgent"], "expected_revisions": revisions}
        },
        {
            "method": "node.set_scheduled",
            "params": {"id": "existing", "timestamp": "<2026-12-30 Wed>", "expected_revisions": revisions}
        },
        {
            "method": "node.set_deadline",
            "params": {"id": "existing", "timestamp": "<2026-12-31 Thu>", "expected_revisions": revisions}
        },
        {
            "method": "node.set_energy",
            "params": {"id": "existing", "energy": "high", "expected_revisions": revisions}
        },
        {
            "method": "node.set_property",
            "params": {"id": "existing", "name": "CUSTOM", "value": "value", "expected_revisions": revisions}
        },
        {
            "method": "node.edit_body",
            "params": {"id": "existing", "body": "Body\n", "expected_revisions": revisions}
        },
        {
            "method": "relationship.add",
            "params": {"id": "existing", "kind": "depends_on", "target": created_id, "expected_revisions": revisions}
        },
        {
            "method": "relationship.remove",
            "params": {"id": "existing", "kind": "depends_on", "target": created_id, "expected_revisions": revisions}
        },
        {
            "method": "node.archive",
            "params": {"id": "existing", "expected_revisions": revisions}
        },
        {
            "method": "node.unarchive",
            "params": {"id": "existing", "expected_revisions": revisions}
        },
        {
            "method": "node.delete",
            "params": {"id": "existing", "expected_revisions": revisions}
        },
    ])
    .to_string();
    let (code, payload, output) = fixture.json(&["batch", "vault", "locks", &items]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(payload["data"]["changed"], true);
    assert_eq!(payload["data"]["stopped"], false);
    assert_eq!(payload["data"]["results"].as_array().unwrap().len(), 16);
    for result in payload["data"]["results"].as_array().unwrap() {
        assert_eq!(result["status"], "applied", "{result}");
    }
    let after = fixture.read("tasks.org");
    assert!(!after.contains("INBOX Existing"));
    assert!(after.contains("INBOX Captured\r\n"));
    assert!(after.contains(&format!(
        "* TODO Created\r\n:PROPERTIES:\r\n:ID: {created_id}\r\n:EXP_TYPE: task\r\n:END:\r\n"
    )));
    assert!(fixture.read("tasks.org").ends_with("\r\n"));

    let (code, undone, _) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(0));
    assert_eq!(undone["data"]["changed"], true);
    assert_eq!(fixture.read("tasks.org"), BEFORE);
    let (code, redone, _) = fixture.json(&["redo", "vault", "locks"]);
    assert_eq!(code, Some(0));
    assert_eq!(redone["data"]["changed"], true);
    assert_eq!(fixture.read("tasks.org"), after);

    let human = fixture.exp(&[
        "apply",
        "vault",
        "locks",
        "node.set_priority",
        &json!({
            "id": created_id,
            "priority": "low",
            "expected_revisions": {"tasks.org": revision(&after)},
        })
        .to_string(),
    ]);
    assert_eq!(human.status.code(), Some(0));
    let human = String::from_utf8(human.stdout).unwrap();
    assert!(human.contains("tasks.org: changed (revision: "));
    assert!(human.contains("undo: undo-"));
}

#[cfg(target_os = "macos")]
#[test]
fn cross_file_move_history_requires_journal_acknowledgement_and_replays() {
    let fixture = Fixture::new("move-history");
    const SOURCE: &str =
        "* TODO Move\r\n:PROPERTIES:\r\n:ID: move\r\n:END:\r\nBody\r\n\r\n* Keep\r\n";
    const DESTINATION: &str = "* Destination\r\n:PROPERTIES:\r\n:ID: dest\r\n:END:\r\n";
    fixture.write("source.org", SOURCE);
    fixture.write("destination.org", DESTINATION);
    let params = json!({
        "id": "move",
        "parent": "dest",
        "expected_revisions": {
            "source.org": revision(SOURCE),
            "destination.org": revision(DESTINATION),
        },
    })
    .to_string();
    let (code, applied, output) =
        fixture.json(&["apply", "vault", "locks", "node.set_parent", &params]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(applied["data"]["journal_retained"], true);
    assert_eq!(applied["data"]["files"].as_array().unwrap().len(), 2);
    let moved_source = fixture.read("source.org");
    let moved_destination = fixture.read("destination.org");
    assert!(moved_source.contains("* Keep\r\n"));
    assert!(moved_destination.contains("** TODO Move\r\n"));

    let (code, blocked, _) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(5));
    assert_eq!(blocked["error"]["code"], "conflict");
    assert_eq!(fixture.read("source.org"), moved_source);
    assert_eq!(fixture.read("destination.org"), moved_destination);

    acknowledge_move_journal(&fixture);
    let (code, undone, output) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(undone["data"]["journal_retained"], true);
    assert_eq!(fixture.read("source.org"), SOURCE);
    assert_eq!(fixture.read("destination.org"), DESTINATION);

    acknowledge_move_journal(&fixture);
    let (code, redone, output) = fixture.json(&["redo", "vault", "locks"]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(redone["data"]["journal_retained"], true);
    assert_eq!(fixture.read("source.org"), moved_source);
    assert_eq!(fixture.read("destination.org"), moved_destination);
}

#[cfg(target_os = "macos")]
fn acknowledge_move_journal(fixture: &Fixture) {
    let inspect = fixture.exp(&["move-inspect", "locks"]);
    assert!(inspect.status.success(), "{inspect:?}");
    let text = String::from_utf8(inspect.stdout).unwrap();
    let field = |label: &str| -> String {
        text.lines()
            .find_map(|line| line.strip_prefix(label))
            .unwrap_or_else(|| panic!("missing {label} in move-inspect: {text:?}"))
            .trim()
            .to_owned()
    };
    let journal = field("journal revision: ");
    let source = field("source revision: ");
    let destination = field("destination revision: ");
    let ack = fixture.exp(&["move-ack", "locks", &journal, &source, &destination]);
    assert!(
        ack.status.success(),
        "move-ack failed: stdout={} stderr={}",
        String::from_utf8_lossy(&ack.stdout),
        String::from_utf8_lossy(&ack.stderr)
    );
}

#[test]
fn history_is_bound_to_its_vault_and_never_writes_across_boundaries() {
    let first = Fixture::new("history-vault-a");
    let before = "* TODO Task\n:PROPERTIES:\n:ID: task\n:END:\n";
    first.write("tasks.org", before);
    let second = Fixture::new("history-vault-b");
    second.write("tasks.org", before);
    let forged_lock = second.root.join("forged-locks");
    fs::DirBuilder::new()
        .mode(0o700)
        .create(&forged_lock)
        .unwrap();
    let mut entry = forged_history_entry(before, "* TODO Changed\n");
    entry["vault"] = json!(history_vault_key(&second.vault()));
    entry["undo"][0]["files"][0]["path"] = json!("../outside.org");
    write_history_document(&forged_lock, &entry);
    let lock_arg = forged_lock.to_string_lossy().into_owned();
    let (code, payload, output) = second.json(&["undo", "vault", &lock_arg]);
    assert_eq!(code, Some(3), "{output:?}");
    assert_eq!(payload["error"]["code"], "validation_error");
    assert_eq!(second.read("tasks.org"), before);
    assert!(!second.root.join("outside.org").exists());

    let mut wrong_vault = forged_history_entry(before, "* TODO Changed\n");
    wrong_vault["vault"] = json!(history_vault_key(&first.vault()));
    write_history_document(&forged_lock, &wrong_vault);
    let (code, payload, _) = second.json(&["undo", "vault", &lock_arg]);
    assert_eq!(code, Some(3));
    assert!(
        payload["error"]["message"]
            .as_str()
            .unwrap()
            .contains("belongs to another vault")
    );
    assert_eq!(second.read("tasks.org"), before);
}

#[test]
fn history_rejects_corrupt_inconsistent_and_oversized_documents() {
    let fixture = Fixture::new("history-validation");
    let before = "* TODO Task\n:PROPERTIES:\n:ID: task\n:END:\n";
    fixture.write("tasks.org", before);
    let lock_dir = fixture.root.join("forged-locks");
    fs::DirBuilder::new().mode(0o700).create(&lock_dir).unwrap();
    let lock_arg = lock_dir.to_string_lossy().into_owned();
    let valid = forged_history_entry(before, "* TODO Changed\n");

    write_history_bytes(&lock_dir, b"{not json");
    let (code, payload, _) = fixture.json(&["undo", "vault", &lock_arg]);
    assert_eq!(code, Some(3));
    assert!(
        payload["error"]["message"]
            .as_str()
            .unwrap()
            .contains("invalid history file")
    );

    let cases: Vec<(&str, Value)> = vec![
        ("old schema version", {
            let mut doc = valid.clone();
            doc["vault"] = json!(history_vault_key(&fixture.vault()));
            doc["schema_version"] = json!(1);
            doc
        }),
        ("files: []", {
            let mut doc = valid.clone();
            doc["vault"] = json!(history_vault_key(&fixture.vault()));
            doc["undo"][0]["files"] = json!([]);
            doc
        }),
        ("token undo-0", {
            let mut doc = valid.clone();
            doc["vault"] = json!(history_vault_key(&fixture.vault()));
            doc["undo"][0]["token"] = json!("undo-0");
            doc
        }),
        ("token undo-01", {
            let mut doc = valid.clone();
            doc["vault"] = json!(history_vault_key(&fixture.vault()));
            doc["undo"][0]["token"] = json!("undo-01");
            doc
        }),
        ("token bad", {
            let mut doc = valid.clone();
            doc["vault"] = json!(history_vault_key(&fixture.vault()));
            doc["undo"][0]["token"] = json!("bad");
            doc
        }),
        ("next_token not ahead", {
            let mut doc = valid.clone();
            doc["vault"] = json!(history_vault_key(&fixture.vault()));
            doc["next_token"] = json!(1);
            doc
        }),
        ("duplicate token", {
            let mut doc = valid.clone();
            doc["vault"] = json!(history_vault_key(&fixture.vault()));
            doc["next_token"] = json!(2);
            let entry = doc["undo"][0].clone();
            doc["redo"] = json!([entry]);
            doc
        }),
        ("duplicate path", {
            let mut doc = valid.clone();
            doc["vault"] = json!(history_vault_key(&fixture.vault()));
            let file = doc["undo"][0]["files"][0].clone();
            doc["undo"][0]["files"] = json!([file.clone(), file]);
            doc
        }),
        ("revision mismatch", {
            let mut doc = valid.clone();
            doc["vault"] = json!(history_vault_key(&fixture.vault()));
            doc["undo"][0]["files"][0]["before_revision"] = json!(revision("other"));
            doc
        }),
        ("more than 200 entries", {
            let mut entries = Vec::new();
            for index in 1..=201u64 {
                entries.push(json!({
                    "token": format!("undo-{index}"),
                    "files": [{
                        "path": "tasks.org",
                        "before_bytes": before,
                        "after_bytes": "* TODO Changed\n",
                        "before_revision": revision(before),
                        "after_revision": revision("* TODO Changed\n"),
                    }],
                }));
            }
            json!({
                "schema_version": 2,
                "vault": history_vault_key(&fixture.vault()),
                "next_token": 202,
                "undo": entries,
                "redo": [],
            })
        }),
        ("more than 20 MiB", {
            let big_before = "a".repeat(10 * 1024 * 1024 + 512 * 1024);
            let big_after = "b".repeat(10 * 1024 * 1024 + 512 * 1024);
            let mut doc = valid.clone();
            doc["vault"] = json!(history_vault_key(&fixture.vault()));
            doc["undo"][0]["files"][0]["before_bytes"] = json!(big_before);
            doc["undo"][0]["files"][0]["after_bytes"] = json!(big_after);
            doc["undo"][0]["files"][0]["before_revision"] = json!(revision(&big_before));
            doc["undo"][0]["files"][0]["after_revision"] = json!(revision(&big_after));
            doc
        }),
    ];
    for (label, document) in cases {
        write_history_document(&lock_dir, &document);
        let (code, payload, output) = fixture.json(&["undo", "vault", &lock_arg]);
        assert_eq!(code, Some(3), "{label}: {output:?}");
        assert_eq!(payload["error"]["code"], "validation_error", "{label}");
        assert_eq!(fixture.read("tasks.org"), before, "{label}");
    }
}

#[cfg(target_os = "macos")]
#[test]
fn edit_title_and_same_file_set_parent_work_through_apply_and_batch() {
    let fixture = Fixture::new("title-parent");
    const BEFORE: &str = "* TODO [#B] Task\n:PROPERTIES:\n:ID: task\n:END:\n\n* Destination\n:PROPERTIES:\n:ID: dest\n:END:\n";
    fixture.write("tasks.org", BEFORE);
    let base = revision(BEFORE);
    let items = json!([
        {
            "method": "node.edit_title",
            "params": {
                "id": "task",
                "expected_revision": base,
                "title": "Renamed Task",
            },
        },
        {
            "method": "node.set_parent",
            "params": {
                "id": "task",
                "parent": "dest",
                "expected_revisions": {"tasks.org": base},
            },
        },
    ])
    .to_string();
    let (code, payload, output) = fixture.json(&["batch", "vault", "locks", &items]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(payload["data"]["changed"], true);
    assert_eq!(payload["data"]["stopped"], false);
    for result in payload["data"]["results"].as_array().unwrap() {
        assert_eq!(result["status"], "applied", "{result}");
    }
    let expected = "* Destination\n:PROPERTIES:\n:ID: dest\n:END:\n** TODO [#B] Renamed Task\n:PROPERTIES:\n:ID: task\n:END:\n\n";
    assert_eq!(fixture.read("tasks.org"), expected);

    let (code, undone, _) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(0));
    assert_eq!(undone["data"]["changed"], true);
    assert_eq!(fixture.read("tasks.org"), BEFORE);

    let apply_params = json!({
        "id": "task",
        "expected_revision": base,
        "title": "Applied Title",
    })
    .to_string();
    let (code, applied, output) =
        fixture.json(&["apply", "vault", "locks", "node.edit_title", &apply_params]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(applied["data"]["changed"], true);
    let after_apply = BEFORE.replace("Task", "Applied Title");
    assert_eq!(fixture.read("tasks.org"), after_apply);
    let (code, undone, _) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(0));
    assert_eq!(undone["data"]["changed"], true);
    assert_eq!(fixture.read("tasks.org"), BEFORE);
}

#[cfg(target_os = "macos")]
#[test]
fn interrupted_undo_and_redo_recover_journal_and_reconcile_history() {
    fn encode_journal(entries: &[(&Path, &[u8], &[u8])]) -> Vec<u8> {
        let mut out = b"EXPWRITE1\n".to_vec();
        out.extend_from_slice(&(entries.len() as u32).to_be_bytes());
        for (path, before, after) in entries {
            let path = path.to_str().unwrap().as_bytes();
            out.extend_from_slice(&(path.len() as u32).to_be_bytes());
            out.extend_from_slice(path);
            out.extend_from_slice(&(before.len() as u32).to_be_bytes());
            out.extend_from_slice(before);
            out.extend_from_slice(&(after.len() as u32).to_be_bytes());
            out.extend_from_slice(after);
        }
        out
    }

    // Crash after undo wrote the vault but before finish_undo saved history:
    // redo recovers the journal, reconciles the completed undo to redo, then redoes.
    let fixture = Fixture::new("undo-recovery");
    const BEFORE: &str = "* TODO [#B] Task\n:PROPERTIES:\n:ID: task\n:END:\n";
    fixture.write("tasks.org", BEFORE);
    let params = json!({
        "id": "task",
        "priority": "high",
        "expected_revisions": {"tasks.org": revision(BEFORE)},
    })
    .to_string();
    let (code, applied, output) =
        fixture.json(&["apply", "vault", "locks", "node.set_priority", &params]);
    assert_eq!(code, Some(0), "{output:?}");
    assert!(applied["data"]["changed"].as_bool().unwrap());
    let after = fixture.read("tasks.org");
    let canonical_vault = fixture.vault().canonicalize().unwrap();
    let target = canonical_vault.join("tasks.org");
    fixture.write("tasks.org", BEFORE);
    fs::write(
        fixture.locks().join("write.journal"),
        encode_journal(&[(&target, after.as_bytes(), BEFORE.as_bytes())]),
    )
    .unwrap();
    let (code, redone, output) = fixture.json(&["redo", "vault", "locks"]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(redone["command"], "redo");
    assert_eq!(redone["data"]["changed"], true);
    assert_eq!(fixture.read("tasks.org"), after);
    assert!(!fixture.locks().join("write.journal").exists());
    let (code, nothing_to_redo, _) = fixture.json(&["redo", "vault", "locks"]);
    assert_eq!(code, Some(3));
    assert!(
        nothing_to_redo["error"]["message"]
            .as_str()
            .unwrap()
            .contains("nothing to redo")
    );

    // Crash after redo wrote the vault but before finish_redo saved history:
    // undo recovers the journal, reconciles the completed redo to undo, then undoes.
    let fixture = Fixture::new("redo-recovery");
    fixture.write("tasks.org", BEFORE);
    let (code, applied, _) =
        fixture.json(&["apply", "vault", "locks", "node.set_priority", &params]);
    assert_eq!(code, Some(0), "{applied}");
    let after = fixture.read("tasks.org");
    let (code, undone, _) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(0), "{undone}");
    assert_eq!(fixture.read("tasks.org"), BEFORE);
    let canonical_vault = fixture.vault().canonicalize().unwrap();
    let target = canonical_vault.join("tasks.org");
    fixture.write("tasks.org", &after);
    fs::write(
        fixture.locks().join("write.journal"),
        encode_journal(&[(&target, BEFORE.as_bytes(), after.as_bytes())]),
    )
    .unwrap();
    let (code, undone, output) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(undone["command"], "undo");
    assert_eq!(undone["data"]["changed"], true);
    assert_eq!(fixture.read("tasks.org"), BEFORE);
    assert!(!fixture.locks().join("write.journal").exists());
    let (code, nothing_to_undo, _) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(3));
    assert!(
        nothing_to_undo["error"]["message"]
            .as_str()
            .unwrap()
            .contains("nothing to undo")
    );
    let (code, redone, _) = fixture.json(&["redo", "vault", "locks"]);
    assert_eq!(code, Some(0));
    assert_eq!(redone["command"], "redo");
    assert_eq!(fixture.read("tasks.org"), after);
}

#[cfg(target_os = "macos")]
#[test]
fn named_mutations_preflight_history_before_writing() {
    let fixture = Fixture::new("history-preflight");
    const BEFORE: &str = "* TODO Task\n:PROPERTIES:\n:ID: task\n:END:\n";
    fixture.write("tasks.org", BEFORE);
    write_history_bytes(&fixture.locks(), b"{corrupt");
    let rev = revision(BEFORE);
    let output = fixture.exp(&[
        "edit-title",
        "vault",
        "locks",
        "task",
        &rev,
        "New",
        "--json",
    ]);
    assert_eq!(output.status.code(), Some(3), "{output:?}");
    let payload: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(payload["error"]["code"], "validation_error");
    assert_eq!(fixture.read("tasks.org"), BEFORE);
    let output = fixture.exp(&[
        "capture",
        "vault",
        "locks",
        "tasks.org",
        &rev,
        "Captured",
        "--json",
    ]);
    assert_eq!(output.status.code(), Some(3), "{output:?}");
    assert_eq!(fixture.read("tasks.org"), BEFORE);
    let output = fixture.exp(&[
        "create-task",
        "vault",
        "locks",
        "tasks.org",
        &rev,
        "TODO",
        "Created",
        "--json",
    ]);
    assert_eq!(output.status.code(), Some(3), "{output:?}");
    assert_eq!(fixture.read("tasks.org"), BEFORE);
}

#[cfg(all(unix, not(target_os = "macos")))]
#[test]
fn named_mutations_and_history_work_with_non_utf8_vault_paths() {
    use std::ffi::OsString;
    use std::os::unix::ffi::OsStringExt;

    let fixture = Fixture::new("non-utf8-vault");
    let vault = fixture
        .root
        .join(OsString::from_vec(b"vault-\xff".to_vec()));
    fs::create_dir(&vault).unwrap();
    const BEFORE: &str = "* TODO Task\n:PROPERTIES:\n:ID: task\n:END:\n";
    fs::write(vault.join("tasks.org"), BEFORE).unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_exp"))
        .current_dir(&fixture.root)
        .arg("edit-title")
        .arg(&vault)
        .arg(fixture.locks())
        .args(["task", &revision(BEFORE), "Renamed", "--json"])
        .output()
        .unwrap();
    #[cfg(target_os = "macos")]
    {
        assert_eq!(output.status.code(), Some(0), "{output:?}");
        let after = "* TODO Renamed\n:PROPERTIES:\n:ID: task\n:END:\n";
        assert_eq!(fs::read_to_string(vault.join("tasks.org")).unwrap(), after);
        let output = Command::new(env!("CARGO_BIN_EXE_exp"))
            .current_dir(&fixture.root)
            .arg("undo")
            .arg(&vault)
            .arg(fixture.locks())
            .arg("--json")
            .output()
            .unwrap();
        assert_eq!(output.status.code(), Some(0), "{output:?}");
        let payload: Value = serde_json::from_slice(&output.stdout).unwrap();
        assert_eq!(payload["command"], "undo");
        assert_eq!(payload["data"]["changed"], true);
        assert_eq!(fs::read_to_string(vault.join("tasks.org")).unwrap(), BEFORE);
    }
    #[cfg(not(target_os = "macos"))]
    {
        assert_eq!(output.status.code(), Some(4), "{output:?}");
        assert_eq!(fs::read_to_string(vault.join("tasks.org")).unwrap(), BEFORE);
    }
}

#[cfg(target_os = "macos")]
#[test]
fn other_commands_reconcile_pending_undo_or_redo_journal_before_continuing() {
    fn encode_journal(entries: &[(&Path, &[u8], &[u8])]) -> Vec<u8> {
        let mut out = b"EXPWRITE1\n".to_vec();
        out.extend_from_slice(&(entries.len() as u32).to_be_bytes());
        for (path, before, after) in entries {
            let path = path.to_str().unwrap().as_bytes();
            out.extend_from_slice(&(path.len() as u32).to_be_bytes());
            out.extend_from_slice(path);
            out.extend_from_slice(&(before.len() as u32).to_be_bytes());
            out.extend_from_slice(before);
            out.extend_from_slice(&(after.len() as u32).to_be_bytes());
            out.extend_from_slice(after);
        }
        out
    }

    const BEFORE: &str = "* TODO [#B] Task\n:PROPERTIES:\n:ID: task\n:END:\n";
    let high_params = |before: &str| {
        json!({
            "id": "task",
            "priority": "high",
            "expected_revisions": {"tasks.org": revision(before)},
        })
        .to_string()
    };
    let medium_params = |before: &str| {
        json!({
            "id": "task",
            "priority": "medium",
            "expected_revisions": {"tasks.org": revision(before)},
        })
        .to_string()
    };
    let prepare_pending_undo = |fixture: &Fixture| -> String {
        fixture.write("tasks.org", BEFORE);
        let (code, _, _) = fixture.json(&[
            "apply",
            "vault",
            "locks",
            "node.set_priority",
            &high_params(BEFORE),
        ]);
        assert_eq!(code, Some(0));
        let after = fixture.read("tasks.org");
        fixture.write("tasks.org", BEFORE);
        let target = fixture.vault().canonicalize().unwrap().join("tasks.org");
        fs::write(
            fixture.locks().join("write.journal"),
            encode_journal(&[(&target, after.as_bytes(), BEFORE.as_bytes())]),
        )
        .unwrap();
        after
    };

    // Pending undo journal + no-op apply reconciles undo to redo.
    let fixture = Fixture::new("pending-undo-noop-apply");
    let after = prepare_pending_undo(&fixture);
    let (code, applied, output) = fixture.json(&[
        "apply",
        "vault",
        "locks",
        "node.set_priority",
        &medium_params(BEFORE),
    ]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(applied["data"]["changed"], false);
    assert!(!fixture.locks().join("write.journal").exists());
    let (code, nothing, _) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(3));
    assert!(
        nothing["error"]["message"]
            .as_str()
            .unwrap()
            .contains("nothing to undo")
    );
    let (code, redone, _) = fixture.json(&["redo", "vault", "locks"]);
    assert_eq!(code, Some(0));
    assert_eq!(redone["data"]["changed"], true);
    assert_eq!(fixture.read("tasks.org"), after);

    // Pending undo journal + real apply pushes the new entry without reviving stale undo.
    let fixture = Fixture::new("pending-undo-real-apply");
    prepare_pending_undo(&fixture);
    let rank_params = json!({
        "id": "task",
        "rank": "a1",
        "expected_revisions": {"tasks.org": revision(BEFORE)},
    })
    .to_string();
    let (code, applied, output) =
        fixture.json(&["apply", "vault", "locks", "node.set_rank", &rank_params]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(applied["data"]["changed"], true);
    let ranked = fixture.read("tasks.org");
    assert!(ranked.contains(":EXP_RANK: a1\n"));
    let (code, undone, _) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(0));
    assert_eq!(undone["data"]["changed"], true);
    assert_eq!(fixture.read("tasks.org"), BEFORE);
    let (code, nothing, _) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(3));
    assert!(
        nothing["error"]["message"]
            .as_str()
            .unwrap()
            .contains("nothing to undo")
    );
    let (code, _redone, _) = fixture.json(&["redo", "vault", "locks"]);
    assert_eq!(code, Some(0));
    assert_eq!(fixture.read("tasks.org"), ranked);

    // Pending undo journal + batch reconciles before recording the batch entry.
    let fixture = Fixture::new("pending-undo-batch");
    prepare_pending_undo(&fixture);
    let batch_items = json!([{
        "method": "node.set_rank",
        "params": {
            "id": "task",
            "rank": "a1",
            "expected_revisions": {"tasks.org": revision(BEFORE)},
        },
    }])
    .to_string();
    let (code, applied, output) = fixture.json(&["batch", "vault", "locks", &batch_items]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(applied["data"]["changed"], true);
    let ranked = fixture.read("tasks.org");
    let (code, undone, _) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(0));
    assert_eq!(undone["data"]["changed"], true);
    assert_eq!(fixture.read("tasks.org"), BEFORE);
    let (code, nothing, _) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(3));
    assert!(
        nothing["error"]["message"]
            .as_str()
            .unwrap()
            .contains("nothing to undo")
    );
    let (code, _redone, _) = fixture.json(&["redo", "vault", "locks"]);
    assert_eq!(code, Some(0));
    assert_eq!(fixture.read("tasks.org"), ranked);

    // Pending undo journal + named mutation reconciles before writing a new entry.
    let fixture = Fixture::new("pending-undo-named");
    prepare_pending_undo(&fixture);
    let output = fixture.exp(&[
        "edit-title",
        "vault",
        "locks",
        "task",
        &revision(BEFORE),
        "Renamed",
        "--json",
    ]);
    assert_eq!(output.status.code(), Some(0), "{output:?}");
    let renamed = "* TODO [#B] Renamed\n:PROPERTIES:\n:ID: task\n:END:\n";
    assert_eq!(fixture.read("tasks.org"), renamed);
    let (code, undone, _) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(0));
    assert_eq!(undone["data"]["changed"], true);
    assert_eq!(fixture.read("tasks.org"), BEFORE);
    let (code, nothing, _) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(3));
    assert!(
        nothing["error"]["message"]
            .as_str()
            .unwrap()
            .contains("nothing to undo")
    );
    let (code, _redone, _) = fixture.json(&["redo", "vault", "locks"]);
    assert_eq!(code, Some(0));
    assert_eq!(fixture.read("tasks.org"), renamed);

    // Pending redo journal + no-op apply reconciles redo to undo.
    let fixture = Fixture::new("pending-redo-noop-apply");
    fixture.write("tasks.org", BEFORE);
    let (code, _, _) = fixture.json(&[
        "apply",
        "vault",
        "locks",
        "node.set_priority",
        &high_params(BEFORE),
    ]);
    assert_eq!(code, Some(0));
    let after = fixture.read("tasks.org");
    let (code, _, _) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(0));
    assert_eq!(fixture.read("tasks.org"), BEFORE);
    fixture.write("tasks.org", &after);
    let target = fixture.vault().canonicalize().unwrap().join("tasks.org");
    fs::write(
        fixture.locks().join("write.journal"),
        encode_journal(&[(&target, BEFORE.as_bytes(), after.as_bytes())]),
    )
    .unwrap();
    let (code, applied, output) = fixture.json(&[
        "apply",
        "vault",
        "locks",
        "node.set_priority",
        &high_params(&after),
    ]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(applied["data"]["changed"], false);
    assert!(!fixture.locks().join("write.journal").exists());
    let (code, undone, _) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(0));
    assert_eq!(undone["data"]["changed"], true);
    assert_eq!(fixture.read("tasks.org"), BEFORE);
    let (code, _redone, _) = fixture.json(&["redo", "vault", "locks"]);
    assert_eq!(code, Some(0));
    assert_eq!(fixture.read("tasks.org"), after);
}

#[cfg(target_os = "macos")]
#[test]
fn cross_file_exp_parent_cycle_is_refused_through_apply_and_batch() {
    let fixture = Fixture::new("parent-cycle-cli");
    let source_before = "* TODO Moving\n:PROPERTIES:\n:ID: moving\n:END:\n";
    let dest_before =
        "* TODO Parent candidate\n:PROPERTIES:\n:ID: parent\n:EXP_PARENT: moving\n:END:\n";
    fixture.write("source.org", source_before);
    fixture.write("dest.org", dest_before);
    let params = json!({
        "id": "moving",
        "parent": "parent",
        "expected_revisions": {
            "source.org": revision(source_before),
            "dest.org": revision(dest_before),
        },
    })
    .to_string();
    let before = fixture.snapshot();
    let (code, payload, output) =
        fixture.json(&["apply", "vault", "locks", "node.set_parent", &params]);
    assert_eq!(code, Some(3), "{output:?}");
    assert_eq!(payload["error"]["code"], "validation_error");
    assert!(
        payload["error"]["message"]
            .as_str()
            .unwrap()
            .contains("ParentCycle"),
        "{payload}"
    );
    assert_eq!(fixture.snapshot(), before);
    assert!(!fixture.locks().join("move.journal").exists());
    assert!(!fixture.locks().join("write.journal").exists());

    let items = json!([{
        "method": "node.set_parent",
        "params": {
            "id": "moving",
            "parent": "parent",
            "expected_revisions": {
                "source.org": revision(source_before),
                "dest.org": revision(dest_before),
            },
        },
    }])
    .to_string();
    let (code, payload, output) = fixture.json(&["batch", "vault", "locks", &items]);
    assert_eq!(code, Some(3), "{output:?}");
    assert_eq!(payload["data"]["changed"], false);
    assert_eq!(payload["data"]["results"][0]["status"], "rejected");
    assert_eq!(
        payload["data"]["results"][0]["error"]["code"],
        "validation_error"
    );
    assert!(
        payload["data"]["results"][0]["error"]["message"]
            .as_str()
            .unwrap()
            .contains("ParentCycle"),
        "{payload}"
    );
    assert_eq!(fixture.snapshot(), before);
    assert!(!fixture.locks().join("move.journal").exists());
    assert!(!fixture.locks().join("write.journal").exists());
}
#[cfg(target_os = "macos")]
#[test]
fn in_file_structure_commands_have_preview_apply_batch_and_undo_parity() {
    let fixture = Fixture::new("structure");
    const BEFORE: &str = "#+TITLE: Structure\r\n* TODO One\r\n:PROPERTIES:\r\n:ID: one\r\n:END:\r\n* TODO Two\r\n:PROPERTIES:\r\n:ID: two\r\n:END:\r\n** TODO Child\r\n:PROPERTIES:\r\n:ID: child\r\n:END:\r\n#+begin_src text\r\nopaque 🚀 bytes\r\n#+end_src\r\n* TODO Three\r\n:PROPERTIES:\r\n:ID: three\r\n:END:\r\n";
    fixture.write("tasks.org", BEFORE);
    let rev = revision(BEFORE);
    let reorder_params = json!({
        "id": "two",
        "before": "one",
        "expected_revisions": {"tasks.org": rev},
    })
    .to_string();
    let (code, payload, output) = fixture.json(&[
        "preview",
        "--vault",
        "vault",
        "node.reorder_subtree",
        &reorder_params,
    ]);
    assert_eq!(code, Some(0), "{output:?}");
    let file = &payload["data"]["files"][0];
    const REORDERED: &str = "#+TITLE: Structure\r\n* TODO Two\r\n:PROPERTIES:\r\n:ID: two\r\n:END:\r\n** TODO Child\r\n:PROPERTIES:\r\n:ID: child\r\n:END:\r\n#+begin_src text\r\nopaque 🚀 bytes\r\n#+end_src\r\n* TODO One\r\n:PROPERTIES:\r\n:ID: one\r\n:END:\r\n* TODO Three\r\n:PROPERTIES:\r\n:ID: three\r\n:END:\r\n";
    assert_eq!(
        reconstruct(BEFORE, file["hunks"].as_array().unwrap()),
        REORDERED
    );
    assert_eq!(fixture.read("tasks.org"), BEFORE);
    let (code, applied, output) = fixture.json(&[
        "apply",
        "vault",
        "locks",
        "node.reorder_subtree",
        &reorder_params,
    ]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(applied["data"]["changed"], true);
    assert_eq!(applied["data"]["actor"], "exp-cli");
    assert_eq!(fixture.read("tasks.org"), REORDERED);

    let rev2 = revision(REORDERED);
    // node.set_parent moves Three under Child in the same file with shared bytes.
    let parent_params = json!({
        "id": "three",
        "parent": "two",
        "expected_revisions": {"tasks.org": rev2},
    })
    .to_string();
    let (code, preview_parent, output) = fixture.json(&[
        "preview",
        "--vault",
        "vault",
        "node.set_parent",
        &parent_params,
    ]);
    assert_eq!(code, Some(0), "{output:?}");
    let previewed = reconstruct(
        REORDERED,
        preview_parent["data"]["files"][0]["hunks"]
            .as_array()
            .unwrap(),
    );
    assert!(previewed.contains("** TODO Three\r\n"));
    assert_eq!(fixture.read("tasks.org"), REORDERED);
    assert!(!fixture.locks().join("move.journal").exists());
    let (code, parented, output) =
        fixture.json(&["apply", "vault", "locks", "node.set_parent", &parent_params]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(fixture.read("tasks.org"), previewed);
    assert_eq!(parented["data"]["changed"], true);
    assert_eq!(fixture.read("tasks.org"), previewed);

    let (code, undone, output) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(undone["data"]["changed"], true);
    assert_eq!(fixture.read("tasks.org"), REORDERED);
    let (code, undone2, output) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(fixture.read("tasks.org"), BEFORE);
    assert_eq!(undone2["data"]["changed"], true);

    // Shared command parity includes demote and promote through batch.
    let rev3 = revision(BEFORE);
    let items = json!([
        {
            "method": "node.demote_subtree",
            "params": {
                "id": "three",
                "expected_revisions": {"tasks.org": rev3},
            },
        },
        {
            "method": "node.promote_subtree",
            "params": {
                "id": "three",
                "expected_revisions": {"tasks.org": rev3},
            },
        }
    ])
    .to_string();
    let (code, batch, output) = fixture.json(&["batch", "vault", "locks", &items]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(batch["data"]["changed"], true);
    assert_eq!(batch["data"]["results"][0]["status"], "applied");
    assert_eq!(fixture.read("tasks.org"), BEFORE);
}
#[test]
fn structure_refusals_and_noops_match_shared_command_parity_without_history() {
    let fixture = Fixture::new("structure-refusals");
    const BEFORE: &str = "#+TODO: TODO | DONE\n* TODO One\n:PROPERTIES:\n:ID: one\n:END:\n* TODO Two\n:PROPERTIES:\n:ID: two\n:END:\n** TODO Child\n:PROPERTIES:\n:ID: child\n:END:\n";
    fixture.write("tasks.org", BEFORE);
    let rev = revision(BEFORE);
    let apply = |method: &str, params: Value| {
        fixture.json(&["apply", "vault", "locks", method, &params.to_string()])
    };
    for (method, params) in [
        (
            "node.promote_subtree",
            json!({"id": "one", "expected_revisions": {"tasks.org": rev}}),
        ),
        (
            "node.demote_subtree",
            json!({"id": "missing", "expected_revisions": {"tasks.org": rev}}),
        ),
        (
            "node.reorder_subtree",
            json!({"id": "one", "before": "two", "after": "child", "expected_revisions": {"tasks.org": rev}}),
        ),
        (
            "node.reorder_subtree",
            json!({"id": "one", "before": "missing", "expected_revisions": {"tasks.org": rev}}),
        ),
        (
            "node.reorder_subtree",
            json!({"id": "two", "after": "child", "expected_revisions": {"tasks.org": rev}}),
        ),
        (
            "node.reorder_subtree",
            json!({"id": "child", "before": "one", "expected_revisions": {"tasks.org": rev}}),
        ),
    ] {
        let (code, payload, output) = apply(method, params);
        assert_eq!(code, Some(3), "{method}: {output:?}");
        assert_eq!(
            payload["error"]["code"], "validation_error",
            "{method}: {payload}"
        );
        assert_eq!(fixture.read("tasks.org"), BEFORE, "{method} wrote bytes");
    }
    let (code, noop, output) = apply(
        "node.reorder_subtree",
        json!({"id": "one", "before": "two", "expected_revisions": {"tasks.org": rev}}),
    );
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(noop["data"]["changed"], false, "{noop}");
    assert!(noop["data"]["undo_token"].is_null(), "{noop}");
    assert_eq!(fixture.read("tasks.org"), BEFORE);
    let (code, undo, _) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(3));
    assert_eq!(undo["error"]["code"], "validation_error");
    assert!(
        undo["error"]["message"]
            .as_str()
            .unwrap()
            .contains("nothing to undo")
    );
    assert_eq!(fixture.read("tasks.org"), BEFORE);
}

#[cfg(target_os = "macos")]
#[test]
fn create_node_placement_preview_apply_batch_and_undo_have_cli_parity() {
    let fixture = Fixture::new("create-placement");
    const BEFORE: &str = "#+TODO: OPEN REVIEW | DONE\r\n* OPEN Parent\r\n:PROPERTIES:\r\n:ID: parent\r\n:END:\r\n** REVIEW Child\r\n:PROPERTIES:\r\n:ID: child\r\n:END:\r\n* OPEN Sibling\r\n:PROPERTIES:\r\n:ID: sibling\r\n:END:\r\n";
    fixture.write("tasks.org", BEFORE);
    let id = uuid::Uuid::now_v7().to_string();
    let params = json!({
        "path": "tasks.org",
        "state": "OPEN",
        "title": "CLI child",
        "expected_revisions": {"tasks.org": revision(BEFORE)},
        "id": id,
        "placement": "last_child",
        "anchor_id": "parent",
    })
    .to_string();
    let (code, preview, output) =
        fixture.json(&["preview", "--vault", "vault", "node.create", &params]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(preview["data"]["changed"], true);
    assert_eq!(preview["data"]["placement"], "last_child");
    assert_eq!(preview["data"]["anchor_id"], "parent");
    let block =
        format!("** OPEN CLI child\r\n:PROPERTIES:\r\n:ID: {id}\r\n:EXP_TYPE: task\r\n:END:\r\n");
    let expected = BEFORE.replace("* OPEN Sibling", &format!("{block}* OPEN Sibling"));
    assert_eq!(
        reconstruct(
            BEFORE,
            preview["data"]["files"][0]["hunks"].as_array().unwrap()
        ),
        expected
    );
    assert_eq!(fixture.read("tasks.org"), BEFORE);

    let (code, applied, output) =
        fixture.json(&["apply", "vault", "locks", "node.create", &params]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(applied["data"]["changed"], true);
    assert_eq!(applied["data"]["id"], id);
    assert_eq!(applied["data"]["placement"], "last_child");
    assert_eq!(fixture.read("tasks.org"), expected);
    let rev_after = revision(&expected);

    let mut batch_item = json!({
        "method": "node.create",
        "params": {
            "path": "tasks.org",
            "state": "REVIEW",
            "title": "CLI top",
            "expected_revisions": {"tasks.org": rev_after},
            "placement": "end_of_file",
        },
    });
    batch_item["params"]["id"] = json!(uuid::Uuid::now_v7().to_string());
    let items = json!([batch_item]).to_string();
    let (code, batched, output) = fixture.json(&["batch", "vault", "locks", &items]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(batched["data"]["results"][0]["status"], "applied");
    let generated_id = batch_item["params"]["id"].as_str().unwrap();
    let after_batch = format!(
        "{expected}* REVIEW CLI top\r\n:PROPERTIES:\r\n:ID: {generated_id}\r\n:EXP_TYPE: task\r\n:END:\r\n"
    );
    assert_eq!(fixture.read("tasks.org"), after_batch);

    let (code, undone, output) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(undone["data"]["changed"], true);
    assert_eq!(fixture.read("tasks.org"), expected);
    let (code, undone, output) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(fixture.read("tasks.org"), BEFORE);
    assert_eq!(undone["data"]["changed"], true);
}

#[cfg(target_os = "macos")]
#[test]
fn subtree_delete_and_duplicate_preview_apply_batch_and_undo_have_cli_parity() {
    let fixture = Fixture::new("tree-parity");
    const BEFORE: &str = concat!(
        "#+TITLE: Tree\r\n",
        "#+TODO: OPEN REVIEW | DONE\r\n",
        "* OPEN Parent :tag:\r\n",
        ":PROPERTIES:\r\n",
        ":ID: parent\r\n",
        ":EXTRA: keep\r\n",
        ":END:\r\n",
        "Parent body [[id:child][child link]] and [[https://example.invalid][site]].\r\n",
        "** REVIEW Child\r\n",
        ":PROPERTIES:\r\n",
        ":ID: child\r\n",
        ":END:\r\n",
        "Child body [[id:parent][root link]].\r\n",
        "* OPEN Sibling\r\n",
        ":PROPERTIES:\r\n",
        ":ID: sibling\r\n",
        ":END:\r\n",
    );
    fixture.write("tasks.org", BEFORE);
    let rev0 = revision(BEFORE);

    let dup_params = json!({
        "id": "parent",
        "expected_revisions": {"tasks.org": rev0},
    })
    .to_string();
    let (code, preview, output) = fixture.json(&[
        "preview",
        "--vault",
        "vault",
        "node.duplicate_subtree",
        &dup_params,
    ]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(preview["data"]["changed"], true);
    assert_eq!(preview["data"]["copied_count"], 2);
    assert_eq!(preview["data"]["placement"], "after");
    assert_eq!(fixture.read("tasks.org"), BEFORE);

    let (code, applied, output) = fixture.json(&[
        "apply",
        "vault",
        "locks",
        "node.duplicate_subtree",
        &dup_params,
    ]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(applied["data"]["changed"], true);
    let ids = applied["data"]["new_ids"].as_array().unwrap();
    assert_eq!(ids.len(), 2);
    let parent_copy = ids[0]["new_id"].as_str().unwrap();
    let child_copy = ids[1]["new_id"].as_str().unwrap();
    for id in [parent_copy, child_copy] {
        let parsed = uuid::Uuid::parse_str(id).unwrap();
        assert_eq!(parsed.get_version_num(), 7);
    }
    let expected_copy = format!(
        concat!(
            "* OPEN Parent :tag:\r\n",
            ":PROPERTIES:\r\n",
            ":ID: {parent_copy}\r\n",
            ":EXTRA: keep\r\n",
            ":END:\r\n",
            "Parent body [[id:{child_copy}][child link]] and [[https://example.invalid][site]].\r\n",
            "** REVIEW Child\r\n",
            ":PROPERTIES:\r\n",
            ":ID: {child_copy}\r\n",
            ":END:\r\n",
            "Child body [[id:{parent_copy}][root link]].\r\n",
        ),
        parent_copy = parent_copy,
        child_copy = child_copy,
    );
    let after_dup = BEFORE.replace("* OPEN Sibling", &format!("{expected_copy}* OPEN Sibling"));
    assert_eq!(fixture.read("tasks.org"), after_dup);

    let rev1 = revision(&after_dup);
    let delete_params = json!({
        "id": "parent",
        "expected_revisions": {"tasks.org": rev1},
    })
    .to_string();
    let (code, delete_preview, output) = fixture.json(&[
        "preview",
        "--vault",
        "vault",
        "node.delete_subtree",
        &delete_params,
    ]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(delete_preview["data"]["deleted_count"], 2);
    assert_eq!(delete_preview["data"]["risky"], true);
    assert_eq!(delete_preview["data"]["requires_confirmation"], true);
    let expected_after_delete = format!(
        "#+TITLE: Tree\r\n#+TODO: OPEN REVIEW | DONE\r\n{expected_copy}* OPEN Sibling\r\n:PROPERTIES:\r\n:ID: sibling\r\n:END:\r\n"
    );
    assert_eq!(
        reconstruct(
            &after_dup,
            delete_preview["data"]["files"][0]["hunks"]
                .as_array()
                .unwrap()
        ),
        expected_after_delete
    );
    assert_eq!(fixture.read("tasks.org"), after_dup);

    let (code, deleted, output) = fixture.json(&[
        "apply",
        "vault",
        "locks",
        "node.delete_subtree",
        &delete_params,
    ]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(deleted["data"]["changed"], true);
    assert_eq!(fixture.read("tasks.org"), expected_after_delete);
    let (code, undone, output) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(undone["data"]["changed"], true);
    assert_eq!(fixture.read("tasks.org"), after_dup);
    let (code, undone, output) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(undone["data"]["changed"], true);
    assert_eq!(fixture.read("tasks.org"), BEFORE);

    // Batch applies delete + duplicate with shared revisions and undo restores exact bytes.
    let before_batch = fixture.read("tasks.org");
    let rev_batch = revision(&before_batch);
    let items = json!([
        {
            "method": "node.duplicate_subtree",
            "params": {"id": "sibling", "expected_revisions": {"tasks.org": rev_batch}}
        },
        {
            "method": "node.delete_subtree",
            "params": {"id": "child", "expected_revisions": {"tasks.org": rev_batch}}
        }
    ])
    .to_string();
    let (code, batch, output) = fixture.json(&["batch", "vault", "locks", &items]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(batch["data"]["changed"], true);
    assert_eq!(batch["data"]["results"][0]["status"], "applied");
    assert_eq!(batch["data"]["results"][1]["status"], "applied");
    let after_batch = fixture.read("tasks.org");
    assert!(!after_batch.contains("Child body [[id:parent][root link]].\r\n* OPEN Sibling"));
    assert!(after_batch.contains(":ID: sibling\r\n"));
    let (code, undo_batch, output) = fixture.json(&["undo", "vault", "locks"]);
    assert_eq!(code, Some(0), "{output:?}");
    assert_eq!(undo_batch["data"]["changed"], true);
    assert_eq!(fixture.read("tasks.org"), before_batch);

    // Refusals match shared command parity and write nothing.
    let external =
        "* OPEN Parent\r\n:PROPERTIES:\r\n:ID: parent\r\n:END:\r\nSee [[id:outside]].\r\n";
    fixture.write("tasks.org", external);
    let rev_ext = revision(external);
    let (code, refused, _) = fixture.json(&[
        "apply",
        "vault",
        "locks",
        "node.duplicate_subtree",
        &json!({"id": "parent", "expected_revisions": {"tasks.org": rev_ext}}).to_string(),
    ]);
    assert_eq!(code, Some(3));
    assert_eq!(refused["error"]["code"], "validation_error");
    assert_eq!(fixture.read("tasks.org"), external);
    let (code, _refused, _) = fixture.json(&[
        "apply",
        "vault",
        "locks",
        "node.delete_subtree",
        &json!({"id": "parent", "expected_revisions": {"tasks.org": "0".repeat(64) + " (1 bytes)"}}).to_string(),
    ]);
    assert_eq!(code, Some(5));
    assert_eq!(fixture.read("tasks.org"), external);
}
