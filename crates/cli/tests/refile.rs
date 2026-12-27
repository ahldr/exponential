use std::{
    fs,
    os::unix::fs::DirBuilderExt,
    path::PathBuf,
    process::Command,
    sync::atomic::{AtomicUsize, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use exponential_org::FileRevision;

const SIMPLE: &str = concat!(
    "* TODO Move\n:PROPERTIES:\n:ID: task\n:END:\n",
    "** Child\n:PROPERTIES:\n:ID: child\n:END:\n",
    "* Destination\n:PROPERTIES:\n:ID: destination\n:END:\n",
);

struct Vault(PathBuf);

impl Vault {
    fn new() -> Self {
        static NEXT: AtomicUsize = AtomicUsize::new(0);
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let seq = NEXT.fetch_add(1, Ordering::Relaxed);
        let root =
            std::env::temp_dir().join(format!("exp-refile-{}-{nonce}-{seq}", std::process::id()));
        fs::create_dir(&root).unwrap();
        fs::create_dir(root.join("vault")).unwrap();
        fs::DirBuilder::new()
            .mode(0o700)
            .create(root.join("locks"))
            .unwrap();
        Self(root)
    }

    fn tasks(&self) -> PathBuf {
        self.0.join("vault/tasks.org")
    }

    fn refile(&self, source: &str, expected: &str, parent: &str) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_exp"));
        command
            .arg("refile")
            .arg(self.0.join("vault"))
            .arg(self.0.join("locks"))
            .args([source, expected, parent, "--json"]);
        command
    }

    fn move_to(&self, source_rev: &str, parent: &str, destination_rev: &str) -> Command {
        let mut command = Command::new(env!("CARGO_BIN_EXE_exp"));
        command
            .arg("move")
            .arg(self.0.join("vault"))
            .arg(self.0.join("locks"))
            .args(["task", source_rev, parent, destination_rev, "--json"]);
        command
    }

    fn reject(&self, before: &str, expected: &str, parent: &str, status: i32, message: &str) {
        fs::write(self.tasks(), before).unwrap();
        let output = self.refile("task", expected, parent).output().unwrap();
        assert_eq!(output.status.code(), Some(status), "{output:?}");
        assert!(
            String::from_utf8_lossy(&output.stdout).contains(message),
            "{output:?}"
        );
        assert_eq!(fs::read(self.tasks()).unwrap(), before.as_bytes());
    }
}

impl Drop for Vault {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

fn revision(source: &str) -> String {
    FileRevision::from_bytes(source.as_bytes()).to_string()
}

#[cfg(target_os = "macos")]
#[test]
fn refile_preserves_exact_bytes_and_rebuilt_descendant_meaning() {
    use exponential_index::Index;
    use exponential_org::parse;
    use serde_json::Value;

    const FROM: &str = concat!(
        "#+TITLE: Project\r\n#+TODO: OPEN | CLOSED\r\n#+FILETAGS: :vault:\r\n",
        "* From :ARCHIVE:\r\n:PROPERTIES:\r\n:ID: from\r\n:EXP_ENERGY: low\r\n:DIR: assets\r\n:END:\r\n",
    );
    const TO: &str = concat!(
        "* Group\r\n",
        "** To :ARCHIVE:\r\n:PROPERTIES:\r\n:ID: destination\r\n:EXP_KEY: TO\r\n:EXP_ENERGY: low\r\n:DIR: assets\r\n:END:\r\n",
        "*** Existing\r\n",
    );
    const BODY: &str = concat!(
        " OPEN Ship :local:\r\n:PROPERTIES:\r\n:ID: task\r\n:EXP_KEY: SHIP\r\n:END:\r\n",
        "#+BEGIN_SRC text\r\n*** Not a headline\r\n#+END_SRC\r\n",
        ":CUSTOM:\r\nraw  \r\n:END:\r\n",
    );
    const CHILD: &str = concat!(
        " OPEN Subtask\r\n:PROPERTIES:\r\n:ID: child\r\n:END:\r\n",
        "[[attachment:plan.txt]] [[id:task][Ship]]\r\n",
    );
    const AFTER: &str = "* Untouched  \r\nkeep me without trailing newline";

    let vault = Vault::new();
    let path = vault.tasks();
    let before = format!("{FROM}**{BODY}***{CHILD}**** Anonymous\r\n{TO}{AFTER}");
    let expected = format!("{FROM}{TO}***{BODY}****{CHILD}***** Anonymous\r\n{AFTER}");
    fs::write(&path, &before).unwrap();
    let output = vault
        .refile("SHIP", &revision(&before), "TO")
        .output()
        .unwrap();
    assert!(output.status.success(), "{output:?}");
    let report: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(report["command"], "refile");
    assert_eq!(report["data"]["id"], "task");
    assert_eq!(report["data"]["revision"], revision(&expected));

    let actual = fs::read_to_string(path).unwrap();
    assert_eq!(actual, expected);
    let doc = parse(&actual);
    let anonymous = doc
        .headlines
        .iter()
        .find(|h| h.title.as_str() == "Anonymous")
        .unwrap();
    assert_eq!(
        doc.headlines[anonymous.parent.unwrap()].title.as_str(),
        "Subtask"
    );
    for (source, parent) in [(&before, "from"), (&actual, "destination")] {
        let index = Index::from_files([("tasks.org", source.as_str())]).unwrap();
        for (id, parent) in [("task", parent), ("child", "task")] {
            let nodes = index.nodes_by_id(id).unwrap();
            let [node] = nodes.as_slice() else {
                panic!("expected unique {id}")
            };
            assert_eq!(node.parent_id.as_deref(), Some(parent));
            assert_eq!(node.tags, ["vault", "ARCHIVE", "local"]);
            assert_eq!(node.energy.as_deref(), Some("low"));
            assert_eq!(node.keyword.as_deref(), Some("OPEN"));
        }
        let links = index.backlinks("task").unwrap();
        assert_eq!(links.len(), 1);
        assert_eq!(links[0].source_node_id.as_deref(), Some("child"));
        let attachments = index.attachments_of("child").unwrap();
        assert_eq!(attachments.len(), 1);
        assert_eq!(attachments[0].attach_dir.as_deref(), Some("assets"));
        assert_eq!(attachments[0].target, "plan.txt");
    }
}

#[test]
fn refuses_changed_or_unprovable_inheritance_before_writing() {
    let vault = Vault::new();
    for (from_tags, from_props, dest_tags, dest_props, prefix, message) in [
        (" :ARCHIVE:", "", " :focus:", "", "", "inherited tags"),
        (
            "",
            ":EXP_ENERGY: low\n",
            "",
            ":EXP_ENERGY: high\n",
            "",
            "inherited EXP_ENERGY",
        ),
        (
            "",
            ":DIR: old\n",
            "",
            ":ATTACH_DIR: new\n",
            "",
            "inherited attachment directory",
        ),
        (
            "",
            ":CATEGORY: Personal\n",
            "",
            "",
            "",
            "property not supported",
        ),
        (
            "",
            "",
            "",
            "",
            "#+PROPERTY: CATEGORY Work\n",
            "directive not supported",
        ),
        (
            "",
            "",
            "",
            "",
            "#+FILETAGS: not-a-tag-group\n",
            "malformed #+FILETAGS",
        ),
        (
            "",
            "",
            "",
            "",
            "# -*- mode: org -*-\n",
            "file-local settings",
        ),
        ("", ":EXP_PARENT: external\n", "", "", "", "EXP_PARENT"),
        ("", ":DIR+: old\n", "", "", "", "additive"),
    ] {
        let source = format!(
            "{prefix}* From{from_tags}\n:PROPERTIES:\n:ID: from\n{from_props}:END:\n\
             ** TODO Move\n:PROPERTIES:\n:ID: task\n:END:\n\
             *** Child\n[[attachment:plan.txt]]\n\
             * Destination{dest_tags}\n:PROPERTIES:\n:ID: destination\n{dest_props}:END:\n"
        );
        vault.reject(&source, &revision(&source), "destination", 3, message);
    }
    let unclosed = format!("{SIMPLE}#+BEGIN_SRC text\n");
    vault.reject(
        &unclosed,
        &revision(&unclosed),
        "destination",
        3,
        "unclosed Org structure",
    );
    let descendant = SIMPLE.replace(":ID: child\n", ":ID: child\n:EXP_PARENT: external\n");
    vault.reject(
        &descendant,
        &revision(&descendant),
        "destination",
        3,
        "EXP_PARENT",
    );
}

#[test]
fn refuses_stale_pending_ambiguous_cross_file_and_cyclic_refiles() {
    let vault = Vault::new();
    let expected = revision(SIMPLE);
    for parent in ["task", "child"] {
        vault.reject(SIMPLE, &expected, parent, 3, "self or a descendant");
    }
    let file_node = format!(":PROPERTIES:\n:ID: file-node\n:END:\n{SIMPLE}");
    let file_rev = revision(&file_node);
    vault.reject(&file_node, &file_rev, "file-node", 3, "not file nodes");
    let output = vault
        .refile("file-node", &file_rev, "destination")
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(3), "{output:?}");
    assert!(
        String::from_utf8_lossy(&output.stdout).contains("not file nodes"),
        "{output:?}"
    );
    assert_eq!(fs::read(vault.tasks()).unwrap(), file_node.as_bytes());
    let external_edit = SIMPLE.replace("Move", "Edited elsewhere");
    vault.reject(&external_edit, &expected, "destination", 5, "changed");
    for name in ["move.journal", "move.journal.staging"] {
        let journal = vault.0.join("locks").join(name);
        fs::write(&journal, b"retain").unwrap();
        vault.reject(SIMPLE, &expected, "destination", 5, "pending");
        assert_eq!(fs::read(&journal).unwrap(), b"retain");
        fs::remove_file(journal).unwrap();
    }
    let other_path = vault.0.join("vault/other.org");
    let other = "* Other\n:PROPERTIES:\n:ID: other\n:END:\n";
    fs::write(&other_path, other).unwrap();
    vault.reject(SIMPLE, &expected, "other", 3, "same file");
    assert_eq!(fs::read_to_string(&other_path).unwrap(), other);
    let duplicate = other.replace(":ID: other", ":ID: child");
    fs::write(&other_path, &duplicate).unwrap();
    vault.reject(
        SIMPLE,
        &expected,
        "destination",
        3,
        "ambiguous refile ID: child",
    );
    assert_eq!(fs::read_to_string(other_path).unwrap(), duplicate);
    let conflict_path = vault
        .0
        .join("vault/tasks.sync-conflict-20261222-120000-ABCDEFG.org");
    let conflict = concat!(
        "* TODO Conflict\n:PROPERTIES:\n:ID: conflict-task\n:END:\n",
        "* Target\n:PROPERTIES:\n:ID: conflict-dest\n:END:\n",
    );
    fs::write(&conflict_path, conflict).unwrap();
    let output = vault
        .refile("conflict-task", &revision(conflict), "conflict-dest")
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(3), "{output:?}");
    assert!(
        String::from_utf8_lossy(&output.stdout).contains("Syncthing conflict copy"),
        "{output:?}"
    );
    assert_eq!(fs::read_to_string(&conflict_path).unwrap(), conflict);
}

#[cfg(target_os = "macos")]
#[test]
fn metadata_refusal_and_committed_output_failure_are_distinct() {
    use std::{
        os::{fd::OwnedFd, unix::net::UnixStream},
        process::Stdio,
    };

    let vault = Vault::new();
    let expected = revision(SIMPLE);
    fs::write(vault.tasks(), SIMPLE).unwrap();
    let link = vault.0.join("hard-link");
    fs::hard_link(vault.tasks(), &link).unwrap();
    let result = vault
        .refile("task", &expected, "destination")
        .output()
        .unwrap();
    assert_eq!(result.status.code(), Some(4), "{result:?}");
    assert!(String::from_utf8_lossy(&result.stdout).contains("multiple hard links"));
    assert_eq!(fs::read_to_string(vault.tasks()).unwrap(), SIMPLE);
    assert_eq!(fs::read_to_string(&link).unwrap(), SIMPLE);
    fs::remove_file(link).unwrap();

    let (writer, reader) = UnixStream::pair().unwrap();
    drop(reader);
    let result = vault
        .refile("task", &expected, "destination")
        .stdout(Stdio::from(OwnedFd::from(writer)))
        .output()
        .unwrap();
    assert_eq!(result.status.code(), Some(4), "{result:?}");
    let after = concat!(
        "* Destination\n:PROPERTIES:\n:ID: destination\n:END:\n",
        "** TODO Move\n:PROPERTIES:\n:ID: task\n:END:\n",
        "*** Child\n:PROPERTIES:\n:ID: child\n:END:\n",
    );
    assert_eq!(fs::read_to_string(vault.tasks()).unwrap(), after);
    let stderr = String::from_utf8(result.stderr).unwrap();
    assert!(stderr.contains("mutation committed"));
    assert!(stderr.contains(&revision(after)));
    assert!(stderr.contains("inspect before retrying"));
}

const MOVE_SOURCE: &str = concat!(
    "#+FILETAGS: :focus:\r\n",
    "* TODO Move\r\n:PROPERTIES:\r\n:ID: task\r\n:END:\r\n",
    "#+BEGIN_SRC text\r\n* Opaque  \r\n#+END_SRC\r\n",
    "** Child\r\n:PROPERTIES:\r\n:ID: child\r\n:END:\r\n",
    "[[id:task][Move]]\r\n",
    "* Untouched  \r\nOriginal end",
);
const MOVE_DESTINATION: &str = concat!(
    "# destination\r\n",
    "* Destination\r\n:PROPERTIES:\r\n:ID: parent\r\n:EXP_KEY: DEST\r\n:END:\r\n",
    "** Existing\r\n",
);

#[test]
fn cross_file_move_requires_unique_headlines_and_both_current_revisions() {
    let vault = Vault::new();
    let destination = vault.0.join("vault/dest.org");
    let journal = vault.0.join("locks/move.journal");
    let staged = journal.with_file_name("move.journal.staging");
    fs::write(vault.tasks(), MOVE_SOURCE).unwrap();
    let source_rev = revision(MOVE_SOURCE);
    let dest_rev = revision(MOVE_DESTINATION);
    let duplicate = MOVE_DESTINATION.replace(":ID: parent", ":ID: child");
    let local_settings = format!("# -*- mode: org -*-\r\n{MOVE_DESTINATION}");
    for (before, src, dest, parent, status, message) in [
        (
            MOVE_DESTINATION,
            "stale",
            dest_rev.as_str(),
            "DEST",
            5,
            "tasks.org changed",
        ),
        (
            MOVE_DESTINATION,
            source_rev.as_str(),
            "stale",
            "DEST",
            5,
            "dest.org changed",
        ),
        (
            MOVE_DESTINATION,
            source_rev.as_str(),
            source_rev.as_str(),
            "child",
            3,
            "use refile",
        ),
        (
            duplicate.as_str(),
            source_rev.as_str(),
            revision(&duplicate).as_str(),
            "DEST",
            3,
            "ambiguous refile ID: child",
        ),
        (
            local_settings.as_str(),
            source_rev.as_str(),
            revision(&local_settings).as_str(),
            "DEST",
            3,
            "file-local settings",
        ),
    ] {
        fs::write(&destination, before).unwrap();
        let output = vault.move_to(src, parent, dest).output().unwrap();
        assert_eq!(output.status.code(), Some(status), "{output:?}");
        assert!(
            String::from_utf8_lossy(&output.stdout).contains(message),
            "{output:?}"
        );
        assert_eq!(fs::read(vault.tasks()).unwrap(), MOVE_SOURCE.as_bytes());
        assert_eq!(fs::read(&destination).unwrap(), before.as_bytes());
        assert!(!journal.exists());
        assert!(!staged.exists());
    }
}

#[cfg(not(target_os = "macos"))]
#[test]
fn unsupported_metadata_guard_cannot_publish_new_move() {
    let vault = Vault::new();
    let destination = vault.0.join("vault/dest.org");
    let locks = vault.0.join("locks");
    fs::write(vault.tasks(), MOVE_SOURCE).unwrap();
    fs::write(&destination, MOVE_DESTINATION).unwrap();
    let output = vault
        .move_to(&revision(MOVE_SOURCE), "DEST", &revision(MOVE_DESTINATION))
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(4), "{output:?}");
    assert!(
        String::from_utf8_lossy(&output.stdout).contains("metadata-safe replacement"),
        "{output:?}"
    );
    assert_eq!(fs::read(vault.tasks()).unwrap(), MOVE_SOURCE.as_bytes());
    assert_eq!(fs::read(&destination).unwrap(), MOVE_DESTINATION.as_bytes());
    assert!(!locks.join("move.journal").exists());
    assert!(!locks.join("move.journal.staging").exists());
    assert!(!locks.join("move-coordinator").exists());
}

#[cfg(target_os = "macos")]
#[test]
fn cross_file_move_preserves_bytes_and_metadata_and_retains_journal() {
    use std::os::unix::fs::PermissionsExt;

    use exponential_index::Index;
    use serde_json::Value;

    let vault = Vault::new();
    let source = vault.tasks();
    let destination = vault.0.join("vault/dest.org");
    let locks = vault.0.join("locks");
    fs::write(&source, MOVE_SOURCE).unwrap();
    fs::write(&destination, MOVE_DESTINATION).unwrap();
    let invoke = || vault.move_to(&revision(MOVE_SOURCE), "DEST", &revision(MOVE_DESTINATION));
    let hard_link = vault.0.join("keep-destination");
    fs::hard_link(&destination, &hard_link).unwrap();
    let refused = invoke().output().unwrap();
    assert_eq!(refused.status.code(), Some(4), "{refused:?}");
    assert!(String::from_utf8_lossy(&refused.stdout).contains("multiple hard links"));
    assert_eq!(fs::read(&source).unwrap(), MOVE_SOURCE.as_bytes());
    assert_eq!(fs::read(&hard_link).unwrap(), MOVE_DESTINATION.as_bytes());
    assert!(!locks.join("move.journal").exists());
    fs::remove_file(hard_link).unwrap();

    let paths = [&source, &destination];
    for (path, mode) in paths.into_iter().zip([0o640, 0o600]) {
        fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
    }
    let metadata = |path| {
        let m = fs::metadata(path).unwrap();
        (m.permissions().mode(), m.created().unwrap())
    };
    let before = paths.map(metadata);
    let output = invoke().output().unwrap();
    assert!(output.status.success(), "{output:?}");
    assert_eq!(paths.map(metadata), before);
    let expected_source = "#+FILETAGS: :focus:\r\n* Untouched  \r\nOriginal end";
    let expected_destination = format!(
        "{MOVE_DESTINATION}** TODO Move :focus:\r\n:PROPERTIES:\r\n:ID: task\r\n:END:\r\n\
         #+BEGIN_SRC text\r\n* Opaque  \r\n#+END_SRC\r\n\
         *** Child\r\n:PROPERTIES:\r\n:ID: child\r\n:END:\r\n[[id:task][Move]]\r\n"
    );
    let actual_source = fs::read_to_string(source).unwrap();
    let actual_destination = fs::read_to_string(destination).unwrap();
    assert_eq!(actual_source, expected_source);
    assert_eq!(actual_destination, expected_destination);
    let report: Value = serde_json::from_slice(&output.stdout).unwrap();
    assert_eq!(report["command"], "move");
    assert_eq!(
        report["data"],
        serde_json::json!({
            "id": "task",
            "source_path": "tasks.org",
            "source_revision": revision(expected_source),
            "destination_path": "dest.org",
            "destination_revision": revision(&expected_destination),
            "journal_retained": true,
            "actor": "exp-cli",
            "actor_label": null
        })
    );
    assert!(
        fs::read(locks.join("move.journal"))
            .unwrap()
            .starts_with(b"EXPMOVE3")
    );
    let index = Index::from_files([
        ("tasks.org", actual_source.as_str()),
        ("dest.org", actual_destination.as_str()),
    ])
    .unwrap();
    let moved = index.nodes_by_id("task").unwrap();
    assert_eq!(moved.len(), 1);
    assert_eq!(moved[0].parent_id.as_deref(), Some("parent"));
    assert_eq!(moved[0].tags, ["focus"]);
    let backlinks = index.backlinks("task").unwrap();
    assert_eq!(backlinks.len(), 1);
    assert_eq!(backlinks[0].source_node_id.as_deref(), Some("child"));

    let journal = locks.join("move.journal");
    let journal_bytes = fs::read(&journal).unwrap();
    let recovery = Command::new(env!("CARGO_BIN_EXE_exp"))
        .arg("move-recover")
        .arg(&locks)
        .output()
        .unwrap();
    assert!(recovery.status.success(), "{recovery:?}");
    assert_eq!(fs::read(&journal).unwrap(), journal_bytes);
    let acknowledgement = Command::new(env!("CARGO_BIN_EXE_exp"))
        .arg("move-ack")
        .arg(locks)
        .args([
            FileRevision::from_bytes(&journal_bytes).to_string(),
            revision(expected_source),
            revision(&expected_destination),
        ])
        .output()
        .unwrap();
    assert!(acknowledgement.status.success(), "{acknowledgement:?}");
    assert!(!journal.exists());
}

#[test]
fn cross_file_move_refuses_external_parent_cycle_without_writing() {
    let vault = Vault::new();
    let source_before = "* TODO Move\n:PROPERTIES:\n:ID: task\n:END:\n";
    let dest_before =
        "* TODO Parent candidate\n:PROPERTIES:\n:ID: parent\n:EXP_PARENT: task\n:END:\n";
    fs::write(vault.tasks(), source_before).unwrap();
    let destination = vault.0.join("vault/dest.org");
    fs::write(&destination, dest_before).unwrap();
    let output = vault
        .move_to(&revision(source_before), "parent", &revision(dest_before))
        .output()
        .unwrap();
    assert_eq!(output.status.code(), Some(3), "{output:?}");
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(stdout.contains("ParentCycle"), "{output:?}");
    assert_eq!(fs::read_to_string(vault.tasks()).unwrap(), source_before);
    assert_eq!(fs::read_to_string(destination).unwrap(), dest_before);
    assert!(!vault.0.join("locks/move.journal").exists());
    assert!(!vault.0.join("locks/move.journal.staging").exists());
}
