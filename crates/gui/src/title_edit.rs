use std::fmt;

use exponential_core::{Command, CommandValidationError, NodeId};
use exponential_org::{
    Edit, EditError, EditTarget, FileRevision, WriteCoordinator, WriteError, edit,
};

use crate::source::Node;
use crate::vault::VaultAccess;

#[derive(Debug)]
pub(crate) enum TitleEditError {
    ReadOnly,
    NoSelection,
    FileNode,
    MissingPersistentId,
    MissingSource,
    NoActiveEdit,
    CountedTitleEdit,
    DuplicateId(String),
    InvalidPersistentId,
    InvalidTitle(CommandValidationError),
    Edit(EditError),
    Write(WriteError),
}

impl fmt::Display for TitleEditError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::ReadOnly => {
                f.write_str("Read-only preview: open a vault with --vault to edit titles")
            }
            Self::NoSelection => f.write_str("Cannot edit title: no headline is selected"),
            Self::FileNode => f.write_str("Cannot edit title: select a headline, not a file node"),
            Self::MissingPersistentId => {
                f.write_str("Cannot edit title: headline has no persistent Org ID")
            }
            Self::MissingSource => {
                f.write_str("Cannot edit title: headline source is missing; use :reload")
            }
            Self::NoActiveEdit => f.write_str("Cannot save title: no title edit is active"),
            Self::CountedTitleEdit => {
                f.write_str("Counts do not apply to title edits; press i or a")
            }
            Self::DuplicateId(id) => {
                write!(f, "Cannot edit title: duplicate Org ID {id}")
            }
            Self::InvalidPersistentId => {
                f.write_str("Cannot edit title: persistent Org ID is invalid")
            }
            Self::InvalidTitle(error) => match error {
                CommandValidationError::EmptyTitle => {
                    f.write_str("Cannot save title: title must not be empty")
                }
                CommandValidationError::MultilineTitle => {
                    f.write_str("Cannot save title: title must be a single line")
                }
                _ => f.write_str("Cannot save title: invalid title"),
            },
            Self::Edit(error) => write_edit_error(f, *error),
            Self::Write(error @ WriteError::StaleRevision { .. }) => write!(
                f,
                "Cannot save title: {error}; external changes were not overwritten; use :reload"
            ),
            Self::Write(error @ WriteError::PendingMove { .. }) => write!(
                f,
                "Cannot save title: {error}; reconcile and acknowledge the move journal before editing"
            ),
            Self::Write(error) => write!(f, "Cannot save title: {error}"),
        }
    }
}

impl std::error::Error for TitleEditError {}

fn write_edit_error(f: &mut fmt::Formatter<'_>, error: EditError) -> fmt::Result {
    match error {
        EditError::Ambiguous("duplicate ID") => {
            f.write_str("Cannot save title: duplicate Org ID; resolve duplicates before editing")
        }
        EditError::Invalid("replacement changes another headline field") => {
            f.write_str("Cannot save title: title would be read as another Org headline field")
        }
        EditError::Invalid("expected a nonempty, trimmed single line") => {
            f.write_str("Cannot save title: title must be nonempty and trimmed")
        }
        other => write!(f, "Cannot save title: {other}"),
    }
}

pub(crate) fn editable_headline_id<'a>(
    node: &'a Node,
    nodes: &[Node],
) -> Result<&'a str, TitleEditError> {
    if node.level == 0 {
        return Err(TitleEditError::FileNode);
    }
    let Some(id) = node.persistent_id.as_deref() else {
        return Err(TitleEditError::MissingPersistentId);
    };
    if nodes
        .iter()
        .filter(|other| other.persistent_id.as_deref() == Some(id))
        .count()
        != 1
    {
        return Err(TitleEditError::DuplicateId(id.to_owned()));
    }
    Ok(id)
}

pub(crate) fn write_title(
    access: &VaultAccess,
    node: &Node,
    nodes: &[Node],
    source: &str,
    title: &str,
) -> Result<String, TitleEditError> {
    let id = editable_headline_id(node, nodes)?;
    let target = NodeId::parse(id).map_err(|_| TitleEditError::InvalidPersistentId)?;
    let command = Command::EditTitle {
        target: target.into(),
        title: title.to_owned(),
    };
    command.validate().map_err(TitleEditError::InvalidTitle)?;
    let updated = edit(source, source, EditTarget::Id(id), Edit::Title(title))
        .map_err(TitleEditError::Edit)?;
    let expected = FileRevision::from_bytes(source.as_bytes());
    WriteCoordinator::new(&access.lock_dir)
        .write_checked_with_metadata_guard(
            &access.root.join(&node.path),
            expected,
            updated.as_bytes(),
        )
        .map_err(TitleEditError::Write)?;
    Ok(updated)
}
