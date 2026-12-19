use std::{
    env, fs,
    io::{self, Write},
    path::{Component, Path, PathBuf},
    process::ExitCode,
};

fn main() -> ExitCode {
    match run() {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("exp: {error}");
            ExitCode::from(2)
        }
    }
}

const USAGE: &str = "Usage: exp --version | exp files [--vault PATH] [--exclude PATH]...";

fn run() -> Result<(), String> {
    let mut args = env::args_os().skip(1);
    match args.next().as_deref().and_then(|arg| arg.to_str()) {
        Some("--version") if args.next().is_none() => {
            println!("exp {}", env!("CARGO_PKG_VERSION"));
            return Ok(());
        }
        Some("files") => {}
        _ => return Err(USAGE.into()),
    }

    let mut vault = None;
    let mut excludes = Vec::new();
    while let Some(arg) = args.next() {
        let option = arg.to_string_lossy();
        let mut path = || {
            args.next()
                .filter(|value| !value.is_empty())
                .map(PathBuf::from)
                .ok_or_else(|| format!("{option} requires a path; {USAGE}"))
        };
        match option.as_ref() {
            "--vault" if vault.is_none() => vault = Some(path()?),
            "--vault" => return Err("specify --vault only once".into()),
            "--exclude" => {
                let exclude = path()?;
                if exclude.is_absolute()
                    || exclude
                        .components()
                        .any(|component| component == Component::ParentDir)
                {
                    return Err(format!(
                        "exclusion must be a relative path inside the vault: {}",
                        exclude.display()
                    ));
                }
                excludes.push(exclude.strip_prefix(".").unwrap_or(&exclude).to_owned());
            }
            _ => return Err(format!("unknown option {option:?}; {USAGE}")),
        }
    }

    let root = vault.unwrap_or_else(|| PathBuf::from("."));
    let metadata = fs::symlink_metadata(&root)
        .map_err(|error| format!("cannot inspect vault {}: {error}", root.display()))?;
    if !metadata.is_dir() {
        return Err(format!("vault {} is not a directory", root.display()));
    }

    let files = discover(&root, &excludes)?;
    let mut stdout = io::stdout().lock();
    for file in files {
        writeln!(stdout, "{}", file.display())
            .map_err(|error| format!("cannot list files: {error}"))?;
    }
    Ok(())
}

fn discover(root: &Path, excludes: &[PathBuf]) -> Result<Vec<PathBuf>, String> {
    let mut pending = vec![PathBuf::new()];
    let mut files = Vec::new();
    while let Some(parent) = pending.pop() {
        let directory = root.join(&parent);
        let entries = fs::read_dir(&directory)
            .map_err(|error| format!("cannot read directory {}: {error}", directory.display()))?;
        for entry in entries {
            let entry = entry.map_err(|error| {
                format!("cannot read entry in {}: {error}", directory.display())
            })?;
            let name = entry.file_name();
            let relative = parent.join(&name);
            if name == ".git" || excludes.iter().any(|exclude| relative.starts_with(exclude)) {
                continue;
            }
            let kind = entry
                .file_type()
                .map_err(|error| format!("cannot inspect {}: {error}", entry.path().display()))?;
            if kind.is_dir() {
                pending.push(relative);
            } else if kind.is_file() && relative.extension().is_some_and(|ext| ext == "org") {
                files.push(relative);
            }
        }
    }
    files.sort();
    Ok(files)
}
