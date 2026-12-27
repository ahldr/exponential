use std::{
    fs,
    os::unix::fs::DirBuilderExt,
    path::PathBuf,
    process::{Command, Output},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use exponential_org::FileRevision;
use serde_json::Value;
use uuid::Uuid;

static COUNTER: AtomicU64 = AtomicU64::new(0);

struct Fixture {
    root: PathBuf,
}

impl Fixture {
    fn new() -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let sequence = COUNTER.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "exp-templates-{}-{nonce}-{sequence}",
            std::process::id()
        ));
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

    fn path(&self, relative: &str) -> PathBuf {
        self.vault().join(relative)
    }

    fn write(&self, relative: &str, contents: impl AsRef<[u8]>) {
        fs::write(self.path(relative), contents).unwrap();
    }

    fn revision(&self, relative: &str) -> String {
        let bytes = fs::read(self.path(relative)).unwrap();
        FileRevision::from_bytes(&bytes).to_string()
    }

    fn validate(&self, selector: Option<&str>) -> Output {
        let mut command = Command::new(env!("CARGO_BIN_EXE_exp"));
        command
            .args(["template-validate", "--json", "--vault"])
            .arg(self.vault());
        if let Some(selector) = selector {
            command.arg(selector);
        }
        command.output().unwrap()
    }

    fn preview(&self, template: &str, file: &str, title: &str, state: Option<&str>) -> Output {
        let mut command = Command::new(env!("CARGO_BIN_EXE_exp"));
        command
            .args(["template-preview", "--json", "--vault"])
            .arg(self.vault())
            .args([template, file, title]);
        if let Some(state) = state {
            command.arg(state);
        }
        command.output().unwrap()
    }

    fn instantiate(
        &self,
        template: &str,
        file: &str,
        revision: &str,
        title: &str,
        state: Option<&str>,
    ) -> Output {
        let mut command = Command::new(env!("CARGO_BIN_EXE_exp"));
        command
            .arg("template-instantiate")
            .arg("--json")
            .arg(self.vault())
            .arg(self.root.join("locks"))
            .args([template, file, revision, title]);
        if let Some(state) = state {
            command.arg(state);
        }
        command.output().unwrap()
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn success_json(output: &Output) -> Value {
    assert!(
        output.status.success(),
        "status={:?} stdout={} stderr={}",
        output.status.code(),
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).unwrap()
}

fn error_message(output: &Output) -> (Option<i32>, String) {
    let payload: Value = serde_json::from_slice(&output.stdout).unwrap_or_default();
    (
        output.status.code(),
        payload["error"]["message"]
            .as_str()
            .unwrap_or_default()
            .to_owned(),
    )
}

fn assert_uuid_v7(value: &str) {
    let parsed =
        Uuid::parse_str(value).unwrap_or_else(|error| panic!("invalid UUID {value}: {error}"));
    assert_eq!(parsed.get_version_num(), 7, "not UUIDv7: {value}");
}

const TEMPLATES: &str = concat!(
    "#+TITLE: Templates\n",
    "\n",
    "* Weekly review template\n",
    ":PROPERTIES:\n",
    ":ID: tpl-weekly-review\n",
    ":EXP_KEY: TPL-WEEK\n",
    ":EXP_TYPE: note\n",
    ":EXP_TEMPLATE: task\n",
    ":END:\n",
    "#+BEGIN_EXAMPLE\n",
    "* TODO Weekly review :routine:\n",
    "SCHEDULED: <2026-12-28 Mon +1w> DEADLINE: <2027-01-02 Sat>\n",
    ":PROPERTIES:\n",
    ":ID: tpl-task-root\n",
    ":EFFORT: 0:45\n",
    ":EXP_ENERGY: high\n",
    ":END:\n",
    "Review body with Unicode café — 日本語.\n",
    "- [ ] Review inbox\n",
    "- [X] Archive notes\n",
    "** TODO Follow up\n",
    ":PROPERTIES:\n",
    ":ID: tpl-child\n",
    ":END:\n",
    "Depends on: [[id:tpl-task-root][plan]] and see [[id:tpl-child][child]] and [[https://example.invalid][site]].\n",
    "#+BEGIN_SRC text\n",
    "Literal [[id:not-a-link]] is preserved.\n",
    "#+END_SRC\n",
    "#+END_EXAMPLE\n",
    "\n",
    "* Launch template\n",
    ":PROPERTIES:\n",
    ":ID: tpl-launch\n",
    ":EXP_KEY: TPL-PROJECT\n",
    ":EXP_TYPE: note\n",
    ":EXP_TEMPLATE: project\n",
    ":END:\n",
    "#+BEGIN_EXAMPLE\n",
    "* Project title :project:\n",
    ":PROPERTIES:\n",
    ":ID: tpl-project-root\n",
    ":EXP_TYPE: project\n",
    ":END:\n",
    "Project brief.\n",
    "** TODO Plan\n",
    ":PROPERTIES:\n",
    ":ID: tpl-plan\n",
    ":END:\n",
    "Depends on: [[id:tpl-review][review]]\n",
    "** TODO Review\n",
    ":PROPERTIES:\n",
    ":ID: tpl-review\n",
    ":END:\n",
    "- [ ] Check launch\n",
    "#+END_EXAMPLE\n",
    "\n",
    "* Meeting note template\n",
    ":PROPERTIES:\n",
    ":ID: tpl-meeting\n",
    ":EXP_TYPE: note\n",
    ":EXP_TEMPLATE: note\n",
    ":END:\n",
    "#+BEGIN_EXAMPLE\n",
    "* Meeting notes :notes:\n",
    ":PROPERTIES:\n",
    ":ID: tpl-note-root\n",
    ":END:\n",
    "Context body — café 🚀.\n",
    "- [ ] Action item\n",
    "#+END_EXAMPLE\n",
);

const DESTINATION: &str = concat!(
    "#+TODO: INBOX TODO NEXT ACTIVE WAITING SOMEDAY | DONE CANCELLED\n",
    "#+FILETAGS: :work:\n",
    "* TODO Existing\n",
    ":PROPERTIES:\n",
    ":ID: 0190f0f0-0000-7000-8000-000000000001\n",
    ":END:\n",
    "Keep existing bytes!  \n",
);

#[test]
fn validates_templates_and_skips_template_definitions_in_the_index() {
    let fixture = Fixture::new();
    fixture.write("templates.org", TEMPLATES);
    fixture.write("tasks.org", DESTINATION);

    let report = success_json(&fixture.validate(None));
    let templates = report["data"]["templates"].as_array().unwrap();
    assert_eq!(templates.len(), 3);
    assert_eq!(templates[0]["id"], "tpl-weekly-review");
    assert_eq!(templates[0]["kind"], "task");
    assert_eq!(templates[0]["node_count"], 2);
    assert_eq!(templates[0]["link_count"], 2);
    assert_eq!(templates[1]["id"], "tpl-launch");
    assert_eq!(templates[1]["key"], "TPL-PROJECT");
    assert_eq!(templates[1]["kind"], "project");
    assert_eq!(templates[2]["kind"], "note");

    let selected = success_json(&fixture.validate(Some("TPL-PROJECT")));
    assert_eq!(selected["data"]["templates"].as_array().unwrap().len(), 1);
    assert_eq!(selected["data"]["templates"][0]["id"], "tpl-launch");

    for (command, arguments) in [
        ("list", vec!["list", "--json"]),
        (
            "search",
            vec!["search", "--json", "TEMPLATE_PAYLOAD_SECRET"],
        ),
    ] {
        let mut process = Command::new(env!("CARGO_BIN_EXE_exp"));
        process.args(&arguments).arg("--vault").arg(fixture.vault());
        let output = process.output().unwrap();
        assert!(
            output.status.success(),
            "{command} failed: {}",
            String::from_utf8_lossy(&output.stdout)
        );
        let payload: Value = serde_json::from_slice(&output.stdout).unwrap();
        if command == "list" {
            let ids: Vec<&str> = payload["data"]["nodes"]
                .as_array()
                .unwrap()
                .iter()
                .filter_map(|node| node["id"].as_str())
                .collect();
            assert_eq!(ids, vec!["0190f0f0-0000-7000-8000-000000000001"]);
            assert_eq!(payload["data"]["count"], 1);
        } else {
            assert_eq!(payload["data"]["count"], 0);
            assert!(payload["data"]["nodes"].as_array().unwrap().is_empty());
        }
    }

    let mut payload_secret = TEMPLATES.replace("Review body", "TEMPLATE_PAYLOAD_SECRET");
    payload_secret.push_str("\n* Unreferenced\n");
    fixture.write("templates.org", payload_secret);
    let output = Command::new(env!("CARGO_BIN_EXE_exp"))
        .args(["search", "--json", "TEMPLATE_PAYLOAD_SECRET", "--vault"])
        .arg(fixture.vault())
        .output()
        .unwrap();
    let payload: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(payload["data"]["count"], 0);
}

#[cfg(target_os = "macos")]
#[test]
fn instantiate_task_template_twice_with_fresh_deep_copied_subtree_and_unchanged_template() {
    let fixture = Fixture::new();
    fixture.write("templates.org", TEMPLATES);
    fixture.write("tasks.org", DESTINATION);
    let template_before = fs::read(fixture.path("templates.org")).unwrap();
    let task_before = fs::read(fixture.path("tasks.org")).unwrap();

    let first = success_json(&fixture.instantiate(
        "tpl-weekly-review",
        "tasks.org",
        &fixture.revision("tasks.org"),
        "First review",
        None,
    ));
    assert_eq!(first["data"]["template"]["kind"], "task");
    assert_eq!(first["data"]["destination"], "tasks.org");
    assert_eq!(first["data"]["state"], "TODO");
    assert_eq!(
        first["data"]["before_revision"],
        FileRevision::from_bytes(&task_before).to_string()
    );
    let created = first["data"]["created"].as_array().unwrap();
    assert_eq!(created.len(), 2);
    assert_eq!(created[0]["old_id"], "tpl-task-root");
    assert_eq!(created[1]["old_id"], "tpl-child");
    let first_id = created[0]["id"].as_str().unwrap().to_owned();
    let second_id = created[1]["id"].as_str().unwrap().to_owned();
    assert_uuid_v7(&first_id);
    assert_uuid_v7(&second_id);
    assert_ne!(first_id, second_id);
    assert_eq!(created[0]["kind"], "task");
    assert_eq!(created[1]["kind"], "task");

    let links = first["data"]["rewritten_links"].as_array().unwrap();
    assert_eq!(links.len(), 2);
    assert_eq!(links[0]["from"], "tpl-task-root");
    assert_eq!(links[0]["to"], first_id);
    assert_eq!(links[1]["from"], "tpl-child");
    assert_eq!(links[1]["to"], second_id);

    let inserted = first["data"]["edit"]["inserted"].as_str().unwrap();
    assert_eq!(first["data"]["edit"]["removed"], "");
    assert_eq!(first["data"]["edit"]["byte_start"], task_before.len());
    assert_eq!(first["data"]["edit"]["byte_end"], task_before.len());
    assert!(inserted.contains("* TODO First review :routine:\n"));
    assert!(inserted.contains("SCHEDULED: <2026-12-28 Mon +1w> DEADLINE: <2027-01-02 Sat>\n"));
    assert!(inserted.contains(":EXP_TYPE: task\n"));
    assert!(inserted.contains(":EFFORT: 0:45\n"));
    assert!(inserted.contains(":EXP_ENERGY: high\n"));
    assert!(inserted.contains("Review body with Unicode café — 日本語.\n"));
    assert!(inserted.contains("- [ ] Review inbox\n- [X] Archive notes\n"));
    assert!(inserted.contains("** TODO Follow up\n"));
    assert!(inserted.contains(&format!(":ID: {first_id}\n")));
    assert!(inserted.contains(&format!(":ID: {second_id}\n")));
    assert!(inserted.contains(&format!(
        "Depends on: [[id:{first_id}][plan]] and see [[id:{second_id}][child]] and [[https://example.invalid][site]].\n"
    )));
    assert!(inserted.contains("Literal [[id:not-a-link]] is preserved.\n"));
    assert!(!inserted.contains("tpl-task-root"));
    assert!(!inserted.contains("tpl-child"));

    let after_first = fs::read(fixture.path("tasks.org")).unwrap();
    assert_eq!(&after_first[..task_before.len()], task_before.as_slice());
    assert_eq!(
        String::from_utf8(after_first[task_before.len()..].to_vec()).unwrap(),
        inserted
    );
    assert_eq!(
        first["data"]["after_revision"],
        fixture.revision("tasks.org")
    );
    assert_eq!(
        fs::read(fixture.path("templates.org")).unwrap(),
        template_before
    );

    let second = success_json(&fixture.instantiate(
        "TPL-WEEK",
        "tasks.org",
        &fixture.revision("tasks.org"),
        "Second review",
        Some("NEXT"),
    ));
    assert_eq!(first["data"]["actor"], "exp-cli");
    assert!(first["data"]["actor_label"].is_null());
    assert_eq!(second["data"]["actor"], "exp-cli");
    assert!(second["data"]["actor_label"].is_null());

    let second_created = second["data"]["created"].as_array().unwrap();
    assert_eq!(second_created.len(), 2);
    let third_id = second_created[0]["id"].as_str().unwrap();
    let fourth_id = second_created[1]["id"].as_str().unwrap();
    assert_uuid_v7(third_id);
    assert_uuid_v7(fourth_id);
    assert_ne!(third_id, first_id);
    assert_ne!(fourth_id, second_id);
    assert_ne!(third_id, fourth_id);
    assert_eq!(second["data"]["state"], "NEXT");
    let inserted_second = second["data"]["edit"]["inserted"].as_str().unwrap();
    assert!(inserted_second.contains("* NEXT Second review :routine:\n"));

    let after_second = fs::read(fixture.path("tasks.org")).unwrap();
    assert_eq!(&after_second[..after_first.len()], after_first.as_slice());
    assert_eq!(
        fs::read(fixture.path("templates.org")).unwrap(),
        template_before
    );
    assert_eq!(
        after_second.len(),
        after_first.len() + inserted_second.len()
    );
}

#[test]
fn preview_reports_exact_bytes_and_ids_without_writing() {
    let fixture = Fixture::new();
    fixture.write("templates.org", TEMPLATES);
    fixture.write("tasks.org", DESTINATION);
    let vault_before = fs::read(fixture.path("tasks.org")).unwrap();
    let template_before = fs::read(fixture.path("templates.org")).unwrap();

    let preview = success_json(&fixture.preview("tpl-launch", "tasks.org", "Rollout", None));
    assert_eq!(fs::read(fixture.path("tasks.org")).unwrap(), vault_before);
    assert_eq!(
        fs::read(fixture.path("templates.org")).unwrap(),
        template_before
    );
    assert_eq!(preview["data"]["destination"], "tasks.org");
    assert_eq!(preview["data"]["template"]["kind"], "project");
    let created = preview["data"]["created"].as_array().unwrap();
    assert_eq!(created.len(), 3);
    for node in created {
        assert_uuid_v7(node["id"].as_str().unwrap());
    }
    let ids: Vec<&str> = created
        .iter()
        .map(|node| node["id"].as_str().unwrap())
        .collect();
    let edit = &preview["data"]["edit"];
    assert_eq!(edit["byte_start"], vault_before.len());
    assert_eq!(edit["byte_end"], vault_before.len());
    assert_eq!(edit["removed"], "");
    let inserted = edit["inserted"].as_str().unwrap();
    assert!(inserted.contains("* Rollout :project:\n"));
    assert!(inserted.contains(&format!("Depends on: [[id:{}][review]]\n", ids[2])));
    assert_eq!(
        preview["data"]["before_revision"],
        FileRevision::from_bytes(&vault_before).to_string()
    );
    let mut planned = vault_before.clone();
    planned.extend_from_slice(inserted.as_bytes());
    assert_eq!(
        preview["data"]["after_revision"],
        FileRevision::from_bytes(&planned).to_string()
    );
    assert_eq!(preview["data"]["before_bytes"], vault_before.len());
    assert_eq!(preview["data"]["after_bytes"], planned.len());
    assert_eq!(
        preview["data"]["rewritten_links"].as_array().unwrap().len(),
        1
    );
    assert!(preview["data"].get("actor").is_none());
    assert!(preview["data"].get("actor_label").is_none());
}

#[test]
fn note_template_preserves_crlf_unicode_and_unterminated_destination_bytes() {
    let fixture = Fixture::new();
    let template = concat!(
        "#+TITLE: Note templates\r\n",
        "* Meeting note template\r\n",
        ":PROPERTIES:\r\n",
        ":ID: tpl-meeting-crlf\r\n",
        ":EXP_TYPE: note\r\n",
        ":EXP_TEMPLATE: note\r\n",
        ":END:\r\n",
        "#+BEGIN_EXAMPLE\r\n",
        "* Meeting notes :notes:\r\n",
        ":PROPERTIES:\r\n",
        ":ID: tpl-note-root\r\n",
        ":END:\r\n",
        "Context body — café 🚀.\r\n",
        "- [ ] Action item\r\n",
        "#+END_EXAMPLE\r\n",
    );
    let destination = concat!(
        "#+TODO: TODO | DONE\r\n",
        "* TODO Existing\r\n",
        ":PROPERTIES:\r\n",
        ":ID: existing-id\r\n",
        ":END:\r\n",
        "existing body"
    );
    fixture.write("templates.org", template);
    fixture.write("notes.org", destination);
    let template_before = fs::read(fixture.path("templates.org")).unwrap();

    let report = if cfg!(target_os = "macos") {
        success_json(&fixture.instantiate(
            "tpl-meeting-crlf",
            "notes.org",
            &fixture.revision("notes.org"),
            "Sync — 日本語",
            None,
        ))
    } else {
        success_json(&fixture.preview("tpl-meeting-crlf", "notes.org", "Sync — 日本語", None))
    };
    let inserted = report["data"]["edit"]["inserted"].as_str().unwrap();
    assert!(inserted.starts_with("\r\n* Sync — 日本語 :notes:\r\n"));
    assert!(inserted.contains("Context body — café 🚀.\r\n"));
    assert!(inserted.contains("- [ ] Action item\r\n"));
    assert!(!inserted.contains("tpl-note-root"));
    assert!(!inserted.replace("\r\n", "").contains('\n'));
    let after = fs::read(fixture.path("notes.org")).unwrap();
    let mut expected = destination.as_bytes().to_vec();
    if cfg!(target_os = "macos") {
        expected.extend_from_slice(inserted.as_bytes());
    }
    assert_eq!(after, expected);
    assert_eq!(
        fs::read(fixture.path("templates.org")).unwrap(),
        template_before
    );
    assert_eq!(report["data"]["created"].as_array().unwrap().len(), 1);
    assert_eq!(report["data"]["created"][0]["kind"], "note");
}

#[test]
fn refuses_stale_revision_malformed_templates_and_unresolved_links_without_writing() {
    let fixture = Fixture::new();
    fixture.write("templates.org", TEMPLATES);
    fixture.write("tasks.org", DESTINATION);
    let template_before = fs::read(fixture.path("templates.org")).unwrap();
    let destination_before = fs::read(fixture.path("tasks.org")).unwrap();
    let stale = FileRevision::from_bytes(b"stale").to_string();

    let output = fixture.instantiate("tpl-weekly-review", "tasks.org", &stale, "Review", None);
    assert_eq!(error_message(&output).0, Some(5));
    assert_eq!(
        fs::read(fixture.path("tasks.org")).unwrap(),
        destination_before
    );

    let output = fixture.instantiate(
        "tpl-weekly-review",
        "tasks.org",
        &fixture.revision("tasks.org"),
        "Review",
        Some("UNDECLARED"),
    );
    let (code, message) = error_message(&output);
    assert_eq!(code, Some(3), "{message}");
    assert_eq!(
        fs::read(fixture.path("tasks.org")).unwrap(),
        destination_before
    );

    let output = fixture.instantiate(
        "tpl-launch",
        "tasks.org",
        &fixture.revision("tasks.org"),
        "Rollout",
        Some("NEXT"),
    );
    assert_eq!(error_message(&output).0, Some(3));
    assert_eq!(
        fs::read(fixture.path("tasks.org")).unwrap(),
        destination_before
    );

    let output = fixture.instantiate(
        "missing-template",
        "tasks.org",
        &fixture.revision("tasks.org"),
        "Review",
        None,
    );
    assert_eq!(error_message(&output).0, Some(3));
    assert_eq!(
        fs::read(fixture.path("tasks.org")).unwrap(),
        destination_before
    );

    let output = fixture.preview("tpl-weekly-review", "templates.org", "Review", None);
    assert_eq!(error_message(&output).0, Some(3));
    assert_eq!(
        fs::read(fixture.path("templates.org")).unwrap(),
        template_before
    );

    let bad_templates = [
        (
            "missing block",
            "* Broken\n:PROPERTIES:\n:ID: bad\n:EXP_TYPE: note\n:EXP_TEMPLATE: task\n:END:\nNo payload.\n",
        ),
        (
            "two blocks",
            "* Broken\n:PROPERTIES:\n:ID: bad\n:EXP_TYPE: note\n:EXP_TEMPLATE: task\n:END:\n#+BEGIN_EXAMPLE\n* TODO A\n#+END_EXAMPLE\n#+BEGIN_EXAMPLE\n* TODO B\n#+END_EXAMPLE\n",
        ),
        (
            "child headline",
            "* Broken\n:PROPERTIES:\n:ID: bad\n:EXP_TYPE: note\n:EXP_TEMPLATE: task\n:END:\n#+BEGIN_EXAMPLE\n* TODO A\n#+END_EXAMPLE\n** Child\n",
        ),
        (
            "unresolved link",
            "* Broken\n:PROPERTIES:\n:ID: bad\n:EXP_TYPE: note\n:EXP_TEMPLATE: task\n:END:\n#+BEGIN_EXAMPLE\n* TODO A\nSee [[id:outside]].\n#+END_EXAMPLE\n",
        ),
        (
            "duplicate payload IDs",
            "* Broken\n:PROPERTIES:\n:ID: bad\n:EXP_TYPE: note\n:EXP_TEMPLATE: task\n:END:\n#+BEGIN_EXAMPLE\n* TODO A\n:PROPERTIES:\n:ID: same\n:END:\n** TODO B\n:PROPERTIES:\n:ID: same\n:END:\n#+END_EXAMPLE\n",
        ),
        (
            "wrong root kind",
            "* Broken\n:PROPERTIES:\n:ID: bad\n:EXP_TYPE: note\n:EXP_TEMPLATE: project\n:END:\n#+BEGIN_EXAMPLE\n* TODO A\n:PROPERTIES:\n:ID: a\n:END:\n#+END_EXAMPLE\n",
        ),
        (
            "payload key",
            "* Broken\n:PROPERTIES:\n:ID: bad\n:EXP_TYPE: note\n:EXP_TEMPLATE: task\n:END:\n#+BEGIN_EXAMPLE\n* TODO A\n:PROPERTIES:\n:ID: a\n:EXP_KEY: KEY\n:END:\n#+END_EXAMPLE\n",
        ),
        (
            "payload filetags directive",
            "* Broken\n:PROPERTIES:\n:ID: bad\n:EXP_TYPE: note\n:EXP_TEMPLATE: task\n:END:\n#+BEGIN_EXAMPLE\n* TODO A\n:PROPERTIES:\n:ID: a\n:END:\n#+FILETAGS: :injected:\n#+END_EXAMPLE\n",
        ),
        (
            "payload title directive",
            "* Broken\n:PROPERTIES:\n:ID: bad\n:EXP_TYPE: note\n:EXP_TEMPLATE: task\n:END:\n#+BEGIN_EXAMPLE\n* TODO A\n#+TITLE: Injected\n#+END_EXAMPLE\n",
        ),
        (
            "external parent",
            "* Broken\n:PROPERTIES:\n:ID: bad\n:EXP_TYPE: note\n:EXP_TEMPLATE: task\n:END:\n#+BEGIN_EXAMPLE\n* TODO A\n:PROPERTIES:\n:ID: a\n:EXP_PARENT: outside\n:END:\n#+END_EXAMPLE\n",
        ),
        (
            "multiple roots",
            "* Broken\n:PROPERTIES:\n:ID: bad\n:EXP_TYPE: note\n:EXP_TEMPLATE: task\n:END:\n#+BEGIN_EXAMPLE\n* TODO A\n* TODO B\n#+END_EXAMPLE\n",
        ),
        (
            "terminal root keyword",
            "* Broken\n:PROPERTIES:\n:ID: bad\n:EXP_TYPE: note\n:EXP_TEMPLATE: task\n:END:\n#+BEGIN_EXAMPLE\n* DONE A\n#+END_EXAMPLE\n",
        ),
        (
            "malformed template property",
            "* Broken\n:PROPERTIES:\n:ID: bad\n:EXP_TYPE: note\n:EXP_TEMPLATE: other\n:END:\n#+BEGIN_EXAMPLE\n* TODO A\n#+END_EXAMPLE\n",
        ),
    ];
    for (label, source) in bad_templates {
        fixture.write("templates.org", source);
        let output = fixture.validate(Some("bad"));
        let (code, message) = error_message(&output);
        assert_eq!(code, Some(3), "{label}: {message}");
        assert!(message.contains("templates.org:"), "{label}: {message}");
        let output = fixture.instantiate(
            "bad",
            "tasks.org",
            &fixture.revision("tasks.org"),
            "Review",
            None,
        );
        assert_eq!(error_message(&output).0, Some(3), "{label}");
        assert_eq!(
            fs::read(fixture.path("tasks.org")).unwrap(),
            destination_before,
            "{label}"
        );
    }
    assert_eq!(
        fs::read(fixture.path("templates.org")).unwrap(),
        bad_templates.last().unwrap().1.as_bytes()
    );
    fixture.write("templates.org", template_before.as_slice());

    let malformed_destination = "text\n# Local Variables:\n# eval: never\n# End:\n";
    fixture.write("broken.org", malformed_destination);
    let output = fixture.preview("tpl-meeting", "broken.org", "Note", None);
    let (code, message) = error_message(&output);
    assert_eq!(code, Some(3), "{message}");
    assert!(message.contains("Local Variables"), "{message}");
    assert_eq!(
        fs::read(fixture.path("broken.org")).unwrap(),
        malformed_destination.as_bytes()
    );
}

#[test]
fn refuses_ambiguous_template_selectors() {
    let fixture = Fixture::new();
    let source = concat!(
        "* First\n:PROPERTIES:\n:ID: duplicated-selector\n:EXP_TYPE: note\n:EXP_TEMPLATE: note\n:END:\n",
        "#+BEGIN_EXAMPLE\n* First note\n#+END_EXAMPLE\n",
        "* Second\n:PROPERTIES:\n:ID: other-id\n:EXP_KEY: duplicated-selector\n:EXP_TYPE: note\n:EXP_TEMPLATE: note\n:END:\n",
        "#+BEGIN_EXAMPLE\n* Second note\n#+END_EXAMPLE\n",
    );
    fixture.write("templates.org", source);
    fixture.write("tasks.org", DESTINATION);
    let before = fs::read(fixture.path("tasks.org")).unwrap();

    assert_eq!(
        success_json(&fixture.validate(None))["data"]["templates"]
            .as_array()
            .unwrap()
            .len(),
        2
    );
    let output = fixture.validate(Some("duplicated-selector"));
    let (code, message) = error_message(&output);
    assert_eq!(code, Some(3), "{message}");
    assert!(message.contains("ambiguous"), "{message}");
    let output = fixture.instantiate(
        "duplicated-selector",
        "tasks.org",
        &fixture.revision("tasks.org"),
        "Note",
        None,
    );
    assert_eq!(error_message(&output).0, Some(3));
    assert_eq!(fs::read(fixture.path("tasks.org")).unwrap(), before);
}

#[test]
fn task_override_requires_declared_active_state_and_project_workflows_match() {
    let fixture = Fixture::new();
    fixture.write("templates.org", TEMPLATES);
    fixture.write(
        "flow.org",
        "#+TODO: TODO NEXT | DONE\n* TODO Existing\n:PROPERTIES:\n:ID: flow-existing\n:END:\n",
    );
    let report = success_json(&fixture.preview("tpl-weekly-review", "flow.org", "Review", None));
    assert_eq!(report["data"]["state"], "TODO");
    assert!(
        report["data"]["edit"]["inserted"]
            .as_str()
            .unwrap()
            .starts_with("* TODO Review :routine:\n")
    );

    let report = success_json(&fixture.preview(
        "tpl-weekly-review",
        "flow.org",
        "Next review",
        Some("NEXT"),
    ));
    assert_eq!(report["data"]["state"], "NEXT");
    assert!(
        report["data"]["edit"]["inserted"]
            .as_str()
            .unwrap()
            .starts_with("* NEXT Next review :routine:\n")
    );
    assert_eq!(report["data"]["created"].as_array().unwrap().len(), 2);

    fixture.write(
        "narrow.org",
        "#+TODO: OPEN | SHIPPED\n* OPEN Existing\n:PROPERTIES:\n:ID: narrow-existing\n:END:\n",
    );
    let narrow_before = fs::read(fixture.path("narrow.org")).unwrap();
    let output = fixture.instantiate(
        "tpl-weekly-review",
        "narrow.org",
        &fixture.revision("narrow.org"),
        "Review",
        Some("OPEN"),
    );
    let (code, message) = error_message(&output);
    assert_eq!(code, Some(3), "{message}");
    assert!(message.contains("TODO"), "{message}");
    assert_eq!(fs::read(fixture.path("narrow.org")).unwrap(), narrow_before);
}

#[test]
fn custom_workflow_payload_preamble_and_nonliteral_block_links_work_end_to_end() {
    let fixture = Fixture::new();
    let templates = concat!(
        "#+TITLE: Custom workflow templates\n",
        "* Custom flow\n",
        ":PROPERTIES:\n",
        ":ID: tpl-custom-flow\n",
        ":EXP_TYPE: note\n",
        ":EXP_TEMPLATE: task\n",
        ":END:\n",
        "#+BEGIN_EXAMPLE\n",
        "#+TODO: OPEN NEXT | DONE\n",
        "* OPEN Custom task\n",
        ":PROPERTIES:\n",
        ":ID: custom-root\n",
        ":END:\n",
        "#+BEGIN_QUOTE\n",
        "Quote [[id:custom-child][child]]\n",
        "#+END_QUOTE\n",
        "#+BEGIN_CENTER\n",
        "Center [[id:custom-root][root]]\n",
        "#+END_CENTER\n",
        "#+BEGIN_SPECIAL\n",
        "Special [[id:custom-child][special]]\n",
        "#+END_SPECIAL\n",
        "#+BEGIN_QUOTE\n",
        "#+BEGIN_CENTER\n",
        "Nested [[id:custom-root][nested]]\n",
        "#+END_CENTER\n",
        "#+END_QUOTE\n",
        "#+BEGIN_SRC text\n",
        "Literal [[id:custom-unknown]]\n",
        "#+END_SRC\n",
        "** OPEN Child\n",
        ":PROPERTIES:\n",
        ":ID: custom-child\n",
        ":END:\n",
        "#+END_EXAMPLE\n",
    );
    let destination = concat!(
        "#+TODO: OPEN NEXT | DONE\n",
        "#+FILETAGS: :existing:\n",
        "* OPEN Existing\n",
        ":PROPERTIES:\n",
        ":ID: custom-existing\n",
        ":END:\n",
        "existing bytes\n",
    );
    fixture.write("templates.org", templates);
    fixture.write("flow.org", destination);
    let template_before = fs::read(fixture.path("templates.org")).unwrap();
    let destination_before = fs::read(fixture.path("flow.org")).unwrap();

    let validated = success_json(&fixture.validate(Some("tpl-custom-flow")));
    assert_eq!(validated["data"]["templates"][0]["node_count"], 2);
    assert_eq!(validated["data"]["templates"][0]["link_count"], 4);

    let preview = success_json(&fixture.preview("tpl-custom-flow", "flow.org", "Renamed", None));
    assert_eq!(
        fs::read(fixture.path("flow.org")).unwrap(),
        destination_before
    );
    assert_eq!(
        fs::read(fixture.path("templates.org")).unwrap(),
        template_before
    );
    let preview_created = preview["data"]["created"].as_array().unwrap();
    assert_eq!(preview_created.len(), 2);
    let root_id = preview_created[0]["id"].as_str().unwrap();
    let child_id = preview_created[1]["id"].as_str().unwrap();
    assert_uuid_v7(root_id);
    assert_uuid_v7(child_id);
    let preview_inserted = preview["data"]["edit"]["inserted"].as_str().unwrap();
    assert!(preview_inserted.starts_with("* OPEN Renamed\n"));
    assert!(!preview_inserted.contains("#+TODO"));
    assert!(preview_inserted.contains(&format!("Quote [[id:{child_id}][child]]")));
    assert!(preview_inserted.contains(&format!("Center [[id:{root_id}][root]]")));
    assert!(preview_inserted.contains(&format!("Special [[id:{child_id}][special]]")));
    assert!(preview_inserted.contains(&format!("Nested [[id:{root_id}][nested]]")));
    assert!(preview_inserted.contains("Literal [[id:custom-unknown]]"));
    assert_eq!(
        preview["data"]["rewritten_links"].as_array().unwrap().len(),
        4
    );

    if !cfg!(target_os = "macos") {
        return;
    }
    let instantiated = success_json(&fixture.instantiate(
        "tpl-custom-flow",
        "flow.org",
        &fixture.revision("flow.org"),
        "Renamed",
        Some("NEXT"),
    ));
    let created = instantiated["data"]["created"].as_array().unwrap();
    let root_id = created[0]["id"].as_str().unwrap();
    let child_id = created[1]["id"].as_str().unwrap();
    let inserted = instantiated["data"]["edit"]["inserted"].as_str().unwrap();
    assert!(inserted.starts_with("* NEXT Renamed\n"));
    assert!(!inserted.contains("#+TODO"));
    assert!(inserted.contains(&format!("Quote [[id:{child_id}][child]]")));
    assert!(inserted.contains(&format!("Center [[id:{root_id}][root]]")));
    assert!(inserted.contains(&format!("Special [[id:{child_id}][special]]")));
    assert!(inserted.contains(&format!("Nested [[id:{root_id}][nested]]")));
    assert!(inserted.contains("Literal [[id:custom-unknown]]"));
    let after = fs::read(fixture.path("flow.org")).unwrap();
    let mut expected = destination.as_bytes().to_vec();
    expected.extend_from_slice(inserted.as_bytes());
    assert_eq!(after, expected);
    assert_eq!(
        fs::read(fixture.path("templates.org")).unwrap(),
        template_before
    );
    assert_eq!(
        String::from_utf8(after).unwrap().matches("#+TODO:").count(),
        1
    );
}

#[test]
fn refuses_file_metadata_directives_in_payload_body_without_writing() {
    for directive in ["#+FILETAGS: :injected:", "#+TITLE: Injected"] {
        let fixture = Fixture::new();
        let templates = format!(
            "* Directive\n:PROPERTIES:\n:ID: tpl-directive\n:EXP_TYPE: note\n:EXP_TEMPLATE: task\n:END:\n#+BEGIN_EXAMPLE\n* TODO Safe\n:PROPERTIES:\n:ID: safe\n:END:\nBody\n{directive}\n#+END_EXAMPLE\n"
        );
        fixture.write("templates.org", templates.as_bytes());
        fixture.write("tasks.org", DESTINATION);
        let template_before = fs::read(fixture.path("templates.org")).unwrap();
        let destination_before = fs::read(fixture.path("tasks.org")).unwrap();

        for output in [
            fixture.validate(Some("tpl-directive")),
            fixture.preview("tpl-directive", "tasks.org", "Safe task", None),
            fixture.instantiate(
                "tpl-directive",
                "tasks.org",
                &fixture.revision("tasks.org"),
                "Safe task",
                None,
            ),
        ] {
            let (code, message) = error_message(&output);
            assert_eq!(code, Some(3), "{directive}: {message}");
            assert!(
                message.contains("unsupported file directive"),
                "{directive}: {message}"
            );
        }
        assert_eq!(
            fs::read(fixture.path("templates.org")).unwrap(),
            template_before
        );
        assert_eq!(
            fs::read(fixture.path("tasks.org")).unwrap(),
            destination_before
        );
    }
}
