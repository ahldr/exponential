use std::env;
use std::fs;
use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::SocketAddr;
#[cfg(unix)]
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::process::{Child, ChildStdin, Command, Stdio};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

#[cfg(target_os = "macos")]
use exponential_daemon::{ChangeFeed, VaultMutations};
use exponential_daemon::{MethodRegistry, VaultViews, WebServer, WebToken};
use exponential_index::fixtures::{Fixture, FixtureKind};

pub struct TempWorkspace {
    root: PathBuf,
    vault: PathBuf,
    coordination: PathBuf,
    pub file_count: usize,
    pub total_bytes: usize,
}

impl TempWorkspace {
    pub fn create(kind: FixtureKind) -> Result<Self, String> {
        let root = unique_temp_dir(kind.name());
        let vault = root.join("vault");
        let coordination = root.join("coordination");
        fs::create_dir_all(&vault).map_err(|error| format!("cannot create vault: {error}"))?;
        fs::create_dir_all(&coordination)
            .map_err(|error| format!("cannot create coordination directory: {error}"))?;
        #[cfg(unix)]
        fs::set_permissions(&coordination, fs::Permissions::from_mode(0o700))
            .map_err(|error| format!("cannot restrict coordination directory: {error}"))?;
        let fixture = Fixture::generate(kind);
        fixture
            .write_to(&vault)
            .map_err(|error| format!("cannot write fixture: {error}"))?;
        Ok(Self {
            root,
            vault,
            coordination,
            file_count: fixture.files.len(),
            total_bytes: fixture.total_bytes(),
        })
    }

    pub fn vault(&self) -> &Path {
        &self.vault
    }

    pub fn coordination(&self) -> &Path {
        &self.coordination
    }
}

impl Drop for TempWorkspace {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn unique_temp_dir(label: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_nanos())
        .unwrap_or(0);
    env::temp_dir().join(format!(
        "exp-web-perf-{label}-{}-{nanos}",
        std::process::id()
    ))
}

pub struct Service {
    pub addr: SocketAddr,
    pub token: String,
    pub startup_ms: f64,
    stdin: Option<ChildStdin>,
    child: Option<Child>,
}

impl Service {
    pub fn spawn(vault: &Path, coordination: Option<&Path>) -> Result<Self, String> {
        let executable =
            env::current_exe().map_err(|error| format!("cannot resolve self: {error}"))?;
        let mut command = Command::new(executable);
        command
            .arg("--service-child")
            .arg("--vault")
            .arg(vault)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        if let Some(coordination) = coordination {
            command.arg("--lock-dir").arg(coordination);
        }
        let started = Instant::now();
        let mut child = command
            .spawn()
            .map_err(|error| format!("cannot start service child: {error}"))?;
        let mut stdin = child.stdin.take().ok_or("service child has no stdin")?;
        let stdout = child.stdout.take().ok_or("service child has no stdout")?;
        let mut reader = BufReader::new(stdout);
        let mut line = String::new();
        let bytes = reader
            .read_line(&mut line)
            .map_err(|error| format!("cannot read service startup line: {error}"))?;
        let startup_ms = started.elapsed().as_secs_f64() * 1000.0;
        if bytes == 0 || !line.starts_with("READY ") {
            let mut stderr = String::new();
            if let Some(mut stream) = child.stderr.take() {
                let _ = stream.read_to_string(&mut stderr);
            }
            let _ = child.kill();
            let _ = child.wait();
            return Err(format!(
                "service child failed to start (stdout: {:?}, stderr: {})",
                line.trim(),
                stderr.trim()
            ));
        }
        let mut parts = line.split_whitespace();
        let _ready = parts.next();
        let url = parts.next().ok_or("missing service URL")?;
        let token = parts.next().ok_or("missing service token")?.to_owned();
        let addr = url
            .strip_prefix("http://")
            .ok_or("service URL is not loopback HTTP")?
            .parse::<SocketAddr>()
            .map_err(|error| format!("invalid service address: {error}"))?;
        let _ = stdin.flush();
        Ok(Self {
            addr,
            token,
            startup_ms,
            stdin: Some(stdin),
            child: Some(child),
        })
    }

    pub fn stop(&mut self) {
        self.stdin.take();
        if let Some(mut child) = self.child.take() {
            let _ = child.wait();
        }
    }

    pub fn rss_kilobytes(&self) -> Option<u64> {
        let child = self.child.as_ref()?;
        let output = Command::new("ps")
            .args(["-o", "rss=", "-p", &child.id().to_string()])
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        String::from_utf8(output.stdout)
            .ok()?
            .trim()
            .parse::<u64>()
            .ok()
    }

    pub fn cpu_seconds(&self) -> Option<f64> {
        let child = self.child.as_ref()?;
        let output = Command::new("ps")
            .args(["-o", "time=", "-p", &child.id().to_string()])
            .output()
            .ok()?;
        if !output.status.success() {
            return None;
        }
        parse_cpu_time(&String::from_utf8(output.stdout).ok()?)
    }
}

impl Drop for Service {
    fn drop(&mut self) {
        if self.child.is_some() {
            self.stop();
        }
    }
}

fn parse_cpu_time(raw: &str) -> Option<f64> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let (days, rest) = match trimmed.split_once('-') {
        Some((days, rest)) => (days.parse::<f64>().ok()?, rest),
        None => (0.0, trimmed),
    };
    let mut seconds = 0.0;
    for part in rest.split(':') {
        seconds = seconds * 60.0 + part.parse::<f64>().ok()?;
    }
    Some(days * 86_400.0 + seconds)
}

pub fn run_service_child(
    vault: &Path,
    coordination: Option<&Path>,
) -> Result<(), Box<dyn std::error::Error>> {
    let editing = coordination.is_some();
    #[cfg(not(target_os = "macos"))]
    if editing {
        return Err("coordination directory editing is available only on macOS".into());
    }

    let mut registry = MethodRegistry::with_builtins();
    VaultViews::open(vault, editing)?.register(&mut registry)?;
    #[cfg(target_os = "macos")]
    if let Some(coordination) = coordination {
        let feed = ChangeFeed::new("web-perf").map_err(|error| io::Error::other(error.message))?;
        feed.register(&mut registry)?;
        VaultMutations::open(vault, coordination, feed)?.register(&mut registry)?;
    }

    let token = WebToken::generate()?;
    let secret = token.expose().to_owned();
    let server = WebServer::bind("127.0.0.1:0".parse()?, token, registry)?;
    println!("READY http://{} {secret}", server.local_addr());
    io::stdout().flush()?;
    let mut line = String::new();
    let _ = io::stdin().read_line(&mut line)?;
    server.shutdown();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_ps_cpu_time_formats() {
        assert!((parse_cpu_time("0:00.01").unwrap() - 0.01).abs() < 1e-9);
        assert!((parse_cpu_time("01:02:03.5").unwrap() - 3723.5).abs() < 1e-9);
        assert!((parse_cpu_time("1-00:00:01").unwrap() - 86_401.0).abs() < 1e-9);
        assert_eq!(parse_cpu_time(""), None);
    }
}
