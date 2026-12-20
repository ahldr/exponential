use std::ffi::OsString;
use std::path::PathBuf;
use std::process::ExitCode;

#[derive(Debug, PartialEq, Eq)]
enum LaunchAction {
    Bundled,
    Vault(PathBuf),
    Help,
}

fn parse_args<I>(args: I) -> Result<LaunchAction, String>
where
    I: IntoIterator<Item = OsString>,
{
    let mut iter = args.into_iter();
    let mut vault: Option<PathBuf> = None;

    while let Some(arg) = iter.next() {
        let Some(text) = arg.to_str() else {
            return Err(format!("unexpected argument: {}", arg.to_string_lossy()));
        };
        match text {
            "-h" | "--help" => return Ok(LaunchAction::Help),
            "--vault" => {
                if vault.is_some() {
                    return Err("duplicate --vault flag".to_owned());
                }
                let Some(path) = iter.next() else {
                    return Err("missing path after --vault".to_owned());
                };
                if path.is_empty() {
                    return Err("empty path after --vault".to_owned());
                }
                vault = Some(PathBuf::from(path));
            }
            _ => {
                if let Some(rest) = text.strip_prefix("--vault=") {
                    if vault.is_some() {
                        return Err("duplicate --vault flag".to_owned());
                    }
                    if rest.is_empty() {
                        return Err("empty path after --vault=".to_owned());
                    }
                    vault = Some(PathBuf::from(rest));
                } else {
                    return Err(format!("unknown argument: {text}"));
                }
            }
        }
    }

    Ok(match vault {
        Some(path) => LaunchAction::Vault(path),
        None => LaunchAction::Bundled,
    })
}

fn main() -> ExitCode {
    let action = match parse_args(std::env::args_os().skip(1)) {
        Ok(action) => action,
        Err(error) => {
            eprintln!("error: {error}\nusage: exponential-gui [--vault PATH]");
            return ExitCode::from(2);
        }
    };

    match action {
        LaunchAction::Help => {
            println!("usage: exponential-gui [--vault PATH]");
            ExitCode::SUCCESS
        }
        LaunchAction::Bundled => match exponential_gui::run() {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => {
                eprintln!("error: {error}");
                ExitCode::FAILURE
            }
        },
        LaunchAction::Vault(path) => match exponential_gui::run_vault(&path) {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => {
                eprintln!("error: {error}");
                ExitCode::FAILURE
            }
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn os(values: &[&str]) -> Vec<OsString> {
        values.iter().map(OsString::from).collect()
    }

    #[test]
    fn parses_optional_vault_flag_and_rejects_invalid_args() {
        assert_eq!(parse_args(os(&[])), Ok(LaunchAction::Bundled));
        assert_eq!(
            parse_args(os(&["--vault", "/tmp/notes"])),
            Ok(LaunchAction::Vault(PathBuf::from("/tmp/notes")))
        );
        assert_eq!(
            parse_args(os(&["--vault=/tmp/notes"])),
            Ok(LaunchAction::Vault(PathBuf::from("/tmp/notes")))
        );
        assert_eq!(parse_args(os(&["--help"])), Ok(LaunchAction::Help));
        assert!(parse_args(os(&["--vault"])).is_err());
        assert!(parse_args(os(&["--vault="])).is_err());
        assert!(parse_args(os(&["--unknown"])).is_err());
        assert!(parse_args(os(&["--vault", "a", "--vault", "b"])).is_err());
    }
}
