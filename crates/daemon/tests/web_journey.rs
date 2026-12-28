#![cfg(target_os = "macos")]

use std::fs;
use std::io::Read;
use std::os::unix::fs::DirBuilderExt;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, ExitStatus, Stdio};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use exponential_daemon::{
    ChangeFeed, MethodRegistry, VaultMutations, VaultViews, WebServer, WebToken,
};
use exponential_org::FileRevision;
use serde_json::Value;

static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

const INITIAL_INBOX: &str = concat!(
    "#+TODO: INBOX TODO NEXT ACTIVE WAITING | DONE CANCELLED\r\n",
    "#+FILETAGS: :inbox:\r\n",
    "# keep inbox bytes\r\n",
    "* INBOX Seed inbox :seed:\r\n",
    ":PROPERTIES:\r\n",
    ":ID: task-seed\r\n",
    ":END:\r\n",
    "* TODO Project launch\r\n",
    ":PROPERTIES:\r\n",
    ":ID: project-launch\r\n",
    ":EXP_TYPE: project\r\n",
    ":END:\r\n",
);

const INITIAL_WORK: &str = concat!(
    "#+TITLE: Work\n",
    "#+TODO: TODO NEXT ACTIVE WAITING | DONE CANCELLED\n",
    "# keep work bytes\n",
    "* TODO Work task :ops:\n",
    ":PROPERTIES:\n",
    ":ID: task-work\n",
    ":END:\n",
    "#+BEGIN_SRC txt\n",
    "literal <keep> & bytes\n",
    "#+END_SRC\n",
);

fn uuid_v7(value: &str) -> bool {
    value.len() == 36
        && value.as_bytes()[8] == b'-'
        && value.as_bytes()[13] == b'-'
        && value.as_bytes()[18] == b'-'
        && value.as_bytes()[23] == b'-'
        && value.as_bytes()[14] == b'7'
        && matches!(value.as_bytes()[19], b'8' | b'9' | b'a' | b'b')
        && value
            .bytes()
            .enumerate()
            .all(|(index, byte)| matches!(index, 8 | 13 | 18 | 23) || byte.is_ascii_hexdigit())
        && value
            .bytes()
            .enumerate()
            .all(|(index, byte)| matches!(index, 8 | 13 | 18 | 23) || !byte.is_ascii_uppercase())
}

fn assert_stage(stages: &Value, name: &str, inbox: &str, work: &str) {
    let stage = stages
        .get(name)
        .unwrap_or_else(|| panic!("missing stage {name}"));
    let actual_inbox = stage["inbox.org"]["text"].as_str().unwrap();
    let actual_work = stage["work.org"]["text"].as_str().unwrap();
    assert_eq!(actual_inbox, inbox, "stage {name} inbox.org bytes differ");
    assert_eq!(actual_work, work, "stage {name} work.org bytes differ");
    for (file, expected) in [("inbox.org", inbox), ("work.org", work)] {
        let expected_revision = FileRevision::from_bytes(expected.as_bytes()).to_string();
        assert_eq!(
            stage[file]["revision"].as_str().unwrap(),
            expected_revision,
            "stage {name} {file} revision"
        );
        assert_eq!(
            stage[file]["bytes"].as_u64().unwrap() as usize,
            expected.len(),
            "stage {name} {file} byte count"
        );
    }
}

struct TestWorkspace {
    root: PathBuf,
    vault: PathBuf,
    state: Option<PathBuf>,
}

impl TestWorkspace {
    fn new(label: &str, with_state: bool) -> Self {
        let id = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let root =
            std::env::temp_dir().join(format!("exp-web-{label}-{}-{id}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let vault = root.join("org");
        fs::create_dir_all(&vault).unwrap();
        fs::write(vault.join("inbox.org"), INITIAL_INBOX).unwrap();
        fs::write(vault.join("work.org"), INITIAL_WORK).unwrap();
        let state = if with_state {
            let state = root.join("state");
            fs::DirBuilder::new().mode(0o700).create(&state).unwrap();
            Some(state)
        } else {
            None
        };
        Self { root, vault, state }
    }

    fn vault(&self) -> &Path {
        &self.vault
    }

    fn state(&self) -> &Path {
        self.state.as_deref().expect("workspace has a state dir")
    }
}

impl Drop for TestWorkspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

struct RunningServer {
    server: Option<WebServer>,
    base_url: String,
    token: String,
}

impl RunningServer {
    fn start(registry: MethodRegistry) -> Self {
        let token = WebToken::generate().unwrap();
        let secret = token.expose().to_owned();
        let server = WebServer::bind("127.0.0.1:0".parse().unwrap(), token, registry).unwrap();
        let base_url = format!("http://{}", server.local_addr());
        Self {
            server: Some(server),
            base_url,
            token: secret,
        }
    }
}

impl Drop for RunningServer {
    fn drop(&mut self) {
        if let Some(server) = self.server.take() {
            server.shutdown();
        }
    }
}

fn mutation_server(vault: &Path, state: &Path) -> RunningServer {
    let mut registry = MethodRegistry::with_builtins();
    let feed = ChangeFeed::new("web-journey").unwrap();
    VaultMutations::open(vault, state, feed)
        .unwrap()
        .register(&mut registry)
        .unwrap();
    VaultViews::open(vault, true)
        .unwrap()
        .register(&mut registry)
        .unwrap();
    RunningServer::start(registry)
}

fn read_only_server(vault: &Path) -> RunningServer {
    let mut registry = MethodRegistry::with_builtins();
    VaultViews::open(vault, false)
        .unwrap()
        .register(&mut registry)
        .unwrap();
    RunningServer::start(registry)
}

struct DriverOutput {
    status: ExitStatus,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
}

struct DriverProcess {
    child: Option<Child>,
    stdout: Option<JoinHandle<Vec<u8>>>,
    stderr: Option<JoinHandle<Vec<u8>>>,
}

impl DriverProcess {
    fn wait(mut self, timeout: Duration) -> Result<DriverOutput, String> {
        let deadline = Instant::now() + timeout;
        let status = loop {
            match self
                .child
                .as_mut()
                .expect("driver child is present")
                .try_wait()
                .map_err(|error| format!("cannot poll web journey driver: {error}"))?
            {
                Some(status) => break status,
                None if Instant::now() >= deadline => {
                    return Err("web journey driver timed out".to_owned());
                }
                None => thread::sleep(Duration::from_millis(25)),
            }
        };
        self.child.take();
        let stdout = self
            .stdout
            .take()
            .expect("stdout reader is present")
            .join()
            .map_err(|_| "web journey driver stdout reader panicked".to_owned())?;
        let stderr = self
            .stderr
            .take()
            .expect("stderr reader is present")
            .join()
            .map_err(|_| "web journey driver stderr reader panicked".to_owned())?;
        Ok(DriverOutput {
            status,
            stdout,
            stderr,
        })
    }
}

impl Drop for DriverProcess {
    fn drop(&mut self) {
        if let Some(mut child) = self.child.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Some(reader) = self.stdout.take() {
            let _ = reader.join();
        }
        if let Some(reader) = self.stderr.take() {
            let _ = reader.join();
        }
    }
}

fn run_driver(args: &[&str], timeout: Duration) -> Result<DriverOutput, String> {
    let mut command = Command::new("node");
    command
        .env("EXP_WEB_BUILD", env!("OUT_DIR"))
        .args(args)
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let mut child = command
        .spawn()
        .map_err(|error| format!("cannot start node web journey driver: {error}"))?;
    let mut stdout = child.stdout.take().ok_or("driver has no stdout")?;
    let mut stderr = child.stderr.take().ok_or("driver has no stderr")?;
    let stdout_reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        stdout.read_to_end(&mut bytes).unwrap();
        bytes
    });
    let stderr_reader = thread::spawn(move || {
        let mut bytes = Vec::new();
        stderr.read_to_end(&mut bytes).unwrap();
        bytes
    });
    let process = DriverProcess {
        child: Some(child),
        stdout: Some(stdout_reader),
        stderr: Some(stderr_reader),
    };
    process.wait(timeout)
}

fn successful_result(output: DriverOutput, label: &str) -> Value {
    assert!(
        output.status.success(),
        "{label} failed: {}",
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout)
        .unwrap_or_else(|error| panic!("{label} returned invalid JSON: {error}"))
}

#[test]
fn web_journey_end_to_end_against_http_vault_preserves_exact_bytes_and_diffs() {
    let workspace = TestWorkspace::new("web-journey", true);
    let vault = workspace.vault();
    let server = mutation_server(vault, workspace.state());
    let driver = concat!(env!("CARGO_MANIFEST_DIR"), "/web/web_journey_driver.js");
    let output = run_driver(
        &[
            driver,
            &server.base_url,
            &server.token,
            vault.to_str().unwrap(),
        ],
        Duration::from_secs(90),
    )
    .expect("web journey driver should finish before timeout");
    let result = successful_result(output, "web journey driver");
    let captured_id = result["capturedId"].as_str().unwrap().to_owned();
    let duplicate_id = result["duplicateId"].as_str().unwrap().to_owned();
    assert!(uuid_v7(&captured_id), "captured id: {captured_id}");
    assert!(uuid_v7(&duplicate_id), "duplicate id: {duplicate_id}");
    assert_ne!(captured_id, duplicate_id);
    let stages = &result["stages"];

    let quick = format!("{INITIAL_INBOX}* INBOX Quick parity note\r\n");
    let managed = format!(
        "{INITIAL_INBOX}* INBOX [#A] Captured journey task\r\n:PROPERTIES:\r\n:ID: {captured_id}\r\n:EXP_TYPE: task\r\n:END:\r\n"
    );
    let titled = managed.replace("Captured journey task", "Renamed journey task");
    let state_todo = titled.replace("* INBOX [#A] Renamed", "* TODO [#A] Renamed");
    let priority = state_todo.replace("[#A] Renamed", "[#B] Renamed");
    let scheduled = priority.replace(
        "* TODO [#B] Renamed journey task\r\n",
        "* TODO [#B] Renamed journey task\r\nSCHEDULED: <2026-12-28 Mon>\r\n",
    );
    let deadline = scheduled.replace(
        "SCHEDULED: <2026-12-28 Mon>\r\n",
        "SCHEDULED: <2026-12-28 Mon> DEADLINE: <2026-12-31 Thu>\r\n",
    );
    let moved = deadline.replace(
        "* TODO [#B] Renamed journey task\r\n",
        "** TODO [#B] Renamed journey task\r\n",
    );
    let effort = moved.replace(
        ":EXP_TYPE: task\r\n:END:\r\n",
        ":EXP_TYPE: task\r\n:EFFORT: 0:45\r\n:END:\r\n",
    );
    let completed = effort
        .replace(
            "** TODO [#B] Renamed journey task\r\nSCHEDULED: <2026-12-28 Mon> DEADLINE: <2026-12-31 Thu>\r\n",
            "** DONE [#B] Renamed journey task\r\nSCHEDULED: <2026-12-28 Mon> DEADLINE: <2026-12-31 Thu> CLOSED: [2026-12-27 Sun 12:00]\r\n",
        )
        .replace(
            &format!(
                ":ID: {captured_id}\r\n:EXP_TYPE: task\r\n:EFFORT: 0:45\r\n:END:\r\n"
            ),
            &format!(
                ":ID: {captured_id}\r\n:EXP_TYPE: task\r\n:EFFORT: 0:45\r\n:END:\r\n:LOGBOOK:\r\n- State \"DONE\"       from \"TODO\"       [2026-12-27 Sun 12:00]\r\n:END:\r\n"
            ),
        );
    let reopened = completed
        .replace(
            "** DONE [#B] Renamed journey task\r\n",
            "** TODO [#B] Renamed journey task\r\n",
        )
        .replace(
            " DEADLINE: <2026-12-31 Thu> CLOSED: [2026-12-27 Sun 12:00]\r\n",
            " DEADLINE: <2026-12-31 Thu>\r\n",
        )
        .replace(
            ":LOGBOOK:\r\n- State \"DONE\"       from \"TODO\"       [2026-12-27 Sun 12:00]\r\n",
            ":LOGBOOK:\r\n- State \"TODO\"       from \"DONE\"       [2026-12-27 Sun 12:00]\r\n- State \"DONE\"       from \"TODO\"       [2026-12-27 Sun 12:00]\r\n",
        );
    let block_start = reopened
        .find("** TODO [#B] Renamed journey task\r\n")
        .unwrap();
    let source_block = &reopened[block_start..];
    let duplicate_block = source_block.replace(
        &format!(":ID: {captured_id}\r\n"),
        &format!(":ID: {duplicate_id}\r\n"),
    );
    let duplicated = format!("{reopened}{duplicate_block}");
    let original_deleted = format!("{}{duplicate_block}", &reopened[..block_start]);
    let tab_a_title = original_deleted.replace("Renamed journey task", "Tab A title");
    let second_tab_reapplied = tab_a_title.replace("Tab A title", "Tab B draft");
    let raw_external = second_tab_reapplied.replace("Tab B draft", "Raw external title");
    let stale_resubmitted = raw_external.replace("Raw external title", "B stale conflict draft");

    let expected = [
        ("initial", INITIAL_INBOX),
        ("quickCapture", quick.as_str()),
        ("quickUndo", INITIAL_INBOX),
        ("managedCapture", managed.as_str()),
        ("titleEdit", titled.as_str()),
        ("stateTodo", state_todo.as_str()),
        ("priorityMedium", priority.as_str()),
        ("scheduled", scheduled.as_str()),
        ("deadline", deadline.as_str()),
        ("moveToProject", moved.as_str()),
        ("effort", effort.as_str()),
        ("completed", completed.as_str()),
        ("reopened", reopened.as_str()),
        ("duplicated", duplicated.as_str()),
        ("duplicateDeleted", reopened.as_str()),
        ("duplicateDeleteUndone", duplicated.as_str()),
        ("duplicateDeleteRedone", reopened.as_str()),
        ("duplicateRestoredAgain", duplicated.as_str()),
        ("originalDeleted", original_deleted.as_str()),
        ("allUndone", INITIAL_INBOX),
        ("allRedone", original_deleted.as_str()),
        ("tabATitle", tab_a_title.as_str()),
        ("staleSecondTabRefused", tab_a_title.as_str()),
        ("secondTabReloaded", tab_a_title.as_str()),
        ("secondTabReapplied", second_tab_reapplied.as_str()),
        ("rawExternalTitle", raw_external.as_str()),
        ("stalePreviewRefused", raw_external.as_str()),
        ("staleResubmitted", stale_resubmitted.as_str()),
        ("staleUndone", raw_external.as_str()),
    ];
    for (name, inbox) in expected {
        assert_stage(stages, name, inbox, INITIAL_WORK);
    }
    assert_eq!(stages.as_object().unwrap().len(), expected.len());

    let final_inbox = fs::read_to_string(vault.join("inbox.org")).unwrap();
    assert_eq!(final_inbox, raw_external);
    let final_work = fs::read(vault.join("work.org")).unwrap();
    assert_eq!(final_work, INITIAL_WORK.as_bytes());
}

#[test]
fn snapshot_fallback_against_http_vault_stays_read_only_with_zero_writes() {
    let workspace = TestWorkspace::new("web-journey-fallback", false);
    let vault = workspace.vault();
    let server = read_only_server(vault);
    let driver = concat!(env!("CARGO_MANIFEST_DIR"), "/web/web_journey_driver.js");
    let output = run_driver(
        &[
            driver,
            &server.base_url,
            &server.token,
            vault.to_str().unwrap(),
            "fallback",
        ],
        Duration::from_secs(60),
    )
    .expect("fallback driver should finish before timeout");
    let result = successful_result(output, "fallback driver");
    assert_eq!(result["mode"], "fallback");
    assert_eq!(result["newTaskDisabled"], true);
    assert_eq!(result["mutationRequests"], serde_json::json!([]));
    let stages = &result["stages"];
    assert_stage(stages, "initial", INITIAL_INBOX, INITIAL_WORK);
    assert_stage(stages, "afterAttempts", INITIAL_INBOX, INITIAL_WORK);
    assert_eq!(
        fs::read(vault.join("inbox.org")).unwrap(),
        INITIAL_INBOX.as_bytes()
    );
    assert_eq!(
        fs::read(vault.join("work.org")).unwrap(),
        INITIAL_WORK.as_bytes()
    );
    let mut entries: Vec<String> = fs::read_dir(vault)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect();
    entries.sort();
    assert_eq!(entries, vec!["inbox.org".to_owned(), "work.org".to_owned()]);
}
