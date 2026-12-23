use std::ffi::OsString;
use std::path::PathBuf;
use std::process::ExitCode;

use exponential_gui::VimBackendChoice;

#[derive(Debug, PartialEq, Eq)]
enum LaunchAction {
    Bundled {
        vim_backend: VimBackendChoice,
    },
    Vault {
        path: PathBuf,
        lock_dir: Option<PathBuf>,
        vim_backend: VimBackendChoice,
    },
    Help,
}

fn parse_args<I>(args: I, env_backend: Option<&str>) -> Result<LaunchAction, String>
where
    I: IntoIterator<Item = OsString>,
{
    let mut iter = args.into_iter();
    let mut vault: Option<PathBuf> = None;
    let mut lock_dir: Option<PathBuf> = None;
    let mut vim_backend: Option<VimBackendChoice> = None;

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
            "--lock-dir" => {
                if lock_dir.is_some() {
                    return Err("duplicate --lock-dir flag".to_owned());
                }
                let Some(path) = iter.next() else {
                    return Err("missing path after --lock-dir".to_owned());
                };
                if path.is_empty() {
                    return Err("empty path after --lock-dir".to_owned());
                }
                lock_dir = Some(PathBuf::from(path));
            }
            "--vim-backend" => {
                if vim_backend.is_some() {
                    return Err("duplicate --vim-backend flag".to_owned());
                }
                let Some(value) = iter.next() else {
                    return Err("missing value after --vim-backend".to_owned());
                };
                let Some(value_str) = value.to_str() else {
                    return Err(format!(
                        "invalid value after --vim-backend: {}",
                        value.to_string_lossy()
                    ));
                };
                vim_backend = Some(VimBackendChoice::parse(value_str)?);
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
                } else if let Some(rest) = text.strip_prefix("--lock-dir=") {
                    if lock_dir.is_some() {
                        return Err("duplicate --lock-dir flag".to_owned());
                    }
                    if rest.is_empty() {
                        return Err("empty path after --lock-dir=".to_owned());
                    }
                    lock_dir = Some(PathBuf::from(rest));
                } else if let Some(rest) = text.strip_prefix("--vim-backend=") {
                    if vim_backend.is_some() {
                        return Err("duplicate --vim-backend flag".to_owned());
                    }
                    vim_backend = Some(VimBackendChoice::parse(rest)?);
                } else {
                    return Err(format!("unknown argument: {text}"));
                }
            }
        }
    }

    let resolved_backend = match vim_backend {
        Some(choice) => choice,
        None => match env_backend.filter(|value| !value.trim().is_empty()) {
            Some(value) => VimBackendChoice::parse(value)?,
            None => VimBackendChoice::Auto,
        },
    };

    if lock_dir.is_some() && vault.is_none() {
        return Err("--lock-dir requires --vault".to_owned());
    }

    Ok(match vault {
        Some(path) => LaunchAction::Vault {
            path,
            lock_dir,
            vim_backend: resolved_backend,
        },
        None => LaunchAction::Bundled {
            vim_backend: resolved_backend,
        },
    })
}

fn main() -> ExitCode {
    let env_backend = std::env::var("EXPONENTIAL_VIM_BACKEND").ok();
    let action = match parse_args(std::env::args_os().skip(1), env_backend.as_deref()) {
        Ok(action) => action,
        Err(error) => {
            eprintln!(
                "error: {error}\nusage: exponential-gui [--vault PATH] [--lock-dir PATH] [--vim-backend auto|nvim|builtin]"
            );
            return ExitCode::from(2);
        }
    };

    match action {
        LaunchAction::Help => {
            println!(
                "usage: exponential-gui [--vault PATH] [--lock-dir PATH] [--vim-backend auto|nvim|builtin]"
            );
            ExitCode::SUCCESS
        }
        LaunchAction::Bundled { vim_backend } => {
            match exponential_gui::run_with_backend(vim_backend) {
                Ok(()) => ExitCode::SUCCESS,
                Err(error) => {
                    eprintln!("error: {error}");
                    ExitCode::FAILURE
                }
            }
        }
        LaunchAction::Vault {
            path,
            lock_dir,
            vim_backend,
        } => {
            match exponential_gui::run_vault_with_options(&path, lock_dir.as_deref(), vim_backend) {
                Ok(()) => ExitCode::SUCCESS,
                Err(error) => {
                    eprintln!("error: {error}");
                    ExitCode::FAILURE
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn os(values: &[&str]) -> Vec<OsString> {
        values.iter().map(OsString::from).collect()
    }

    #[test]
    fn parses_optional_vault_and_vim_backend_flags() {
        assert_eq!(
            parse_args(os(&[]), None),
            Ok(LaunchAction::Bundled {
                vim_backend: VimBackendChoice::Auto
            })
        );
        assert_eq!(
            parse_args(os(&[]), Some("builtin")),
            Ok(LaunchAction::Bundled {
                vim_backend: VimBackendChoice::Builtin
            })
        );
        assert_eq!(
            parse_args(os(&["--vim-backend", "nvim"]), Some("builtin")),
            Ok(LaunchAction::Bundled {
                vim_backend: VimBackendChoice::Nvim
            })
        );
        assert_eq!(
            parse_args(
                os(&["--vault", "/tmp/notes", "--vim-backend=builtin"]),
                None
            ),
            Ok(LaunchAction::Vault {
                path: PathBuf::from("/tmp/notes"),
                lock_dir: None,
                vim_backend: VimBackendChoice::Builtin
            })
        );
        assert_eq!(
            parse_args(os(&["--vault=/tmp/notes"]), None),
            Ok(LaunchAction::Vault {
                path: PathBuf::from("/tmp/notes"),
                lock_dir: None,
                vim_backend: VimBackendChoice::Auto
            })
        );
        assert_eq!(parse_args(os(&["--help"]), None), Ok(LaunchAction::Help));
        assert!(parse_args(os(&["--vault"]), None).is_err());
        assert!(parse_args(os(&["--vault="]), None).is_err());
        assert!(parse_args(os(&["--vim-backend"]), None).is_err());
        assert!(parse_args(os(&["--vim-backend=bogus"]), None).is_err());
        assert!(parse_args(os(&["--unknown"]), None).is_err());
        assert!(parse_args(os(&["--vault", "a", "--vault", "b"]), None).is_err());
        assert_eq!(
            parse_args(
                os(&["--vault", "/tmp/notes", "--lock-dir", "/tmp/locks"]),
                None
            ),
            Ok(LaunchAction::Vault {
                path: PathBuf::from("/tmp/notes"),
                lock_dir: Some(PathBuf::from("/tmp/locks")),
                vim_backend: VimBackendChoice::Auto
            })
        );
        assert_eq!(
            parse_args(os(&["--vault=/tmp/notes", "--lock-dir=/tmp/locks"]), None),
            Ok(LaunchAction::Vault {
                path: PathBuf::from("/tmp/notes"),
                lock_dir: Some(PathBuf::from("/tmp/locks")),
                vim_backend: VimBackendChoice::Auto
            })
        );
        assert!(parse_args(os(&["--lock-dir"]), None).is_err());
        assert!(parse_args(os(&["--lock-dir="]), None).is_err());
        assert!(parse_args(os(&["--lock-dir", "/tmp/locks"]), None).is_err());
        assert!(
            parse_args(
                os(&["--vault", "a", "--lock-dir", "b", "--lock-dir", "c"]),
                None
            )
            .is_err()
        );
    }
}
