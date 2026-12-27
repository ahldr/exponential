use std::env;
use std::io::{self, BufRead, Error, IsTerminal};
use std::path::PathBuf;
use std::thread;

#[cfg(target_os = "macos")]
use exponential_daemon::{ChangeFeed, VaultMutations};
use exponential_daemon::{MethodRegistry, VaultViews, WebServer, WebToken};

const USAGE: &str = "usage: web [--vault PATH] [--lock-dir PATH] [--open]";

#[derive(Debug)]
struct Options {
    vault: PathBuf,
    lock_dir: Option<PathBuf>,
    open: bool,
}

fn parse_args(args: impl IntoIterator<Item = String>) -> Result<Options, String> {
    let mut vault = PathBuf::from(".");
    let mut lock_dir = None;
    let mut open = false;
    let mut iter = args.into_iter();
    while let Some(argument) = iter.next() {
        match argument.as_str() {
            "-h" | "--help" => return Err(String::new()),
            "--open" => open = true,
            "--vault" => {
                let value = iter.next().ok_or("missing path after --vault")?;
                if value.is_empty() {
                    return Err("empty path after --vault".into());
                }
                vault = PathBuf::from(value);
            }
            "--lock-dir" => {
                let value = iter.next().ok_or("missing path after --lock-dir")?;
                if value.is_empty() {
                    return Err("empty path after --lock-dir".into());
                }
                lock_dir = Some(PathBuf::from(value));
            }
            _ => {
                if let Some(value) = argument.strip_prefix("--vault=") {
                    if value.is_empty() {
                        return Err("empty path after --vault=".into());
                    }
                    vault = PathBuf::from(value);
                } else if let Some(value) = argument.strip_prefix("--lock-dir=") {
                    if value.is_empty() {
                        return Err("empty path after --lock-dir=".into());
                    }
                    lock_dir = Some(PathBuf::from(value));
                } else {
                    return Err(format!("unknown argument: {argument}"));
                }
            }
        }
    }
    Ok(Options {
        vault,
        lock_dir,
        open,
    })
}

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let options = match parse_args(env::args().skip(1)) {
        Ok(options) => options,
        Err(error) if error.is_empty() => {
            println!("{USAGE}");
            return Ok(());
        }
        Err(error) => {
            eprintln!("error: {error}\n{USAGE}");
            return Err(Box::new(Error::other(error)));
        }
    };

    let editing = options.lock_dir.is_some();
    #[cfg(not(target_os = "macos"))]
    if editing {
        return Err(Box::new(Error::other(
            "--lock-dir title editing is available only on macOS",
        )));
    }

    let mut registry = MethodRegistry::with_builtins();
    let mut views = VaultViews::open(&options.vault, editing)?;
    if let Some(lock_dir) = &options.lock_dir {
        views = views.with_coordination_dir(lock_dir);
    }
    views.register(&mut registry)?;
    #[cfg(target_os = "macos")]
    if let Some(lock_dir) = &options.lock_dir {
        let feed = ChangeFeed::new("web-preview").map_err(|error| Error::other(error.message))?;
        feed.register(&mut registry)?;
        VaultMutations::open(&options.vault, lock_dir, feed)?.register(&mut registry)?;
    }

    let token = WebToken::generate()?;
    let secret = token.expose().to_owned();
    let server = WebServer::bind("127.0.0.1:0".parse()?, token, registry)?;
    let base_url = format!("http://{}", server.local_addr());
    println!("Open {base_url}");
    println!("Vault: {}", options.vault.display());
    if editing {
        println!("Editing: revision-checked title edits enabled");
    } else {
        println!("Editing: read-only (pass --lock-dir PATH to enable title edits)");
    }
    println!("Web access token: {secret}");
    if options.open {
        let launch = launch_url(&base_url, &secret);
        if let Err(reason) = open_browser(&launch) {
            eprintln!(
                "warning: could not open the browser ({reason}); open {base_url} and enter the token above"
            );
        }
    }
    if io::stdin().is_terminal() {
        println!("Press Enter to stop the service, or Ctrl-C.");
    } else {
        println!("Press Ctrl-C to stop the service.");
    }
    wait_for_stop();
    server.shutdown();
    Ok(())
}

fn encode_query_value(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            encoded.push(char::from(byte));
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

fn launch_url(base_url: &str, secret: &str) -> String {
    format!("{base_url}/?token={}", encode_query_value(secret))
}

fn open_browser(url: &str) -> Result<(), String> {
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(target_os = "linux")]
    let program = "xdg-open";
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        let _ = url;
        return Err("opening a browser is supported only on macOS and Linux".into());
    }
    #[cfg(any(target_os = "macos", target_os = "linux"))]
    {
        use std::process::Command;

        let status = Command::new(program)
            .arg(url)
            .status()
            .map_err(|error| format!("failed to run {program}: {error}"))?;
        if status.success() {
            Ok(())
        } else {
            Err(format!("{program} exited with {status}"))
        }
    }
}

fn wait_for_stop() {
    if !io::stdin().is_terminal() {
        park_forever();
    }
    wait_for_stop_lines(&mut io::stdin().lock());
}

fn wait_for_stop_lines(reader: &mut impl BufRead) {
    loop {
        let mut line = String::new();
        match reader.read_line(&mut line) {
            Ok(0) | Ok(_) => return,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(_) => park_forever(),
        }
    }
}

fn park_forever() -> ! {
    loop {
        thread::park();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_owned()).collect()
    }

    #[test]
    fn wait_for_stop_lines_returns_on_eof() {
        let mut input = io::Cursor::new(Vec::<u8>::new());
        wait_for_stop_lines(&mut input);
        let mut input = io::Cursor::new(b"\n".to_vec());
        wait_for_stop_lines(&mut input);
    }

    #[test]
    fn parses_vault_and_optional_lock_directory() {
        let options = parse_args(args(&[])).unwrap();
        assert_eq!(options.vault, PathBuf::from("."));
        assert_eq!(options.lock_dir, None);
        assert!(!options.open);

        let options = parse_args(args(&["--vault", "notes", "--lock-dir=state"])).unwrap();
        assert_eq!(options.vault, PathBuf::from("notes"));
        assert_eq!(options.lock_dir, Some(PathBuf::from("state")));
        assert!(!options.open);

        let options = parse_args(args(&["--open"])).unwrap();
        assert!(options.open);
        assert_eq!(
            launch_url("http://127.0.0.1:4321", "secret"),
            "http://127.0.0.1:4321/?token=secret"
        );
        assert_eq!(
            launch_url("http://127.0.0.1:4321", "a+b/c=d e"),
            "http://127.0.0.1:4321/?token=a%2Bb%2Fc%3Dd%20e"
        );

        assert_eq!(
            parse_args(args(&["--vault="])).unwrap_err(),
            "empty path after --vault="
        );
        assert_eq!(
            parse_args(args(&["--unknown"])).unwrap_err(),
            "unknown argument: --unknown"
        );
    }
}
