use std::collections::HashMap;

use crate::graph::{self, DependencyStatus};
use crate::transaction::Revision;
use crate::validation::valid_rank;
use crate::{
    Change, ChangeResult, Command, CommandValidationError, EntityType, NodeRef, NodeRelationship,
    Relationship, Workflow, WorkflowState,
};

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DomainNode {
    pub id: NodeRef,
    pub title: String,
    pub entity_type: EntityType,
    pub parent: Option<NodeRef>,
    pub archived: bool,
    pub rank: Option<String>,
}

#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct DomainState {
    pub(crate) nodes: HashMap<NodeRef, DomainNode>,
    pub(crate) relationships: Vec<NodeRelationship>,
    pub(crate) revision: Revision,
}

impl DomainState {
    pub fn new(nodes: impl IntoIterator<Item = DomainNode>) -> Result<Self, LifecycleError> {
        let mut state = Self::default();
        for node in nodes {
            if state.nodes.contains_key(&node.id) {
                return Err(LifecycleError::DuplicateNode);
            }
            state.nodes.insert(node.id.clone(), node);
        }
        for node in state.nodes.values() {
            if node.rank.as_deref().is_some_and(|rank| !valid_rank(rank)) {
                return Err(LifecycleError::InvalidCommand(
                    CommandValidationError::InvalidRank,
                ));
            }
            if node
                .parent
                .as_ref()
                .is_some_and(|parent| !state.nodes.contains_key(parent))
            {
                return Err(LifecycleError::UnknownParent);
            }
        }
        if let Some(path) = graph::parent_cycle(&state.nodes) {
            return Err(LifecycleError::ParentCycle(path));
        }
        Ok(state)
    }

    pub fn with_revision(mut self, revision: Revision) -> Self {
        self.revision = revision;
        self
    }

    pub const fn revision(&self) -> Revision {
        self.revision
    }

    pub fn record_external_change(&mut self) -> Revision {
        self.revision = self.revision.next();
        self.revision
    }

    pub fn get(&self, id: &NodeRef) -> Option<&DomainNode> {
        self.nodes.get(id)
    }

    pub fn relationships(&self) -> &[NodeRelationship] {
        &self.relationships
    }

    /// Sort ranked nodes by rank, then ties by vault-relative path and source position.
    pub fn ordered<'a>(
        &'a self,
        path_and_position: &HashMap<NodeRef, (String, usize)>,
    ) -> Vec<&'a DomainNode> {
        graph::ordered(self.nodes.values(), path_and_position)
    }

    /// Report prerequisites that block this node, regardless of its own workflow state.
    pub fn dependency_status(&self, target: &NodeRef) -> DependencyStatus {
        graph::blocked_status(target, &self.nodes, &self.relationships)
    }

    fn reject_children(&self, target: &NodeRef) -> Result<(), LifecycleError> {
        if self
            .nodes
            .values()
            .any(|node| node.parent.as_ref() == Some(target))
        {
            return Err(LifecycleError::HasChildren);
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum LifecycleError {
    DuplicateNode,
    UnknownTarget,
    UnknownParent,
    ParentCycle(Vec<NodeRef>),
    DependencyCycle(Vec<NodeRef>),
    ForeignWorkflowState,
    MissingWorkflowState,
    InvalidWorkflowTransition,
    HasChildren,
    AlreadyArchived,
    InvalidCommand(CommandValidationError),
    UnknownRelationshipSource,
}

/// Validate before mutation: an error must leave the entire state intact.
/// Archiving retains a leaf's identity; deleting removes it from this state.
pub fn apply(
    state: &mut DomainState,
    workflow: &Workflow,
    command: Command,
) -> Result<ChangeResult, LifecycleError> {
    let change = apply_step(state, workflow, command)?;
    state.revision = state.revision.next();
    Ok(ChangeResult {
        changes: vec![change],
    })
}

pub(crate) fn apply_step(
    state: &mut DomainState,
    workflow: &Workflow,
    command: Command,
) -> Result<Change, LifecycleError> {
    command.validate().map_err(LifecycleError::InvalidCommand)?;
    let change = match command {
        Command::CreateNode {
            id,
            title,
            entity_type,
            parent,
        } => {
            if state.nodes.contains_key(&id) {
                return Err(LifecycleError::DuplicateNode);
            }
            if parent
                .as_ref()
                .is_some_and(|parent| !state.nodes.contains_key(parent))
            {
                return Err(LifecycleError::UnknownParent);
            }
            if let Some(initial) = entity_type.state() {
                validate_workflow_state(workflow, initial)?;
            }
            state.nodes.insert(
                id.clone(),
                DomainNode {
                    id: id.clone(),
                    title,
                    entity_type,
                    parent,
                    archived: false,
                    rank: None,
                },
            );
            Change::NodeCreated { id }
        }
        Command::EditTitle { target, title } => {
            let node = state
                .nodes
                .get_mut(&target)
                .ok_or(LifecycleError::UnknownTarget)?;
            node.title = title.clone();
            Change::TitleChanged { target, title }
        }
        Command::SetWorkflowState {
            target,
            state: new_state,
        } => {
            validate_workflow_state(workflow, &new_state)?;
            let node = state
                .nodes
                .get_mut(&target)
                .ok_or(LifecycleError::UnknownTarget)?;
            let old_state = node
                .entity_type
                .state()
                .ok_or(LifecycleError::MissingWorkflowState)?;
            validate_workflow_state(workflow, old_state)?;
            if old_state.is_terminal() && new_state.is_terminal() {
                return Err(LifecycleError::InvalidWorkflowTransition);
            }
            node.entity_type = EntityType::new(node.entity_type.kind(), Some(new_state.clone()))
                .map_err(|_| LifecycleError::MissingWorkflowState)?;
            Change::WorkflowStateChanged {
                target,
                state: new_state,
            }
        }
        Command::SetParent { target, parent } => {
            if parent
                .as_ref()
                .is_some_and(|parent| !state.nodes.contains_key(parent))
            {
                return Err(LifecycleError::UnknownParent);
            }
            if let Some(path) =
                graph::parent_cycle_if_changed(&target, parent.as_ref(), &state.nodes)
            {
                return Err(LifecycleError::ParentCycle(path));
            }
            state
                .nodes
                .get_mut(&target)
                .ok_or(LifecycleError::UnknownTarget)?
                .parent = parent.clone();
            Change::ParentChanged { target, parent }
        }
        Command::SetRank { target, rank } => {
            let node = state
                .nodes
                .get_mut(&target)
                .ok_or(LifecycleError::UnknownTarget)?;
            node.rank = rank.clone();
            Change::RankChanged { target, rank }
        }
        Command::AddRelationship(edge) => {
            if !state.nodes.contains_key(&edge.source) {
                return Err(LifecycleError::UnknownRelationshipSource);
            }
            if edge.kind == Relationship::DependsOn
                && let Some(path) = graph::dependency_cycle_if_added(
                    &edge.source,
                    &edge.target,
                    &state.nodes,
                    &state.relationships,
                )
            {
                return Err(LifecycleError::DependencyCycle(path));
            }
            state.relationships.push(edge.clone());
            Change::RelationshipAdded(edge)
        }
        Command::ArchiveNode { target } => {
            state.reject_children(&target)?;
            let node = state
                .nodes
                .get_mut(&target)
                .ok_or(LifecycleError::UnknownTarget)?;
            if node.archived {
                return Err(LifecycleError::AlreadyArchived);
            }
            node.archived = true;
            Change::NodeArchived { target }
        }
        Command::DeleteNode { target } => {
            state.reject_children(&target)?;
            state
                .nodes
                .remove(&target)
                .ok_or(LifecycleError::UnknownTarget)?;
            state.relationships.retain(|edge| edge.source != target);
            Change::NodeDeleted { target }
        }
    };
    Ok(change)
}

fn validate_workflow_state(
    workflow: &Workflow,
    state: &WorkflowState,
) -> Result<(), LifecycleError> {
    if workflow.recognize(state.keyword()).as_ref() != Some(state) {
        return Err(LifecycleError::ForeignWorkflowState);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{EntityKind, NodeId, NodeRelationship, Relationship, WorkflowDeclaration};

    fn node_ref(value: &str) -> NodeRef {
        NodeId::parse(value).unwrap().into()
    }

    fn workflow() -> Workflow {
        Workflow::new(WorkflowDeclaration {
            active: vec!["TODO".into(), "ACTIVE".into()],
            terminal: vec!["DONE".into(), "CANCELLED".into()],
        })
        .unwrap()
    }

    fn node(id: &str, state: Option<WorkflowState>, parent: Option<NodeRef>) -> DomainNode {
        DomainNode {
            id: node_ref(id),
            title: id.into(),
            entity_type: EntityType::new(EntityKind::Task, state).unwrap(),
            parent,
            archived: false,
            rank: None,
        }
    }

    fn set_state(id: &str, state: WorkflowState) -> Command {
        Command::SetWorkflowState {
            target: node_ref(id),
            state,
        }
    }

    #[test]
    fn applies_capture_edit_complete_reopen_and_delete_with_changes() {
        let workflow = workflow();
        let todo = workflow.recognize("TODO").unwrap();
        let done = workflow.recognize("DONE").unwrap();
        let mut state = DomainState::new([node("task", Some(todo.clone()), None)]).unwrap();
        let result = apply(
            &mut state,
            &workflow,
            Command::EditTitle {
                target: node_ref("task"),
                title: "Renamed".into(),
            },
        )
        .unwrap();
        assert_eq!(
            result.changes,
            [Change::TitleChanged {
                target: node_ref("task"),
                title: "Renamed".into()
            }]
        );
        apply(&mut state, &workflow, set_state("task", done.clone())).unwrap();
        assert_eq!(
            state.get(&node_ref("task")).unwrap().entity_type.state(),
            Some(&done)
        );
        apply(&mut state, &workflow, set_state("task", todo.clone())).unwrap();
        assert_eq!(
            state.get(&node_ref("task")).unwrap().entity_type.state(),
            Some(&todo)
        );
        let captured = node("new", Some(todo), Some(node_ref("task")));
        let result = apply(
            &mut state,
            &workflow,
            Command::CreateNode {
                id: captured.id.clone(),
                title: captured.title.clone(),
                entity_type: captured.entity_type.clone(),
                parent: captured.parent.clone(),
            },
        )
        .unwrap();
        assert_eq!(
            result.changes,
            [Change::NodeCreated {
                id: node_ref("new")
            }]
        );
        let result = apply(
            &mut state,
            &workflow,
            Command::DeleteNode {
                target: node_ref("new"),
            },
        )
        .unwrap();
        assert_eq!(
            result.changes,
            [Change::NodeDeleted {
                target: node_ref("new")
            }]
        );
        assert!(state.get(&node_ref("new")).is_none());
    }

    #[test]
    fn archive_and_delete_mutate_distinctly_and_guard_actual_children() {
        let workflow = workflow();
        let todo = workflow.recognize("TODO").unwrap();
        let mut state = DomainState::new([
            node("parent", Some(todo.clone()), None),
            node("child", Some(todo), Some(node_ref("parent"))),
        ])
        .unwrap();
        let before = state.clone();
        assert_eq!(
            apply(
                &mut state,
                &workflow,
                Command::ArchiveNode {
                    target: node_ref("parent")
                }
            ),
            Err(LifecycleError::HasChildren)
        );
        assert_eq!(state, before);
        assert_eq!(
            apply(
                &mut state,
                &workflow,
                Command::DeleteNode {
                    target: node_ref("parent")
                }
            ),
            Err(LifecycleError::HasChildren)
        );
        assert_eq!(state, before);
        apply(
            &mut state,
            &workflow,
            Command::DeleteNode {
                target: node_ref("child"),
            },
        )
        .unwrap();
        let result = apply(
            &mut state,
            &workflow,
            Command::ArchiveNode {
                target: node_ref("parent"),
            },
        )
        .unwrap();
        assert_eq!(
            result.changes,
            [Change::NodeArchived {
                target: node_ref("parent")
            }]
        );
        assert!(state.get(&node_ref("parent")).unwrap().archived);
        let result = apply(
            &mut state,
            &workflow,
            Command::DeleteNode {
                target: node_ref("parent"),
            },
        )
        .unwrap();
        assert_eq!(
            result.changes,
            [Change::NodeDeleted {
                target: node_ref("parent")
            }]
        );
        assert!(state.get(&node_ref("parent")).is_none());
    }

    #[test]
    fn rejects_foreign_states_duplicate_ids_and_missing_references_atomically() {
        let workflow = workflow();
        let todo = workflow.recognize("TODO").unwrap();
        assert_eq!(
            DomainState::new([
                node("x", Some(todo.clone()), None),
                node("x", Some(todo.clone()), None)
            ]),
            Err(LifecycleError::DuplicateNode)
        );
        assert_eq!(
            DomainState::new([node("x", Some(todo.clone()), Some(node_ref("missing")))]),
            Err(LifecycleError::UnknownParent)
        );
        let mut state = DomainState::new([node("x", Some(todo), None)]).unwrap();
        let before = state.clone();
        let foreign = Workflow::new(WorkflowDeclaration {
            active: vec!["TODO".into()],
            terminal: vec!["SHIPPED".into()],
        })
        .unwrap()
        .recognize("SHIPPED")
        .unwrap();
        for (command, error) in [
            (
                set_state("x", foreign),
                LifecycleError::ForeignWorkflowState,
            ),
            (
                Command::EditTitle {
                    target: node_ref("missing"),
                    title: "title".into(),
                },
                LifecycleError::UnknownTarget,
            ),
        ] {
            assert_eq!(apply(&mut state, &workflow, command), Err(error));
            assert_eq!(state, before);
        }
    }

    #[test]
    fn cancellation_remains_the_selected_custom_terminal_keyword() {
        let workflow = workflow();
        let cancelled = workflow.recognize("CANCELLED").unwrap();
        let mut state =
            DomainState::new([node("x", Some(workflow.recognize("TODO").unwrap()), None)]).unwrap();
        let result = apply(&mut state, &workflow, set_state("x", cancelled.clone())).unwrap();
        assert_eq!(
            result.changes,
            [Change::WorkflowStateChanged {
                target: node_ref("x"),
                state: cancelled.clone()
            }]
        );
        assert_eq!(
            state.get(&node_ref("x")).unwrap().entity_type.state(),
            Some(&cancelled)
        );
    }

    #[test]
    fn deleting_a_node_removes_outgoing_edges_but_preserves_incoming_edges() {
        let workflow = workflow();
        let todo = workflow.recognize("TODO").unwrap();
        let mut state = DomainState::new([
            node("source", Some(todo.clone()), None),
            node("dependent", Some(todo.clone()), None),
            node("other", Some(todo), None),
        ])
        .unwrap();
        for (source, target) in [("source", "other"), ("dependent", "source")] {
            apply(
                &mut state,
                &workflow,
                Command::AddRelationship(NodeRelationship {
                    source: node_ref(source),
                    kind: Relationship::DependsOn,
                    target: node_ref(target),
                }),
            )
            .unwrap();
        }
        apply(
            &mut state,
            &workflow,
            Command::DeleteNode {
                target: node_ref("source"),
            },
        )
        .unwrap();
        assert_eq!(
            state.relationships(),
            [NodeRelationship {
                source: node_ref("dependent"),
                kind: Relationship::DependsOn,
                target: node_ref("source"),
            }]
        );
        assert_eq!(
            state.dependency_status(&node_ref("dependent")),
            DependencyStatus::Blocked(vec![crate::DependencyBlocker::Missing(node_ref("source"))])
        );
    }

    #[test]
    fn manual_ranks_precede_unranked_nodes_and_ties_preserve_source_order() {
        let workflow = workflow();
        let mut state = DomainState::new(
            ["a", "b", "c", "d", "e"].map(|id| node(id, workflow.recognize("TODO"), None)),
        )
        .unwrap();
        for (id, rank) in [("a", "b"), ("b", "B"), ("c", "B"), ("d", "B")] {
            apply(
                &mut state,
                &workflow,
                Command::SetRank {
                    target: node_ref(id),
                    rank: Some(rank.into()),
                },
            )
            .unwrap();
        }
        let locations = HashMap::from([
            (node_ref("b"), ("z.org".into(), 1)),
            (node_ref("c"), ("a.org".into(), 20)),
            (node_ref("d"), ("a.org".into(), 10)),
        ]);
        let names: Vec<_> = state
            .ordered(&locations)
            .iter()
            .map(|n| n.title.as_str())
            .collect();
        assert_eq!(names, ["d", "c", "b", "a", "e"]);
    }

    #[test]
    fn cycle_rejections_leave_named_command_state_unchanged() {
        let workflow = workflow();
        let todo = workflow.recognize("TODO").unwrap();
        let mut state = DomainState::new([
            node("parent", Some(todo.clone()), None),
            node("child", Some(todo.clone()), Some(node_ref("parent"))),
            node("other", Some(todo), None),
        ])
        .unwrap();
        let before = state.clone();
        assert!(matches!(
            apply(
                &mut state,
                &workflow,
                Command::SetParent {
                    target: node_ref("parent"),
                    parent: Some(node_ref("child")),
                }
            ),
            Err(LifecycleError::ParentCycle(_))
        ));
        assert_eq!(state, before);
        for (source, target) in [("parent", "child"), ("child", "other")] {
            apply(
                &mut state,
                &workflow,
                Command::AddRelationship(NodeRelationship {
                    source: node_ref(source),
                    kind: Relationship::DependsOn,
                    target: node_ref(target),
                }),
            )
            .unwrap();
        }
        let before = state.clone();
        assert!(matches!(
            apply(
                &mut state,
                &workflow,
                Command::AddRelationship(NodeRelationship {
                    source: node_ref("other"),
                    kind: Relationship::DependsOn,
                    target: node_ref("parent"),
                })
            ),
            Err(LifecycleError::DependencyCycle(_))
        ));
        assert_eq!(state, before);
    }
}
