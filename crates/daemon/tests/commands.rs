#![cfg(target_os = "macos")]

use std::fs;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpStream;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::process;
use std::time::Duration;

use exponential_daemon::{
    AuthToken, ChangeFeed, INVALID_PARAMS, METHOD_NOT_FOUND, MethodRegistry, RpcServer,
    ServerConfig, UNAUTHORIZED, VaultMutations, VaultViews,
};

const REVISION_CONFLICT: i32 = -32003;
const RETRY_CONFLICT: i32 = -32004;
use exponential_org::FileRevision;
use serde_json::{Value, json};

struct Vault {
    root: PathBuf,
}

impl Vault {
    fn new(name: &str) -> Self {
        let root = std::env::temp_dir().join(format!("exp-commands-{name}-{}", process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::DirBuilder::new().mode(0o700).create(&root).unwrap();
        fs::DirBuilder::new()
            .mode(0o700)
            .create(root.join("vault"))
            .unwrap();
        fs::DirBuilder::new()
            .mode(0o700)
            .create(root.join("state"))
            .unwrap();
        Self { root }
    }

    fn vault(&self) -> PathBuf {
        self.root.join("vault")
    }

    fn write(&self, relative: &str, contents: &str) {
        let path = self.vault().join(relative);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).unwrap();
        }
        fs::write(path, contents).unwrap();
    }

    fn read(&self, relative: &str) -> String {
        fs::read_to_string(self.vault().join(relative)).unwrap()
    }

    fn revision(&self, relative: &str) -> String {
        FileRevision::from_bytes(self.read(relative).as_bytes()).to_string()
    }

    fn server(&self) -> RpcServer {
        let feed = ChangeFeed::new("commands").unwrap();
        let mut registry = MethodRegistry::new();
        feed.register(&mut registry).unwrap();
        VaultMutations::open(&self.vault(), &self.root.join("state"), feed.clone())
            .unwrap()
            .register(&mut registry)
            .unwrap();
        RpcServer::bind(
            ServerConfig::new(
                "127.0.0.1:0".parse().unwrap(),
                AuthToken::new("secret").unwrap(),
            ),
            registry,
        )
        .unwrap()
    }
}

impl Drop for Vault {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

struct Client {
    reader: BufReader<TcpStream>,
    writer: TcpStream,
    next_id: u64,
}

impl Client {
    fn connect(server: &RpcServer) -> Self {
        let writer = TcpStream::connect(server.local_addr()).unwrap();
        writer
            .set_read_timeout(Some(Duration::from_secs(3)))
            .unwrap();
        let mut client = Self {
            reader: BufReader::new(writer.try_clone().unwrap()),
            writer,
            next_id: 1,
        };
        let auth = client.raw("auth.authenticate", json!({"token": "secret"}));
        assert_eq!(auth["result"]["authenticated"], true, "{auth}");
        client
    }

    fn raw(&mut self, method: &str, params: Value) -> Value {
        let id = self.next_id;
        self.next_id += 1;
        let request = json!({"jsonrpc":"2.0","method":method,"params":params,"id":id});
        writeln!(self.writer, "{request}").unwrap();
        let mut line = String::new();
        self.reader.read_line(&mut line).unwrap();
        serde_json::from_str(&line).unwrap()
    }

    fn call(&mut self, method: &str, params: Value) -> Value {
        let response = self.raw(method, params);
        assert_eq!(response["id"], self.next_id - 1, "{response}");
        response
    }

    fn result(&mut self, method: &str, params: Value) -> Value {
        let response = self.call(method, params);
        assert!(response.get("result").is_some(), "{response}");
        response["result"].clone()
    }

    fn error_code(&mut self, method: &str, params: Value) -> i32 {
        let response = self.call(method, params);
        response["error"]["code"]
            .as_i64()
            .unwrap_or_else(|| panic!("expected error: {response}")) as i32
    }

    fn scope(&mut self) -> String {
        self.result("mutations.retry_scope", json!({}))["retry_scope"]
            .as_str()
            .unwrap()
            .to_owned()
    }
}

fn request(scope: &str, key: &str, method: &str, mut params: Value) -> Value {
    assert!(params.is_object(), "params for {method}");
    params["retry_scope"] = json!(scope);
    params["retry_key"] = json!(key);
    params["actor_label"] = json!("Tester");
    params
}

#[test]
fn capabilities_protect_surface_and_reject_unsafe_methods() {
    let vault = Vault::new("capabilities");
    vault.write("tasks.org", "* TODO Task\n:PROPERTIES:\n:ID: task\n:END:\n");
    let before = vault.read("tasks.org");
    let server = vault.server();
    let mut unauth = BufReader::new(TcpStream::connect(server.local_addr()).unwrap());
    writeln!(
        unauth.get_mut(),
        "{}",
        json!({"jsonrpc":"2.0","method":"node.set_priority","params":{
            "retry_scope":"x","retry_key":"k","id":"task",
            "expected_revisions":{"tasks.org":vault.revision("tasks.org")},"priority":"high"
        },"id":1})
    )
    .unwrap();
    let mut line = String::new();
    unauth.read_line(&mut line).unwrap();
    let response: Value = serde_json::from_str(&line).unwrap();
    assert_eq!(response["error"]["code"], UNAUTHORIZED);

    let mut client = Client::connect(&server);
    let capabilities = client.result("system.capabilities", json!({}));
    assert_eq!(capabilities["protocol"], "2.0");
    assert_eq!(capabilities["editing"], true);
    assert_eq!(capabilities["previews"], true);
    assert_eq!(capabilities["undo"], true);
    assert_eq!(capabilities["changeFeed"], true);
    assert_eq!(capabilities["notifications"], false);
    assert_eq!(capabilities["limits"]["request_bytes"], 65_536);
    assert_eq!(capabilities["limits"]["batch_items"], 64);
    let methods = capabilities["methods"].as_array().unwrap();
    for expected in [
        "system.capabilities",
        "command.preview",
        "batch.apply",
        "history.undo",
        "history.redo",
        "node.edit_title",
        "node.create",
        "inbox.capture",
        "node.set_priority",
        "node.set_tags",
        "node.set_scheduled",
        "node.set_deadline",
        "node.set_effort",
        "node.set_energy",
        "node.set_property",
        "node.edit_body",
        "node.toggle_checklist",
        "relationship.add",
        "relationship.remove",
        "node.archive",
        "node.unarchive",
        "node.delete",
        "node.complete",
        "node.reopen",
        "node.promote_subtree",
        "node.demote_subtree",
        "node.reorder_subtree",
    ] {
        assert!(
            methods.iter().any(|method| method == expected),
            "missing {expected}: {capabilities}"
        );
    }
    assert!(!methods.iter().any(|method| method == "auth.authenticate"));
    assert_eq!(
        client.error_code("node.unsafe_method", json!({})),
        METHOD_NOT_FOUND
    );
    assert_eq!(
        client.error_code(
            "command.preview",
            json!({"command": "mutations.retry_scope", "params": {}})
        ),
        INVALID_PARAMS
    );
    let scope = client.scope();
    let revision = vault.revision("tasks.org");
    let invalid = request(
        &scope,
        "invalid-key",
        "node.set_priority",
        json!({
            "id": "task",
            "expected_revisions": {"tasks.org": revision},
            "priority": "urgent",
        }),
    );
    assert_eq!(
        client.error_code("node.set_priority", invalid),
        INVALID_PARAMS
    );
    let valid = request(
        &scope,
        "invalid-key",
        "node.set_priority",
        json!({
            "id": "task",
            "expected_revisions": {"tasks.org": revision},
            "priority": "high",
        }),
    );
    let applied = client.result("node.set_priority", valid);
    assert_eq!(applied["changed"], true, "{applied}");
    assert_eq!(
        vault.read("tasks.org"),
        "* TODO [#A] Task\n:PROPERTIES:\n:ID: task\n:END:\n"
    );
    assert_ne!(vault.read("tasks.org"), before);
}

#[test]
fn preview_is_exact_and_apply_checks_revision_retries_and_feed() {
    let vault = Vault::new("preview-apply");
    let before = concat!(
        "#+TITLE: Fixture\r\n",
        "* TODO Task :tag:\r\n",
        ":PROPERTIES:\r\n",
        ":ID: task\r\n",
        ":END:\r\n",
        "#+BEGIN_SRC sh\r\n",
        "# leave untouched\r\n",
        "#+END_SRC\r\n",
    );
    vault.write("tasks.org", before);
    let after = before.replace("* TODO Task :tag:", "* TODO [#A] Task :tag:");
    let before_revision = vault.revision("tasks.org");
    let after_revision = FileRevision::from_bytes(after.as_bytes()).to_string();
    let server = vault.server();
    let mut client = Client::connect(&server);
    let cursor = client.result("changes.subscribe", json!({}));
    let scope = client.scope();
    let preview = client.result(
        "command.preview",
        json!({
            "command": "node.set_priority",
            "params": {
                "id": "task",
                "expected_revisions": {"tasks.org": before_revision},
                "priority": "high",
            }
        }),
    );
    assert_eq!(preview["command"], "node.set_priority");
    assert_eq!(preview["changed"], true);
    assert_eq!(preview["files"][0]["path"], "tasks.org");
    assert_eq!(preview["files"][0]["revision"], before_revision);
    assert_eq!(preview["files"][0]["after_revision"], after_revision);
    assert_eq!(
        preview["files"][0]["hunks"][0]["before"],
        "* TODO Task :tag:\r\n"
    );
    assert_eq!(
        preview["files"][0]["hunks"][0]["after"],
        "* TODO [#A] Task :tag:\r\n"
    );
    assert_eq!(vault.read("tasks.org"), before);
    assert_eq!(
        client.error_code(
            "node.set_priority",
            request(
                &scope,
                "stale",
                "node.set_priority",
                json!({
                    "id": "task",
                    "expected_revisions": {"tasks.org": "0".repeat(64) + " (1 bytes)"},
                    "priority": "high",
                }),
            )
        ),
        REVISION_CONFLICT
    );
    assert_eq!(vault.read("tasks.org"), before);

    let request_value = request(
        &scope,
        "priority-1",
        "node.set_priority",
        json!({
            "id": "task",
            "expected_revisions": {"tasks.org": before_revision},
            "priority": "high",
        }),
    );
    let applied = client.result("node.set_priority", request_value.clone());
    assert_eq!(applied["changed"], true);
    assert_eq!(applied["revision"], after_revision);
    assert_eq!(applied["files"][0]["path"], "tasks.org");
    assert_eq!(applied["files"][0]["before_revision"], before_revision);
    assert_eq!(applied["files"][0]["after_revision"], after_revision);
    assert_eq!(applied["actor"], "shared-rpc-credential");
    assert_eq!(applied["actor_label"], "Tester");
    assert!(applied["undo_token"].is_string());
    assert_eq!(vault.read("tasks.org"), after);
    let events = client.result("changes.poll", cursor)["events"].clone();
    assert_eq!(
        events,
        json!([{
            "sequence": 1,
            "actor": "shared-rpc-credential",
            "change": {
                "kind": "vault.invalidated",
                "actor_label": "Tester",
                "command": "node.set_priority",
            }
        }])
    );
    let replay = client.result("node.set_priority", request_value.clone());
    assert_eq!(replay, applied);
    let external = "* TODO External\n";
    vault.write("tasks.org", external);
    assert_eq!(
        client.result("node.set_priority", request_value.clone()),
        applied
    );
    assert_eq!(vault.read("tasks.org"), external);
    let mut different = request_value;
    different["priority"] = json!("low");
    assert_eq!(
        client.error_code("node.set_priority", different),
        RETRY_CONFLICT
    );
}

#[test]
fn create_capture_and_field_commands_preserve_unrelated_bytes() {
    let vault = Vault::new("fields");
    vault.write(
        "tasks.org",
        concat!(
            "#+TODO: TODO NEXT | DONE CANCELLED\n",
            "* TODO Alpha :work:\n",
            ":PROPERTIES:\n",
            ":ID: alpha\n",
            ":END:\n",
            "Body line\n",
            "- [ ] one\n",
            "- [ ] two\n",
            "\n",
            "* NEXT Beta\n",
            ":PROPERTIES:\n",
            ":ID: beta\n",
            ":END:\n",
        ),
    );
    vault.write(
        "inbox.org",
        "#+TODO: INBOX TODO | DONE\n* Inbox\n** TODO Existing\n",
    );
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();

    let create_id = uuid::Uuid::now_v7().to_string();
    let create_params = json!({
        "path": "tasks.org",
        "state": "NEXT",
        "title": "Created",
        "expected_revisions": {"tasks.org": vault.revision("tasks.org")},
        "id": create_id,
    });
    let preview = client.result(
        "command.preview",
        json!({"command": "node.create", "params": create_params.clone()}),
    );
    let created = client.result(
        "node.create",
        request(&scope, "create-1", "node.create", create_params),
    );
    assert_eq!(created["changed"], true);
    assert_eq!(created["id"], create_id);
    assert_eq!(preview["files"][0]["after_revision"], created["revision"]);
    let after_create = vault.read("tasks.org");
    assert!(after_create.ends_with(&format!(
        "* NEXT Created\n:PROPERTIES:\n:ID: {create_id}\n:EXP_TYPE: task\n:END:\n"
    )));

    let generated = client.result(
        "node.create",
        request(
            &scope,
            "create-2",
            "node.create",
            json!({
                "path": "tasks.org",
                "state": "TODO",
                "title": "Generated ID",
                "expected_revisions": {"tasks.org": vault.revision("tasks.org")},
            }),
        ),
    );
    let generated_id = generated["id"].as_str().unwrap();
    assert_eq!(
        uuid::Uuid::parse_str(generated_id)
            .unwrap()
            .get_version_num(),
        7
    );

    let capture_rev = vault.revision("inbox.org");
    let captured = client.result(
        "inbox.capture",
        request(
            &scope,
            "capture-1",
            "inbox.capture",
            json!({
                "path": "inbox.org",
                "title": "Buy milk",
                "expected_revisions": {"inbox.org": capture_rev},
            }),
        ),
    );
    assert_eq!(captured["changed"], true);
    assert_eq!(captured["state"], "INBOX");
    let after_capture = vault.read("inbox.org");
    assert_eq!(
        after_capture,
        "#+TODO: INBOX TODO | DONE\n* Inbox\n** TODO Existing\n* INBOX Buy milk\n"
    );
    let duplicate = client.result(
        "inbox.capture",
        request(
            &scope,
            "capture-2",
            "inbox.capture",
            json!({
                "path": "inbox.org",
                "title": "Buy milk",
                "expected_revisions": {"inbox.org": vault.revision("inbox.org")},
            }),
        ),
    );
    assert_eq!(duplicate["changed"], false);
    assert_eq!(vault.read("inbox.org"), after_capture);

    let step = |client: &mut Client, method: &str, key: &str, fields: Value| -> Value {
        let mut params = fields;
        params["expected_revisions"] = json!({"tasks.org": vault.revision("tasks.org")});
        client.result(method, request(&scope, key, method, params))
    };
    step(
        &mut client,
        "node.set_priority",
        "p1",
        json!({"id":"alpha","priority":"high"}),
    );
    let after_priority = vault.read("tasks.org");
    assert!(after_priority.contains("* TODO [#A] Alpha :work:"));
    step(
        &mut client,
        "node.set_tags",
        "t1",
        json!({"id":"alpha","tags":["home","next"]}),
    );
    let after_tags = vault.read("tasks.org");
    assert!(after_tags.contains("* TODO [#A] Alpha :home:next:"));
    step(
        &mut client,
        "node.set_rank",
        "r1",
        json!({"id":"alpha","rank":"a1"}),
    );
    step(
        &mut client,
        "node.set_effort",
        "e1",
        json!({"id":"alpha","effort":"1:30"}),
    );
    step(
        &mut client,
        "node.set_energy",
        "en1",
        json!({"id":"alpha","energy":"high"}),
    );
    step(
        &mut client,
        "node.set_property",
        "pr1",
        json!({"id":"alpha","name":"CUSTOM","value":"keep"}),
    );
    step(
        &mut client,
        "node.set_scheduled",
        "s1",
        json!({"id":"alpha","timestamp":"<2026-12-30 Wed>"}),
    );
    step(
        &mut client,
        "node.set_deadline",
        "d1",
        json!({"id":"alpha","timestamp":"<2027-01-02 Sat>"}),
    );
    let after_fields = vault.read("tasks.org");
    for expected in [
        "* TODO [#A] Alpha :home:next:\n",
        "SCHEDULED: <2026-12-30 Wed> DEADLINE: <2027-01-02 Sat>\n",
        ":ID: alpha\n",
        ":EXP_RANK: a1\n",
        ":EFFORT: 1:30\n",
        ":EXP_ENERGY: high\n",
        ":CUSTOM: keep\n",
        "Body line\n",
        "- [ ] one\n",
        "- [ ] two\n",
        "\n* NEXT Beta\n",
    ] {
        assert!(
            after_fields.contains(expected),
            "missing {expected:?} in:\n{after_fields}"
        );
    }
    let body = "New body\n- [ ] task one\n- [ ] task two\n";
    step(
        &mut client,
        "node.edit_body",
        "b1",
        json!({"id":"alpha","body":body}),
    );
    let after_body = vault.read("tasks.org");
    assert!(after_body.contains(body));
    assert!(after_body.contains(":EXP_RANK: a1\n"));
    assert!(!after_body.contains("- [ ] one"));
    let offset = after_body.find("- [ ] task one").unwrap();
    let toggled = step(
        &mut client,
        "node.toggle_checklist",
        "c1",
        json!({"id":"alpha","offset":offset}),
    );
    assert_eq!(toggled["state"], "checked");
    assert!(
        vault
            .read("tasks.org")
            .contains("- [X] task one\n- [ ] task two\n")
    );
    let completed = step(
        &mut client,
        "node.complete",
        "done-1",
        json!({"id":"alpha","state":"DONE","completed_at":"2026-12-27 12:00"}),
    );
    assert_eq!(completed["previous_state"], "TODO");
    assert_eq!(completed["state"], "DONE");
    assert!(
        vault
            .read("tasks.org")
            .contains("* DONE [#A] Alpha :home:next:\n")
    );
    let reopened = step(
        &mut client,
        "node.reopen",
        "reopen-1",
        json!({"id":"alpha","state":"NEXT","completed_at":"2026-12-27 12:00"}),
    );
    assert_eq!(reopened["state"], "NEXT");
    let workflow = step(
        &mut client,
        "node.set_workflow_state",
        "state-1",
        json!({"id":"alpha","state":"TODO"}),
    );
    assert_eq!(workflow["previous_state"], "NEXT");
    assert_eq!(workflow["state"], "TODO");
    assert_eq!(
        client.error_code(
            "node.complete",
            request(
                &scope,
                "ambig",
                "node.complete",
                json!({
                    "id": "beta",
                    "expected_revisions": {"tasks.org": vault.revision("tasks.org")},
                    "completed_at": "2026-12-27 12:00",
                })
            )
        ),
        INVALID_PARAMS
    );
    vault.write("tasks.org", &vault.read("tasks.org"));

    let before_relation = vault.read("tasks.org");
    step(
        &mut client,
        "relationship.add",
        "rel-1",
        json!({"id":"beta","kind":"depends_on","target":"alpha"}),
    );
    let with_relation = vault.read("tasks.org");
    assert_eq!(
        with_relation,
        before_relation.replace("* NEXT Created", "Depends on: [[id:alpha]]\n* NEXT Created")
    );
    step(
        &mut client,
        "relationship.remove",
        "rel-2",
        json!({"id":"beta","kind":"depends_on","target":"alpha"}),
    );
    assert_eq!(vault.read("tasks.org"), before_relation);

    let before_archive = vault.read("tasks.org");
    step(&mut client, "node.archive", "arch-1", json!({"id":"alpha"}));
    assert!(
        vault
            .read("tasks.org")
            .contains("* TODO [#A] Alpha :home:next:ARCHIVE:\n")
    );
    step(
        &mut client,
        "node.unarchive",
        "arch-2",
        json!({"id":"alpha"}),
    );
    assert_eq!(vault.read("tasks.org"), before_archive);
}

#[test]
fn parent_refile_archive_delete_guards_and_undo_restore_exact_bytes() {
    let vault = Vault::new("parent-delete");
    vault.write(
        "tasks.org",
        concat!(
            "#+TODO: TODO NEXT | DONE\n",
            "* TODO Alpha\n",
            ":PROPERTIES:\n",
            ":ID: alpha\n",
            ":END:\n",
            "Body\n",
            "\n",
            "* NEXT Beta\n",
            ":PROPERTIES:\n",
            ":ID: beta\n",
            ":END:\n",
        ),
    );
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let step = |client: &mut Client, method: &str, key: &str, fields: Value| -> Value {
        let mut params = fields;
        params["expected_revisions"] = json!({"tasks.org": vault.revision("tasks.org")});
        client.result(method, request(&scope, key, method, params))
    };
    let before_parent = vault.read("tasks.org");
    let parented = step(
        &mut client,
        "node.set_parent",
        "parent-1",
        json!({"id":"beta","parent":"alpha"}),
    );
    assert_eq!(parented["changed"], true);
    let after_parent = vault.read("tasks.org");
    assert!(after_parent.contains("** NEXT Beta\n"));
    assert_eq!(
        client.error_code(
            "node.archive",
            request(
                &scope,
                "arch-parent",
                "node.archive",
                json!({
                    "id": "alpha",
                    "expected_revisions": {"tasks.org": vault.revision("tasks.org")},
                })
            )
        ),
        INVALID_PARAMS
    );
    assert_eq!(vault.read("tasks.org"), after_parent);
    assert_eq!(
        client.error_code(
            "node.delete",
            request(
                &scope,
                "delete-parent",
                "node.delete",
                json!({
                    "id": "alpha",
                    "expected_revisions": {"tasks.org": vault.revision("tasks.org")},
                })
            )
        ),
        INVALID_PARAMS
    );
    assert_eq!(vault.read("tasks.org"), after_parent);
    let deleted = step(&mut client, "node.delete", "delete-1", json!({"id":"beta"}));
    assert_eq!(deleted["changed"], true);
    let after_delete = vault.read("tasks.org");
    assert!(!after_delete.contains("NEXT Beta"));
    assert!(after_delete.contains("Alpha"));
    let undone = client.result(
        "history.undo",
        request(&scope, "undo-delete", "history.undo", json!({})),
    );
    assert_eq!(undone["changed"], true);
    assert_eq!(vault.read("tasks.org"), after_parent);
    let redone = client.result(
        "history.redo",
        request(&scope, "redo-delete", "history.redo", json!({})),
    );
    assert_eq!(redone["changed"], true);
    assert_eq!(vault.read("tasks.org"), after_delete);
    assert!(!before_parent.contains("** NEXT Beta"));
}

#[test]
fn cross_file_move_retains_journal_and_undo_redo_require_acknowledgement() {
    use exponential_org::{WriteCoordinator, read_revision};

    let vault = Vault::new("cross-file");
    let source_before = "* TODO Move me :tag:\n:PROPERTIES:\n:ID: move\n:END:\nBody\n";
    let dest_before = "* TODO Destination\n:PROPERTIES:\n:ID: dest\n:END:\n";
    vault.write("source.org", source_before);
    vault.write("dest.org", dest_before);
    let source_revision = vault.revision("source.org");
    let dest_revision = vault.revision("dest.org");
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let moved = client.result(
        "node.set_parent",
        request(
            &scope,
            "move-1",
            "node.set_parent",
            json!({
                "id": "move",
                "parent": "dest",
                "expected_revisions": {
                    "source.org": source_revision,
                    "dest.org": dest_revision,
                },
            }),
        ),
    );
    assert_eq!(moved["changed"], true);
    assert_eq!(moved["journal_retained"], true);
    assert_eq!(moved["files"].as_array().unwrap().len(), 2);
    let source_after = vault.read("source.org");
    let dest_after = vault.read("dest.org");
    assert!(!source_after.contains("Move me"));
    assert!(dest_after.contains("** TODO Move me :tag:"));
    let coordinator = WriteCoordinator::new(vault.root.join("state"));
    let canonical_vault = fs::canonicalize(vault.vault()).unwrap();
    let pending = coordinator.pending_move_snapshot().unwrap().unwrap();
    assert_eq!(pending.journal.source, canonical_vault.join("source.org"));
    assert_eq!(
        pending.journal.destination,
        canonical_vault.join("dest.org")
    );
    let new_dest_revision = vault.revision("dest.org");
    assert_eq!(
        client.error_code(
            "node.edit_title",
            json!({
                "retry_scope": scope,
                "retry_key": "blocked-by-journal",
                "id": "dest",
                "expected_revision": new_dest_revision,
                "title": "Changed",
            })
        ),
        REVISION_CONFLICT
    );
    assert_eq!(vault.read("source.org"), source_after);
    assert_eq!(vault.read("dest.org"), dest_after);
    assert_eq!(
        client.error_code(
            "history.undo",
            request(&scope, "undo-move-blocked", "history.undo", json!({})),
        ),
        REVISION_CONFLICT
    );
    assert_eq!(
        fs::read(vault.vault().join("source.org")).unwrap(),
        source_after.as_bytes()
    );
    assert_eq!(
        fs::read(vault.vault().join("dest.org")).unwrap(),
        dest_after.as_bytes()
    );

    let ack = |expected_source: &str, expected_destination: &str| {
        let pending = coordinator.pending_move_snapshot().unwrap().unwrap();
        let source_rev = read_revision(Path::new(&pending.journal.source))
            .unwrap()
            .revision;
        let dest_rev = read_revision(Path::new(&pending.journal.destination))
            .unwrap()
            .revision;
        assert_eq!(source_rev.to_string(), expected_source);
        assert_eq!(dest_rev.to_string(), expected_destination);
        coordinator
            .acknowledge_established_move(&pending.journal, pending.revision, source_rev, dest_rev)
            .unwrap();
    };
    ack(&vault.revision("source.org"), &vault.revision("dest.org"));

    let undone = client.result(
        "history.undo",
        request(&scope, "undo-move", "history.undo", json!({})),
    );
    assert_eq!(undone["changed"], true);
    assert_eq!(undone["journal_retained"], true);
    assert_eq!(vault.read("source.org"), source_before);
    assert_eq!(vault.read("dest.org"), dest_before);
    let pending_inverse = coordinator.pending_move_snapshot().unwrap().unwrap();
    assert_eq!(
        pending_inverse.journal.source,
        canonical_vault.join("dest.org")
    );
    assert_eq!(
        pending_inverse.journal.destination,
        canonical_vault.join("source.org")
    );
    assert_eq!(
        client.error_code(
            "history.redo",
            request(&scope, "redo-move-blocked", "history.redo", json!({})),
        ),
        REVISION_CONFLICT
    );
    assert_eq!(vault.read("source.org"), source_before);
    assert_eq!(vault.read("dest.org"), dest_before);
    ack(&vault.revision("dest.org"), &vault.revision("source.org"));

    let redone = client.result(
        "history.redo",
        request(&scope, "redo-move", "history.redo", json!({})),
    );
    assert_eq!(redone["changed"], true);
    assert_eq!(redone["journal_retained"], true);
    assert_eq!(vault.read("source.org"), source_after);
    assert_eq!(vault.read("dest.org"), dest_after);
    let pending_forward = coordinator.pending_move_snapshot().unwrap().unwrap();
    assert_eq!(
        pending_forward.journal.source,
        canonical_vault.join("source.org")
    );
    assert_eq!(
        pending_forward.journal.destination,
        canonical_vault.join("dest.org")
    );
}

#[test]
fn batch_results_stop_on_stale_conflict_and_continue_on_non_conflict_errors() {
    let vault = Vault::new("batch");
    let before = concat!(
        "* TODO One\n",
        ":PROPERTIES:\n",
        ":ID: one\n",
        ":END:\n",
        "* TODO Two\n",
        ":PROPERTIES:\n",
        ":ID: two\n",
        ":END:\n",
    );
    vault.write("tasks.org", before);
    let revision = vault.revision("tasks.org");
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let batch = json!({
        "retry_scope": scope,
        "retry_key": "batch-1",
        "actor_label": "Batch Tester",
        "items": [
            {
                "method": "node.set_priority",
                "params": {
                    "id": "one",
                    "priority": "high",
                    "expected_revisions": {"tasks.org": revision},
                },
            },
            {
                "method": "node.set_rank",
                "params": {
                    "id": "two",
                    "rank": "a1",
                    "expected_revisions": {
                        "tasks.org": FileRevision::from_bytes(b"stale base").to_string(),
                    },
                },
            },
            {
                "method": "node.set_tags",
                "params": {
                    "id": "two",
                    "tags": ["never"],
                    "expected_revisions": {"tasks.org": revision},
                },
            },
        ],
    });
    let result = client.result("batch.apply", batch.clone());
    assert_eq!(result["changed"], true);
    assert_eq!(result["stopped"], true);
    assert!(result["undo_token"].is_string());
    let results = result["results"].as_array().unwrap();
    assert_eq!(results.len(), 3);
    assert_eq!(results[0]["status"], "applied");
    assert_eq!(results[0]["method"], "node.set_priority");
    assert_eq!(results[1]["status"], "rejected");
    assert_eq!(results[1]["error"]["code"], REVISION_CONFLICT);
    assert_eq!(results[2]["status"], "skipped");
    let after = vault.read("tasks.org");
    assert!(after.contains("* TODO [#A] One\n"));
    assert!(after.contains("* TODO Two\n"));
    assert!(!after.contains("EXP_RANK"));
    assert!(!after.contains("never"));
    let replay = client.result("batch.apply", batch);
    assert_eq!(replay, result);
    assert_eq!(vault.read("tasks.org"), after);

    let revision2 = vault.revision("tasks.org");
    let mixed = json!({
        "retry_scope": scope,
        "retry_key": "batch-2",
        "actor_label": "Batch Tester",
        "items": [
            {
                "method": "node.set_rank",
                "params": {
                    "id": "missing",
                    "rank": "a1",
                    "expected_revisions": {"tasks.org": revision2},
                },
            },
            {
                "method": "node.set_rank",
                "params": {
                    "id": "two",
                    "rank": "a1",
                    "expected_revisions": {"tasks.org": revision2},
                },
            },
        ],
    });
    let mixed_result = client.result("batch.apply", mixed);
    assert_eq!(mixed_result["stopped"], false);
    let mixed_results = mixed_result["results"].as_array().unwrap();
    assert_eq!(mixed_results[0]["status"], "rejected");
    assert_eq!(mixed_results[0]["error"]["code"], INVALID_PARAMS);
    assert_eq!(mixed_results[1]["status"], "applied");
    assert!(vault.read("tasks.org").contains(":EXP_RANK: a1\n"));
    let undone = client.result(
        "history.undo",
        request(&scope, "undo-batch", "history.undo", json!({})),
    );
    assert_eq!(undone["changed"], true);
    assert_eq!(vault.read("tasks.org"), after);
}

#[test]
fn history_undo_redo_restore_exact_bytes_and_refuse_external_changes() {
    let vault = Vault::new("history");
    let before = "* TODO Task\n:PROPERTIES:\n:ID: task\n:END:\nBody\n";
    vault.write("tasks.org", before);
    let revision0 = vault.revision("tasks.org");
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let applied = client.result(
        "node.set_rank",
        request(
            &scope,
            "rank-1",
            "node.set_rank",
            json!({
                "id": "task",
                "rank": "a1",
                "expected_revisions": {"tasks.org": revision0},
            }),
        ),
    );
    assert_eq!(applied["changed"], true);
    let after = vault.read("tasks.org");
    let revision1 = vault.revision("tasks.org");
    assert_ne!(revision0, revision1);
    let undone = client.result(
        "history.undo",
        request(&scope, "undo-1", "history.undo", json!({})),
    );
    assert_eq!(undone["changed"], true);
    assert_eq!(undone["files"][0]["before_revision"], revision1);
    assert_eq!(undone["files"][0]["after_revision"], revision0);
    assert_eq!(vault.read("tasks.org"), before);
    let redone = client.result(
        "history.redo",
        request(&scope, "redo-1", "history.redo", json!({})),
    );
    assert_eq!(redone["changed"], true);
    assert_eq!(redone["files"][0]["before_revision"], revision0);
    assert_eq!(redone["files"][0]["after_revision"], revision1);
    assert_eq!(vault.read("tasks.org"), after);
    let external = "* TODO External\n:PROPERTIES:\n:ID: task\n:END:\nOther\n";
    vault.write("tasks.org", external);
    let refused_undo = client.call(
        "history.undo",
        request(&scope, "undo-2", "history.undo", json!({})),
    );
    assert_eq!(refused_undo["error"]["code"], REVISION_CONFLICT);
    assert!(
        refused_undo["error"]["message"]
            .as_str()
            .unwrap()
            .contains("tasks.org")
    );
    assert_eq!(vault.read("tasks.org"), external);

    let redo_refusal = Vault::new("history-redo-refusal");
    redo_refusal.write("tasks.org", before);
    let server = redo_refusal.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let rev0 = redo_refusal.revision("tasks.org");
    client.result(
        "node.set_rank",
        request(
            &scope,
            "rank-1",
            "node.set_rank",
            json!({"id":"task","rank":"a1","expected_revisions":{"tasks.org":rev0}}),
        ),
    );
    client.result(
        "history.undo",
        request(&scope, "undo-1", "history.undo", json!({})),
    );
    redo_refusal.write("tasks.org", external);
    let refused_redo = client.call(
        "history.redo",
        request(&scope, "redo-1", "history.redo", json!({})),
    );
    assert_eq!(refused_redo["error"]["code"], REVISION_CONFLICT);
    assert!(
        refused_redo["error"]["message"]
            .as_str()
            .unwrap()
            .contains("tasks.org")
    );
    assert_eq!(redo_refusal.read("tasks.org"), external);

    let fresh = Vault::new("history-clear-redo");
    fresh.write("tasks.org", before);
    let server = fresh.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let rev0 = fresh.revision("tasks.org");
    client.result(
        "node.set_rank",
        request(
            &scope,
            "r1",
            "node.set_rank",
            json!({"id":"task","rank":"a1","expected_revisions":{"tasks.org":rev0}}),
        ),
    );
    client.result(
        "history.undo",
        request(&scope, "u1", "history.undo", json!({})),
    );
    let rev1 = fresh.revision("tasks.org");
    let mutation = client.result(
        "node.set_priority",
        request(
            &scope,
            "p1",
            "node.set_priority",
            json!({"id":"task","priority":"low","expected_revisions":{"tasks.org":rev1}}),
        ),
    );
    assert_eq!(mutation["changed"], true);
    assert_eq!(
        client.error_code(
            "history.redo",
            request(&scope, "redo-cleared", "history.redo", json!({})),
        ),
        INVALID_PARAMS
    );
}

#[test]
fn commands_bound_parameters_and_previews_and_refuse_unsafe_metadata() {
    let vault = Vault::new("bounds");
    let big_body = "x".repeat(300_000);
    vault.write(
        "tasks.org",
        &format!("* TODO Task\n:PROPERTIES:\n:ID: task\n:END:\n{big_body}\n"),
    );
    let before = vault.read("tasks.org");
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let revision = vault.revision("tasks.org");
    assert_eq!(
        client.error_code(
            "command.preview",
            json!({
                "command": "node.edit_body",
                "params": {
                    "id": "task",
                    "body": "new\n",
                    "expected_revisions": {"tasks.org": revision},
                }
            })
        ),
        INVALID_PARAMS
    );
    assert_eq!(vault.read("tasks.org"), before);
    let oversized_body = "y".repeat(32 * 1024 + 1);
    assert_eq!(
        client.error_code(
            "node.edit_body",
            request(
                &scope,
                "oversized-body",
                "node.edit_body",
                json!({
                    "id": "task",
                    "body": oversized_body,
                    "expected_revisions": {"tasks.org": revision},
                })
            )
        ),
        INVALID_PARAMS
    );
    assert_eq!(
        client.error_code(
            "node.edit_title",
            json!({
                "retry_scope": scope,
                "retry_key": "oversized-title",
                "id": "task",
                "expected_revision": revision,
                "title": "t".repeat(4097),
            })
        ),
        INVALID_PARAMS
    );
    assert_eq!(
        client.error_code(
            "node.set_tags",
            request(
                &scope,
                "dup-tags",
                "node.set_tags",
                json!({
                    "id": "task",
                    "tags": ["a", "a"],
                    "expected_revisions": {"tasks.org": revision},
                })
            )
        ),
        INVALID_PARAMS
    );
    assert_eq!(
        client.error_code(
            "node.set_rank",
            request(
                &scope,
                "empty-revisions",
                "node.set_rank",
                json!({
                    "id": "task",
                    "rank": "a1",
                    "expected_revisions": {},
                })
            )
        ),
        INVALID_PARAMS
    );
    assert_eq!(
        client.error_code(
            "batch.apply",
            json!({
                "retry_scope": scope,
                "retry_key": "bad-batch-method",
                "actor_label": "Tester",
                "items": [{
                    "method": "mutations.retry_scope",
                    "params": {},
                }],
            })
        ),
        INVALID_PARAMS
    );
    assert_eq!(vault.read("tasks.org"), before);

    let linked = Vault::new("hard-link");
    linked.write("tasks.org", "* TODO Task\n:PROPERTIES:\n:ID: task\n:END:\n");
    fs::hard_link(
        linked.vault().join("tasks.org"),
        linked.root.join("outside.org"),
    )
    .unwrap();
    let server = linked.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let revision = linked.revision("tasks.org");
    assert_eq!(
        client.error_code(
            "node.set_priority",
            request(
                &scope,
                "hard-link",
                "node.set_priority",
                json!({
                    "id": "task",
                    "priority": "high",
                    "expected_revisions": {"tasks.org": revision},
                })
            )
        ),
        REVISION_CONFLICT
    );
    assert_eq!(
        linked.read("tasks.org"),
        "* TODO Task\n:PROPERTIES:\n:ID: task\n:END:\n"
    );
}

#[test]
fn same_file_batch_applies_all_items_from_captured_base_revision() {
    let vault = Vault::new("batch-same-file");
    let before = concat!(
        "* TODO One\n",
        ":PROPERTIES:\n",
        ":ID: one\n",
        ":END:\n",
        "* TODO Two\n",
        ":PROPERTIES:\n",
        ":ID: two\n",
        ":END:\n",
    );
    vault.write("tasks.org", before);
    let revision = vault.revision("tasks.org");
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let batch = json!({
        "retry_scope": scope,
        "retry_key": "bulk-1",
        "actor_label": "Bulk",
        "items": [
            {
                "method": "node.set_priority",
                "params": {
                    "id": "one",
                    "priority": "high",
                    "expected_revisions": {"tasks.org": revision},
                },
            },
            {
                "method": "node.set_tags",
                "params": {
                    "id": "one",
                    "tags": ["bulk", "work"],
                    "expected_revisions": {"tasks.org": revision},
                },
            },
            {
                "method": "node.set_rank",
                "params": {
                    "id": "two",
                    "rank": "a1",
                    "expected_revisions": {"tasks.org": revision},
                },
            },
        ],
    });
    let result = client.result("batch.apply", batch.clone());
    assert_eq!(result["changed"], true, "{result}");
    assert_eq!(result["stopped"], false);
    assert!(result["undo_token"].is_string());
    let results = result["results"].as_array().unwrap();
    assert_eq!(results.len(), 3);
    for item in results {
        assert_eq!(item["status"], "applied", "{item}");
    }
    let after = vault.read("tasks.org");
    assert!(after.contains("* TODO [#A] One :bulk:work:\n"), "{after}");
    assert!(after.contains(":EXP_RANK: a1\n"), "{after}");
    let replay = client.result("batch.apply", batch);
    assert_eq!(replay, result);
    assert_eq!(vault.read("tasks.org"), after);
    let undone = client.result(
        "history.undo",
        request(&scope, "undo-bulk", "history.undo", json!({})),
    );
    assert_eq!(undone["changed"], true);
    assert_eq!(vault.read("tasks.org"), before);
}

#[test]
fn multi_file_history_undo_preflights_metadata_and_writes_nothing() {
    let vault = Vault::new("multi-undo-preflight");
    let before_a = "* TODO A\n:PROPERTIES:\n:ID: a\n:END:\n";
    let before_b = "* TODO B\n:PROPERTIES:\n:ID: b\n:END:\n";
    vault.write("a.org", before_a);
    vault.write("b.org", before_b);
    let rev_a = vault.revision("a.org");
    let rev_b = vault.revision("b.org");
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let batch = json!({
        "retry_scope": scope,
        "retry_key": "two-files",
        "actor_label": "Tester",
        "items": [
            {
                "method": "node.set_priority",
                "params": {
                    "id": "a",
                    "priority": "low",
                    "expected_revisions": {"a.org": rev_a},
                },
            },
            {
                "method": "node.set_priority",
                "params": {
                    "id": "b",
                    "priority": "high",
                    "expected_revisions": {"b.org": rev_b},
                },
            },
        ],
    });
    let applied = client.result("batch.apply", batch);
    assert_eq!(applied["changed"], true);
    let after_a = vault.read("a.org");
    let after_b = vault.read("b.org");
    assert_ne!(after_a, before_a);
    assert_ne!(after_b, before_b);
    let outside = vault.root.join("outside-b.org");
    fs::hard_link(vault.vault().join("b.org"), &outside).unwrap();
    let refused = client.call(
        "history.undo",
        request(&scope, "undo-hardlink", "history.undo", json!({})),
    );
    assert_eq!(refused["error"]["code"], REVISION_CONFLICT, "{refused}");
    assert!(
        refused["error"]["message"]
            .as_str()
            .unwrap()
            .contains("b.org"),
        "{refused}"
    );
    assert_eq!(vault.read("a.org"), after_a);
    assert_eq!(vault.read("b.org"), after_b);
    assert!(!vault.root.join("state/write.journal").exists());
    fs::remove_file(outside).unwrap();
    let restored = client.result(
        "history.undo",
        request(&scope, "undo-restored", "history.undo", json!({})),
    );
    assert_eq!(restored["changed"], true);
    assert_eq!(vault.read("a.org"), before_a);
    assert_eq!(vault.read("b.org"), before_b);
}

#[test]
fn multi_file_history_refuses_external_edit_and_marks_undo_redo_events() {
    let vault = Vault::new("history-events-multifile");
    let before_a = "* TODO A\n:PROPERTIES:\n:ID: a\n:END:\n";
    let before_b = "* TODO B\n:PROPERTIES:\n:ID: b\n:END:\n";
    vault.write("a.org", before_a);
    vault.write("b.org", before_b);
    let rev_a = vault.revision("a.org");
    let rev_b = vault.revision("b.org");
    let server = vault.server();
    let mut client = Client::connect(&server);
    let cursor = client.result("changes.subscribe", json!({}));
    let scope = client.scope();
    let applied = client.result(
        "batch.apply",
        json!({
            "retry_scope": scope,
            "retry_key": "two-files",
            "actor_label": "Tester",
            "items": [
                {
                    "method": "node.set_priority",
                    "params": {
                        "id": "a",
                        "priority": "low",
                        "expected_revisions": {"a.org": rev_a},
                    },
                },
                {
                    "method": "node.set_priority",
                    "params": {
                        "id": "b",
                        "priority": "high",
                        "expected_revisions": {"b.org": rev_b},
                    },
                },
            ],
        }),
    );
    assert_eq!(applied["changed"], true, "{applied}");
    assert!(applied["undo_token"].is_string(), "{applied}");
    let after_a = vault.read("a.org");
    let after_b = vault.read("b.org");
    let poll = client.result("changes.poll", cursor);
    assert_eq!(
        poll["events"][0]["change"]["command"], "batch.apply",
        "{poll}"
    );
    assert!(poll["events"][0]["change"].get("undo").is_none());
    let cursor = json!({"stream": poll["stream"], "cursor": poll["cursor"]});

    let external_b = format!("{after_b}* TODO External\n:PROPERTIES:\n:ID: ext\n:END:\n");
    vault.write("b.org", &external_b);
    let refused = client.call(
        "history.undo",
        request(&scope, "undo-external", "history.undo", json!({})),
    );
    assert_eq!(refused["error"]["code"], REVISION_CONFLICT, "{refused}");
    assert!(
        refused["error"]["message"]
            .as_str()
            .unwrap()
            .contains("b.org"),
        "{refused}"
    );
    assert_eq!(vault.read("a.org"), after_a);
    assert_eq!(vault.read("b.org"), external_b);

    vault.write("b.org", &after_b);
    let undone = client.result(
        "history.undo",
        request(&scope, "undo-restored", "history.undo", json!({})),
    );
    assert_eq!(undone["changed"], true, "{undone}");
    assert_eq!(vault.read("a.org"), before_a);
    assert_eq!(vault.read("b.org"), before_b);
    let undo_poll = client.result("changes.poll", cursor);
    assert_eq!(
        undo_poll["events"][0]["change"]["kind"], "vault.invalidated",
        "{undo_poll}"
    );
    assert_eq!(
        undo_poll["events"][0]["change"]["undo"], true,
        "{undo_poll}"
    );
    assert_eq!(
        undo_poll["events"][0]["change"]["redo"], false,
        "{undo_poll}"
    );
    let cursor = json!({"stream": undo_poll["stream"], "cursor": undo_poll["cursor"]});

    let redone = client.result(
        "history.redo",
        request(&scope, "redo-restored", "history.redo", json!({})),
    );
    assert_eq!(redone["changed"], true, "{redone}");
    assert_eq!(vault.read("a.org"), after_a);
    assert_eq!(vault.read("b.org"), after_b);
    let redo_poll = client.result("changes.poll", cursor);
    assert_eq!(
        redo_poll["events"][0]["change"]["undo"], false,
        "{redo_poll}"
    );
    assert_eq!(
        redo_poll["events"][0]["change"]["redo"], true,
        "{redo_poll}"
    );
}

#[test]
fn set_tags_rejects_archive_on_parent_and_noop_commands_keep_redo() {
    let vault = Vault::new("tags-guard-redo");
    let before = concat!(
        "#+TODO: TODO | DONE\n",
        "* TODO Parent\n",
        ":PROPERTIES:\n",
        ":ID: parent\n",
        ":END:\n",
        "** TODO Child\n",
        ":PROPERTIES:\n",
        ":ID: child\n",
        ":END:\n",
    );
    vault.write("tasks.org", before);
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let revision = vault.revision("tasks.org");
    assert_eq!(
        client.error_code(
            "node.set_tags",
            request(
                &scope,
                "archive-via-tags",
                "node.set_tags",
                json!({
                    "id": "parent",
                    "tags": ["ARCHIVE"],
                    "expected_revisions": {"tasks.org": revision},
                })
            )
        ),
        INVALID_PARAMS
    );
    assert_eq!(vault.read("tasks.org"), before);
    let applied = client.result(
        "node.set_priority",
        request(
            &scope,
            "priority",
            "node.set_priority",
            json!({
                "id": "parent",
                "priority": "high",
                "expected_revisions": {"tasks.org": revision},
            }),
        ),
    );
    assert_eq!(applied["changed"], true);
    let after_priority = vault.read("tasks.org");
    let after_revision = vault.revision("tasks.org");
    client.result(
        "history.undo",
        request(&scope, "undo-priority", "history.undo", json!({})),
    );
    assert_eq!(vault.read("tasks.org"), before);
    let noop = client.result(
        "node.set_tags",
        request(
            &scope,
            "noop-tags",
            "node.set_tags",
            json!({
                "id": "child",
                "tags": [],
                "expected_revisions": {"tasks.org": revision},
            }),
        ),
    );
    assert_eq!(noop["changed"], false);
    let noop_title = client.result(
        "node.edit_title",
        json!({
            "retry_scope": scope,
            "retry_key": "noop-title",
            "id": "parent",
            "expected_revision": revision,
            "title": "Parent",
        }),
    );
    assert_eq!(noop_title["changed"], false);
    let noop_batch = client.result(
        "batch.apply",
        json!({
            "retry_scope": scope,
            "retry_key": "noop-batch",
            "actor_label": "Tester",
            "items": [
                {
                    "method": "node.set_tags",
                    "params": {
                        "id": "child",
                        "tags": [],
                        "expected_revisions": {"tasks.org": revision},
                    },
                },
                {
                    "method": "node.set_rank",
                    "params": {
                        "id": "missing",
                        "rank": "a1",
                        "expected_revisions": {"tasks.org": revision},
                    },
                },
            ],
        }),
    );
    assert_eq!(noop_batch["changed"], false);
    assert_eq!(noop_batch["stopped"], false);
    let redone = client.result(
        "history.redo",
        request(&scope, "redo-priority", "history.redo", json!({})),
    );
    assert_eq!(redone["changed"], true);
    assert_eq!(vault.read("tasks.org"), after_priority);
    assert!(!after_priority.is_empty());
    assert_ne!(after_revision, revision);
}

#[test]
fn workflow_metadata_habit_and_repeater_rules_match_cli_for_all_transitions() {
    let cases = [
        (
            "* TODO Bad type\n:PROPERTIES:\n:ID: task\n:EXP_TYPE: bogus\n:END:\n",
            "complete",
        ),
        (
            "* TODO Duplicate type\n:PROPERTIES:\n:ID: task\n:EXP_TYPE: task\n:EXP_TYPE: task\n:END:\n",
            "complete",
        ),
        (
            "* TODO Additive type\n:PROPERTIES:\n:ID: task\n:EXP_TYPE+: task\n:END:\n",
            "reopen",
        ),
        (
            "* TODO Habit\n:PROPERTIES:\n:ID: task\n:STYLE: habit\n:END:\n",
            "complete",
        ),
        (
            "* TODO Habit\n:PROPERTIES:\n:ID: task\n:STYLE: habit\n:END:\n",
            "set-done",
        ),
        (
            "#+TODO: TODO | DONE\n* DONE Habit\n:PROPERTIES:\n:ID: task\n:STYLE: habit\n:END:\n",
            "reopen",
        ),
        (
            "#+TODO: TODO | DONE\n* DONE Habit\n:PROPERTIES:\n:ID: task\n:STYLE: habit\n:END:\n",
            "set-todo",
        ),
        (
            "* TODO Repeat\nSCHEDULED: <2026-12-21 Mon +1w>\n:PROPERTIES:\n:ID: task\n:END:\n",
            "complete",
        ),
        (
            "* TODO Repeat\nSCHEDULED: <2026-12-21 Mon +1w>\n:PROPERTIES:\n:ID: task\n:END:\n",
            "set-done",
        ),
        (
            "#+TODO: TODO | DONE\n* DONE Repeat\nSCHEDULED: <2026-12-21 Mon +1w>\n:PROPERTIES:\n:ID: task\n:END:\n",
            "reopen",
        ),
    ];
    for (index, (fixture, operation)) in cases.iter().enumerate() {
        let vault = Vault::new(&format!("workflow-{index}"));
        vault.write("tasks.org", fixture);
        let revision = vault.revision("tasks.org");
        let server = vault.server();
        let mut client = Client::connect(&server);
        let scope = client.scope();
        let (method, params) = match *operation {
            "complete" => (
                "node.complete",
                json!({
                    "id": "task",
                    "expected_revisions": {"tasks.org": revision},
                    "completed_at": "2026-12-27 12:00",
                }),
            ),
            "reopen" => (
                "node.reopen",
                json!({
                    "id": "task",
                    "expected_revisions": {"tasks.org": revision},
                    "completed_at": "2026-12-27 12:00",
                }),
            ),
            "set-done" => (
                "node.set_workflow_state",
                json!({
                    "id": "task",
                    "state": "DONE",
                    "expected_revisions": {"tasks.org": revision},
                }),
            ),
            "set-todo" => (
                "node.set_workflow_state",
                json!({
                    "id": "task",
                    "state": "TODO",
                    "expected_revisions": {"tasks.org": revision},
                }),
            ),
            _ => unreachable!(),
        };
        assert_eq!(
            client.error_code(
                method,
                request(&scope, &format!("workflow-{index}"), method, params)
            ),
            INVALID_PARAMS,
            "case {index} {fixture:?} {operation}"
        );
        assert_eq!(vault.read("tasks.org"), *fixture);
    }
}

#[test]
fn body_and_relationship_rpc_round_trips_and_injection_refusal() {
    let vault = Vault::new("body-relationship");
    let lf = "* TODO Node\n:PROPERTIES:\n:ID: node\n:END:\nOld\n";
    vault.write("tasks.org", lf);
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    for (index, payload) in [
        ":LOGBOOK:\n- State (\"DONE\")\n:END:\n",
        ":SECRET:  \nsecret\n:END:  ",
        "Local Variables:\nmode: text\nEnd:",
    ]
    .into_iter()
    .enumerate()
    {
        let bad = client.call(
            "node.edit_body",
            request(
                &scope,
                &format!("body-bad-{index}"),
                "node.edit_body",
                json!({
                    "id": "node",
                    "body": payload,
                    "expected_revisions": {"tasks.org": vault.revision("tasks.org")},
                }),
            ),
        );
        assert_eq!(bad["error"]["code"], INVALID_PARAMS, "{payload:?}: {bad}");
        assert_eq!(vault.read("tasks.org"), lf);
    }
    let edited = client.result(
        "node.edit_body",
        request(
            &scope,
            "body-good",
            "node.edit_body",
            json!({
                "id": "node",
                "body": "New",
                "expected_revisions": {"tasks.org": vault.revision("tasks.org")},
            }),
        ),
    );
    assert_eq!(edited["changed"], true);
    assert_eq!(
        vault.read("tasks.org"),
        "* TODO Node\n:PROPERTIES:\n:ID: node\n:END:\nNew\n"
    );
    let no_final = "* TODO Node\n:PROPERTIES:\n:ID: node\n:END:";
    vault.write("tasks.org", no_final);
    vault.write(
        "other.org",
        "* TODO Other\n:PROPERTIES:\n:ID: other\n:END:\n",
    );
    let relation_added = client.result(
        "relationship.add",
        request(
            &scope,
            "rel-add",
            "relationship.add",
            json!({
                "id": "node",
                "kind": "related_to",
                "target": "other",
                "expected_revisions": {"tasks.org": vault.revision("tasks.org")},
            }),
        ),
    );
    assert_eq!(relation_added["changed"], true);
    assert_eq!(
        vault.read("tasks.org"),
        format!("{no_final}\nRelated to: [[id:other]]")
    );
    let relation_removed = client.result(
        "relationship.remove",
        request(
            &scope,
            "rel-remove",
            "relationship.remove",
            json!({
                "id": "node",
                "kind": "related_to",
                "target": "other",
                "expected_revisions": {"tasks.org": vault.revision("tasks.org")},
            }),
        ),
    );
    assert_eq!(relation_removed["changed"], true);
    assert_eq!(vault.read("tasks.org"), no_final);
}

#[test]
fn bounds_cover_rank_effort_and_crlf_body() {
    let vault = Vault::new("bounds-more");
    let source = "* TODO Node\r\n:PROPERTIES:\r\n:ID: node\r\n:END:\r\nOld\r\n";
    vault.write("tasks.org", source);
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let revision = vault.revision("tasks.org");
    for (method, fields) in [
        (
            "node.set_rank",
            json!({"id": "node", "rank": "a".repeat(65)}),
        ),
        (
            "node.set_effort",
            json!({"id": "node", "effort": "1234567:00"}),
        ),
    ] {
        let mut params = fields;
        params["expected_revisions"] = json!({"tasks.org": revision});
        assert_eq!(
            client.error_code(
                method,
                request(&scope, &format!("bound-{method}"), method, params)
            ),
            INVALID_PARAMS
        );
    }
    assert_eq!(vault.read("tasks.org"), source);
    let edited = client.result(
        "node.edit_body",
        request(
            &scope,
            "body-crlf",
            "node.edit_body",
            json!({
                "id": "node",
                "body": "New",
                "expected_revisions": {"tasks.org": revision},
            }),
        ),
    );
    assert_eq!(edited["changed"], true);
    assert_eq!(
        vault.read("tasks.org"),
        "* TODO Node\r\n:PROPERTIES:\r\n:ID: node\r\n:END:\r\nNew\r\n"
    );
}

#[test]
fn batch_translates_base_checklist_offsets_and_rejects_ambiguous_offsets() {
    let vault = Vault::new("batch-offset");
    let before = concat!(
        "* TODO Task\n",
        ":PROPERTIES:\n",
        ":ID: task\n",
        ":END:\n",
        "- [ ] first\n",
        "- [ ] second\n",
    );
    vault.write("tasks.org", before);
    let second_offset = before.find("- [ ] second").unwrap();
    let revision = vault.revision("tasks.org");
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let batch = json!({
        "retry_scope": scope,
        "retry_key": "offset-batch",
        "actor_label": "Tester",
        "items": [
            {
                "method": "node.set_tags",
                "params": {
                    "id": "task",
                    "tags": ["abcde"],
                    "expected_revisions": {"tasks.org": revision},
                },
            },
            {
                "method": "node.toggle_checklist",
                "params": {
                    "id": "task",
                    "offset": second_offset,
                    "expected_revisions": {"tasks.org": revision},
                },
            },
        ],
    });
    let result = client.result("batch.apply", batch);
    assert_eq!(result["changed"], true, "{result}");
    let results = result["results"].as_array().unwrap();
    assert_eq!(results[0]["status"], "applied");
    assert_eq!(results[1]["status"], "applied", "{result}");
    let after = vault.read("tasks.org");
    assert!(after.contains("* TODO Task :abcde:\n"), "{after}");
    assert!(after.contains("- [ ] first\n- [X] second\n"), "{after}");
    assert!(!after.contains("- [X] first"), "{after}");

    let evolving = Vault::new("batch-offset-evolving");
    evolving.write("tasks.org", before);
    let base_revision = evolving.revision("tasks.org");
    let after_tags = before.replace("* TODO Task\n", "* TODO Task :abcde:\n");
    let updated_offset = after_tags.find("- [ ] first").unwrap();
    let updated_revision =
        exponential_org::FileRevision::from_bytes(after_tags.as_bytes()).to_string();
    let server = evolving.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let result = client.result(
        "batch.apply",
        json!({
            "retry_scope": scope,
            "retry_key": "offset-evolving",
            "actor_label": "Tester",
            "items": [
                {
                    "method": "node.set_tags",
                    "params": {
                        "id": "task",
                        "tags": ["abcde"],
                        "expected_revisions": {"tasks.org": base_revision},
                    },
                },
                {
                    "method": "node.toggle_checklist",
                    "params": {
                        "id": "task",
                        "offset": updated_offset,
                        "expected_revisions": {"tasks.org": updated_revision},
                    },
                },
            ],
        }),
    );
    assert_eq!(result["results"][0]["status"], "applied", "{result}");
    assert_eq!(result["results"][1]["status"], "applied", "{result}");
    let after = evolving.read("tasks.org");
    assert!(after.contains("- [X] first\n- [ ] second\n"), "{after}");

    let ambiguous = Vault::new("batch-offset-ambiguous");
    ambiguous.write("tasks.org", before);
    let revision = ambiguous.revision("tasks.org");
    let server = ambiguous.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let result = client.result(
        "batch.apply",
        json!({
            "retry_scope": scope,
            "retry_key": "offset-ambiguous",
            "actor_label": "Tester",
            "items": [
                {
                    "method": "node.edit_body",
                    "params": {
                        "id": "task",
                        "body": "- [ ] first\n- [ ] third\n",
                        "expected_revisions": {"tasks.org": revision},
                    },
                },
                {
                    "method": "node.toggle_checklist",
                    "params": {
                        "id": "task",
                        "offset": second_offset,
                        "expected_revisions": {"tasks.org": revision},
                    },
                },
            ],
        }),
    );
    let results = result["results"].as_array().unwrap();
    assert_eq!(results[0]["status"], "applied");
    assert_eq!(results[1]["status"], "rejected");
    assert_eq!(results[1]["error"]["code"], REVISION_CONFLICT);
    let after = ambiguous.read("tasks.org");
    assert!(after.contains("- [ ] third\n"), "{after}");
    assert!(!after.contains("[X]"), "{after}");
}

#[test]
fn batch_checks_expected_revisions_before_stale_target_resolution() {
    let vault = Vault::new("batch-stale-target");
    vault.write("a.org", "* TODO A\n:PROPERTIES:\n:ID: a\n:END:\n");
    vault.write("b.org", "* TODO B\n:PROPERTIES:\n:ID: b\n:END:\n");
    let rev_a = vault.revision("a.org");
    let rev_b = vault.revision("b.org");
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let external = "* TODO Replacement\n:PROPERTIES:\n:ID: replacement\n:END:\n";
    vault.write("a.org", external);
    let result = client.result(
        "batch.apply",
        json!({
            "retry_scope": scope,
            "retry_key": "stale-target",
            "actor_label": "Tester",
            "items": [
                {
                    "method": "node.set_rank",
                    "params": {
                        "id": "a",
                        "rank": "a1",
                        "expected_revisions": {"a.org": rev_a},
                    },
                },
                {
                    "method": "node.set_rank",
                    "params": {
                        "id": "b",
                        "rank": "a1",
                        "expected_revisions": {"b.org": rev_b},
                    },
                },
            ],
        }),
    );
    assert_eq!(result["stopped"], true);
    let results = result["results"].as_array().unwrap();
    assert_eq!(results[0]["status"], "rejected");
    assert_eq!(results[0]["error"]["code"], REVISION_CONFLICT);
    assert!(
        results[0]["error"]["message"]
            .as_str()
            .unwrap()
            .contains("a.org")
    );
    assert_eq!(results[1]["status"], "skipped");
    assert_eq!(vault.read("a.org"), external);
    assert_eq!(
        vault.read("b.org"),
        "* TODO B\n:PROPERTIES:\n:ID: b\n:END:\n"
    );
}

#[test]
fn generic_properties_share_managed_validation_and_reserved_fields() {
    let vault = Vault::new("property-bounds");
    let before = "* TODO Task\n:PROPERTIES:\n:ID: task\n:END:\n";
    vault.write("tasks.org", before);
    let revision = vault.revision("tasks.org");
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    for (name, value) in [
        ("ID", "changed"),
        ("EXP_SCHEMA", "1"),
        ("exp_template", "task"),
        ("EXP_RANK", &"a".repeat(65)),
        ("EFFORT", "1234567:00"),
        ("EFFORT", "1:60"),
        ("EXP_ENERGY", "extreme"),
    ] {
        let params = json!({
            "retry_scope": scope,
            "retry_key": format!("bad-{name}-{value}"),
            "id": "task",
            "name": name,
            "value": value,
            "expected_revisions": {"tasks.org": revision},
        });
        assert_eq!(
            client.error_code("node.set_property", params),
            INVALID_PARAMS,
            "{name}={value}"
        );
        assert_eq!(vault.read("tasks.org"), before);
    }
    let applied = client.result(
        "node.set_property",
        request(
            &scope,
            "property-valid",
            "node.set_property",
            json!({
                "id": "task",
                "name": "EXP_RANK",
                "value": "a1",
                "expected_revisions": {"tasks.org": revision},
            }),
        ),
    );
    assert_eq!(applied["changed"], true);
    assert!(vault.read("tasks.org").contains(":EXP_RANK: a1\n"));
    assert_eq!(
        client.error_code(
            "node.set_effort",
            request(
                &scope,
                "property-valid-energy",
                "node.set_energy",
                json!({
                    "id": "task",
                    "energy": "extreme",
                    "expected_revisions": {"tasks.org": vault.revision("tasks.org")},
                }),
            )
        ),
        INVALID_PARAMS
    );
}

#[test]
fn relationship_additions_share_dependency_cycle_validation() {
    let vault = Vault::new("relationship-cycle");
    vault.write("a.org", "* TODO A\n:PROPERTIES:\n:ID: a\n:END:\n");
    vault.write("b.org", "* TODO B\n:PROPERTIES:\n:ID: b\n:END:\n");
    let rev_a = vault.revision("a.org");
    let rev_b = vault.revision("b.org");
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let result = client.result(
        "batch.apply",
        json!({
            "retry_scope": scope,
            "retry_key": "cycle-batch",
            "actor_label": "Tester",
            "items": [
                {
                    "method": "relationship.add",
                    "params": {
                        "id": "a",
                        "kind": "depends_on",
                        "target": "b",
                        "expected_revisions": {"a.org": rev_a},
                    },
                },
                {
                    "method": "relationship.add",
                    "params": {
                        "id": "b",
                        "kind": "depends_on",
                        "target": "a",
                        "expected_revisions": {"b.org": rev_b},
                    },
                },
            ],
        }),
    );
    let results = result["results"].as_array().unwrap();
    assert_eq!(results[0]["status"], "applied");
    assert_eq!(results[1]["status"], "rejected");
    assert_eq!(results[1]["error"]["code"], INVALID_PARAMS);
    let a_after = vault.read("a.org");
    let b_after = vault.read("b.org");
    assert!(a_after.contains("Depends on: [[id:b]]"));
    assert!(!b_after.contains("Depends on:"));
    assert_eq!(
        client.error_code(
            "relationship.add",
            request(
                &scope,
                "cycle-single",
                "relationship.add",
                json!({
                    "id": "b",
                    "kind": "depends_on",
                    "target": "a",
                    "expected_revisions": {"b.org": rev_b},
                }),
            )
        ),
        INVALID_PARAMS
    );
    assert_eq!(vault.read("a.org"), a_after);
    assert_eq!(vault.read("b.org"), b_after);
}

#[test]
fn dependency_validation_rejects_inconsistent_existing_graphs_without_writes() {
    let vault = Vault::new("relationship-inconsistent");
    vault.write(
        "a.org",
        "* TODO A\n:PROPERTIES:\n:ID: a\n:END:\nDepends on: [[id:b]]\nDepends on: [[id:c]]\n",
    );
    vault.write(
        "b.org",
        "* TODO B\n:PROPERTIES:\n:ID: b\n:END:\nDepends on: [[id:a]]\n",
    );
    vault.write("c.org", "* TODO C\n:PROPERTIES:\n:ID: c\n:END:\n");
    let before_a = vault.read("a.org");
    let before_b = vault.read("b.org");
    let before_c = vault.read("c.org");
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let response = client.call(
        "relationship.add",
        request(
            &scope,
            "inconsistent-cycle",
            "relationship.add",
            json!({
                "id": "c",
                "kind": "depends_on",
                "target": "b",
                "expected_revisions": {"c.org": vault.revision("c.org")},
            }),
        ),
    );
    assert_eq!(response["error"]["code"], INVALID_PARAMS, "{response}");
    assert_eq!(vault.read("a.org"), before_a);
    assert_eq!(vault.read("b.org"), before_b);
    assert_eq!(vault.read("c.org"), before_c);
}

#[test]
fn mixed_file_batch_with_cross_file_move_is_rejected_before_writes() {
    let vault = Vault::new("mixed-move-batch");
    vault.write("c.org", "* TODO C\n:PROPERTIES:\n:ID: c\n:END:\n");
    vault.write(
        "source.org",
        "* TODO Move me\n:PROPERTIES:\n:ID: move\n:END:\n",
    );
    vault.write("dest.org", "* TODO Dest\n:PROPERTIES:\n:ID: dest\n:END:\n");
    let before_c = vault.read("c.org");
    let before_source = vault.read("source.org");
    let before_dest = vault.read("dest.org");
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let response = client.call(
        "batch.apply",
        json!({
            "retry_scope": scope,
            "retry_key": "mixed-move",
            "actor_label": "Tester",
            "items": [
                {
                    "method": "node.set_priority",
                    "params": {
                        "id": "c",
                        "priority": "high",
                        "expected_revisions": {"c.org": vault.revision("c.org")},
                    },
                },
                {
                    "method": "node.set_parent",
                    "params": {
                        "id": "move",
                        "parent": "dest",
                        "expected_revisions": {
                            "source.org": vault.revision("source.org"),
                            "dest.org": vault.revision("dest.org"),
                        },
                    },
                },
            ],
        }),
    );
    assert_eq!(response["error"]["code"], INVALID_PARAMS, "{response}");
    assert!(response.get("undo_token").is_none());
    assert_eq!(vault.read("c.org"), before_c);
    assert_eq!(vault.read("source.org"), before_source);
    assert_eq!(vault.read("dest.org"), before_dest);
    assert!(!vault.root.join("state/write.journal").exists());
    assert!(!vault.root.join("state/move.journal").exists());
}

#[test]
fn preview_large_line_change_is_bounded_and_exact() {
    let vault = Vault::new("preview-large-lines");
    let old_body: String = (0..1500).map(|index| format!("old {index}\n")).collect();
    let new_body: String = (0..1500).map(|index| format!("new {index}\n")).collect();
    vault.write(
        "tasks.org",
        &format!("* TODO Task\n:PROPERTIES:\n:ID: task\n:END:\n{old_body}"),
    );
    let server = vault.server();
    let mut client = Client::connect(&server);
    let preview = client.result(
        "command.preview",
        json!({
            "command": "node.edit_body",
            "params": {
                "id": "task",
                "body": new_body,
                "expected_revisions": {"tasks.org": vault.revision("tasks.org")},
            }
        }),
    );
    assert_eq!(preview["changed"], true, "{preview}");
    let hunks = preview["files"][0]["hunks"].as_array().unwrap();
    assert!(!hunks.is_empty());
    let total: usize = hunks
        .iter()
        .map(|hunk| hunk["before"].as_str().unwrap().len() + hunk["after"].as_str().unwrap().len())
        .sum();
    assert!(total <= 262_144, "{total}");
    let before = vault.read("tasks.org");
    let mut reconstructed = String::new();
    let mut cursor = 0;
    for hunk in hunks {
        let start = hunk["before_start"].as_u64().unwrap() as usize;
        let end = hunk["before_end"].as_u64().unwrap() as usize;
        reconstructed.push_str(&before[cursor..start]);
        reconstructed.push_str(hunk["after"].as_str().unwrap());
        cursor = end;
    }
    reconstructed.push_str(&before[cursor..]);
    assert_eq!(
        reconstructed,
        format!("* TODO Task\n:PROPERTIES:\n:ID: task\n:END:\n{new_body}")
    );
}

#[test]
fn mixed_batch_rejects_move_of_identity_created_in_same_batch() {
    let vault = Vault::new("mixed-created-move");
    vault.write("c.org", "* TODO C\n:PROPERTIES:\n:ID: c\n:END:\n");
    vault.write("a.org", "* TODO A\n:PROPERTIES:\n:ID: a\n:END:\n");
    vault.write("b.org", "* TODO Parent\n:PROPERTIES:\n:ID: parent\n:END:\n");
    let before_c = vault.read("c.org");
    let before_a = vault.read("a.org");
    let before_b = vault.read("b.org");
    let created_id = uuid::Uuid::now_v7().to_string();
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let response = client.call(
        "batch.apply",
        json!({
            "retry_scope": scope,
            "retry_key": "mixed-created-move",
            "actor_label": "Tester",
            "items": [
                {
                    "method": "node.set_priority",
                    "params": {
                        "id": "c",
                        "priority": "high",
                        "expected_revisions": {"c.org": vault.revision("c.org")},
                    },
                },
                {
                    "method": "node.create",
                    "params": {
                        "path": "a.org",
                        "state": "TODO",
                        "title": "Created in batch",
                        "id": created_id,
                        "expected_revisions": {"a.org": vault.revision("a.org")},
                    },
                },
                {
                    "method": "node.set_parent",
                    "params": {
                        "id": created_id,
                        "parent": "parent",
                        "expected_revisions": {
                            "a.org": vault.revision("a.org"),
                            "b.org": vault.revision("b.org"),
                        },
                    },
                },
            ],
        }),
    );
    assert_eq!(response["error"]["code"], INVALID_PARAMS, "{response}");
    assert!(response.get("undo_token").is_none(), "{response}");
    assert_eq!(vault.read("c.org"), before_c);
    assert_eq!(vault.read("a.org"), before_a);
    assert_eq!(vault.read("b.org"), before_b);
    assert!(!vault.root.join("state/move.journal").exists());
    assert!(!vault.root.join("state/write.journal").exists());
}

#[test]
fn mixed_batch_rejects_relocated_identity_via_delete_recreate_and_move() {
    use exponential_org::{Edit, EditTarget, FileRevision, append_task, edit};

    let vault = Vault::new("mixed-relocated-move");
    let x_id = uuid::Uuid::now_v7().to_string();
    let b_before = format!(
        "* TODO Parent\n:PROPERTIES:\n:ID: b\n:END:\n* TODO X\n:PROPERTIES:\n:ID: {x_id}\n:END:\n"
    );
    let a_before = "* TODO Existing\n:PROPERTIES:\n:ID: a\n:END:\n";
    let c_before = "* TODO C\n:PROPERTIES:\n:ID: c\n:END:\n";
    vault.write("b.org", &b_before);
    vault.write("a.org", a_before);
    vault.write("c.org", c_before);
    let b_after_delete = edit(&b_before, &b_before, EditTarget::Id(&x_id), Edit::Delete).unwrap();
    let a_after_create = append_task(a_before, "TODO", "Recreated X", &x_id).unwrap();
    let b_after_revision = FileRevision::from_bytes(b_after_delete.as_bytes()).to_string();
    let a_after_revision = FileRevision::from_bytes(a_after_create.as_bytes()).to_string();
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let response = client.call(
        "batch.apply",
        json!({
            "retry_scope": scope,
            "retry_key": "mixed-relocated-move",
            "actor_label": "Tester",
            "items": [
                {
                    "method": "node.set_priority",
                    "params": {
                        "id": "c",
                        "priority": "high",
                        "expected_revisions": {"c.org": vault.revision("c.org")},
                    },
                },
                {
                    "method": "node.delete",
                    "params": {
                        "id": x_id,
                        "expected_revisions": {"b.org": vault.revision("b.org")},
                    },
                },
                {
                    "method": "node.create",
                    "params": {
                        "path": "a.org",
                        "state": "TODO",
                        "title": "Recreated X",
                        "id": x_id,
                        "expected_revisions": {"a.org": vault.revision("a.org")},
                    },
                },
                {
                    "method": "node.set_parent",
                    "params": {
                        "id": x_id,
                        "parent": "b",
                        "expected_revisions": {
                            "a.org": a_after_revision,
                            "b.org": b_after_revision,
                        },
                    },
                },
            ],
        }),
    );
    assert_eq!(response["error"]["code"], INVALID_PARAMS, "{response}");
    assert!(response.get("undo_token").is_none(), "{response}");
    assert_eq!(vault.read("a.org"), a_before);
    assert_eq!(vault.read("b.org"), b_before);
    assert_eq!(vault.read("c.org"), c_before);
    assert!(!vault.root.join("state/move.journal").exists());
    assert!(!vault.root.join("state/write.journal").exists());
}

#[test]
fn single_item_cross_file_move_batch_is_reversible_after_ack() {
    use exponential_org::{WriteCoordinator, read_revision};

    let vault = Vault::new("single-batch-move");
    let source_before = "* TODO Move me\n:PROPERTIES:\n:ID: move\n:END:\n";
    let dest_before = "* TODO Dest\n:PROPERTIES:\n:ID: dest\n:END:\n";
    vault.write("source.org", source_before);
    vault.write("dest.org", dest_before);
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let moved = client.result(
        "batch.apply",
        json!({
            "retry_scope": scope,
            "retry_key": "single-batch-move",
            "actor_label": "Tester",
            "items": [{
                "method": "node.set_parent",
                "params": {
                    "id": "move",
                    "parent": "dest",
                    "expected_revisions": {
                        "source.org": vault.revision("source.org"),
                        "dest.org": vault.revision("dest.org"),
                    },
                },
            }],
        }),
    );
    assert_eq!(moved["changed"], true, "{moved}");
    assert!(moved["undo_token"].is_string(), "{moved}");
    assert!(vault.root.join("state/move.journal").exists());
    let coordinator = WriteCoordinator::new(vault.root.join("state"));
    let pending = coordinator.pending_move_snapshot().unwrap().unwrap();
    let source_rev = read_revision(Path::new(&pending.journal.source))
        .unwrap()
        .revision;
    let dest_rev = read_revision(Path::new(&pending.journal.destination))
        .unwrap()
        .revision;
    coordinator
        .acknowledge_established_move(&pending.journal, pending.revision, source_rev, dest_rev)
        .unwrap();
    let undone = client.result(
        "history.undo",
        request(&scope, "undo-single-batch-move", "history.undo", json!({})),
    );
    assert_eq!(undone["changed"], true, "{undone}");
    assert_eq!(undone["journal_retained"], true);
    assert_eq!(vault.read("source.org"), source_before);
    assert_eq!(vault.read("dest.org"), dest_before);
}

#[test]
fn mutation_journal_recovery_is_bound_to_the_selected_vault() {
    fn encode(entries: &[(PathBuf, &[u8], &[u8])]) -> Vec<u8> {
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
    let vault = Vault::new("journal-boundary");
    vault.write("tasks.org", "* TODO Task\n:PROPERTIES:\n:ID: task\n:END:\n");
    let canonical_root = fs::canonicalize(&vault.root).unwrap();
    let outside = canonical_root.join("unrelated.txt");
    fs::write(&outside, b"sibling data").unwrap();
    let journal = vault.root.join("state/write.journal");
    fs::write(
        &journal,
        encode(&[(outside.clone(), b"sibling data", b"overwritten")]),
    )
    .unwrap();
    let result = VaultMutations::open(
        &vault.vault(),
        &vault.root.join("state"),
        ChangeFeed::new("bound").unwrap(),
    );
    assert!(result.is_err());
    assert_eq!(fs::read(&outside).unwrap(), b"sibling data");
    assert_eq!(
        fs::read(&journal).unwrap(),
        encode(&[(outside, b"sibling data", b"overwritten",)])
    );
}

#[test]
fn registered_web_capabilities_expose_mutation_limits() {
    let vault = Vault::new("web-capabilities");
    vault.write("tasks.org", "* TODO Task\n:PROPERTIES:\n:ID: task\n:END:\n");
    let feed = ChangeFeed::new("web-caps").unwrap();
    let mut registry = MethodRegistry::new();
    VaultViews::open(&vault.vault(), true)
        .unwrap()
        .register(&mut registry)
        .unwrap();
    VaultMutations::open(&vault.vault(), &vault.root.join("state"), feed)
        .unwrap()
        .register(&mut registry)
        .unwrap();
    let server = RpcServer::bind(
        ServerConfig::new(
            "127.0.0.1:0".parse().unwrap(),
            AuthToken::new("secret").unwrap(),
        ),
        registry,
    )
    .unwrap();
    let mut client = Client::connect(&server);
    let capabilities = client.result("system.capabilities", json!({}));
    assert_eq!(capabilities["editing"], true);
    assert_eq!(capabilities["previews"], true);
    assert_eq!(capabilities["undo"], true);
    assert_eq!(capabilities["limits"]["batch_items"], 64);
    assert_eq!(capabilities["limits"]["body_bytes"], 32 * 1024);
    assert_eq!(capabilities["limits"]["preview_bytes"], 256 * 1024);
    assert_eq!(capabilities["limits"]["history_entries"], 200);
    assert_eq!(capabilities["limits"]["history_bytes"], 20 * 1024 * 1024);
    let methods = capabilities["methods"].as_array().unwrap();
    for method in [
        "node.set_priority",
        "command.preview",
        "history.undo",
        "history.redo",
    ] {
        assert!(
            methods.iter().any(|item| item == method),
            "missing {method}: {capabilities}"
        );
    }
}

#[test]
fn dependency_addition_ignores_unrelated_broken_graphs_and_refuses_cycles() {
    let vault = Vault::new("dependency-isolation");
    let clean_before = concat!(
        "* TODO Source\n",
        ":PROPERTIES:\n",
        ":ID: source\n",
        ":END:\n",
        "* TODO Target\n",
        ":PROPERTIES:\n",
        ":ID: target\n",
        ":END:\n",
    );
    let broken = concat!(
        "* TODO Duplicate one\n",
        ":PROPERTIES:\n",
        ":ID: dup\n",
        ":END:\n",
        "* TODO Duplicate two\n",
        ":PROPERTIES:\n",
        ":ID: dup\n",
        ":END:\n",
        "* TODO Self loop\n",
        ":PROPERTIES:\n",
        ":ID: self\n",
        ":END:\n",
        "Depends on: [[id:self]]\n",
        "* TODO Cycle A\n",
        ":PROPERTIES:\n",
        ":ID: cyc-a\n",
        ":END:\n",
        "Depends on: [[id:cyc-b]]\n",
        "* TODO Cycle B\n",
        ":PROPERTIES:\n",
        ":ID: cyc-b\n",
        ":END:\n",
        "Depends on: [[id:cyc-a]]\n",
    );
    vault.write("clean.org", clean_before);
    vault.write("broken.org", broken);
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let applied = client.result(
        "relationship.add",
        request(
            &scope,
            "dep-valid",
            "relationship.add",
            json!({
                "id": "source",
                "kind": "depends_on",
                "target": "target",
                "expected_revisions": {"clean.org": vault.revision("clean.org")},
            }),
        ),
    );
    assert_eq!(applied["changed"], true, "{applied}");
    let after = vault.read("clean.org");
    assert_eq!(
        after,
        clean_before.replace(
            ":ID: source\n:END:\n",
            ":ID: source\n:END:\nDepends on: [[id:target]]\n",
        )
    );
    assert_eq!(vault.read("broken.org"), broken);

    let cycle = client.call(
        "relationship.add",
        request(
            &scope,
            "dep-cycle",
            "relationship.add",
            json!({
                "id": "target",
                "kind": "depends_on",
                "target": "source",
                "expected_revisions": {"clean.org": vault.revision("clean.org")},
            }),
        ),
    );
    assert_eq!(cycle["error"]["code"], INVALID_PARAMS, "{cycle}");
    assert!(
        cycle["error"]["message"]
            .as_str()
            .unwrap()
            .contains("DependencyCycle"),
        "{cycle}"
    );
    let self_edge = client.call(
        "relationship.add",
        request(
            &scope,
            "dep-self",
            "relationship.add",
            json!({
                "id": "source",
                "kind": "depends_on",
                "target": "source",
                "expected_revisions": {"clean.org": vault.revision("clean.org")},
            }),
        ),
    );
    assert_eq!(self_edge["error"]["code"], INVALID_PARAMS, "{self_edge}");
    assert_eq!(vault.read("clean.org"), after);
    assert_eq!(vault.read("broken.org"), broken);
}

const PARENT_CYCLE_SOURCE: &str = "* TODO Moving\n:PROPERTIES:\n:ID: moving\n:END:\n";
const PARENT_CYCLE_DEST: &str =
    "* TODO Parent candidate\n:PROPERTIES:\n:ID: parent\n:EXP_PARENT: moving\n:END:\n";

#[test]
fn set_parent_refuses_cross_file_exp_parent_cycle_through_rpc_and_batch() {
    let vault = Vault::new("parent-cycle-rpc");
    vault.write("source.org", PARENT_CYCLE_SOURCE);
    vault.write("dest.org", PARENT_CYCLE_DEST);
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let params = json!({
        "id": "moving",
        "parent": "parent",
        "expected_revisions": {
            "source.org": vault.revision("source.org"),
            "dest.org": vault.revision("dest.org"),
        },
    });
    let direct = client.call(
        "node.set_parent",
        request(&scope, "move-cycle-rpc", "node.set_parent", params.clone()),
    );
    assert_eq!(direct["error"]["code"], INVALID_PARAMS, "{direct}");
    assert!(
        direct["error"]["message"]
            .as_str()
            .unwrap()
            .contains("ParentCycle"),
        "{direct}"
    );
    assert_eq!(vault.read("source.org"), PARENT_CYCLE_SOURCE);
    assert_eq!(vault.read("dest.org"), PARENT_CYCLE_DEST);
    assert!(!vault.root.join("state/move.journal").exists());

    let batch = client.result(
        "batch.apply",
        json!({
            "retry_scope": scope,
            "retry_key": "move-cycle-batch",
            "actor_label": "Tester",
            "items": [{
                "method": "node.set_parent",
                "params": params,
            }],
        }),
    );
    assert_eq!(batch["changed"], false, "{batch}");
    let result = &batch["results"][0];
    assert_eq!(result["status"], "rejected", "{batch}");
    assert_eq!(result["error"]["code"], INVALID_PARAMS, "{batch}");
    assert!(
        result["error"]["message"]
            .as_str()
            .unwrap()
            .contains("ParentCycle"),
        "{batch}"
    );
    assert_eq!(vault.read("source.org"), PARENT_CYCLE_SOURCE);
    assert_eq!(vault.read("dest.org"), PARENT_CYCLE_DEST);
    assert!(!vault.root.join("state/move.journal").exists());
}

#[test]
fn edit_title_response_shape_matches_direct_batch_and_preview() {
    let vault = Vault::new("title-parity");
    vault.write(
        "tasks.org",
        "* TODO Before\n:PROPERTIES:\n:ID: task\n:END:\n",
    );
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let revision = vault.revision("tasks.org");
    let direct = client.result(
        "node.edit_title",
        json!({
            "retry_scope": scope,
            "retry_key": "parity-direct",
            "id": "task",
            "expected_revision": revision,
            "title": "After",
            "actor_label": "Tester",
        }),
    );
    for field in ["path", "id", "revision", "files", "undo_token"] {
        assert!(!direct[field].is_null(), "missing {field}: {direct}");
    }
    assert_eq!(direct["path"], "tasks.org");
    assert_eq!(direct["files"][0]["path"], "tasks.org");
    assert_eq!(direct["revision"], direct["files"][0]["after_revision"]);

    let after_revision = vault.revision("tasks.org");
    let preview = client.result(
        "command.preview",
        json!({
            "command": "node.edit_title",
            "params": {
                "id": "task",
                "expected_revision": after_revision,
                "title": "Batch",
            },
        }),
    );
    assert_eq!(preview["path"], "tasks.org", "{preview}");
    let batch = client.result(
        "batch.apply",
        json!({
            "retry_scope": scope,
            "retry_key": "parity-batch",
            "actor_label": "Tester",
            "items": [{
                "method": "node.edit_title",
                "params": {
                    "id": "task",
                    "expected_revision": after_revision,
                    "title": "Batch",
                },
            }],
        }),
    );
    assert!(batch["undo_token"].is_string(), "{batch}");
    let result = &batch["results"][0]["result"];
    for field in ["path", "id", "revision", "files"] {
        assert!(!result[field].is_null(), "missing {field}: {batch}");
    }
    assert_eq!(result["path"], "tasks.org");
    assert_eq!(result["id"], "task");
    assert_eq!(result["files"][0]["path"], "tasks.org");
    assert_eq!(result["revision"], result["files"][0]["after_revision"]);
}

#[test]
fn field_commands_preserve_crlf_drawers_and_undo_exact_bytes() {
    let vault = Vault::new("view-fields-crlf");
    let initial = concat!(
        "#+TITLE: Fixture\r\n",
        "#+FILETAGS: :home:\r\n",
        "#+TODO: TODO | DONE\r\n",
        "* TODO [#B] Alpha :local:\r\n",
        "SCHEDULED: <2026-12-20 Sun 09:30> DEADLINE: <2026-12-24 Thu>\r\n",
        ":PROPERTIES:\r\n",
        ":ID: alpha\r\n",
        ":EXP_RANK: 0010\r\n",
        ":EFFORT: 0:45\r\n",
        ":EXP_ENERGY: high\r\n",
        ":CUSTOM: keep me\r\n",
        ":END:\r\n",
        "Sibling note\r\n",
        "* TODO Beta\r\n",
        ":PROPERTIES:\r\n",
        ":ID: beta\r\n",
        ":END:\r\n",
        "Old note\r\n",
        "- [ ] one\r\n",
        "- [ ] two\r\n",
    );
    vault.write("tasks.org", initial);
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();

    let preview = client.result(
        "command.preview",
        json!({
            "command": "node.set_priority",
            "params": {
                "id": "alpha",
                "priority": "high",
                "expected_revisions": {"tasks.org": vault.revision("tasks.org")},
            }
        }),
    );
    assert_eq!(preview["changed"], true);
    assert_eq!(
        preview["files"][0]["hunks"][0]["after"],
        "* TODO [#A] Alpha :local:\r\n"
    );
    assert_eq!(vault.read("tasks.org"), initial);

    let mut apply = |method: &str, key: &str, fields: Value| -> Value {
        let mut params = fields;
        params["expected_revisions"] = json!({"tasks.org": vault.revision("tasks.org")});
        client.result(method, request(&scope, key, method, params))
    };
    let priority = apply(
        "node.set_priority",
        "f-priority",
        json!({"id": "alpha", "priority": "high"}),
    );
    assert_eq!(priority["changed"], true);
    let after_priority = initial.replace("* TODO [#B] Alpha :local:", "* TODO [#A] Alpha :local:");
    assert_eq!(vault.read("tasks.org"), after_priority);
    assert!(!vault.read("tasks.org").replace("\r\n", "").contains('\n'));

    apply(
        "node.set_tags",
        "f-tags",
        json!({"id": "alpha", "tags": ["local", "next"]}),
    );
    let after_tags = after_priority.replace(
        "* TODO [#A] Alpha :local:",
        "* TODO [#A] Alpha :local:next:",
    );
    assert_eq!(vault.read("tasks.org"), after_tags);

    apply(
        "node.set_scheduled",
        "f-scheduled",
        json!({"id": "alpha", "timestamp": "<2026-12-27 Sun>"}),
    );
    let after_scheduled = after_tags.replace(
        "SCHEDULED: <2026-12-20 Sun 09:30>",
        "SCHEDULED: <2026-12-27 Sun>",
    );
    assert_eq!(vault.read("tasks.org"), after_scheduled);

    apply(
        "node.set_deadline",
        "f-deadline",
        json!({"id": "alpha", "timestamp": "<2027-01-02 Sat>"}),
    );
    let after_deadline =
        after_scheduled.replace("DEADLINE: <2026-12-24 Thu>", "DEADLINE: <2027-01-02 Sat>");
    assert_eq!(vault.read("tasks.org"), after_deadline);

    apply(
        "node.set_effort",
        "f-effort",
        json!({"id": "alpha", "effort": "1:30"}),
    );
    let after_effort = after_deadline.replace(":EFFORT: 0:45\r\n", ":EFFORT: 1:30\r\n");
    assert_eq!(vault.read("tasks.org"), after_effort);

    apply(
        "node.set_energy",
        "f-energy",
        json!({"id": "alpha", "energy": "low"}),
    );
    let after_energy = after_effort.replace(":EXP_ENERGY: high\r\n", ":EXP_ENERGY: low\r\n");
    assert_eq!(vault.read("tasks.org"), after_energy);
    for preserved in [
        ":ID: alpha\r\n",
        ":EXP_RANK: 0010\r\n",
        ":CUSTOM: keep me\r\n",
        ":END:\r\n",
        "Sibling note\r\n",
        "* TODO Beta\r\n",
    ] {
        assert!(vault.read("tasks.org").contains(preserved), "{preserved}");
    }

    let body = "New note\n- [ ] first\n- [X] second\n";
    let body_result = apply(
        "node.edit_body",
        "f-body",
        json!({"id": "beta", "body": body}),
    );
    assert_eq!(body_result["changed"], true);
    let after_body = after_energy.replace(
        "Old note\r\n- [ ] one\r\n- [ ] two\r\n",
        "New note\r\n- [ ] first\r\n- [X] second\r\n",
    );
    assert_eq!(vault.read("tasks.org"), after_body);
    assert!(vault.read("tasks.org").contains(":CUSTOM: keep me\r\n"));

    let offset = vault.read("tasks.org").find("- [ ] first").unwrap();
    let toggled = apply(
        "node.toggle_checklist",
        "f-toggle",
        json!({"id": "beta", "offset": offset, "state": "checked"}),
    );
    assert_eq!(toggled["changed"], true);
    let after_toggle = after_body.replace("- [ ] first\r\n", "- [X] first\r\n");
    assert_eq!(vault.read("tasks.org"), after_toggle);
    assert_eq!(vault.read("tasks.org").len(), after_body.len());

    let stale = client.error_code(
        "node.set_priority",
        request(
            &scope,
            "f-stale",
            "node.set_priority",
            json!({
                "id": "alpha",
                "priority": "low",
                "expected_revisions": {"tasks.org": after_energy_revision(&after_energy)},
            }),
        ),
    );
    assert_eq!(stale, REVISION_CONFLICT);
    assert_eq!(vault.read("tasks.org"), after_toggle);

    let undone = client.result(
        "history.undo",
        request(&scope, "f-undo", "history.undo", json!({})),
    );
    assert_eq!(undone["changed"], true);
    assert_eq!(vault.read("tasks.org"), after_body);
}

fn after_energy_revision(source: &str) -> String {
    FileRevision::from_bytes(source.as_bytes()).to_string()
}

#[test]
fn in_file_structure_commands_preview_apply_preserve_bytes_and_undo() {
    let vault = Vault::new("structure-in-file");
    let original = concat!(
        "#+TITLE: Structure\r\n",
        "#+TODO: TODO NEXT | DONE\r\n",
        "* TODO One\r\n",
        ":PROPERTIES:\r\n",
        ":ID: one\r\n",
        ":END:\r\n",
        "One body with unicode \u{00e9}.\r\n",
        "* NEXT Two\r\n",
        ":PROPERTIES:\r\n",
        ":ID: two\r\n",
        ":END:\r\n",
        "** Child\r\n",
        ":PROPERTIES:\r\n",
        ":ID: child\r\n",
        ":END:\r\n",
        "#+begin_src org\r\n",
        "* decoy\r\n",
        "#+end_src\r\n",
        "# comment\r\n",
        "| a | b |\r\n",
        "* TODO Three\r\n",
        ":PROPERTIES:\r\n",
        ":ID: three\r\n",
        ":END:\r\n",
    );
    vault.write("tasks.org", original);
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();

    let preview = client.result(
        "command.preview",
        json!({
            "command": "node.reorder_subtree",
            "params": {
                "id": "one",
                "after": "two",
                "expected_revisions": {"tasks.org": vault.revision("tasks.org")},
            },
        }),
    );
    assert_eq!(preview["changed"], true, "{preview}");
    let hunks = preview["files"][0]["hunks"].as_array().unwrap();
    let mut reconstructed = original.to_owned();
    for hunk in hunks.iter().rev() {
        let start = hunk["before_start"].as_u64().unwrap() as usize;
        let end = hunk["before_end"].as_u64().unwrap() as usize;
        assert_eq!(&reconstructed[start..end], hunk["before"].as_str().unwrap());
        reconstructed.replace_range(start..end, hunk["after"].as_str().unwrap());
    }
    let expected_reordered = concat!(
        "#+TITLE: Structure\r\n",
        "#+TODO: TODO NEXT | DONE\r\n",
        "* NEXT Two\r\n",
        ":PROPERTIES:\r\n",
        ":ID: two\r\n",
        ":END:\r\n",
        "** Child\r\n",
        ":PROPERTIES:\r\n",
        ":ID: child\r\n",
        ":END:\r\n",
        "#+begin_src org\r\n",
        "* decoy\r\n",
        "#+end_src\r\n",
        "# comment\r\n",
        "| a | b |\r\n",
        "* TODO One\r\n",
        ":PROPERTIES:\r\n",
        ":ID: one\r\n",
        ":END:\r\n",
        "One body with unicode \u{00e9}.\r\n",
        "* TODO Three\r\n",
        ":PROPERTIES:\r\n",
        ":ID: three\r\n",
        ":END:\r\n",
    );
    assert_eq!(reconstructed, expected_reordered);
    assert_eq!(vault.read("tasks.org"), original, "preview must not write");

    let stale_revision = "0".repeat(64) + " (1 bytes)";
    let stale = client.call(
        "node.reorder_subtree",
        request(
            &scope,
            "stale-reorder",
            "node.reorder_subtree",
            json!({
                "id": "one",
                "after": "two",
                "expected_revisions": {"tasks.org": stale_revision},
            }),
        ),
    );
    assert_eq!(stale["error"]["code"], REVISION_CONFLICT, "{stale}");
    assert_eq!(vault.read("tasks.org"), original);

    let reordered = client.result(
        "node.reorder_subtree",
        request(
            &scope,
            "reorder-one",
            "node.reorder_subtree",
            json!({
                "id": "one",
                "after": "two",
                "expected_revisions": {"tasks.org": vault.revision("tasks.org")},
            }),
        ),
    );
    assert_eq!(reordered["changed"], true, "{reordered}");
    assert_eq!(vault.read("tasks.org"), expected_reordered);

    let reordered_rev = vault.revision("tasks.org");
    let preview_promote = client.result(
        "command.preview",
        json!({
            "command": "node.promote_subtree",
            "params": {
                "id": "child",
                "expected_revisions": {"tasks.org": reordered_rev},
            },
        }),
    );
    assert_eq!(preview_promote["changed"], true, "{preview_promote}");
    assert_eq!(vault.read("tasks.org"), expected_reordered);
    let promoted = client.result(
        "node.promote_subtree",
        request(
            &scope,
            "promote-child",
            "node.promote_subtree",
            json!({
                "id": "child",
                "expected_revisions": {"tasks.org": reordered_rev},
            }),
        ),
    );
    assert_eq!(promoted["changed"], true, "{promoted}");
    let promoted_text = vault.read("tasks.org");
    assert!(promoted_text.contains("* Child\r\n"));
    assert_eq!(
        promoted_text,
        expected_reordered.replace("** Child\r\n", "* Child\r\n")
    );

    let promoted_rev = vault.revision("tasks.org");
    let demoted = client.result(
        "node.demote_subtree",
        request(
            &scope,
            "demote-child",
            "node.demote_subtree",
            json!({
                "id": "child",
                "expected_revisions": {"tasks.org": promoted_rev},
            }),
        ),
    );
    assert_eq!(demoted["changed"], true, "{demoted}");
    assert_eq!(vault.read("tasks.org"), expected_reordered);

    let demoted_rev = vault.revision("tasks.org");
    assert_eq!(
        client.error_code(
            "node.reorder_subtree",
            request(
                &scope,
                "move-child-before-one",
                "node.reorder_subtree",
                json!({
                    "id": "child",
                    "before": "one",
                    "expected_revisions": {"tasks.org": demoted_rev},
                }),
            )
        ),
        INVALID_PARAMS
    );
    let moved = client.result(
        "node.reorder_subtree",
        request(
            &scope,
            "move-three-before-one",
            "node.reorder_subtree",
            json!({
                "id": "three",
                "before": "one",
                "expected_revisions": {"tasks.org": vault.revision("tasks.org")},
            }),
        ),
    );
    assert_eq!(moved["changed"], true, "{moved}");
    let moved_text = vault.read("tasks.org");
    assert!(
        moved_text
            .contains("* TODO Three\r\n:PROPERTIES:\r\n:ID: three\r\n:END:\r\n* TODO One\r\n")
    );

    let parent_rev = vault.revision("tasks.org");
    let preview_parent = client.result(
        "command.preview",
        json!({
            "command": "node.set_parent",
            "params": {
                "id": "three",
                "parent": "one",
                "expected_revisions": {"tasks.org": parent_rev},
            },
        }),
    );
    assert_eq!(preview_parent["changed"], true, "{preview_parent}");
    assert_eq!(vault.read("tasks.org"), moved_text);
    let parented = client.result(
        "node.set_parent",
        request(
            &scope,
            "parent-three",
            "node.set_parent",
            json!({
                "id": "three",
                "parent": "one",
                "expected_revisions": {"tasks.org": parent_rev},
            }),
        ),
    );
    assert_eq!(parented["changed"], true, "{parented}");
    let parented_text = vault.read("tasks.org");
    assert!(parented_text.contains("** TODO Three\r\n"));

    let before_undo = vault.revision("tasks.org");
    let undone = client.result(
        "history.undo",
        request(&scope, "undo-parent", "history.undo", json!({})),
    );
    assert_eq!(undone["changed"], true, "{undone}");
    assert_eq!(vault.read("tasks.org"), moved_text);
    let redone = client.result(
        "history.redo",
        request(&scope, "redo-parent", "history.redo", json!({})),
    );
    assert_eq!(redone["changed"], true, "{redone}");
    assert_eq!(vault.read("tasks.org"), parented_text);
    assert_eq!(before_undo, vault.revision("tasks.org"));

    assert!(
        client.error_code(
            "node.reorder_subtree",
            request(
                &scope,
                "bad-reorder",
                "node.reorder_subtree",
                json!({
                    "id": "one",
                    "expected_revisions": {"tasks.org": vault.revision("tasks.org")},
                }),
            )
        ) == INVALID_PARAMS
    );
    assert!(
        client.error_code(
            "node.reorder_subtree",
            request(
                &scope,
                "self-reorder",
                "node.reorder_subtree",
                json!({
                    "id": "one",
                    "before": "one",
                    "expected_revisions": {"tasks.org": vault.revision("tasks.org")},
                }),
            )
        ) == INVALID_PARAMS
    );
}
#[test]
fn structure_refusals_and_adjacent_noops_write_nothing_or_record_history() {
    let vault = Vault::new("structure-refusals");
    const BEFORE: &str = "#+TODO: TODO | DONE\n* TODO One\n:PROPERTIES:\n:ID: one\n:END:\n* TODO Two\n:PROPERTIES:\n:ID: two\n:END:\n** TODO Child\n:PROPERTIES:\n:ID: child\n:END:\n* TODO Three\n:PROPERTIES:\n:ID: three\n:END:\n";
    vault.write("tasks.org", BEFORE);
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let revision = vault.revision("tasks.org");
    let with_rev = |fields: Value| {
        let mut params = fields;
        params["expected_revisions"] = json!({"tasks.org": revision});
        params
    };
    let expect_invalid = |client: &mut Client, key: &str, method: &str, fields: Value| {
        let params = with_rev(fields);
        assert_eq!(
            client.error_code(method, request(&scope, key, method, params)),
            INVALID_PARAMS,
            "{method} {key}"
        );
        assert_eq!(
            vault.read("tasks.org"),
            BEFORE,
            "{method} {key} wrote bytes"
        );
    };
    expect_invalid(
        &mut client,
        "level-one-promote",
        "node.promote_subtree",
        json!({"id": "one"}),
    );
    expect_invalid(
        &mut client,
        "unknown-promote",
        "node.promote_subtree",
        json!({"id": "missing"}),
    );
    expect_invalid(
        &mut client,
        "unknown-demote",
        "node.demote_subtree",
        json!({"id": "missing"}),
    );
    expect_invalid(
        &mut client,
        "both-anchors",
        "node.reorder_subtree",
        json!({"id": "one", "before": "two", "after": "three"}),
    );
    expect_invalid(
        &mut client,
        "no-anchor",
        "node.reorder_subtree",
        json!({"id": "one"}),
    );
    expect_invalid(
        &mut client,
        "self-anchor",
        "node.reorder_subtree",
        json!({"id": "one", "before": "one"}),
    );
    expect_invalid(
        &mut client,
        "unknown-anchor",
        "node.reorder_subtree",
        json!({"id": "one", "before": "missing"}),
    );
    expect_invalid(
        &mut client,
        "descendant-anchor",
        "node.reorder_subtree",
        json!({"id": "two", "after": "child"}),
    );
    expect_invalid(
        &mut client,
        "non-sibling-anchor",
        "node.reorder_subtree",
        json!({"id": "child", "before": "one"}),
    );
    expect_invalid(
        &mut client,
        "self-parent",
        "node.set_parent",
        json!({"id": "one", "parent": "one"}),
    );
    expect_invalid(
        &mut client,
        "descendant-parent",
        "node.set_parent",
        json!({"id": "two", "parent": "child"}),
    );

    // Adjacent no-op reorder returns changed:false, writes nothing and records no history.
    let noop = client.result(
        "node.reorder_subtree",
        request(
            &scope,
            "adjacent-noop",
            "node.reorder_subtree",
            with_rev(json!({"id": "one", "before": "two"})),
        ),
    );
    assert_eq!(noop["changed"], false, "{noop}");
    assert!(noop["undo_token"].is_null(), "{noop}");
    assert_eq!(vault.read("tasks.org"), BEFORE);
    assert_eq!(
        client.error_code(
            "history.undo",
            request(&scope, "undo-after-noop", "history.undo", json!({})),
        ),
        INVALID_PARAMS
    );

    // A real edit then undo, a no-op must neither consume redo nor add undo history.
    let demoted = client.result(
        "node.demote_subtree",
        request(
            &scope,
            "demote-child",
            "node.demote_subtree",
            with_rev(json!({"id": "child"})),
        ),
    );
    assert_eq!(demoted["changed"], true, "{demoted}");
    let demoted_text = vault.read("tasks.org");
    assert!(demoted_text.contains("*** TODO Child\n"));
    let undo = client.result(
        "history.undo",
        request(&scope, "undo-demote", "history.undo", json!({})),
    );
    assert_eq!(undo["changed"], true, "{undo}");
    assert_eq!(vault.read("tasks.org"), BEFORE);
    let noop_after_undo = client.result(
        "node.reorder_subtree",
        request(
            &scope,
            "adjacent-noop-after-undo",
            "node.reorder_subtree",
            json!({
                "id": "one",
                "before": "two",
                "expected_revisions": {"tasks.org": vault.revision("tasks.org")},
            }),
        ),
    );
    assert_eq!(noop_after_undo["changed"], false, "{noop_after_undo}");
    let redo = client.result(
        "history.redo",
        request(&scope, "redo-demote", "history.redo", json!({})),
    );
    assert_eq!(redo["changed"], true, "{redo}");
    assert_eq!(vault.read("tasks.org"), demoted_text);
    let undo_again = client.result(
        "history.undo",
        request(&scope, "undo-demote-again", "history.undo", json!({})),
    );
    assert_eq!(undo_again["changed"], true, "{undo_again}");
    assert_eq!(vault.read("tasks.org"), BEFORE);
}

#[test]
fn create_command_accepts_optional_priority_and_records_undo() {
    let vault = Vault::new("create-priority");
    vault.write("tasks.org", "#+TODO: TODO NEXT | DONE\n");
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let id = uuid::Uuid::now_v7().to_string();
    let params = json!({
        "path": "tasks.org",
        "state": "TODO",
        "title": "Call bank",
        "priority": "high",
        "id": id,
        "expected_revisions": {"tasks.org": vault.revision("tasks.org")},
    });
    let preview = client.result(
        "command.preview",
        json!({"command": "node.create", "params": params.clone()}),
    );
    assert_eq!(preview["changed"], true);
    assert_eq!(preview["priority"], "high");
    let created = client.result(
        "node.create",
        request(&scope, "create-priority-1", "node.create", params),
    );
    assert_eq!(created["changed"], true);
    assert_eq!(created["id"], id);
    assert_eq!(created["priority"], "high");
    assert_eq!(
        vault.read("tasks.org"),
        format!(
            "#+TODO: TODO NEXT | DONE\n* TODO [#A] Call bank\n:PROPERTIES:\n:ID: {id}\n:EXP_TYPE: task\n:END:\n"
        )
    );
    assert!(created["undo_token"].is_string());
    let duplicate = client.call(
        "command.preview",
        json!({
            "command": "node.create",
            "params": {
                "path": "tasks.org",
                "state": "TODO",
                "title": "Duplicate call",
                "priority": "high",
                "id": id,
                "expected_revisions": {"tasks.org": vault.revision("tasks.org")},
            },
        }),
    );
    assert_eq!(duplicate["error"]["code"], -32003, "{duplicate}");
    assert!(
        duplicate["error"]["message"]
            .as_str()
            .unwrap()
            .contains("tasks.org:2"),
        "{duplicate}"
    );
    let undone = client.result(
        "history.undo",
        request(&scope, "undo-create-priority", "history.undo", json!({})),
    );
    assert_eq!(undone["changed"], true);
    assert_eq!(vault.read("tasks.org"), "#+TODO: TODO NEXT | DONE\n");
}

fn created_task_block(level: usize, state: &str, title: &str, id: &str) -> String {
    format!(
        "{} {state} {title}\r\n:PROPERTIES:\r\n:ID: {id}\r\n:EXP_TYPE: task\r\n:END:\r\n",
        "*".repeat(level)
    )
}

#[test]
fn create_command_placement_preserves_crlf_bytes_custom_workflow_and_undo() {
    const BEFORE: &str = "#+TITLE: Tasks\r\n#+TODO: OPEN REVIEW | DONE\r\n* OPEN Parent\r\n:PROPERTIES:\r\n:ID: parent\r\n:END:\r\nParent body\r\n  indented body\r\n#+BEGIN_SRC text\r\n* not a headline\r\n#+END_SRC\r\n** REVIEW Child\r\n:PROPERTIES:\r\n:ID: child\r\n:END:\r\nChild body\r\n* OPEN Sibling\r\n:PROPERTIES:\r\n:ID: sibling\r\n:END:\r\n";
    let vault = Vault::new("create-placement");
    vault.write("tasks.org", BEFORE);
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();

    let create = |client: &mut Client,
                  vault: &Vault,
                  scope: &str,
                  key: &str,
                  placement: &str,
                  anchor: Option<&str>,
                  state: &str,
                  title: &str,
                  id: &str|
     -> String {
        let mut params = json!({
            "path": "tasks.org",
            "state": state,
            "title": title,
            "expected_revisions": {"tasks.org": vault.revision("tasks.org")},
            "id": id,
            "placement": placement,
        });
        if let Some(anchor) = anchor {
            params["anchor_id"] = json!(anchor);
        }
        let before_bytes = vault.read("tasks.org");
        let preview = client.result(
            "command.preview",
            json!({"command": "node.create", "params": params.clone()}),
        );
        assert_eq!(preview["changed"], true, "{preview}");
        assert_eq!(preview["id"], id, "{preview}");
        assert_eq!(vault.read("tasks.org"), before_bytes, "preview wrote bytes");
        let created = client.result("node.create", request(scope, key, "node.create", params));
        assert_eq!(created["changed"], true, "{created}");
        assert_eq!(created["id"], id, "{created}");
        assert_eq!(created["path"], "tasks.org", "{created}");
        assert_eq!(created["state"], state, "{created}");
        assert_eq!(created["title"], title, "{created}");
        assert_eq!(created["placement"], placement, "{created}");
        if let Some(anchor) = anchor {
            assert_eq!(created["anchor_id"], anchor, "{created}");
        }
        assert_eq!(preview["files"][0]["after_revision"], created["revision"]);
        assert!(created["undo_token"].is_string(), "{created}");
        let after = vault.read("tasks.org");
        assert!(
            !after.replace("\r\n", "").contains('\n'),
            "lone LF introduced: {after:?}"
        );
        assert!(after.contains("#+BEGIN_SRC text\r\n* not a headline\r\n#+END_SRC\r\n"));
        assert!(after.contains("Parent body\r\n  indented body\r\n"));
        after
    };

    let after_id = uuid::Uuid::now_v7().to_string();
    let mut expected = BEFORE.replace(
        "Child body\r\n* OPEN Sibling",
        &format!(
            "Child body\r\n{}* OPEN Sibling",
            created_task_block(2, "REVIEW", "After Child", &after_id)
        ),
    );
    let current = create(
        &mut client,
        &vault,
        &scope,
        "placement-after",
        "after",
        Some("child"),
        "REVIEW",
        "After Child",
        &after_id,
    );
    assert_eq!(current, expected);

    let before_id = uuid::Uuid::now_v7().to_string();
    expected = expected.replace(
        "** REVIEW Child",
        &format!(
            "{}** REVIEW Child",
            created_task_block(2, "REVIEW", "Before Child", &before_id)
        ),
    );
    let current = create(
        &mut client,
        &vault,
        &scope,
        "placement-before",
        "before",
        Some("child"),
        "REVIEW",
        "Before Child",
        &before_id,
    );
    assert_eq!(current, expected);

    let child_id = uuid::Uuid::now_v7().to_string();
    expected = expected.replace(
        "* OPEN Sibling",
        &format!(
            "{}* OPEN Sibling",
            created_task_block(2, "OPEN", "Child Last", &child_id)
        ),
    );
    let current = create(
        &mut client,
        &vault,
        &scope,
        "placement-last-child",
        "last_child",
        Some("parent"),
        "OPEN",
        "Child Last",
        &child_id,
    );
    assert_eq!(current, expected);

    let top_id = uuid::Uuid::now_v7().to_string();
    expected.push_str(&created_task_block(1, "OPEN", "Top Level", &top_id));
    let current = create(
        &mut client,
        &vault,
        &scope,
        "placement-eof",
        "end_of_file",
        None,
        "OPEN",
        "Top Level",
        &top_id,
    );
    assert_eq!(current, expected);

    let undo_keys = ["undo-top", "undo-child", "undo-before", "undo-after"];
    let mut history = expected.clone();
    for (index, key) in undo_keys.iter().enumerate() {
        let undone = client.result(
            "history.undo",
            request(&scope, key, "history.undo", json!({})),
        );
        assert_eq!(undone["changed"], true, "{undone}");
        if index == 0 {
            history = history.replace(&created_task_block(1, "OPEN", "Top Level", &top_id), "");
        } else if index == 1 {
            history = history.replace(&created_task_block(2, "OPEN", "Child Last", &child_id), "");
        } else if index == 2 {
            history = history.replace(
                &created_task_block(2, "REVIEW", "Before Child", &before_id),
                "",
            );
        } else {
            history = history.replace(
                &created_task_block(2, "REVIEW", "After Child", &after_id),
                "",
            );
        }
        assert_eq!(vault.read("tasks.org"), history, "undo step {index}");
    }
    assert_eq!(history, BEFORE);
    assert_eq!(vault.read("tasks.org"), BEFORE);
}

#[test]
fn create_command_refuses_invalid_placement_titles_workflows_ids_and_stale_without_writes() {
    const CHILD_ID: &str = "01940000-0000-7000-8000-000000000002";
    const TASKS: &str = "#+TODO: OPEN REVIEW | DONE\r\n* OPEN Parent\r\n:PROPERTIES:\r\n:ID: parent\r\n:END:\r\n** REVIEW Child\r\n:PROPERTIES:\r\n:ID: 01940000-0000-7000-8000-000000000002\r\n:END:\r\n";
    let vault = Vault::new("create-refusals");
    vault.write("tasks.org", TASKS);
    vault.write(
        "other.org",
        "* OPEN Other\r\n:PROPERTIES:\r\n:ID: other\r\n:END:\r\n",
    );
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let base = |vault: &Vault| {
        json!({
            "path": "tasks.org",
            "state": "OPEN",
            "title": "Valid",
            "expected_revisions": {"tasks.org": vault.revision("tasks.org")},
        })
    };
    let assert_unchanged = |vault: &Vault, tasks: &str, other: &str| {
        assert_eq!(vault.read("tasks.org"), tasks);
        assert_eq!(vault.read("other.org"), other);
    };

    let mut empty = base(&vault);
    empty["title"] = json!("   ");
    assert_eq!(
        client.error_code(
            "node.create",
            request(&scope, "bad-empty", "node.create", empty)
        ),
        INVALID_PARAMS
    );
    assert_unchanged(
        &vault,
        TASKS,
        "* OPEN Other\r\n:PROPERTIES:\r\n:ID: other\r\n:END:\r\n",
    );

    let mut undeclared = base(&vault);
    undeclared["state"] = json!("TODO");
    assert_eq!(
        client.error_code(
            "node.create",
            request(&scope, "bad-state", "node.create", undeclared)
        ),
        INVALID_PARAMS
    );
    let mut terminal = base(&vault);
    terminal["state"] = json!("DONE");
    assert_eq!(
        client.error_code(
            "node.create",
            request(&scope, "bad-terminal", "node.create", terminal)
        ),
        INVALID_PARAMS
    );

    let mut missing_anchor = base(&vault);
    missing_anchor["placement"] = json!("after");
    assert_eq!(
        client.error_code(
            "node.create",
            request(&scope, "bad-missing-anchor", "node.create", missing_anchor)
        ),
        INVALID_PARAMS
    );
    let mut anchor_without_placement = base(&vault);
    anchor_without_placement["anchor_id"] = json!("child");
    assert_eq!(
        client.error_code(
            "node.create",
            request(
                &scope,
                "bad-anchor-only",
                "node.create",
                anchor_without_placement
            )
        ),
        INVALID_PARAMS
    );
    let mut wrong_file_anchor = base(&vault);
    wrong_file_anchor["placement"] = json!("after");
    wrong_file_anchor["anchor_id"] = json!("other");
    assert_eq!(
        client.error_code(
            "node.create",
            request(&scope, "bad-anchor-file", "node.create", wrong_file_anchor)
        ),
        INVALID_PARAMS
    );
    let mut missing_anchor_id = base(&vault);
    missing_anchor_id["placement"] = json!("before");
    missing_anchor_id["anchor_id"] = json!("missing");
    assert_eq!(
        client.error_code(
            "node.create",
            request(
                &scope,
                "bad-anchor-missing",
                "node.create",
                missing_anchor_id
            )
        ),
        INVALID_PARAMS
    );

    let mut duplicate_id = base(&vault);
    duplicate_id["placement"] = json!("after");
    duplicate_id["anchor_id"] = json!("child");
    duplicate_id["id"] = json!(CHILD_ID);
    let duplicate = client.call(
        "command.preview",
        json!({"command": "node.create", "params": duplicate_id}),
    );
    assert_eq!(duplicate["error"]["code"], REVISION_CONFLICT, "{duplicate}");
    assert!(
        duplicate["error"]["message"]
            .as_str()
            .unwrap()
            .contains("tasks.org:6"),
        "{duplicate}"
    );

    let malformed = "#+TODO: TODO | DONE\n* TODO Existing\n# Local Variables:\n# End:\n";
    vault.write("malformed.org", malformed);
    let mut malformed_params = base(&vault);
    malformed_params["path"] = json!("malformed.org");
    malformed_params["state"] = json!("TODO");
    malformed_params["expected_revisions"] =
        json!({"malformed.org": vault.revision("malformed.org")});
    assert_eq!(
        client.error_code(
            "node.create",
            request(&scope, "bad-malformed", "node.create", malformed_params)
        ),
        REVISION_CONFLICT
    );
    assert_eq!(vault.read("malformed.org"), malformed);

    let unsupported = "#+SEQ_TODO: TODO | DONE\n* TODO Existing\n";
    vault.write("unsupported.org", unsupported);
    let mut unsupported_params = base(&vault);
    unsupported_params["path"] = json!("unsupported.org");
    unsupported_params["state"] = json!("TODO");
    unsupported_params["expected_revisions"] =
        json!({"unsupported.org": vault.revision("unsupported.org")});
    assert_eq!(
        client.error_code(
            "node.create",
            request(&scope, "bad-unsupported", "node.create", unsupported_params)
        ),
        INVALID_PARAMS
    );
    assert_eq!(vault.read("unsupported.org"), unsupported);

    // Stale revision refuses before writing and preserves the external bytes.
    let mut stale = base(&vault);
    stale["placement"] = json!("after");
    stale["anchor_id"] = json!("child");
    let external = format!("{TASKS}* OPEN External\r\n");
    vault.write("tasks.org", &external);
    assert_eq!(
        client.error_code(
            "node.create",
            request(&scope, "bad-stale", "node.create", stale)
        ),
        REVISION_CONFLICT
    );
    assert_eq!(vault.read("tasks.org"), external);
    assert_eq!(
        vault.read("other.org"),
        "* OPEN Other\r\n:PROPERTIES:\r\n:ID: other\r\n:END:\r\n"
    );
}

#[test]
fn board_moves_preserve_exact_bytes_ranks_empty_columns_fresh_order_and_undo() {
    const A: &str = "#+TODO: OPEN WORK | SHIPPED\r\n* OPEN Alpha\r\n:PROPERTIES:\r\n:ID: alpha\r\n:EXP_RANK: A\r\n:END:\r\nAlpha body café ☕\r\n* OPEN Beta\r\n:PROPERTIES:\r\n:ID: beta\r\n:EXP_RANK: A\r\n:END:\r\n# keep\r\n* OPEN Gamma\r\n:PROPERTIES:\r\n:ID: gamma\r\n:EXP_RANK: C\r\n:END:\r\n* WORK Delta\r\n:PROPERTIES:\r\n:ID: delta\r\n:EXP_RANK: M\r\n:END:\r\n";
    const B: &str = "#+TODO: OPEN | SHIPPED\r\n* OPEN Other\r\n:PROPERTIES:\r\n:ID: other\r\n:EXP_RANK: Y\r\n:END:\r\n* OPEN Other Ranked\r\n:PROPERTIES:\r\n:ID: other-ranked\r\n:EXP_RANK: Z\r\n:END:\r\n";
    const A_NORMALIZED: &str = "#+TODO: OPEN WORK | SHIPPED\r\n* OPEN Alpha\r\n:PROPERTIES:\r\n:ID: alpha\r\n:EXP_RANK: 001024\r\n:END:\r\nAlpha body café ☕\r\n* OPEN Beta\r\n:PROPERTIES:\r\n:ID: beta\r\n:EXP_RANK: 003072\r\n:END:\r\n# keep\r\n* OPEN Gamma\r\n:PROPERTIES:\r\n:ID: gamma\r\n:EXP_RANK: 002048\r\n:END:\r\n* WORK Delta\r\n:PROPERTIES:\r\n:ID: delta\r\n:EXP_RANK: M\r\n:END:\r\n";
    const B_NORMALIZED: &str = "#+TODO: OPEN | SHIPPED\r\n* OPEN Other\r\n:PROPERTIES:\r\n:ID: other\r\n:EXP_RANK: 004096\r\n:END:\r\n* OPEN Other Ranked\r\n:PROPERTIES:\r\n:ID: other-ranked\r\n:EXP_RANK: 005120\r\n:END:\r\n";
    const A_EMPTY_COLUMN: &str = "#+TODO: OPEN WORK | SHIPPED\r\n* OPEN Alpha\r\n:PROPERTIES:\r\n:ID: alpha\r\n:EXP_RANK: A\r\n:END:\r\nAlpha body café ☕\r\n* OPEN Beta\r\n:PROPERTIES:\r\n:ID: beta\r\n:EXP_RANK: A\r\n:END:\r\n# keep\r\n* OPEN Gamma\r\n:PROPERTIES:\r\n:ID: gamma\r\n:EXP_RANK: C\r\n:END:\r\n* SHIPPED Delta\r\n:PROPERTIES:\r\n:ID: delta\r\n:EXP_RANK: V\r\n:END:\r\n";
    const A_FILTERED: &str = "#+TODO: OPEN WORK | SHIPPED\r\n* OPEN Alpha\r\n:PROPERTIES:\r\n:ID: alpha\r\n:EXP_RANK: A\r\n:END:\r\nAlpha body café ☕\r\n* OPEN Beta\r\n:PROPERTIES:\r\n:ID: beta\r\n:EXP_RANK: A\r\n:END:\r\n# keep\r\n* OPEN Gamma\r\n:PROPERTIES:\r\n:ID: gamma\r\n:EXP_RANK: 5\r\n:END:\r\n* WORK Delta\r\n:PROPERTIES:\r\n:ID: delta\r\n:EXP_RANK: M\r\n:END:\r\n";

    let vault = Vault::new("board-moves");
    vault.write("a.org", A);
    vault.write("b.org", B);
    let feed = ChangeFeed::new("board-moves").unwrap();
    let mut registry = MethodRegistry::new();
    VaultViews::open(&vault.vault(), true)
        .unwrap()
        .register(&mut registry)
        .unwrap();
    VaultMutations::open(&vault.vault(), &vault.root.join("state"), feed)
        .unwrap()
        .register(&mut registry)
        .unwrap();
    let server = RpcServer::bind(
        ServerConfig::new(
            "127.0.0.1:0".parse().unwrap(),
            AuthToken::new("secret").unwrap(),
        ),
        registry,
    )
    .unwrap();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let board = |client: &mut Client| {
        client.result(
            "view.query",
            json!({"view": "board", "today": "2026-12-23"}),
        )
    };
    let column_titles = |board: &Value, label: &str| -> Vec<String> {
        board["groups"]
            .as_array()
            .unwrap()
            .iter()
            .find(|group| group["label"] == label)
            .unwrap_or_else(|| panic!("missing board column {label}: {board}"))["nodes"]
            .as_array()
            .unwrap()
            .iter()
            .map(|node| node["title"].as_str().unwrap().to_owned())
            .collect()
    };
    let initial = board(&mut client);
    let labels: Vec<&str> = initial["groups"]
        .as_array()
        .unwrap()
        .iter()
        .map(|group| group["label"].as_str().unwrap())
        .collect();
    assert_eq!(labels, ["OPEN", "WORK", "SHIPPED"]);
    assert_eq!(
        column_titles(&initial, "OPEN"),
        ["Alpha", "Beta", "Gamma", "Other", "Other Ranked"]
    );
    assert_eq!(column_titles(&initial, "WORK"), ["Delta"]);
    assert_eq!(column_titles(&initial, "SHIPPED"), Vec::<String>::new());
    let file_a = initial["files"]
        .as_array()
        .unwrap()
        .iter()
        .find(|file| file["path"] == "a.org")
        .unwrap();
    assert_eq!(file_a["active_states"], json!(["OPEN", "WORK"]));
    assert_eq!(file_a["terminal_states"], json!(["SHIPPED"]));

    // Equal ranks between stable neighbors normalize only the affected OPEN
    // column in one previewed multi-file batch, preserving unrelated bytes.
    let rev_a0 = vault.revision("a.org");
    let rev_b0 = vault.revision("b.org");
    let normalized_ranks = [
        ("alpha", "001024"),
        ("gamma", "002048"),
        ("beta", "003072"),
        ("other", "004096"),
        ("other-ranked", "005120"),
    ];
    let path_for = |id: &str| {
        if id == "other" || id == "other-ranked" {
            "b.org"
        } else {
            "a.org"
        }
    };
    for (id, rank) in normalized_ranks {
        let path = path_for(id);
        let revision = if path == "b.org" {
            rev_b0.clone()
        } else {
            rev_a0.clone()
        };
        let preview = client.result(
            "command.preview",
            json!({
                "command": "node.set_rank",
                "params": {
                    "id": id,
                    "rank": rank,
                    "expected_revisions": { path: revision },
                }
            }),
        );
        assert_eq!(preview["changed"], true, "{preview}");
    }
    let normalize_items: Vec<Value> = normalized_ranks
        .iter()
        .map(|(id, rank)| {
            let path = path_for(id);
            let revision = if path == "b.org" {
                rev_b0.clone()
            } else {
                rev_a0.clone()
            };
            json!({
                "method": "node.set_rank",
                "params": {
                    "id": id,
                    "rank": rank,
                    "expected_revisions": { path: revision },
                }
            })
        })
        .collect();
    let normalized = client.result(
        "batch.apply",
        request(
            &scope,
            "board-normalize",
            "batch.apply",
            json!({"items": normalize_items}),
        ),
    );
    assert_eq!(normalized["changed"], true, "{normalized}");
    assert_eq!(normalized["stopped"], false);
    assert_eq!(vault.read("a.org"), A_NORMALIZED);
    assert_eq!(vault.read("b.org"), B_NORMALIZED);
    let reordered = board(&mut client);
    assert_eq!(
        column_titles(&reordered, "OPEN"),
        ["Alpha", "Gamma", "Beta", "Other", "Other Ranked"]
    );
    let undone = client.result(
        "history.undo",
        request(&scope, "board-undo-normalize", "history.undo", json!({})),
    );
    assert_eq!(undone["changed"], true, "{undone}");
    assert_eq!(vault.read("a.org"), A);
    assert_eq!(vault.read("b.org"), B);

    // Moving into a declared empty column writes keyword + destination rank in
    // one batch, and undo restores the exact original bytes and column order.
    let rev_a = vault.revision("a.org");
    let preview_state = client.result(
        "command.preview",
        json!({
            "command": "node.set_workflow_state",
            "params": {
                "id": "delta",
                "state": "SHIPPED",
                "expected_revisions": {"a.org": rev_a},
            }
        }),
    );
    assert_eq!(preview_state["changed"], true);
    let preview_rank = client.result(
        "command.preview",
        json!({
            "command": "node.set_rank",
            "params": {
                "id": "delta",
                "rank": "V",
                "expected_revisions": {"a.org": rev_a},
            }
        }),
    );
    assert_eq!(preview_rank["changed"], true);
    let moved = client.result(
        "batch.apply",
        request(
            &scope,
            "board-empty-column",
            "batch.apply",
            json!({
                "items": [
                    {
                        "method": "node.set_workflow_state",
                        "params": {
                            "id": "delta",
                            "state": "SHIPPED",
                            "expected_revisions": {"a.org": rev_a},
                        },
                    },
                    {
                        "method": "node.set_rank",
                        "params": {
                            "id": "delta",
                            "rank": "V",
                            "expected_revisions": {"a.org": rev_a},
                        },
                    },
                ]
            }),
        ),
    );
    assert_eq!(moved["changed"], true, "{moved}");
    assert_eq!(vault.read("a.org"), A_EMPTY_COLUMN);
    let moved_board = board(&mut client);
    assert_eq!(column_titles(&moved_board, "WORK"), Vec::<String>::new());
    assert_eq!(column_titles(&moved_board, "SHIPPED"), ["Delta"]);
    let undone_empty = client.result(
        "history.undo",
        request(&scope, "board-undo-empty", "history.undo", json!({})),
    );
    assert_eq!(undone_empty["changed"], true);
    assert_eq!(vault.read("a.org"), A);
    assert_eq!(vault.read("b.org"), B);

    // A filtered-neighbor reorder uses only visible neighbors, leaves hidden
    // duplicate-ranked cards untouched, and a fresh index reproduces the order.
    let rev_a_filtered = vault.revision("a.org");
    let filtered_apply = client.result(
        "node.set_rank",
        request(
            &scope,
            "board-filtered-neighbor",
            "node.set_rank",
            json!({
                "id": "gamma",
                "rank": "5",
                "expected_revisions": {"a.org": rev_a_filtered},
            }),
        ),
    );
    assert_eq!(filtered_apply["changed"], true, "{filtered_apply}");
    assert_eq!(vault.read("a.org"), A_FILTERED);
    assert_eq!(vault.read("b.org"), B);
    let filtered_board = board(&mut client);
    assert_eq!(
        column_titles(&filtered_board, "OPEN"),
        ["Gamma", "Alpha", "Beta", "Other", "Other Ranked"]
    );
    // A fresh VaultViews/index over the same files reports the same board order.
    let mut fresh_registry = MethodRegistry::new();
    VaultViews::open(&vault.vault(), false)
        .unwrap()
        .register(&mut fresh_registry)
        .unwrap();
    let fresh_server = RpcServer::bind(
        ServerConfig::new(
            "127.0.0.1:0".parse().unwrap(),
            AuthToken::new("secret").unwrap(),
        ),
        fresh_registry,
    )
    .unwrap();
    let mut fresh = Client::connect(&fresh_server);
    let fresh_board = board(&mut fresh);
    assert_eq!(
        column_titles(&fresh_board, "OPEN"),
        ["Gamma", "Alpha", "Beta", "Other", "Other Ranked"]
    );
    let undone_filtered = client.result(
        "history.undo",
        request(&scope, "board-undo-filtered", "history.undo", json!({})),
    );
    assert_eq!(undone_filtered["changed"], true);
    assert_eq!(vault.read("a.org"), A);

    // A stale revision is refused with zero writes and leaves history intact.
    let stale_revision = vault.revision("a.org");
    let external =
        format!("{A}* OPEN External added after snapshot\n:PROPERTIES:\n:ID: external\n:END:\n");
    vault.write("a.org", &external);
    let revision_after_external = vault.revision("a.org");
    let stale_preview = client.call(
        "command.preview",
        json!({
            "command": "node.set_rank",
            "params": {
                "id": "alpha",
                "rank": "000001",
                "expected_revisions": {"a.org": stale_revision},
            }
        }),
    );
    assert_eq!(stale_preview["error"]["code"], REVISION_CONFLICT);
    let stale_batch = client.result(
        "batch.apply",
        request(
            &scope,
            "board-stale",
            "batch.apply",
            json!({
                "items": [{
                    "method": "node.set_rank",
                    "params": {
                        "id": "alpha",
                        "rank": "000001",
                        "expected_revisions": {"a.org": stale_revision},
                    },
                }]
            }),
        ),
    );
    assert_eq!(stale_batch["changed"], false, "{stale_batch}");
    assert_eq!(stale_batch["stopped"], true);
    assert_eq!(stale_batch["results"][0]["status"], "rejected");
    assert_eq!(
        stale_batch["results"][0]["error"]["code"],
        REVISION_CONFLICT
    );
    assert_eq!(vault.read("a.org"), external);
    assert_eq!(vault.revision("a.org"), revision_after_external);
}

#[test]
fn delete_subtree_and_duplicate_subtree_preview_exact_bytes_fresh_ids_and_undo() {
    let vault = Vault::new("tree-delete-duplicate");
    const BEFORE: &str = concat!(
        "#+TITLE: Tree\r\n",
        "#+TODO: OPEN REVIEW | DONE\r\n",
        "* OPEN Parent :outer:\r\n",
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
    vault.write("tasks.org", BEFORE);
    vault.write(
        "other.org",
        "* OPEN Other\n:PROPERTIES:\n:ID: other\n:END:\n",
    );
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let rev0 = vault.revision("tasks.org");

    let preview = client.result(
        "command.preview",
        json!({
            "command": "node.duplicate_subtree",
            "params": {
                "id": "parent",
                "expected_revisions": {"tasks.org": rev0},
            },
        }),
    );
    assert_eq!(preview["changed"], true, "{preview}");
    assert_eq!(preview["copied_count"], 2, "{preview}");
    assert_eq!(preview["placement"], "after", "{preview}");
    assert_eq!(vault.read("tasks.org"), BEFORE, "preview wrote bytes");
    let preview_ids = preview["new_ids"].as_array().unwrap();
    assert_eq!(preview_ids.len(), 2);
    for entry in preview_ids {
        let old = entry["old_id"].as_str().unwrap();
        let new = entry["new_id"].as_str().unwrap();
        assert!(old == "parent" || old == "child");
        let parsed = uuid::Uuid::parse_str(new).unwrap();
        assert_eq!(parsed.get_version_num(), 7);
        assert_ne!(new, old);
    }

    let stale_revision = "0".repeat(64) + " (1 bytes)";
    assert_eq!(
        client.error_code(
            "node.duplicate_subtree",
            request(
                &scope,
                "dup-stale",
                "node.duplicate_subtree",
                json!({"id": "parent", "expected_revisions": {"tasks.org": stale_revision}}),
            )
        ),
        REVISION_CONFLICT
    );
    assert_eq!(vault.read("tasks.org"), BEFORE);

    let duplicated = client.result(
        "node.duplicate_subtree",
        request(
            &scope,
            "dup-parent-1",
            "node.duplicate_subtree",
            json!({"id": "parent", "expected_revisions": {"tasks.org": rev0}}),
        ),
    );
    assert_eq!(duplicated["changed"], true, "{duplicated}");
    let ids = duplicated["new_ids"].as_array().unwrap();
    let parent_copy_id = ids[0]["new_id"].as_str().unwrap();
    let child_copy_id = ids[1]["new_id"].as_str().unwrap();
    assert_eq!(duplicated["new_id"], parent_copy_id);
    let parent_copy = uuid::Uuid::parse_str(parent_copy_id).unwrap();
    let child_copy = uuid::Uuid::parse_str(child_copy_id).unwrap();
    assert_eq!(parent_copy.get_version_num(), 7);
    assert_eq!(child_copy.get_version_num(), 7);
    assert_ne!(parent_copy_id, child_copy_id);
    let after_dup = vault.read("tasks.org");
    let expected_copy = format!(
        concat!(
            "* OPEN Parent :outer:\r\n",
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
        parent_copy = parent_copy_id,
        child_copy = child_copy_id,
    );
    let expected_after_dup =
        BEFORE.replace("* OPEN Sibling", &format!("{expected_copy}* OPEN Sibling"));
    assert_eq!(after_dup, expected_after_dup);
    assert!(after_dup.contains(":ID: parent\r\n"));
    assert!(after_dup.contains(":ID: child\r\n"));
    assert_eq!(
        after_dup.matches(&format!(":ID: {parent_copy_id}")).count(),
        1
    );
    assert_eq!(
        after_dup.matches(&format!(":ID: {child_copy_id}")).count(),
        1
    );
    assert_eq!(
        vault.read("other.org"),
        "* OPEN Other\n:PROPERTIES:\n:ID: other\n:END:\n"
    );

    let rev1 = vault.revision("tasks.org");
    let delete_preview = client.result(
        "command.preview",
        json!({
            "command": "node.delete_subtree",
            "params": {"id": "parent", "expected_revisions": {"tasks.org": rev1}},
        }),
    );
    assert_eq!(delete_preview["changed"], true, "{delete_preview}");
    assert_eq!(delete_preview["deleted_count"], 2, "{delete_preview}");
    assert_eq!(delete_preview["risky"], true, "{delete_preview}");
    assert_eq!(
        delete_preview["requires_confirmation"], true,
        "{delete_preview}"
    );
    assert_eq!(
        delete_preview["deleted_ids"],
        json!(["parent", "child"]),
        "{delete_preview}"
    );
    // Both the original parent subtree and its duplicate remain; delete only the selected original subtree.
    let expected_after_delete = format!(
        "#+TITLE: Tree\r\n#+TODO: OPEN REVIEW | DONE\r\n{expected_copy}* OPEN Sibling\r\n:PROPERTIES:\r\n:ID: sibling\r\n:END:\r\n"
    );
    assert_eq!(
        delete_preview["files"][0]["after_revision"],
        FileRevision::from_bytes(expected_after_delete.as_bytes()).to_string()
    );
    assert_eq!(
        vault.read("tasks.org"),
        after_dup,
        "delete preview wrote bytes"
    );

    assert_eq!(
        client.error_code(
            "node.delete_subtree",
            request(
                &scope,
                "del-stale",
                "node.delete_subtree",
                json!({"id": "parent", "expected_revisions": {"tasks.org": stale_revision}}),
            )
        ),
        REVISION_CONFLICT
    );
    assert_eq!(vault.read("tasks.org"), after_dup);
    // Legacy node.delete still refuses a parent with children.
    assert_eq!(
        client.error_code(
            "node.delete",
            request(
                &scope,
                "legacy-delete-parent",
                "node.delete",
                json!({"id": "parent", "expected_revisions": {"tasks.org": rev1}}),
            )
        ),
        INVALID_PARAMS
    );

    let deleted = client.result(
        "node.delete_subtree",
        request(
            &scope,
            "del-parent-1",
            "node.delete_subtree",
            json!({"id": "parent", "expected_revisions": {"tasks.org": rev1}}),
        ),
    );
    assert_eq!(deleted["changed"], true, "{deleted}");
    assert_eq!(deleted["deleted_count"], 2);
    assert_eq!(vault.read("tasks.org"), expected_after_delete);
    assert!(!vault.read("tasks.org").contains("Parent body [[id:child]"));

    let undone_delete = client.result(
        "history.undo",
        request(&scope, "undo-delete-tree", "history.undo", json!({})),
    );
    assert_eq!(undone_delete["changed"], true);
    assert_eq!(vault.read("tasks.org"), after_dup);
    let undone_dup = client.result(
        "history.undo",
        request(&scope, "undo-dup-tree", "history.undo", json!({})),
    );
    assert_eq!(undone_dup["changed"], true);
    assert_eq!(vault.read("tasks.org"), BEFORE);
    let redone_dup = client.result(
        "history.redo",
        request(&scope, "redo-dup-tree", "history.redo", json!({})),
    );
    assert_eq!(redone_dup["changed"], true);
    assert_eq!(vault.read("tasks.org"), after_dup);
}

#[test]
fn tree_commands_refuse_external_links_duplicate_ids_cross_file_anchors_and_large_previews_without_writes()
 {
    let vault = Vault::new("tree-refusals");
    const EXTERNAL: &str = concat!(
        "* OPEN Parent\r\n",
        ":PROPERTIES:\r\n",
        ":ID: parent\r\n",
        ":END:\r\n",
        "See [[id:outside]].\r\n",
        "* OPEN Outside\r\n",
        ":PROPERTIES:\r\n",
        ":ID: outside\r\n",
        ":END:\r\n",
    );
    vault.write("tasks.org", EXTERNAL);
    vault.write(
        "other.org",
        "* OPEN Other\n:PROPERTIES:\n:ID: other\n:END:\n",
    );
    let server = vault.server();
    let mut client = Client::connect(&server);
    let scope = client.scope();
    let rev = vault.revision("tasks.org");
    assert_eq!(
        client.error_code(
            "node.duplicate_subtree",
            request(
                &scope,
                "dup-external-link",
                "node.duplicate_subtree",
                json!({"id": "parent", "expected_revisions": {"tasks.org": rev}}),
            )
        ),
        INVALID_PARAMS
    );
    assert_eq!(vault.read("tasks.org"), EXTERNAL);
    assert_eq!(
        client.error_code(
            "node.duplicate_subtree",
            request(
                &scope,
                "dup-cross-file-anchor",
                "node.duplicate_subtree",
                json!({
                    "id": "parent",
                    "anchor_id": "other",
                    "placement": "after",
                    "expected_revisions": {"tasks.org": rev},
                }),
            )
        ),
        INVALID_PARAMS
    );
    assert_eq!(vault.read("tasks.org"), EXTERNAL);

    const DUPLICATE_IDS: &str = concat!(
        "* OPEN Parent\r\n",
        ":PROPERTIES:\r\n",
        ":ID: parent\r\n",
        ":END:\r\n",
        "** OPEN Child\r\n",
        ":PROPERTIES:\r\n",
        ":ID: parent\r\n",
        ":END:\r\n",
    );
    vault.write("tasks.org", DUPLICATE_IDS);
    let rev = vault.revision("tasks.org");
    let duplicate_preview = client.call(
        "command.preview",
        json!({
            "command": "node.delete_subtree",
            "params": {"id": "parent", "expected_revisions": {"tasks.org": rev}},
        }),
    );
    assert_eq!(
        duplicate_preview["error"]["code"], REVISION_CONFLICT,
        "{duplicate_preview}"
    );
    assert_eq!(vault.read("tasks.org"), DUPLICATE_IDS);
    assert_eq!(
        client.error_code(
            "node.delete_subtree",
            request(
                &scope,
                "del-duplicate-ids",
                "node.delete_subtree",
                json!({"id": "parent", "expected_revisions": {"tasks.org": rev}}),
            )
        ),
        REVISION_CONFLICT
    );
    assert_eq!(vault.read("tasks.org"), DUPLICATE_IDS);

    // A duplicate descendant ID in another file is refused before planning.
    const CROSS_PARENT: &str = concat!(
        "* OPEN Parent\r\n",
        ":PROPERTIES:\r\n",
        ":ID: cross-parent\r\n",
        ":END:\r\n",
        "** OPEN Child\r\n",
        ":PROPERTIES:\r\n",
        ":ID: cross-child\r\n",
        ":END:\r\n",
    );
    const CROSS_OTHER: &str = "* OPEN Other\n:PROPERTIES:\n:ID: cross-child\n:END:\n";
    vault.write("tasks.org", CROSS_PARENT);
    vault.write("other.org", CROSS_OTHER);
    let cross_rev = vault.revision("tasks.org");
    let cross_preview = client.call(
        "command.preview",
        json!({
            "command": "node.duplicate_subtree",
            "params": {"id": "cross-parent", "expected_revisions": {"tasks.org": cross_rev}},
        }),
    );
    assert_eq!(
        cross_preview["error"]["code"], REVISION_CONFLICT,
        "{cross_preview}"
    );
    assert!(
        cross_preview["error"]["message"]
            .as_str()
            .unwrap()
            .contains("other.org"),
        "{cross_preview}"
    );
    assert_eq!(
        client.error_code(
            "node.duplicate_subtree",
            request(
                &scope,
                "dup-cross-file-descendant-id",
                "node.duplicate_subtree",
                json!({"id": "cross-parent", "expected_revisions": {"tasks.org": cross_rev}}),
            )
        ),
        REVISION_CONFLICT
    );
    assert_eq!(vault.read("tasks.org"), CROSS_PARENT);
    assert_eq!(vault.read("other.org"), CROSS_OTHER);
    assert_eq!(
        client.error_code(
            "node.delete_subtree",
            request(
                &scope,
                "del-cross-file-descendant-id",
                "node.delete_subtree",
                json!({"id": "cross-parent", "expected_revisions": {"tasks.org": cross_rev}}),
            )
        ),
        REVISION_CONFLICT
    );
    assert_eq!(vault.read("tasks.org"), CROSS_PARENT);

    let mut large =
        String::from("#+TODO: OPEN | DONE\n* OPEN Root\n:PROPERTIES:\n:ID: root\n:END:\n");
    for index in 0..21 {
        large.push_str(&format!(
            "** OPEN Child {index}\n:PROPERTIES:\n:ID: child{index}\n:END:\n"
        ));
    }
    vault.write("tasks.org", &large);
    let preview = client.result(
        "command.preview",
        json!({
            "command": "node.delete_subtree",
            "params": {"id": "root", "expected_revisions": {"tasks.org": vault.revision("tasks.org")}},
        }),
    );
    assert_eq!(preview["deleted_count"], 22, "{preview}");
    assert_eq!(preview["large"], true, "{preview}");
    assert_eq!(preview["risky"], true, "{preview}");
    assert_eq!(preview["requires_confirmation"], true, "{preview}");
    assert_eq!(preview["titles_truncated"], true, "{preview}");
    assert_eq!(vault.read("tasks.org"), large);
}
