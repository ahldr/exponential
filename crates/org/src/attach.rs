use std::fmt;
use std::path::{Path, PathBuf};

use crate::Section;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum AttachmentPathError {
    EmptyTarget,
    AbsolutePath,
    PathTraversal,
    InvalidPath,
    MissingDirectory,
    InvalidNodeId,
}

impl fmt::Display for AttachmentPathError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::EmptyTarget => write!(f, "attachment target path is empty"),
            Self::AbsolutePath => write!(f, "attachment path must be relative"),
            Self::PathTraversal => {
                write!(f, "attachment path must not traverse parent directories")
            }
            Self::InvalidPath => write!(f, "attachment path contains invalid characters"),
            Self::MissingDirectory => {
                write!(f, "attachment has neither a DIR property nor a node ID")
            }
            Self::InvalidNodeId => {
                write!(
                    f,
                    "node ID is not valid for an org-attach ID-based directory"
                )
            }
        }
    }
}

impl std::error::Error for AttachmentPathError {}

pub fn section_attach_dir<'a>(section: &Section<'a>) -> Option<&'a str> {
    let entries = &section.properties.as_ref()?.entries;
    let find = |target: &str| {
        entries
            .iter()
            .find(|entry| entry.name.as_str().eq_ignore_ascii_case(target))
            .map(|entry| entry.value.as_str())
            .filter(|value| !value.is_empty())
    };
    find("DIR").or_else(|| find("ATTACH_DIR"))
}

pub fn attachment_base_dir(
    vault_root: &Path,
    source_path: &str,
) -> Result<PathBuf, AttachmentPathError> {
    let clean = clean_relative_path(source_path, false)?;
    Ok(match clean.parent() {
        Some(parent) if !parent.as_os_str().is_empty() => vault_root.join(parent),
        _ => vault_root.to_path_buf(),
    })
}

pub fn resolve_attachment_path(
    base_dir: &Path,
    attach_root: &Path,
    attach_dir: Option<&str>,
    node_id: Option<&str>,
    target: &str,
) -> Result<PathBuf, AttachmentPathError> {
    let rel_target = clean_relative_path(target, false)?;
    let dir = match attach_dir {
        Some(explicit) => {
            let rel_dir = clean_relative_path(explicit, true)?;
            if rel_dir.as_os_str().is_empty() {
                base_dir.to_path_buf()
            } else {
                base_dir.join(rel_dir)
            }
        }
        None => {
            let id = node_id.ok_or(AttachmentPathError::MissingDirectory)?;
            let (prefix, rest) = id_attach_segments(id)?;
            attach_root.join(prefix).join(rest)
        }
    };
    Ok(dir.join(rel_target))
}

fn clean_relative_path(raw: &str, allow_current_dir: bool) -> Result<PathBuf, AttachmentPathError> {
    if raw.trim().is_empty() {
        return Err(if allow_current_dir {
            AttachmentPathError::InvalidPath
        } else {
            AttachmentPathError::EmptyTarget
        });
    }
    if raw.contains('\0') {
        return Err(AttachmentPathError::InvalidPath);
    }
    if raw.starts_with('/') || raw.starts_with('\\') || has_windows_prefix(raw) {
        return Err(AttachmentPathError::AbsolutePath);
    }
    if raw.contains('\\') {
        if raw.split(['/', '\\']).any(|segment| segment == "..") {
            return Err(AttachmentPathError::PathTraversal);
        }
        return Err(AttachmentPathError::InvalidPath);
    }

    let mut out = PathBuf::new();
    for segment in raw.split('/') {
        match segment {
            "" | "." => {}
            ".." => return Err(AttachmentPathError::PathTraversal),
            part => out.push(part),
        }
    }

    if out.as_os_str().is_empty() && !allow_current_dir {
        return Err(AttachmentPathError::EmptyTarget);
    }
    Ok(out)
}

fn id_attach_segments(node_id: &str) -> Result<(&str, &str), AttachmentPathError> {
    if node_id.contains('\0') || has_windows_prefix(node_id) {
        return Err(AttachmentPathError::InvalidNodeId);
    }
    if node_id.contains('/') || node_id.contains('\\') {
        if node_id.split(['/', '\\']).any(|segment| segment == "..") {
            return Err(AttachmentPathError::PathTraversal);
        }
        return Err(AttachmentPathError::InvalidNodeId);
    }

    let mut indices = node_id.char_indices();
    let _ = indices.next().ok_or(AttachmentPathError::InvalidNodeId)?;
    let _ = indices.next().ok_or(AttachmentPathError::InvalidNodeId)?;
    let Some((split_at, _)) = indices.next() else {
        return Err(AttachmentPathError::InvalidNodeId);
    };

    let prefix = &node_id[..split_at];
    let rest = &node_id[split_at..];
    if matches!(prefix, "." | "..") || matches!(rest, "." | "..") {
        return Err(AttachmentPathError::PathTraversal);
    }
    Ok((prefix, rest))
}

fn has_windows_prefix(raw: &str) -> bool {
    let bytes = raw.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}
