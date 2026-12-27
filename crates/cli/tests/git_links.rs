#![cfg(unix)]

use std::{
    collections::BTreeMap,
    fs,
    io::{BufRead, BufReader, Write},
    os::unix::fs::{DirBuilderExt, PermissionsExt},
    path::{Path, PathBuf},
    process::{Child, ChildStdin, ChildStdout, Command, Output, Stdio},
    sync::atomic::{AtomicU64, Ordering},
    time::{SystemTime, UNIX_EPOCH},
};

use serde_json::{Value, json};

static COUNTER: AtomicU64 = AtomicU64::new(0);

type TreeSnapshot = BTreeMap<PathBuf, Vec<u8>>;
type Snapshot = (TreeSnapshot, TreeSnapshot);

fn git_command() -> Command {
    let mut command = Command::new("git");
    command.args(["-c", "maintenance.auto=false", "-c", "gc.auto=0"]);
    command
}

struct Fixture {
    root: PathBuf,
    vault: PathBuf,
    repo: PathBuf,
    cache_dir: PathBuf,
}

impl Fixture {
    fn new(label: &str) -> Self {
        let nonce = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
        let root = std::env::temp_dir().join(format!(
            "exp-git-links-{label}-{}-{nonce}-{seq}",
            std::process::id()
        ));
        let vault = root.join("vault");
        let repo = root.join("repo");
        let cache_dir = root.join("cache");
        fs::create_dir_all(&vault).unwrap();
        fs::create_dir_all(&repo).unwrap();
        fs::create_dir_all(&cache_dir).unwrap();
        Self {
            root,
            vault,
            repo,
            cache_dir,
        }
    }

    fn write_org(&self, name: &str, content: &str) {
        fs::write(self.vault.join(name), content).unwrap();
    }

    fn git(&self, args: &[&str]) -> Output {
        git_command()
            .arg("-C")
            .arg(&self.repo)
            .args(args)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .output()
            .unwrap()
    }

    fn git_ok(&self, args: &[&str]) -> String {
        let output = self.git(args);
        assert!(
            output.status.success(),
            "git {args:?} failed: stdout={}, stderr={}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        String::from_utf8_lossy(&output.stdout).into_owned()
    }

    fn git_stdin(&self, args: &[&str], input: &[u8]) -> Output {
        let mut child = git_command()
            .arg("-C")
            .arg(&self.repo)
            .args(args)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .unwrap();
        child.stdin.take().unwrap().write_all(input).unwrap();
        child.wait_with_output().unwrap()
    }

    fn fast_import_chain(&self, parent: &str, count: usize, message: &[u8]) {
        let mut input = Vec::new();
        for index in 1..=count {
            input.extend_from_slice(b"commit refs/heads/main\n");
            input.extend_from_slice(format!("mark :{index}\n").as_bytes());
            input.extend_from_slice(b"committer Test <test@example.com> 1700000000 +0000\n");
            input.extend_from_slice(format!("data {}\n", message.len()).as_bytes());
            input.extend_from_slice(message);
            input.push(b'\n');
            if index == 1 {
                input.extend_from_slice(format!("from {parent}\n").as_bytes());
            } else {
                input.extend_from_slice(format!("from :{}\n", index - 1).as_bytes());
            }
        }
        let output = self.git_stdin(&["fast-import", "--quiet"], &input);
        assert!(
            output.status.success(),
            "fast-import failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    fn init_repo(&self) {
        self.git_ok(&["init", "-q", "-b", "main"]);
        self.git_ok(&["config", "user.email", "test@example.com"]);
        self.git_ok(&["config", "user.name", "Test"]);
    }

    fn commit(&self, message: &str) {
        self.git_ok(&["commit", "--allow-empty", "-q", "-m", message]);
    }

    fn branch(&self, name: &str) {
        self.git_ok(&["branch", name]);
    }

    fn tag(&self, name: &str) {
        self.git_ok(&["tag", name]);
    }

    fn git_links(&self, extra: &[&str]) -> Output {
        let mut command = Command::new(env!("CARGO_BIN_EXE_exp"));
        command
            .arg("git-links")
            .arg("--vault")
            .arg(&self.vault)
            .arg("--repo")
            .arg(&self.repo);
        command.args(extra);
        command.output().unwrap()
    }

    fn git_links_json(&self, extra: &[&str]) -> Value {
        let mut args = extra.to_vec();
        args.push("--json");
        let output = self.git_links(&args);
        assert!(
            output.status.success(),
            "git-links failed: stdout={}, stderr={}",
            String::from_utf8_lossy(&output.stdout),
            String::from_utf8_lossy(&output.stderr)
        );
        assert!(output.stderr.is_empty());
        let payload = parse_json(&output.stdout);
        assert_eq!(payload["schema_version"], 1);
        assert_eq!(payload["command"], "git-links");
        assert_eq!(payload["ok"], true);
        payload["data"].clone()
    }

    fn copy_branch(&self, extra: &[&str]) -> Output {
        let mut command = Command::new(env!("CARGO_BIN_EXE_exp"));
        command.arg("copy-branch").arg("--vault").arg(&self.vault);
        command.args(extra);
        command.output().unwrap()
    }

    fn snapshot(&self) -> Snapshot {
        (snapshot_tree(&self.vault), snapshot_tree(&self.repo))
    }

    fn assert_snapshot(&self, before: &Snapshot) {
        let after = self.snapshot();
        if &after == before {
            return;
        }
        let mut differences = Vec::new();
        for (label, expected, actual) in [
            ("vault", &before.0, &after.0),
            ("repo", &before.1, &after.1),
        ] {
            for (path, bytes) in actual {
                match expected.get(path) {
                    None => differences.push(format!("{label} new {:?}", path)),
                    Some(old) if old != bytes => differences.push(format!(
                        "{label} changed {:?} {} -> {}",
                        path,
                        old.len(),
                        bytes.len()
                    )),
                    _ => {}
                }
            }
            for path in expected.keys() {
                if !actual.contains_key(path) {
                    differences.push(format!("{label} removed {:?}", path));
                }
            }
        }
        panic!("snapshot changed: {differences:?}");
    }
}

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn snapshot_tree(root: &Path) -> TreeSnapshot {
    fn walk(root: &Path, directory: &Path, files: &mut BTreeMap<PathBuf, Vec<u8>>) {
        let mut entries: Vec<_> = fs::read_dir(directory)
            .unwrap()
            .map(|entry| entry.unwrap().path())
            .collect();
        entries.sort();
        for path in entries {
            let metadata = fs::symlink_metadata(&path).unwrap();
            if metadata.is_dir() {
                walk(root, &path, files);
            } else if metadata.is_file() {
                files.insert(
                    path.strip_prefix(root).unwrap().to_owned(),
                    fs::read(&path).unwrap(),
                );
            }
        }
    }
    let mut files = BTreeMap::new();
    if root.exists() {
        walk(root, root, &mut files);
    }
    files
}

fn parse_json(bytes: &[u8]) -> Value {
    serde_json::from_slice(bytes).unwrap_or_else(|error| {
        panic!(
            "expected valid JSON, got {error}: {}",
            String::from_utf8_lossy(bytes)
        )
    })
}

fn json_error(output: &Output, status: i32) -> Value {
    assert_eq!(
        output.status.code(),
        Some(status),
        "stdout={}, stderr={}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(output.stderr.is_empty());
    let payload = parse_json(&output.stdout);
    assert_eq!(payload["schema_version"], 1);
    assert_eq!(payload["ok"], false);
    payload["error"].clone()
}

fn links_for<'a>(data: &'a Value, kind: &str) -> Vec<&'a Value> {
    data["links"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|link| link["kind"] == kind)
        .collect()
}

const AI6_VAULT: &str = "\
#+TODO: TODO | DONE
* TODO Fix cache
:PROPERTIES:
:ID: 0190f0f0-0000-7000-8000-000000000001
:EXP_KEY: AI-6
:END:
* TODO Other item
:PROPERTIES:
:ID: 0190f0f0-0000-7000-8000-000000000002
:EXP_KEY: AI-7
:END:
* TODO Base key
:PROPERTIES:
:ID: 0190f0f0-0000-7000-8000-000000000003
:EXP_KEY: AI
:END:
";

#[test]
fn links_branches_tags_and_commits_by_key_and_id_with_magic_words() {
    let fixture = Fixture::new("links");
    fixture.write_org("tasks.org", AI6_VAULT);
    fixture.init_repo();
    for message in [
        "fixes AI-6",
        "refs 0190f0f0-0000-7000-8000-000000000001",
        "relates to AI-6",
        "skip AI-6",
        "ignore AI-6 and refs AI-6",
        "fixes AI-6 refs AI-7",
    ] {
        fixture.commit(message);
    }
    fixture.branch("feature/AI-6-cache");
    fixture.branch("release/AI-7");
    fixture.tag("v1-AI-6");

    let before = fixture.snapshot();
    let data = fixture.git_links_json(&[]);
    fixture.assert_snapshot(&before);
    assert_eq!(data["repository"]["head"]["branch"], "main");
    assert_eq!(data["repository"]["branch_count"], 3);
    assert_eq!(data["repository"]["tag_count"], 1);
    assert_eq!(data["repository"]["empty_repository"], false);
    assert_eq!(data["cache"]["mode"], "disabled");
    assert_eq!(data["lookup"], Value::Null);
    assert_eq!(data["diagnostics"], json!([]));
    assert_eq!(data["scan"]["commits"], 6);
    assert_eq!(data["scan"]["skipped_tokens"], 2);
    assert_eq!(data["scan"]["truncated"], false);

    let branches = links_for(&data, "branch");
    assert_eq!(branches.len(), 2);
    let branch_ai6 = branches
        .iter()
        .find(|link| link["reference"] == "feature/AI-6-cache")
        .unwrap();
    assert_eq!(branch_ai6["token"], "AI-6");
    assert_eq!(branch_ai6["intent"], Value::Null);
    assert_eq!(branch_ai6["confidence"], "exact");
    assert_eq!(branch_ai6["target"]["exp_key"], "AI-6");
    assert_eq!(
        branch_ai6["target"]["node_id"],
        "0190f0f0-0000-7000-8000-000000000001"
    );
    assert_eq!(branch_ai6["target"]["path"], "tasks.org");
    assert_eq!(branch_ai6["target"]["line"], 2);
    assert_eq!(branch_ai6["target"]["title"], "Fix cache");
    let branch_ai7 = branches
        .iter()
        .find(|link| link["reference"] == "release/AI-7")
        .unwrap();
    assert_eq!(branch_ai7["target"]["exp_key"], "AI-7");

    let tags = links_for(&data, "tag");
    assert_eq!(tags.len(), 1);
    assert_eq!(tags[0]["reference"], "v1-AI-6");
    assert_eq!(tags[0]["token"], "AI-6");

    let commits = links_for(&data, "commit");
    assert_eq!(commits.len(), 5);
    let by_subject = |subject: &str, token: &str| -> Vec<&Value> {
        commits
            .iter()
            .copied()
            .filter(|link| link["subject"] == subject && link["token"] == token)
            .collect()
    };
    let closing = by_subject("fixes AI-6", "AI-6");
    assert_eq!(closing.len(), 1);
    assert_eq!(closing[0]["intent"], "closing");
    let id_match = by_subject(
        "refs 0190f0f0-0000-7000-8000-000000000001",
        "0190f0f0-0000-7000-8000-000000000001",
    );
    assert_eq!(id_match.len(), 1);
    assert_eq!(id_match[0]["intent"], "contributing");
    assert_eq!(
        by_subject("relates to AI-6", "AI-6")[0]["intent"],
        "relation"
    );
    assert!(by_subject("skip AI-6", "AI-6").is_empty());
    assert!(by_subject("ignore AI-6 and refs AI-6", "AI-6").is_empty());
    assert_eq!(
        by_subject("fixes AI-6 refs AI-7", "AI-6")[0]["intent"],
        "closing"
    );
    assert_eq!(
        by_subject("fixes AI-6 refs AI-7", "AI-7")[0]["intent"],
        "contributing"
    );
    assert_eq!(data["count"], 8);
    assert!(
        data["links"]
            .as_array()
            .unwrap()
            .iter()
            .all(|link| link["target"]["exp_key"] != "AI")
    );

    let human = fixture.git_links(&[]);
    assert!(human.status.success());
    let text = String::from_utf8(human.stdout).unwrap();
    assert!(text.contains("Links (8):"));
    assert!(text.contains("feature/AI-6-cache"));
    assert!(text.contains("Diagnostics (0):"));
}

#[test]
fn reports_ambiguity_unknown_and_missing_lookup_targets() {
    let fixture = Fixture::new("diagnostics");
    fixture.write_org(
        "tasks.org",
        "\
* TODO First duplicate
:PROPERTIES:
:ID: 0190f0f0-0000-7000-8000-000000000101
:EXP_KEY: DUP-1
:END:
* TODO Second duplicate
:PROPERTIES:
:ID: 0190f0f0-0000-7000-8000-000000000102
:EXP_KEY: DUP-1
:END:
* TODO Unique task
:PROPERTIES:
:ID: 0190f0f0-0000-7000-8000-000000000103
:EXP_KEY: AI-6
:END:
",
    );
    fixture.init_repo();
    fixture.commit("fixes DUP-1 refs UNKNOWN-9");
    fixture.branch("feature/AI-6");

    let before = fixture.snapshot();
    let data = fixture.git_links_json(&[]);
    fixture.assert_snapshot(&before);
    assert_eq!(links_for(&data, "commit").len(), 0);
    assert_eq!(links_for(&data, "branch").len(), 1);
    let diagnostics = data["diagnostics"].as_array().unwrap();
    assert_eq!(diagnostics.len(), 2);
    let ambiguous = diagnostics
        .iter()
        .find(|diagnostic| diagnostic["code"] == "ambiguous_target")
        .unwrap();
    assert_eq!(ambiguous["token"], "DUP-1");
    assert_eq!(ambiguous["kind"], "commit");
    let matches = ambiguous["matches"].as_array().unwrap();
    assert_eq!(matches.len(), 2);
    assert_eq!(matches[0]["path"], "tasks.org");
    assert_eq!(
        matches[0]["node_id"],
        "0190f0f0-0000-7000-8000-000000000101"
    );
    assert_eq!(
        matches[1]["node_id"],
        "0190f0f0-0000-7000-8000-000000000102"
    );
    let unknown = diagnostics
        .iter()
        .find(|diagnostic| diagnostic["code"] == "unknown_target")
        .unwrap();
    assert_eq!(unknown["token"], "UNKNOWN-9");
    assert_eq!(unknown["kind"], "commit");

    let ambiguous_lookup = fixture.git_links_json(&["--task", "DUP-1"]);
    assert_eq!(ambiguous_lookup["lookup"]["status"], "ambiguous");
    assert_eq!(ambiguous_lookup["links"], json!([]));
    assert_eq!(ambiguous_lookup["diagnostics"].as_array().unwrap().len(), 1);
    assert_eq!(
        ambiguous_lookup["diagnostics"][0]["code"],
        "ambiguous_target"
    );
    assert_eq!(ambiguous_lookup["diagnostics"][0]["selector"], "DUP-1");
    assert_eq!(
        ambiguous_lookup["diagnostics"][0]["matches"]
            .as_array()
            .unwrap()
            .len(),
        2
    );

    let missing_lookup = fixture.git_links_json(&["--task", "NOPE-1"]);
    assert_eq!(missing_lookup["lookup"]["status"], "missing");
    assert_eq!(missing_lookup["links"], json!([]));
    assert_eq!(missing_lookup["diagnostics"].as_array().unwrap().len(), 1);
    assert_eq!(missing_lookup["diagnostics"][0]["code"], "missing_target");
    assert_eq!(missing_lookup["diagnostics"][0]["selector"], "NOPE-1");

    let matched = fixture.git_links_json(&["--task", "AI-6"]);
    assert_eq!(matched["lookup"]["status"], "matched");
    assert_eq!(matched["lookup"]["matches"].as_array().unwrap().len(), 1);
    assert_eq!(matched["diagnostics"], json!([]));
    assert_eq!(matched["links"].as_array().unwrap().len(), 1);
    assert_eq!(matched["links"][0]["kind"], "branch");
    assert_eq!(matched["links"][0]["target"]["exp_key"], "AI-6");

    let by_id = fixture.git_links_json(&["--task", "0190f0f0-0000-7000-8000-000000000103"]);
    assert_eq!(by_id["lookup"]["status"], "matched");
    assert_eq!(by_id["links"].as_array().unwrap().len(), 1);
}

#[test]
fn handles_empty_repositories_detached_head_non_repos_and_missing_git() {
    let fixture = Fixture::new("edges");
    fixture.write_org("tasks.org", AI6_VAULT);
    fixture.init_repo();

    let empty = fixture.git_links_json(&[]);
    assert_eq!(empty["links"], json!([]));
    assert_eq!(empty["diagnostics"], json!([]));
    assert_eq!(empty["repository"]["empty_repository"], true);
    assert_eq!(empty["repository"]["head"]["unborn"], true);
    assert_eq!(empty["repository"]["head"]["commit"], Value::Null);
    assert_eq!(empty["repository"]["head"]["detached"], false);

    fixture.commit("refs AI-6");
    fixture.git_ok(&["checkout", "-q", "--detach"]);
    fixture.git_ok(&["branch", "-D", "main"]);
    let before = fixture.snapshot();
    let detached = fixture.git_links_json(&[]);
    fixture.assert_snapshot(&before);
    assert_eq!(detached["repository"]["head"]["detached"], true);
    assert_eq!(detached["repository"]["head"]["branch"], Value::Null);
    assert!(detached["repository"]["head"]["commit"].as_str().is_some());
    assert_eq!(links_for(&detached, "branch").len(), 0);
    assert_eq!(links_for(&detached, "commit").len(), 1);
    assert_eq!(links_for(&detached, "commit")[0]["intent"], "contributing");

    let not_repo = fixture.root.join("not-repo");
    fs::create_dir(&not_repo).unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_exp"))
        .args(["git-links", "--vault"])
        .arg(&fixture.vault)
        .arg("--repo")
        .arg(&not_repo)
        .arg("--json")
        .output()
        .unwrap();
    let error = json_error(&output, 3);
    assert_eq!(error["code"], "validation_error");
    assert!(
        error["message"]
            .as_str()
            .unwrap()
            .contains("not a local Git repository")
    );

    let empty_bin = fixture.root.join("empty-bin");
    fs::create_dir(&empty_bin).unwrap();
    let output = Command::new(env!("CARGO_BIN_EXE_exp"))
        .args(["git-links", "--vault"])
        .arg(&fixture.vault)
        .args(["--repo"])
        .arg(&fixture.repo)
        .arg("--json")
        .env("PATH", &empty_bin)
        .output()
        .unwrap();
    let error = json_error(&output, 4);
    assert_eq!(error["code"], "io_error");
    assert!(error["message"].as_str().unwrap().contains("git"));
}

#[test]
fn handles_non_utf8_messages_and_word_bounded_ref_names() {
    let fixture = Fixture::new("text-edges");
    fixture.write_org("tasks.org", AI6_VAULT);
    fixture.init_repo();
    fixture.git_ok(&["config", "i18n.logOutputEncoding", "ISO-8859-1"]);
    fixture.commit("refs AI-6 café");
    fixture.branch("AI-60");
    fixture.branch("xAI-6");
    fixture.branch("feature/AI-6");
    fixture.branch("release/AI-6-extra");
    fixture.tag("release-AI-6");

    let raw_log = fixture.git(&["log", "-1", "--format=%B"]);
    assert!(raw_log.stdout.contains(&0xe9));
    let before = fixture.snapshot();
    let data = fixture.git_links_json(&[]);
    fixture.assert_snapshot(&before);
    assert_eq!(data["scan"]["non_utf8_commits"], 1);
    assert_eq!(links_for(&data, "commit").len(), 1);
    assert_eq!(links_for(&data, "commit")[0]["intent"], "contributing");
    let branches: Vec<String> = links_for(&data, "branch")
        .iter()
        .map(|link| link["reference"].as_str().unwrap().to_owned())
        .collect();
    assert!(branches.contains(&"feature/AI-6".to_owned()));
    assert!(branches.contains(&"release/AI-6-extra".to_owned()));
    assert!(
        links_for(&data, "branch")
            .iter()
            .all(|link| link["reference"] != "xAI-6")
    );
    assert!(
        links_for(&data, "branch")
            .iter()
            .filter(|link| link["reference"] == "AI-60")
            .all(|link| link["target"]["exp_key"] != "AI-6")
    );
    let tags = links_for(&data, "tag");
    assert_eq!(tags.len(), 1);
    assert_eq!(tags[0]["reference"], "release-AI-6");
}

#[test]
fn rebuilds_deletes_and_bounds_the_disposable_cache_without_touching_vault_or_git() {
    let fixture = Fixture::new("cache");
    fixture.write_org("tasks.org", AI6_VAULT);
    fixture.init_repo();
    fixture.commit("fixes AI-6");
    let cache_path = fixture.cache_dir.join("links.json");
    let cache_arg = cache_path.to_str().unwrap();
    let before = fixture.snapshot();

    let first = fixture.git_links_json(&["--cache", cache_arg]);
    fixture.assert_snapshot(&before);
    assert_eq!(first["cache"]["mode"], "rebuilt");
    assert_eq!(first["cache"]["reason"], "missing");
    assert_eq!(first["cache"]["schema_version"], 1);
    assert_eq!(first["links"].as_array().unwrap().len(), 1);
    let cache_file = parse_json(&fs::read(&cache_path).unwrap());
    assert_eq!(cache_file["schema_version"], 1);
    assert_eq!(cache_file["kind"], "git-link-cache");
    assert_eq!(cache_file["repo"], data_repo_path(&first));
    assert!(exponential_commands::is_full_revision(
        cache_file["fingerprint"].as_str().unwrap()
    ));
    assert_eq!(cache_file["commits"].as_array().unwrap().len(), 1);

    let hit = fixture.git_links_json(&["--cache", cache_arg]);
    fixture.assert_snapshot(&before);
    assert_eq!(hit["cache"]["mode"], "hit");
    assert!(hit["cache"].get("reason").is_none());
    assert_eq!(hit["links"], first["links"]);

    fs::remove_file(&cache_path).unwrap();
    let rebuilt = fixture.git_links_json(&["--cache", cache_arg]);
    assert_eq!(rebuilt["cache"]["mode"], "rebuilt");
    assert_eq!(rebuilt["cache"]["reason"], "missing");
    assert_eq!(rebuilt["links"], first["links"]);

    fs::write(&cache_path, b"{not json").unwrap();
    let invalid = fixture.git_links_json(&["--cache", cache_arg]);
    assert_eq!(invalid["cache"]["mode"], "rebuilt");
    assert_eq!(invalid["cache"]["reason"], "invalid");
    assert_eq!(invalid["links"], first["links"]);

    let refreshed = fixture.git_links_json(&["--cache", cache_arg, "--refresh"]);
    assert_eq!(refreshed["cache"]["mode"], "rebuilt");
    assert_eq!(refreshed["cache"]["reason"], "forced");

    fixture.commit("refs AI-6");
    let before_stale = fixture.snapshot();
    let stale = fixture.git_links_json(&["--cache", cache_arg]);
    fixture.assert_snapshot(&before_stale);
    assert_eq!(stale["cache"]["mode"], "rebuilt");
    assert_eq!(stale["cache"]["reason"], "stale");
    assert_eq!(links_for(&stale, "commit").len(), 2);

    let limited = fixture.git_links_json(&["--max-commits", "1"]);
    assert_eq!(limited["scan"]["commits"], 1);
    assert_eq!(limited["scan"]["history_truncated"], true);
    assert_eq!(limited["scan"]["truncated"], true);
    assert_eq!(limited["links"].as_array().unwrap().len(), 1);
    fixture.assert_snapshot(&before_stale);

    let invalid_limit = fixture.git_links(&["--max-commits", "0", "--json"]);
    let error = json_error(&invalid_limit, 3);
    assert_eq!(error["code"], "validation_error");
    let invalid_limit = fixture.git_links(&["--max-commits", "not-a-number", "--json"]);
    let error = json_error(&invalid_limit, 3);
    assert_eq!(error["code"], "validation_error");

    let inside_vault = fixture.vault.join("cache.json");
    let output = fixture.git_links(&["--cache", inside_vault.to_str().unwrap(), "--json"]);
    let error = json_error(&output, 3);
    assert!(
        error["message"]
            .as_str()
            .unwrap()
            .contains("outside the vault and repository")
    );
    assert!(!inside_vault.exists());
    let inside_repo = fixture.repo.join("cache.json");
    let output = fixture.git_links(&["--cache", inside_repo.to_str().unwrap(), "--json"]);
    let error = json_error(&output, 3);
    assert_eq!(error["code"], "validation_error");
    assert!(!inside_repo.exists());
    let missing_parent = fixture.root.join("missing/cache.json");
    let output = fixture.git_links(&["--cache", missing_parent.to_str().unwrap(), "--json"]);
    let error = json_error(&output, 4);
    assert_eq!(error["code"], "io_error");
}

fn data_repo_path(data: &Value) -> String {
    data["repository"]["path"].as_str().unwrap().to_owned()
}

#[test]
fn copy_branch_outputs_safe_names_and_reports_validation_and_conflicts() {
    let fixture = Fixture::new("copy-branch");
    let no_key_id = "0190f0f0-0000-7000-8000-000000000202";
    fixture.write_org(
        "tasks.org",
        &format!(
            "\
* TODO Fix <cache> & sync!!
:PROPERTIES:
:ID: 0190f0f0-0000-7000-8000-000000000201
:EXP_KEY: AI-6
:END:
* TODO No key task
:PROPERTIES:
:ID: {no_key_id}
:END:
* TODO Duplicate one
:PROPERTIES:
:ID: 0190f0f0-0000-7000-8000-000000000203
:EXP_KEY: DUP-1
:END:
* TODO Duplicate two
:PROPERTIES:
:ID: 0190f0f0-0000-7000-8000-000000000204
:EXP_KEY: DUP-1
:END:
* TODO Bad key
:PROPERTIES:
:ID: 0190f0f0-0000-7000-8000-000000000205
:EXP_KEY: BAD/KEY
:END:
"
        ),
    );
    fixture.init_repo();
    fixture.commit("initial");
    fixture.branch("AI-6-fix-cache-sync");
    fixture.branch("AI-6-nested/sub");
    let before = fixture.snapshot();

    let human = fixture.copy_branch(&["AI-6"]);
    assert!(human.status.success());
    assert!(human.stderr.is_empty());
    assert_eq!(
        String::from_utf8(human.stdout).unwrap(),
        "AI-6-fix-cache-sync\n"
    );

    let output = fixture.copy_branch(&["AI-6", "--json"]);
    assert!(output.status.success());
    assert!(output.stderr.is_empty());
    let payload = parse_json(&output.stdout);
    assert_eq!(payload["command"], "copy-branch");
    assert_eq!(payload["ok"], true);
    let data = &payload["data"];
    assert_eq!(data["branch"], "AI-6-fix-cache-sync");
    assert_eq!(data["identifier"], "AI-6");
    assert_eq!(data["identifier_source"], "exp_key");
    assert_eq!(data["slug"], "fix-cache-sync");
    assert_eq!(data["task"]["exp_key"], "AI-6");
    assert_eq!(data["task"]["path"], "tasks.org");
    assert_eq!(data["task"]["line"], 1);

    let explicit = fixture.copy_branch(&["AI-6", "--slug", "custom-slug", "--json"]);
    assert!(explicit.status.success());
    let payload = parse_json(&explicit.stdout);
    assert_eq!(payload["data"]["branch"], "AI-6-custom-slug");
    assert_eq!(payload["data"]["slug"], "custom-slug");

    let by_id = fixture.copy_branch(&[no_key_id, "--json"]);
    assert!(by_id.status.success());
    let payload = parse_json(&by_id.stdout);
    assert_eq!(payload["data"]["identifier"], no_key_id);
    assert_eq!(payload["data"]["identifier_source"], "id");
    assert_eq!(
        payload["data"]["branch"],
        format!("{no_key_id}-no-key-task")
    );

    for (selector, args, expected) in [
        ("NOPE-1", vec!["NOPE-1", "--json"], "node not found"),
        ("DUP-1", vec!["DUP-1", "--json"], "ambiguous"),
        ("AI-6", vec!["AI-6", "--slug", "../evil", "--json"], "slug"),
        ("AI-6", vec!["AI-6", "--slug", "bad/slug", "--json"], "slug"),
        (
            "BAD/KEY",
            vec!["BAD/KEY", "--json"],
            "cannot form a Git branch name",
        ),
    ] {
        let output = fixture.copy_branch(&args);
        let error = json_error(&output, 3);
        assert_eq!(error["code"], "validation_error", "selector {selector}");
        assert!(
            error["message"].as_str().unwrap().contains(expected),
            "expected {expected:?} in {error}"
        );
    }

    let conflict =
        fixture.copy_branch(&["AI-6", "--repo", fixture.repo.to_str().unwrap(), "--json"]);
    let error = json_error(&conflict, 5);
    assert_eq!(error["code"], "conflict");
    assert!(
        error["message"]
            .as_str()
            .unwrap()
            .contains("local branch already exists")
    );

    let nested_free = fixture.copy_branch(&[
        "AI-6",
        "--slug",
        "nested",
        "--repo",
        fixture.repo.to_str().unwrap(),
        "--json",
    ]);
    assert!(
        nested_free.status.success(),
        "stdout={}, stderr={}",
        String::from_utf8_lossy(&nested_free.stdout),
        String::from_utf8_lossy(&nested_free.stderr)
    );
    let payload = parse_json(&nested_free.stdout);
    assert_eq!(payload["data"]["branch"], "AI-6-nested");

    let free = fixture.copy_branch(&["AI-6", "--slug", "new-slug", "--json"]);
    assert!(free.status.success());
    fixture.assert_snapshot(&before);
}

#[test]
fn ignores_remote_refs_and_succeeds_without_network_transports() {
    let fixture = Fixture::new("local-only");
    fixture.write_org(
        "tasks.org",
        &format!(
            "{AI6_VAULT}* TODO Remote only\n:PROPERTIES:\n:ID: 0190f0f0-0000-7000-8000-000000000301\n:EXP_KEY: AI-8\n:END:\n"
        ),
    );
    fixture.init_repo();
    fixture.commit("initial");
    fixture.git_ok(&["checkout", "-q", "-b", "temporary-remote"]);
    fixture.commit("fixes AI-8");
    let remote_sha = fixture.git_ok(&["rev-parse", "HEAD"]).trim().to_owned();
    fixture.git_ok(&["checkout", "-q", "main"]);
    fixture.git_ok(&["branch", "-D", "temporary-remote"]);
    fixture.git_ok(&[
        "update-ref",
        "refs/remotes/origin/feature/AI-8",
        &remote_sha,
    ]);
    fixture.git_ok(&[
        "remote",
        "add",
        "origin",
        "https://example.invalid/repo.git",
    ]);

    let before = fixture.snapshot();
    let output = Command::new(env!("CARGO_BIN_EXE_exp"))
        .args(["git-links", "--vault"])
        .arg(&fixture.vault)
        .args(["--repo"])
        .arg(&fixture.repo)
        .arg("--json")
        .env("GIT_ALLOW_PROTOCOL", "")
        .env("GIT_TERMINAL_PROMPT", "0")
        .env("http_proxy", "http://127.0.0.1:1")
        .env("https_proxy", "http://127.0.0.1:1")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "stdout={}, stderr={}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    fixture.assert_snapshot(&before);
    let payload = parse_json(&output.stdout);
    let data = &payload["data"];
    assert_eq!(data["scan"]["commits"], 1);
    assert_eq!(data["links"], json!([]));
    assert_eq!(data["diagnostics"], json!([]));
}

#[test]
fn rejects_cache_inside_repository_worktree_git_dirs_and_nested_vault_repo() {
    let fixture = Fixture::new("cache-containment");
    fixture.write_org("tasks.org", AI6_VAULT);
    fixture.init_repo();
    fixture.commit("fixes AI-6");
    fs::create_dir(fixture.repo.join("sub")).unwrap();
    let tracked = fixture.repo.join("tracked.txt");
    fs::write(&tracked, b"tracked bytes\n").unwrap();
    let before = fixture.snapshot();

    for cache in [
        tracked.clone(),
        fixture.repo.join("cache.json"),
        fixture.repo.join("sub/cache.json"),
        fixture.repo.join(".git/cache.json"),
    ] {
        let output = Command::new(env!("CARGO_BIN_EXE_exp"))
            .args(["git-links", "--vault"])
            .arg(&fixture.vault)
            .arg("--repo")
            .arg(fixture.repo.join("sub"))
            .arg("--cache")
            .arg(&cache)
            .arg("--json")
            .output()
            .unwrap();
        let error = json_error(&output, 3);
        assert_eq!(error["code"], "validation_error");
        assert!(
            error["message"]
                .as_str()
                .unwrap()
                .contains("outside the vault and repository")
        );
        fixture.assert_snapshot(&before);
    }
    assert_eq!(fs::read(&tracked).unwrap(), b"tracked bytes\n");

    let parent = fixture.root.join("parent-repo");
    fs::create_dir(&parent).unwrap();
    fs::create_dir(parent.join("vault")).unwrap();
    fs::write(parent.join("vault/tasks.org"), AI6_VAULT).unwrap();
    for args in [
        vec!["init", "-q", "-b", "main"],
        vec!["config", "user.email", "test@example.com"],
        vec!["config", "user.name", "Test"],
        vec!["add", "vault/tasks.org"],
        vec!["commit", "-q", "-m", "fixes AI-6"],
    ] {
        let output = git_command()
            .arg("-C")
            .arg(&parent)
            .args(&args)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    let parent_git_cache = parent.join(".git/cache.json");
    let parent_tracked_cache = parent.join("vault/cache-inside-parent.json");
    let parent_snapshot = snapshot_tree(&parent);
    for cache in [&parent_git_cache, &parent_tracked_cache] {
        let output = Command::new(env!("CARGO_BIN_EXE_exp"))
            .args(["git-links", "--vault"])
            .arg(parent.join("vault"))
            .arg("--cache")
            .arg(cache)
            .arg("--json")
            .output()
            .unwrap();
        let error = json_error(&output, 3);
        assert_eq!(error["code"], "validation_error");
        assert_eq!(snapshot_tree(&parent), parent_snapshot);
    }
    assert!(!parent_git_cache.exists());
    assert!(!parent_tracked_cache.exists());

    let bare = fixture.root.join("bare.git");
    let clone = git_command()
        .args(["clone", "-q", "--bare"])
        .arg(&fixture.repo)
        .arg(&bare)
        .env("GIT_CONFIG_NOSYSTEM", "1")
        .env("GIT_CONFIG_GLOBAL", "/dev/null")
        .output()
        .unwrap();
    assert!(
        clone.status.success(),
        "{}",
        String::from_utf8_lossy(&clone.stderr)
    );
    let bare_cache = bare.join("cache.json");
    let output = Command::new(env!("CARGO_BIN_EXE_exp"))
        .args(["git-links", "--vault"])
        .arg(&fixture.vault)
        .arg("--repo")
        .arg(&bare)
        .arg("--cache")
        .arg(&bare_cache)
        .arg("--json")
        .output()
        .unwrap();
    let error = json_error(&output, 3);
    assert_eq!(error["code"], "validation_error");
    assert!(!bare_cache.exists());

    let worktree = fixture.root.join("linked-worktree");
    let worktree_add = fixture.git(&["worktree", "add", "-q", worktree.to_str().unwrap(), "HEAD"]);
    assert!(
        worktree_add.status.success(),
        "{}",
        String::from_utf8_lossy(&worktree_add.stderr)
    );
    for cache in [
        worktree.join("cache.json"),
        fixture.repo.join(".git/cache.json"),
    ] {
        let output = Command::new(env!("CARGO_BIN_EXE_exp"))
            .args(["git-links", "--vault"])
            .arg(&fixture.vault)
            .arg("--repo")
            .arg(&worktree)
            .arg("--cache")
            .arg(&cache)
            .arg("--json")
            .output()
            .unwrap();
        let error = json_error(&output, 3);
        assert_eq!(error["code"], "validation_error");
    }
    let outside = fixture.cache_dir.join("worktree-cache.json");
    let output = Command::new(env!("CARGO_BIN_EXE_exp"))
        .args(["git-links", "--vault"])
        .arg(&fixture.vault)
        .arg("--repo")
        .arg(&worktree)
        .arg("--cache")
        .arg(&outside)
        .arg("--json")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "stdout={}, stderr={}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    assert!(outside.exists());
}

#[test]
fn reports_ref_limit_truncation_for_more_than_2000_refs() {
    let fixture = Fixture::new("ref-limit");
    fixture.write_org("tasks.org", AI6_VAULT);
    fixture.init_repo();
    fixture.commit("initial");
    let head = fixture.git_ok(&["rev-parse", "HEAD"]).trim().to_owned();
    let mut input = Vec::new();
    for index in 0..2002 {
        input.extend_from_slice(format!("create refs/heads/branch-{index:04} {head}\n").as_bytes());
    }
    input.extend_from_slice(format!("create refs/heads/zz-match-AI-6 {head}\n").as_bytes());
    let stdout = fixture.git_stdin(&["update-ref", "--stdin"], &input);
    assert!(
        stdout.status.success(),
        "{}",
        String::from_utf8_lossy(&stdout.stderr)
    );
    let before = fixture.snapshot();
    let data = fixture.git_links_json(&[]);
    fixture.assert_snapshot(&before);
    assert_eq!(data["repository"]["branch_count"], 2000);
    assert_eq!(data["scan"]["refs"], 2000);
    assert_eq!(data["scan"]["refs_truncated"], true);
    assert_eq!(data["scan"]["truncated"], true);
    assert_eq!(data["links"], json!([]));
    let human = fixture.git_links(&[]);
    assert!(human.status.success());
    let text = String::from_utf8(human.stdout).unwrap();
    assert!(text.contains("truncated"));
}

#[test]
fn ignores_inherited_git_environment_and_uses_requested_repository() {
    let fixture = Fixture::new("git-env");
    fixture.write_org("tasks.org", AI6_VAULT);
    fixture.init_repo();
    fixture.commit("fixes AI-6");
    let other_repo = fixture.root.join("other-repo");
    fs::create_dir(&other_repo).unwrap();
    for args in [
        vec!["init", "-q", "-b", "other"],
        vec!["config", "user.email", "test@example.com"],
        vec!["config", "user.name", "Test"],
        vec!["commit", "--allow-empty", "-q", "-m", "fixes AI-7"],
    ] {
        let output = git_command()
            .arg("-C")
            .arg(&other_repo)
            .args(&args)
            .env("GIT_CONFIG_NOSYSTEM", "1")
            .env("GIT_CONFIG_GLOBAL", "/dev/null")
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    let before = fixture.snapshot();
    let output = Command::new(env!("CARGO_BIN_EXE_exp"))
        .args(["git-links", "--vault"])
        .arg(&fixture.vault)
        .arg("--repo")
        .arg(&fixture.repo)
        .arg("--json")
        .env("GIT_DIR", other_repo.join(".git"))
        .env("GIT_WORK_TREE", &other_repo)
        .env("GIT_COMMON_DIR", other_repo.join(".git"))
        .env("GIT_INDEX_FILE", other_repo.join(".git/index"))
        .env("GIT_OBJECT_DIRECTORY", other_repo.join(".git/objects"))
        .env(
            "GIT_ALTERNATE_OBJECT_DIRECTORIES",
            other_repo.join(".git/objects"),
        )
        .env(
            "GIT_CONFIG_GLOBAL",
            fixture.root.join("malicious.gitconfig"),
        )
        .env("GIT_CONFIG_SYSTEM", fixture.root.join("malicious.system"))
        .env("GIT_CONFIG_COUNT", "1")
        .env("GIT_CONFIG_KEY_0", "core.pager")
        .env("GIT_CONFIG_VALUE_0", "false")
        .env("GIT_ALLOW_PROTOCOL", "file")
        .env("GIT_NO_LAZY_FETCH", "0")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "stdout={}, stderr={}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    fixture.assert_snapshot(&before);
    let payload = parse_json(&output.stdout);
    let data = &payload["data"];
    assert_eq!(
        data["repository"]["path"],
        fixture.repo.canonicalize().unwrap().display().to_string()
    );
    assert_eq!(data["scan"]["commits"], 1);
    let links = data["links"].as_array().unwrap();
    assert_eq!(links.len(), 1);
    assert_eq!(links[0]["target"]["exp_key"], "AI-6");
    assert!(links.iter().all(|link| link["target"]["exp_key"] != "AI-7"));
}

#[test]
fn bounds_high_expansion_cache_and_hits_when_within_limit() {
    let fixture = Fixture::new("cache-expansion");
    fixture.write_org("tasks.org", AI6_VAULT);
    fixture.init_repo();
    fixture.commit("initial");
    let head = fixture.git_ok(&["rev-parse", "HEAD"]).trim().to_owned();
    let mut message = b"refs AI-6 ".to_vec();
    message.extend(std::iter::repeat_n(0x01, 8_000));
    fixture.fast_import_chain(&head, 450, &message);
    assert_eq!(
        fixture.git_ok(&["rev-list", "--count", "HEAD"]).trim(),
        "451"
    );
    let cache_path = fixture.cache_dir.join("expanded.json");
    let cache_arg = cache_path.to_str().unwrap();
    let before = fixture.snapshot();

    let first = fixture.git_links_json(&["--cache", cache_arg]);
    fixture.assert_snapshot(&before);
    assert_eq!(first["cache"]["mode"], "rebuilt");
    assert_eq!(first["cache"]["reason"], "missing");
    assert_eq!(first["links"].as_array().unwrap().len(), 450);
    assert_eq!(first["scan"]["commits"], 451);
    let cache_size = fs::metadata(&cache_path).unwrap().len();
    assert!(
        cache_size <= 16 * 1024 * 1024,
        "cache is {cache_size} bytes"
    );
    let cache_file = parse_json(&fs::read(&cache_path).unwrap());
    assert_eq!(cache_file["commits"].as_array().unwrap().len(), 451);

    let second = fixture.git_links_json(&["--cache", cache_arg]);
    fixture.assert_snapshot(&before);
    assert_eq!(second["cache"]["mode"], "hit");
    assert_eq!(second["links"], first["links"]);
}

#[test]
fn hidden_ref_changes_do_not_stale_truncated_cache() {
    let fixture = Fixture::new("hidden-ref-cache");
    fixture.write_org("tasks.org", AI6_VAULT);
    fixture.init_repo();
    fixture.commit("initial");
    let head = fixture.git_ok(&["rev-parse", "HEAD"]).trim().to_owned();
    let tree = fixture
        .git_ok(&["rev-parse", "HEAD^{tree}"])
        .trim()
        .to_owned();
    let hidden_one = fixture.git(&["commit-tree", &tree, "-m", "fixes AI-6 hidden-one"]);
    assert!(
        hidden_one.status.success(),
        "{}",
        String::from_utf8_lossy(&hidden_one.stderr)
    );
    let hidden_one = String::from_utf8_lossy(&hidden_one.stdout)
        .trim()
        .to_owned();
    let hidden_two = fixture.git(&["commit-tree", &tree, "-m", "refs AI-7 hidden-two"]);
    assert!(
        hidden_two.status.success(),
        "{}",
        String::from_utf8_lossy(&hidden_two.stderr)
    );
    let hidden_two = String::from_utf8_lossy(&hidden_two.stdout)
        .trim()
        .to_owned();
    let mut input = Vec::new();
    for index in 0..2001 {
        input.extend_from_slice(format!("create refs/heads/branch-{index:04} {head}\n").as_bytes());
    }
    input.extend_from_slice(format!("create refs/heads/zzz-hidden {hidden_one}\n").as_bytes());
    let update = fixture.git_stdin(&["update-ref", "--stdin"], &input);
    assert!(
        update.status.success(),
        "{}",
        String::from_utf8_lossy(&update.stderr)
    );
    let cache_path = fixture.cache_dir.join("hidden-ref.json");
    let cache_arg = cache_path.to_str().unwrap();
    let before = fixture.snapshot();
    let first = fixture.git_links_json(&["--cache", cache_arg]);
    fixture.assert_snapshot(&before);
    assert_eq!(first["cache"]["mode"], "rebuilt");
    assert_eq!(first["scan"]["refs"], 2000);
    assert_eq!(first["scan"]["refs_truncated"], true);
    assert_eq!(first["scan"]["commits"], 1);
    assert_eq!(first["links"], json!([]));
    assert_eq!(first["diagnostics"], json!([]));
    assert!(fs::metadata(&cache_path).is_ok());

    fixture.git_ok(&["update-ref", "refs/heads/zzz-hidden", &hidden_two]);
    let before_move = fixture.snapshot();
    let second = fixture.git_links_json(&["--cache", cache_arg]);
    fixture.assert_snapshot(&before_move);
    assert_eq!(second["cache"]["mode"], "hit");
    assert_eq!(second["scan"]["commits"], 1);
    assert_eq!(second["links"], json!([]));
    assert_eq!(second["diagnostics"], json!([]));

    let fresh = fixture.git_links_json(&[]);
    fixture.assert_snapshot(&before_move);
    assert_eq!(fresh["cache"]["mode"], "disabled");
    assert_eq!(fresh["links"], second["links"]);
    assert_eq!(fresh["diagnostics"], second["diagnostics"]);
    assert_eq!(fresh["scan"]["commits"], 1);
}

#[test]
fn sanitizes_branch_and_tag_subjects_with_control_characters() {
    let fixture = Fixture::new("ref-subjects");
    fixture.write_org("tasks.org", AI6_VAULT);
    fixture.init_repo();
    fixture.commit("initial");
    let head = fixture.git_ok(&["rev-parse", "HEAD"]).trim().to_owned();
    let message = b"refs AI-6 \x1b[31mred\n\nbody \x1b[0m";
    fixture.fast_import_chain(&head, 1, message);
    fixture.branch("feature/AI-6-control");
    fixture.tag("v1-AI-6-control");
    let data = fixture.git_links_json(&[]);
    let branches = links_for(&data, "branch");
    let branch = branches
        .iter()
        .find(|link| link["reference"] == "feature/AI-6-control")
        .unwrap();
    assert!(
        !branch["subject"].as_str().unwrap().contains('\x1b'),
        "{branch}"
    );
    assert!(branch["subject"].as_str().unwrap().contains("refs AI-6"));
    let tags = links_for(&data, "tag");
    let tag = tags
        .iter()
        .find(|link| link["reference"] == "v1-AI-6-control")
        .unwrap();
    assert!(!tag["subject"].as_str().unwrap().contains('\x1b'), "{tag}");
    assert!(
        data["links"]
            .as_array()
            .unwrap()
            .iter()
            .all(|link| !link["subject"].as_str().unwrap().contains('\x1b'))
    );
    let human = fixture.git_links(&[]);
    assert!(human.status.success());
    assert!(!String::from_utf8(human.stdout).unwrap().contains('\x1b'));
}

#[test]
fn accepts_git_directory_as_repository_path() {
    let fixture = Fixture::new("dot-git");
    fixture.write_org("tasks.org", AI6_VAULT);
    fixture.init_repo();
    fixture.commit("fixes AI-6");
    fixture.branch("AI-6-fix-cache");
    let dot_git = fixture.repo.join(".git");
    let before = fixture.snapshot();
    let output = Command::new(env!("CARGO_BIN_EXE_exp"))
        .args(["git-links", "--vault"])
        .arg(&fixture.vault)
        .arg("--repo")
        .arg(&dot_git)
        .arg("--json")
        .output()
        .unwrap();
    assert!(
        output.status.success(),
        "stdout={}, stderr={}",
        String::from_utf8_lossy(&output.stdout),
        String::from_utf8_lossy(&output.stderr)
    );
    let payload = parse_json(&output.stdout);
    let data = &payload["data"];
    assert_eq!(
        data["repository"]["path"],
        dot_git.canonicalize().unwrap().display().to_string()
    );
    assert_eq!(data["links"].as_array().unwrap().len(), 2);
    assert_eq!(data["cache"]["mode"], "disabled");
    fixture.assert_snapshot(&before);

    let conflict = Command::new(env!("CARGO_BIN_EXE_exp"))
        .args(["copy-branch", "--vault"])
        .arg(&fixture.vault)
        .args(["--repo"])
        .arg(&dot_git)
        .args(["AI-6", "--json"])
        .output()
        .unwrap();
    let error = json_error(&conflict, 5);
    assert_eq!(error["code"], "conflict");

    let free = Command::new(env!("CARGO_BIN_EXE_exp"))
        .args(["copy-branch", "--vault"])
        .arg(&fixture.vault)
        .args(["--repo"])
        .arg(&dot_git)
        .args(["AI-6", "--slug", "fresh", "--json"])
        .output()
        .unwrap();
    assert!(
        free.status.success(),
        "stdout={}, stderr={}",
        String::from_utf8_lossy(&free.stdout),
        String::from_utf8_lossy(&free.stderr)
    );
    let payload = parse_json(&free.stdout);
    assert_eq!(payload["data"]["branch"], "AI-6-fresh");
    fixture.assert_snapshot(&before);
}

#[test]
fn omits_oversize_cache_without_writing_and_matches_fresh_scan() {
    let fixture = Fixture::new("cache-oversize");
    fixture.write_org("tasks.org", AI6_VAULT);
    fixture.init_repo();
    fixture.commit("initial");
    let head = fixture.git_ok(&["rev-parse", "HEAD"]).trim().to_owned();
    let mut message = b"refs AI-6\n\n".to_vec();
    message.extend(std::iter::repeat_n(b'\\', 8_181));
    assert_eq!(message.len(), 8_192);
    fixture.fast_import_chain(&head, 1_100, &message);
    assert_eq!(
        fixture.git_ok(&["rev-list", "--count", "HEAD"]).trim(),
        "1101"
    );
    let cache_path = fixture.cache_dir.join("oversize.json");
    let cache_arg = cache_path.to_str().unwrap();
    let before = fixture.snapshot();

    let first = fixture.git_links_json(&["--cache", cache_arg, "--max-commits", "1500"]);
    fixture.assert_snapshot(&before);
    assert_eq!(first["cache"]["mode"], "omitted");
    assert_eq!(first["cache"]["reason"], "oversize");
    assert!(!cache_path.exists());
    assert_eq!(first["scan"]["commits"], 1101);
    assert_eq!(first["scan"]["history_truncated"], false);
    assert_eq!(first["links"].as_array().unwrap().len(), 500);

    let second = fixture.git_links_json(&["--cache", cache_arg, "--max-commits", "1500"]);
    fixture.assert_snapshot(&before);
    assert_eq!(second["cache"]["mode"], "omitted");
    assert_eq!(second["cache"]["reason"], "oversize");
    assert!(!cache_path.exists());
    assert_eq!(second["links"], first["links"]);

    let fresh = fixture.git_links_json(&["--max-commits", "1500"]);
    fixture.assert_snapshot(&before);
    assert_eq!(fresh["cache"]["mode"], "disabled");
    assert_eq!(fresh["links"], first["links"]);
}

struct McpProcess {
    child: Child,
    stdin: ChildStdin,
    stdout: BufReader<ChildStdout>,
}

impl McpProcess {
    fn spawn(fixture: &Fixture, lock_dir: &Path, envs: &[(&str, String)]) -> Self {
        fs::DirBuilder::new().mode(0o700).create(lock_dir).unwrap();
        fs::set_permissions(lock_dir, fs::Permissions::from_mode(0o700)).unwrap();
        let mut command = Command::new(env!("CARGO_BIN_EXE_exp"));
        command
            .arg("mcp")
            .arg("--vault")
            .arg(&fixture.vault)
            .arg("--lock-dir")
            .arg(lock_dir)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::inherit());
        for (name, value) in envs {
            command.env(name, value);
        }
        let mut child = command.spawn().unwrap();
        let stdin = child.stdin.take().unwrap();
        let stdout = BufReader::new(child.stdout.take().unwrap());
        Self {
            child,
            stdin,
            stdout,
        }
    }

    fn call(&mut self, method: &str, params: Value) -> Value {
        let line = json!({
            "jsonrpc": "2.0",
            "id": 1,
            "method": method,
            "params": params
        });
        self.stdin.write_all(line.to_string().as_bytes()).unwrap();
        self.stdin.write_all(b"\n").unwrap();
        self.stdin.flush().unwrap();
        let mut response = String::new();
        self.stdout.read_line(&mut response).unwrap();
        parse_json(response.as_bytes())
    }

    fn tool(&mut self, name: &str, arguments: Value) -> Value {
        let response = self.call(
            "tools/call",
            json!({ "name": name, "arguments": arguments }),
        );
        assert!(response.get("error").is_none(), "{response}");
        response["result"].clone()
    }
}

impl Drop for McpProcess {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

#[test]
fn mcp_exposes_read_only_git_links_and_copy_branch_tools() {
    let fixture = Fixture::new("mcp");
    fixture.write_org("tasks.org", AI6_VAULT);
    fixture.init_repo();
    fixture.commit("fixes AI-6");
    fixture.branch("AI-6-fix-cache");
    let other_repo = fixture.root.join("mcp-other-repo");
    fs::create_dir(&other_repo).unwrap();
    for args in [
        vec![
            "-C",
            other_repo.to_str().unwrap(),
            "init",
            "-q",
            "-b",
            "other",
        ],
        vec![
            "-C",
            other_repo.to_str().unwrap(),
            "config",
            "user.email",
            "test@example.com",
        ],
        vec![
            "-C",
            other_repo.to_str().unwrap(),
            "config",
            "user.name",
            "Test",
        ],
        vec![
            "-C",
            other_repo.to_str().unwrap(),
            "commit",
            "--allow-empty",
            "-q",
            "-m",
            "fixes AI-7",
        ],
    ] {
        let output = git_command().args(&args).output().unwrap();
        assert!(
            output.status.success(),
            "{}",
            String::from_utf8_lossy(&output.stderr)
        );
    }
    let before = fixture.snapshot();
    let envs = vec![
        ("GIT_DIR", other_repo.join(".git").display().to_string()),
        ("GIT_WORK_TREE", other_repo.display().to_string()),
        (
            "GIT_COMMON_DIR",
            other_repo.join(".git").display().to_string(),
        ),
    ];
    let mut process = McpProcess::spawn(&fixture, &fixture.root.join("locks"), &envs);

    let listed = process.call("tools/list", json!({}));
    let tools = listed["result"]["tools"].as_array().unwrap();
    for name in ["git_links", "copy_branch"] {
        let tool = tools.iter().find(|tool| tool["name"] == name).unwrap();
        assert_eq!(tool["annotations"]["readOnlyHint"], true);
        assert_eq!(tool["inputSchema"]["additionalProperties"], false);
    }

    let links = process.tool(
        "git_links",
        json!({ "repo": fixture.repo.to_str().unwrap() }),
    );
    assert_eq!(links["isError"], false);
    let data = &links["structuredContent"];
    assert_eq!(data["links"].as_array().unwrap().len(), 2);
    assert_eq!(data["cache"]["mode"], "disabled");
    assert!(
        data["links"]
            .as_array()
            .unwrap()
            .iter()
            .all(|link| link["target"]["exp_key"] == "AI-6")
    );

    let filtered = process.tool(
        "git_links",
        json!({ "repo": fixture.repo.to_str().unwrap(), "task": "NOPE-9" }),
    );
    assert_eq!(filtered["isError"], false);
    assert_eq!(filtered["structuredContent"]["lookup"]["status"], "missing");

    let bad_limit = process.call(
        "tools/call",
        json!({ "name": "git_links", "arguments": { "max_commits": 0 } }),
    );
    assert_eq!(bad_limit["error"]["code"], -32602);

    let branch = process.tool("copy_branch", json!({ "selector": "AI-6" }));
    assert_eq!(branch["isError"], false);
    assert_eq!(branch["structuredContent"]["branch"], "AI-6-fix-cache");

    let conflict = process.tool(
        "copy_branch",
        json!({ "selector": "AI-6", "repo": fixture.repo.to_str().unwrap() }),
    );
    assert_eq!(conflict["isError"], true);
    assert_eq!(conflict["structuredContent"]["error"]["code"], "conflict");

    let bad_slug = process.tool(
        "copy_branch",
        json!({ "selector": "AI-6", "slug": "../bad" }),
    );
    assert_eq!(bad_slug["isError"], true);
    assert_eq!(
        bad_slug["structuredContent"]["error"]["code"],
        "validation_error"
    );
    fixture.assert_snapshot(&before);
    drop(process);
    fixture.assert_snapshot(&before);
}

#[test]
fn multi_hyphen_key_does_not_emit_inner_suffix_unknown_target() {
    let fixture = Fixture::new("multi-hyphen");
    fixture.write_org(
        "tasks.org",
        "\
#+TODO: TODO | DONE
* TODO Multi hyphen item
:PROPERTIES:
:ID: 0190f0f0-0000-7000-8000-000000000201
:EXP_KEY: MY-PROJ-123
:END:
",
    );
    fixture.init_repo();
    fixture.commit("fixes MY-PROJ-123");

    let data = fixture.git_links_json(&[]);
    assert_eq!(data["diagnostics"], json!([]), "{data}");
    let commits = links_for(&data, "commit");
    assert_eq!(commits.len(), 1, "{data}");
    assert_eq!(commits[0]["token"], "MY-PROJ-123");
    assert_eq!(commits[0]["intent"], "closing");
    assert_eq!(commits[0]["target"]["exp_key"], "MY-PROJ-123");
}
