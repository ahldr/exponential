use std::{ffi::OsString, io::Write, path::Path};

use exponential_org::{FileRevision, FileSnapshot, WriteError, create_resolution, read_revision};

use crate::exit::CliError;

fn snapshot(path: &Path) -> Result<FileSnapshot, CliError> {
    read_revision(path).map_err(|error| CliError::io(error.to_string()))
}

pub fn show(args: &[OsString], writer: &mut impl Write) -> Result<(), CliError> {
    for arg in args {
        let path = Path::new(arg);
        let source = snapshot(path)?;
        let text = std::str::from_utf8(&source.bytes)
            .map_err(|_| CliError::validation(format!("{} is not UTF-8", path.display())))?;
        writeln!(
            writer,
            "=== {} ===\nrevision: {}\n{}",
            path.display(),
            source.revision,
            text
        )
        .map_err(|error| CliError::io(format!("cannot display source: {error}")))?;
    }
    Ok(())
}

fn check(path: &Path, expected: &str) -> Result<FileRevision, CliError> {
    let current = snapshot(path).map_err(|error| {
        CliError::conflict(format!(
            "cannot recheck {}: {}",
            path.display(),
            error.message()
        ))
    })?;
    if current.revision.to_string() != expected {
        return Err(CliError::conflict(format!(
            "{} changed; inspect sources again",
            path.display()
        )));
    }
    Ok(current.revision)
}

pub fn resolve(args: &[OsString], writer: &mut impl Write) -> Result<(), CliError> {
    let left = Path::new(&args[0]);
    let right = Path::new(&args[2]);
    let left_revision = args[1]
        .to_str()
        .ok_or_else(|| CliError::validation("invalid revision"))?;
    let right_revision = args[3]
        .to_str()
        .ok_or_else(|| CliError::validation("invalid revision"))?;
    let resolution = snapshot(Path::new(&args[4]))?;
    let dest = Path::new(&args[5]);
    let left_revision = check(left, left_revision)?;
    let right_revision = check(right, right_revision)?;
    create_resolution(
        (left, left_revision),
        (right, right_revision),
        dest,
        &resolution.bytes,
    )
    .map_err(|error| match error {
        WriteError::StaleRevision { .. } => CliError::conflict(error.to_string()),
        _ => CliError::io(error.to_string()),
    })?;
    writeln!(
        writer,
        "Created {}; original sources remain unchanged",
        dest.display()
    )
    .map_err(|error| CliError::io(format!("cannot report resolution: {error}")))?;
    Ok(())
}
