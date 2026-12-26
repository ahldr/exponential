use std::env;
use std::io::{self, Error};
use std::path::PathBuf;

#[cfg(target_os = "macos")]
use exponential_daemon::{ChangeFeed, VaultMutations};
use exponential_daemon::{MethodRegistry, VaultViews, WebServer, WebToken};

const USAGE: &str = "usage: web [--vault PATH] [--lock-dir PATH]";

#[derive(Debug)]
struct Options {
    vault: PathBuf,
    lock_dir: Option<PathBuf>,
}

fn parse_args(args: impl IntoIterator<Item = String>) -> Result<Options, String> {
    let mut vault = PathBuf::from(".");
    let mut lock_dir = None;
    let mut iter = args.into_iter();
    while let Some(argument) = iter.next() {
        match argument.as_str() {
            "-h" | "--help" => return Err(String::new()),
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
    Ok(Options { vault, lock_dir })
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
        VaultMutations::open(&options.vault, lock_dir, feed)?.register(&mut registry)?;
    }

    let token = WebToken::generate()?;
    let secret = token.expose().to_owned();
    let server = WebServer::bind("127.0.0.1:0".parse()?, token, registry)?;
    println!("Open http://{}", server.local_addr());
    println!("Vault: {}", options.vault.display());
    if editing {
        println!("Editing: revision-checked title edits enabled");
    } else {
        println!("Editing: read-only (pass --lock-dir PATH to enable title edits)");
    }
    println!("Web access token: {secret}");
    println!("Press Enter to stop the service.");
    let mut line = String::new();
    io::stdin().read_line(&mut line)?;
    server.shutdown();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_owned()).collect()
    }

    #[test]
    fn parses_vault_and_optional_lock_directory() {
        let options = parse_args(args(&[])).unwrap();
        assert_eq!(options.vault, PathBuf::from("."));
        assert_eq!(options.lock_dir, None);

        let options = parse_args(args(&["--vault", "notes", "--lock-dir=state"])).unwrap();
        assert_eq!(options.vault, PathBuf::from("notes"));
        assert_eq!(options.lock_dir, Some(PathBuf::from("state")));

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
