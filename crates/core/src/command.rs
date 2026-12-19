use crate::{EntityType, NodeRef, NodeRelationship, WorkflowState};

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum CommandName {
    CreateNode,
    SetWorkflowState,
    SetParent,
    SetRank,
    AddRelationship,
    EditTitle,
    ArchiveNode,
    DeleteNode,
}

impl CommandName {
    pub const ALL: &'static [Self] = &[
        Self::CreateNode,
        Self::SetWorkflowState,
        Self::SetParent,
        Self::SetRank,
        Self::AddRelationship,
        Self::EditTitle,
        Self::ArchiveNode,
        Self::DeleteNode,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::CreateNode => "node.create",
            Self::SetWorkflowState => "node.set_workflow_state",
            Self::SetParent => "node.set_parent",
            Self::SetRank => "node.set_rank",
            Self::AddRelationship => "relationship.add",
            Self::EditTitle => "node.edit_title",
            Self::ArchiveNode => "node.archive",
            Self::DeleteNode => "node.delete",
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Command {
    CreateNode {
        id: NodeRef,
        title: String,
        entity_type: EntityType,
        parent: Option<NodeRef>,
    },
    SetWorkflowState {
        target: NodeRef,
        state: WorkflowState,
    },
    SetParent {
        target: NodeRef,
        parent: Option<NodeRef>,
    },
    SetRank {
        target: NodeRef,
        rank: Option<String>,
    },
    AddRelationship(NodeRelationship),
    EditTitle {
        target: NodeRef,
        title: String,
    },
    ArchiveNode {
        target: NodeRef,
    },
    DeleteNode {
        target: NodeRef,
    },
}

impl Command {
    pub const fn name(&self) -> CommandName {
        match self {
            Self::CreateNode { .. } => CommandName::CreateNode,
            Self::SetWorkflowState { .. } => CommandName::SetWorkflowState,
            Self::SetParent { .. } => CommandName::SetParent,
            Self::SetRank { .. } => CommandName::SetRank,
            Self::AddRelationship(_) => CommandName::AddRelationship,
            Self::EditTitle { .. } => CommandName::EditTitle,
            Self::ArchiveNode { .. } => CommandName::ArchiveNode,
            Self::DeleteNode { .. } => CommandName::DeleteNode,
        }
    }

    pub fn validate(&self) -> Result<(), CommandValidationError> {
        match self {
            Self::CreateNode {
                title, id, parent, ..
            } => {
                validate_title(title)?;
                if parent.as_ref() == Some(id) {
                    return Err(CommandValidationError::SelfParent);
                }
            }
            Self::SetParent {
                target,
                parent: Some(parent),
            } if target == parent => {
                return Err(CommandValidationError::SelfParent);
            }
            Self::SetRank {
                rank: Some(rank), ..
            } if !valid_rank(rank) => {
                return Err(CommandValidationError::InvalidRank);
            }
            Self::AddRelationship(edge) if edge.source == edge.target => {
                return Err(CommandValidationError::SelfRelationship);
            }
            Self::EditTitle { title, .. } => validate_title(title)?,
            _ => {}
        }
        Ok(())
    }
}

pub(crate) fn valid_rank(rank: &str) -> bool {
    !rank.is_empty() && rank.bytes().all(|byte| byte.is_ascii_alphanumeric())
}

pub(crate) fn validate_title(title: &str) -> Result<(), CommandValidationError> {
    if title.trim().is_empty() {
        return Err(CommandValidationError::EmptyTitle);
    }
    if title.contains(['\r', '\n']) {
        return Err(CommandValidationError::MultilineTitle);
    }
    Ok(())
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Change {
    NodeCreated {
        id: NodeRef,
    },
    WorkflowStateChanged {
        target: NodeRef,
        state: WorkflowState,
    },
    ParentChanged {
        target: NodeRef,
        parent: Option<NodeRef>,
    },
    RankChanged {
        target: NodeRef,
        rank: Option<String>,
    },
    RelationshipAdded(NodeRelationship),
    TitleChanged {
        target: NodeRef,
        title: String,
    },
    NodeArchived {
        target: NodeRef,
    },
    NodeDeleted {
        target: NodeRef,
    },
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct ChangeResult {
    pub changes: Vec<Change>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CommandValidationError {
    EmptyTitle,
    MultilineTitle,
    SelfParent,
    SelfRelationship,
    InvalidRank,
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{EntityKind, NodeId};

    fn node(value: &str) -> NodeRef {
        NodeId::parse(value).unwrap().into()
    }

    #[test]
    fn creation_requires_a_single_nonblank_headline() {
        let create = |title: &str| Command::CreateNode {
            id: node("project"),
            title: title.into(),
            entity_type: EntityType::new(EntityKind::Project, None).unwrap(),
            parent: None,
        };
        assert_eq!(
            create(" \t").validate(),
            Err(CommandValidationError::EmptyTitle)
        );
        assert_eq!(
            create("Plan\n* Another node").validate(),
            Err(CommandValidationError::MultilineTitle)
        );
        assert!(create("Plan").validate().is_ok());
    }

    #[test]
    fn setting_a_parent_rejects_the_target_itself() {
        let command = Command::SetParent {
            target: node("project"),
            parent: Some(node("project")),
        };
        assert_eq!(command.validate(), Err(CommandValidationError::SelfParent));
    }
}
