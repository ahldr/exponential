use std::env;
use std::io::Read;
#[cfg(unix)]
use std::os::unix::process::CommandExt;
use std::path::PathBuf;
use std::process::{Child, Command, ExitStatus, Stdio};
use std::thread;
use std::time::{Duration, Instant};

use serde::Deserialize;

const DEFAULT_PROBE_TIMEOUT_MS: u64 = 60_000;
const TERMINATE_GRACE: Duration = Duration::from_secs(3);

#[derive(Clone, Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct BrowserResource {
    #[serde(default)]
    pub transfer_size: Option<f64>,
    #[serde(default)]
    pub encoded_body_size: Option<f64>,
    #[serde(default)]
    pub decoded_body_size: Option<f64>,
}

#[derive(Clone, Debug, Deserialize, Default)]
pub struct ConnectResult {
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub connect_ms: Option<f64>,
    #[serde(default)]
    pub status: Option<String>,
    #[serde(default)]
    pub connected: bool,
}

#[derive(Clone, Debug, Deserialize, Default)]
pub struct ViewSwitchProbe {
    #[serde(default)]
    pub available: bool,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub view_switch_ms: Option<f64>,
    #[serde(default)]
    pub rendered_rows: Option<usize>,
}

#[derive(Clone, Debug, Deserialize, Default)]
pub struct KeyboardSelectionProbe {
    #[serde(default)]
    pub available: bool,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub changed: bool,
    #[serde(default)]
    pub elapsed_ms: Option<f64>,
}

#[derive(Clone, Debug, Deserialize, Default)]
pub struct ClickSelectionProbe {
    #[serde(default)]
    pub click_selection_ms: Option<f64>,
}

#[derive(Clone, Debug, Deserialize, Default)]
pub struct ScrollProbe {
    #[serde(default)]
    pub available: bool,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub frame_times_ms: Option<Vec<f64>>,
    #[serde(default)]
    pub mounted_rows: Option<usize>,
}

#[derive(Clone, Debug, Deserialize, Default)]
pub struct PaletteProbe {
    pub open_p95_ms: Option<f64>,
    pub filter_p95_ms: Option<f64>,
    #[serde(default)]
    pub samples: usize,
    pub reason: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Default)]
pub struct ConnectedState {
    #[serde(default)]
    pub tabs: usize,
    #[serde(default)]
    pub rendered_rows: usize,
    #[serde(default)]
    pub selected_rows: usize,
    #[serde(default)]
    pub view_switch: ViewSwitchProbe,
    #[serde(default)]
    pub keyboard_selection: KeyboardSelectionProbe,
    #[serde(default)]
    pub click_selection: ClickSelectionProbe,
    #[serde(default)]
    pub palette: PaletteProbe,
    #[serde(default)]
    pub scroll: ScrollProbe,
    #[serde(default)]
    pub js_heap_used_bytes: Option<f64>,
    #[serde(default)]
    pub dom_nodes: Option<f64>,
}

#[derive(Clone, Debug, Deserialize, Default)]
pub struct BrowserProbe {
    #[serde(default)]
    pub available: bool,
    #[serde(default)]
    pub reason: Option<String>,
    #[serde(default)]
    pub browser: Option<String>,
    #[serde(default)]
    pub fcp_runs_ms: Vec<f64>,
    #[serde(default)]
    pub fcp_p95_ms: Option<f64>,
    #[serde(default)]
    pub interactive_p95_ms: Option<f64>,
    #[serde(default)]
    pub requests: Vec<String>,
    #[serde(default)]
    pub non_loopback_requests: Vec<String>,
    #[serde(default)]
    pub resources: Vec<BrowserResource>,
    #[serde(default)]
    pub connected: ConnectResult,
    #[serde(default)]
    pub connected_state: Option<ConnectedState>,
}

impl BrowserProbe {
    pub fn unavailable(reason: impl Into<String>) -> Self {
        Self {
            available: false,
            reason: Some(reason.into()),
            ..Self::default()
        }
    }

    pub fn reason(&self) -> String {
        self.reason
            .clone()
            .unwrap_or_else(|| "browser probe did not provide a reason".into())
    }
}

pub fn probe(url: &str, token: &str, profile: &str) -> BrowserProbe {
    let script = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("web/perf_browser.mjs");
    let mut command = Command::new("node");
    command
        .arg(&script)
        .arg("--url")
        .arg(url)
        .arg("--token")
        .arg(token)
        .arg("--profile")
        .arg(profile);
    let timeout = probe_timeout();
    let process = match run_with_timeout(command, timeout) {
        Ok(process) => process,
        Err(error) => return BrowserProbe::unavailable(format!("node not available: {error}")),
    };
    if process.timed_out {
        let stderr = output_tail(&process.stderr);
        return BrowserProbe::unavailable(format!(
            "browser probe timed out after {} ms; node process group terminated{}",
            timeout.as_millis(),
            if stderr.is_empty() {
                String::new()
            } else {
                format!("; stderr: {stderr}")
            }
        ));
    }
    let stdout = String::from_utf8_lossy(&process.stdout);
    let stdout = stdout.trim();
    if let Ok(probe) = serde_json::from_str::<BrowserProbe>(stdout) {
        return probe;
    }
    let stderr = String::from_utf8_lossy(&process.stderr);
    let status = process
        .status
        .map(|status| status.to_string())
        .unwrap_or_else(|| "unknown status".into());
    let reason = if process.status.is_some_and(|status| status.success()) {
        format!("browser probe returned unreadable output: {stdout}")
    } else {
        format!(
            "browser probe failed ({status}): {}",
            if stderr.trim().is_empty() {
                stdout
            } else {
                stderr.trim()
            }
        )
    };
    BrowserProbe::unavailable(reason)
}

fn probe_timeout() -> Duration {
    env::var("EXP_BROWSER_PROBE_TIMEOUT_MS")
        .ok()
        .and_then(|raw| raw.parse::<u64>().ok())
        .filter(|milliseconds| *milliseconds > 0)
        .map(Duration::from_millis)
        .unwrap_or(Duration::from_millis(DEFAULT_PROBE_TIMEOUT_MS))
}

struct CollectedProcess {
    stdout: Vec<u8>,
    stderr: Vec<u8>,
    status: Option<ExitStatus>,
    timed_out: bool,
}

fn run_with_timeout(mut command: Command, timeout: Duration) -> Result<CollectedProcess, String> {
    command
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    #[cfg(unix)]
    command.process_group(0);
    let mut child = command
        .spawn()
        .map_err(|error| format!("cannot start browser probe child: {error}"))?;
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "browser probe child has no stdout".to_owned())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "browser probe child has no stderr".to_owned())?;
    let stdout_reader = thread::spawn(move || read_all(stdout));
    let stderr_reader = thread::spawn(move || read_all(stderr));
    let deadline = Instant::now() + timeout;
    let mut timed_out = false;
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Some(status),
            Ok(None) => {
                if Instant::now() >= deadline {
                    timed_out = true;
                    terminate_process(&mut child);
                    break None;
                }
            }
            Err(error) => {
                terminate_process(&mut child);
                let _ = stdout_reader.join();
                let _ = stderr_reader.join();
                return Err(format!("cannot wait for browser probe child: {error}"));
            }
        }
        thread::sleep(Duration::from_millis(10));
    };
    let stdout = stdout_reader.join().unwrap_or_default();
    let stderr = stderr_reader.join().unwrap_or_default();
    Ok(CollectedProcess {
        stdout,
        stderr,
        status,
        timed_out,
    })
}

fn read_all(mut stream: impl Read) -> Vec<u8> {
    let mut buffer = Vec::new();
    let _ = stream.read_to_end(&mut buffer);
    buffer
}

fn terminate_process(child: &mut Child) {
    #[cfg(unix)]
    {
        let process_group = format!("-{}", child.id());
        let kill_status = |signal: &str| {
            Command::new("kill")
                .args([signal, &process_group])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status()
        };
        let _ = kill_status("-TERM");
        let grace_deadline = Instant::now() + TERMINATE_GRACE;
        loop {
            match child.try_wait() {
                Ok(Some(_)) => {
                    let _ = kill_status("-KILL");
                    return;
                }
                Ok(None) if Instant::now() < grace_deadline => {
                    thread::sleep(Duration::from_millis(20));
                }
                _ => break,
            }
        }
        let _ = kill_status("-KILL");
        let _ = child.kill();
        let _ = child.wait();
    }
    #[cfg(not(unix))]
    {
        let _ = child.kill();
        let _ = child.wait();
    }
}

fn output_tail(bytes: &[u8]) -> String {
    let text = String::from_utf8_lossy(bytes);
    let trimmed = text.trim();
    let tail: String = trimmed.chars().rev().take(500).collect();
    tail.chars().rev().collect()
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;
    use std::time::{SystemTime, UNIX_EPOCH};

    #[test]
    fn collects_normal_output() {
        let mut command = Command::new("/bin/sh");
        command.args(["-c", "printf ok"]);
        let started = Instant::now();
        let collected = run_with_timeout(command, Duration::from_secs(2)).unwrap();
        assert!(!collected.timed_out);
        assert!(collected.status.unwrap().success());
        assert_eq!(collected.stdout, b"ok");
        assert!(started.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn timeout_terminates_child_process_group() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let pid_file = env::temp_dir().join(format!(
            "exp-browser-timeout-{}-{nanos}.pid",
            std::process::id()
        ));
        let mut command = Command::new("/bin/sh");
        command
            .arg("-c")
            .arg(format!("echo $$ > '{}'; sleep 30", pid_file.display()));
        let started = Instant::now();
        let collected = run_with_timeout(command, Duration::from_millis(150)).unwrap();
        assert!(collected.timed_out);
        assert!(started.elapsed() < Duration::from_secs(5));
        let pid = std::fs::read_to_string(&pid_file)
            .unwrap()
            .trim()
            .to_owned();
        let _ = std::fs::remove_file(&pid_file);
        let status = Command::new("kill")
            .args(["-0", &pid])
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .unwrap();
        assert!(!status.success(), "timed out process group still alive");
    }
}
