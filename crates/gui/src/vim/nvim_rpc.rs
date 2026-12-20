use std::collections::VecDeque;
use std::ffi::{OsStr, OsString};
use std::io::{self, BufReader, BufWriter, Read, Write};
use std::process::{Child, ChildStderr, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{Arc, Mutex, mpsc};
use std::thread;
use std::time::{Duration, Instant};

use super::msgpack::{
    CodecError, RpcMessage, Value, read_rpc_message, write_notification, write_request,
};
use super::types::EngineError;

const STDERR_CAP: usize = 8 * 1024;
const MAX_NOTIFICATIONS: usize = 512;
const SHUTDOWN_GRACE: Duration = Duration::from_millis(150);
const SHUTDOWN_POLL_INTERVAL: Duration = Duration::from_millis(5);
const NVIM_ARGS: [&str; 9] = [
    "--embed",
    "--headless",
    "--clean",
    "-u",
    "NONE",
    "-i",
    "NONE",
    "--noplugin",
    "-n",
];

pub struct NvimRpc {
    child: Child,
    stdin: Option<BufWriter<ChildStdin>>,
    rx: mpsc::Receiver<Result<RpcMessage, CodecError>>,
    next_msgid: u32,
    notifications: VecDeque<(String, Vec<Value>)>,
    stderr: Arc<Mutex<Vec<u8>>>,
}

impl NvimRpc {
    pub fn spawn(program: Option<&OsStr>) -> Result<Self, EngineError> {
        let binary = resolve_program_with(program, std::env::var_os("EXPONENTIAL_NVIM_BIN"));
        let mut child = Command::new(&binary)
            .args(NVIM_ARGS)
            .current_dir(std::env::temp_dir())
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .spawn()
            .map_err(|err| {
                EngineError::SpawnFailed(format!("'{}': {err}", binary.to_string_lossy()))
            })?;

        let Some(stdin) = child.stdin.take() else {
            terminate_child(&mut child);
            return Err(EngineError::SpawnFailed(
                "missing child stdin pipe".to_owned(),
            ));
        };
        let Some(stdout) = child.stdout.take() else {
            terminate_child(&mut child);
            return Err(EngineError::SpawnFailed(
                "missing child stdout pipe".to_owned(),
            ));
        };
        let Some(stderr) = child.stderr.take() else {
            terminate_child(&mut child);
            return Err(EngineError::SpawnFailed(
                "missing child stderr pipe".to_owned(),
            ));
        };

        let rx = match spawn_stdout_reader(stdout) {
            Ok(rx) => rx,
            Err(err) => {
                terminate_child(&mut child);
                return Err(err);
            }
        };

        let stderr_buf = match spawn_stderr_drainer(stderr) {
            Ok(buf) => buf,
            Err(err) => {
                terminate_child(&mut child);
                return Err(err);
            }
        };

        Ok(Self {
            child,
            stdin: Some(BufWriter::new(stdin)),
            rx,
            next_msgid: 1,
            notifications: VecDeque::new(),
            stderr: stderr_buf,
        })
    }

    pub fn call(
        &mut self,
        method: &str,
        params: Vec<Value>,
        timeout: Duration,
    ) -> Result<Value, EngineError> {
        let msgid = self.next_msgid;
        self.next_msgid = self.next_msgid.wrapping_add(1);

        let write_result = {
            let Some(stdin) = self.stdin.as_mut() else {
                return Err(self.disconnected_error(format!("{method}: stdin closed")));
            };
            write_request(stdin, msgid, method, &params)
                .and_then(|()| stdin.flush().map_err(|err| CodecError::Io(err.to_string())))
        };
        if let Err(err) = write_result {
            return Err(self.disconnected_error(format!("{method}: write failed: {err}")));
        }

        let deadline = Instant::now() + timeout;
        loop {
            let remaining = deadline.saturating_duration_since(Instant::now());
            match self.rx.recv_timeout(remaining) {
                Ok(Ok(RpcMessage::Response {
                    msgid: id,
                    error,
                    result,
                })) if id == msgid => {
                    if error != Value::Nil {
                        return Err(EngineError::Rpc(format!("{method}: {error:?}")));
                    }
                    return Ok(result);
                }
                Ok(Ok(RpcMessage::Notification {
                    method: event,
                    params,
                })) => {
                    self.push_notification(event, params);
                }
                Ok(Ok(RpcMessage::Response { .. } | RpcMessage::Request { .. })) => {}
                Ok(Err(CodecError::UnexpectedEof)) => {
                    return Err(self.disconnected_error(format!("{method}: stdout EOF")));
                }
                Ok(Err(err)) => {
                    return Err(self.disconnected_error(format!("{method}: decode failed: {err}")));
                }
                Err(mpsc::RecvTimeoutError::Timeout) => {
                    return Err(self.timeout_error(method, timeout));
                }
                Err(mpsc::RecvTimeoutError::Disconnected) => {
                    return Err(self.disconnected_error(format!("{method}: reader closed")));
                }
            }
            if Instant::now() >= deadline {
                return Err(self.timeout_error(method, timeout));
            }
        }
    }

    pub fn notify(&mut self, method: &str, params: Vec<Value>) -> Result<(), EngineError> {
        let write_result = {
            let Some(stdin) = self.stdin.as_mut() else {
                return Err(self.disconnected_error(format!("{method}: stdin closed")));
            };
            write_notification(stdin, method, &params)
                .and_then(|()| stdin.flush().map_err(|err| CodecError::Io(err.to_string())))
        };
        write_result
            .map_err(|err| self.disconnected_error(format!("{method}: write failed: {err}")))
    }

    pub fn take_notifications(&mut self) -> Vec<(String, Vec<Value>)> {
        while let Ok(item) = self.rx.try_recv() {
            match item {
                Ok(RpcMessage::Notification { method, params }) => {
                    self.push_notification(method, params);
                }
                Ok(RpcMessage::Request { .. } | RpcMessage::Response { .. }) => {}
                Err(_) => break,
            }
        }
        self.notifications.drain(..).collect()
    }

    pub fn stderr_tail(&self) -> String {
        let guard = self
            .stderr
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner);
        String::from_utf8_lossy(&guard).trim().to_owned()
    }

    fn push_notification(&mut self, method: String, params: Vec<Value>) {
        while self.notifications.len() >= MAX_NOTIFICATIONS {
            self.notifications.pop_front();
        }
        self.notifications.push_back((method, params));
    }

    fn timeout_error(&self, method: &str, timeout: Duration) -> EngineError {
        self.disconnected_error(format!(
            "{method}: timed out after {} ms",
            timeout.as_millis()
        ))
    }

    fn disconnected_error(&self, detail: String) -> EngineError {
        let stderr = self.stderr_tail();
        if stderr.is_empty() {
            EngineError::Disconnected(detail)
        } else {
            EngineError::Disconnected(format!("{detail} (stderr: {stderr})"))
        }
    }
}

impl Drop for NvimRpc {
    fn drop(&mut self) {
        let _ = self.notify("nvim_input", vec![Value::from("<C-\\><C-n>")]);
        let _ = self.notify("nvim_command", vec![Value::from("qa!")]);
        // Closing stdin forces Neovim to exit even if it is blocked on an input prompt.
        drop(self.stdin.take());

        let deadline = Instant::now() + SHUTDOWN_GRACE;
        loop {
            match self.child.try_wait() {
                Ok(Some(_)) => return,
                Ok(None) => {
                    if Instant::now() >= deadline {
                        break;
                    }
                    thread::sleep(SHUTDOWN_POLL_INTERVAL);
                }
                Err(_) => break,
            }
        }
        terminate_child(&mut self.child);
    }
}

fn resolve_program_with(program: Option<&OsStr>, env_override: Option<OsString>) -> OsString {
    if let Some(path) = program {
        return path.to_os_string();
    }
    if let Some(path) = env_override
        && !path.is_empty()
    {
        return path;
    }
    OsString::from("nvim")
}

fn spawn_stdout_reader(
    stdout: ChildStdout,
) -> Result<mpsc::Receiver<Result<RpcMessage, CodecError>>, EngineError> {
    let (tx, rx) = mpsc::channel();
    thread::Builder::new()
        .name("exp-nvim-stdout".to_owned())
        .spawn(move || {
            let mut reader = BufReader::new(stdout);
            loop {
                match read_rpc_message(&mut reader) {
                    Ok(message) => {
                        if tx.send(Ok(message)).is_err() {
                            break;
                        }
                    }
                    Err(err) => {
                        let _ = tx.send(Err(err));
                        break;
                    }
                }
            }
        })
        .map_err(|err| EngineError::SpawnFailed(format!("stdout reader thread: {err}")))?;
    Ok(rx)
}

fn spawn_stderr_drainer(mut stderr: ChildStderr) -> Result<Arc<Mutex<Vec<u8>>>, EngineError> {
    let buffer = Arc::new(Mutex::new(Vec::new()));
    let shared = Arc::clone(&buffer);
    thread::Builder::new()
        .name("exp-nvim-stderr".to_owned())
        .spawn(move || {
            let mut chunk = [0u8; 1024];
            loop {
                match stderr.read(&mut chunk) {
                    Ok(0) => break,
                    Ok(read) => {
                        let mut guard = shared
                            .lock()
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        append_bounded(&mut guard, &chunk[..read], STDERR_CAP);
                    }
                    Err(err) if err.kind() == io::ErrorKind::Interrupted => continue,
                    Err(_) => break,
                }
            }
        })
        .map_err(|err| EngineError::SpawnFailed(format!("stderr reader thread: {err}")))?;
    Ok(buffer)
}

fn append_bounded(buf: &mut Vec<u8>, chunk: &[u8], cap: usize) {
    if chunk.len() >= cap {
        buf.clear();
        buf.extend_from_slice(&chunk[chunk.len() - cap..]);
        return;
    }
    let overflow = (buf.len() + chunk.len()).saturating_sub(cap);
    if overflow > 0 {
        buf.drain(..overflow);
    }
    buf.extend_from_slice(chunk);
}

fn terminate_child(child: &mut Child) {
    let _ = child.kill();
    let _ = child.wait();
}

#[cfg(test)]
mod tests {
    use std::ffi::{OsStr, OsString};

    use super::{append_bounded, resolve_program_with};

    #[test]
    fn resolves_program_precedence() {
        assert_eq!(
            resolve_program_with(
                Some(OsStr::new("/custom/nvim")),
                Some(OsString::from("/env/nvim"))
            ),
            OsString::from("/custom/nvim")
        );
        assert_eq!(
            resolve_program_with(None, Some(OsString::from("/env/nvim"))),
            OsString::from("/env/nvim")
        );
        assert_eq!(
            resolve_program_with(None, Some(OsString::new())),
            OsString::from("nvim")
        );
        assert_eq!(resolve_program_with(None, None), OsString::from("nvim"));
    }

    #[test]
    fn keeps_bounded_stderr_tail() {
        let mut buf = Vec::new();
        append_bounded(&mut buf, b"abcd", 6);
        append_bounded(&mut buf, b"efgh", 6);
        assert_eq!(buf, b"cdefgh");

        append_bounded(&mut buf, b"0123456789", 6);
        assert_eq!(buf, b"456789");
    }
}
