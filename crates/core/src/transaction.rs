use std::collections::HashMap;

use crate::lifecycle::apply_step;
use crate::{
    Change, ChangeResult, Command, DomainNode, DomainState, LifecycleError, NodeRef,
    NodeRelationship, Workflow,
};

#[derive(Clone, Copy, Debug, Default, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct Revision(u64);

impl Revision {
    pub const fn new(value: u64) -> Self {
        Self(value)
    }

    pub const fn value(self) -> u64 {
        self.0
    }

    pub(crate) const fn next(self) -> Self {
        Self(self.0.wrapping_add(1))
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum TransactionError {
    StaleRevision {
        expected: Revision,
        actual: Revision,
    },
    EmptyBatch,
    StepFailed {
        index: usize,
        error: LifecycleError,
    },
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct BatchPreview {
    pub base_revision: Revision,
    pub next_revision: Revision,
    pub result: ChangeResult,
    projected: DomainState,
}

impl BatchPreview {
    pub fn resulting_state(&self) -> &DomainState {
        &self.projected
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UndoEntry {
    expected_revision: Revision,
    previous_nodes: HashMap<NodeRef, DomainNode>,
    previous_relationships: Vec<NodeRelationship>,
    changes: Vec<Change>,
}

impl UndoEntry {
    pub const fn expected_revision(&self) -> Revision {
        self.expected_revision
    }

    pub fn changes(&self) -> &[Change] {
        &self.changes
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CommittedBatch {
    pub before_revision: Revision,
    pub after_revision: Revision,
    pub result: ChangeResult,
    pub undo: UndoEntry,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UndoPreview {
    pub base_revision: Revision,
    pub next_revision: Revision,
    pub reverted_changes: Vec<Change>,
    projected: DomainState,
}

impl UndoPreview {
    pub fn resulting_state(&self) -> &DomainState {
        &self.projected
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct UndoResult {
    pub before_revision: Revision,
    pub after_revision: Revision,
    pub reverted_changes: Vec<Change>,
    pub redo: UndoEntry,
}

pub fn preview(
    state: &DomainState,
    workflow: &Workflow,
    expected_revision: Revision,
    command: Command,
) -> Result<BatchPreview, TransactionError> {
    preview_batch(state, workflow, expected_revision, [command])
}

pub fn preview_batch(
    state: &DomainState,
    workflow: &Workflow,
    expected_revision: Revision,
    commands: impl IntoIterator<Item = Command>,
) -> Result<BatchPreview, TransactionError> {
    check_revision(state.revision(), expected_revision)?;
    let (projected, changes) = simulate_batch(state, workflow, commands)?;
    Ok(BatchPreview {
        base_revision: expected_revision,
        next_revision: projected.revision(),
        result: ChangeResult { changes },
        projected,
    })
}

pub fn apply_checked(
    state: &mut DomainState,
    workflow: &Workflow,
    expected_revision: Revision,
    command: Command,
) -> Result<CommittedBatch, TransactionError> {
    apply_batch(state, workflow, expected_revision, [command])
}

pub fn apply_batch(
    state: &mut DomainState,
    workflow: &Workflow,
    expected_revision: Revision,
    commands: impl IntoIterator<Item = Command>,
) -> Result<CommittedBatch, TransactionError> {
    check_revision(state.revision(), expected_revision)?;
    let (next_state, changes) = simulate_batch(state, workflow, commands)?;
    let previous = std::mem::replace(state, next_state);
    let after_revision = state.revision();
    let undo = UndoEntry {
        expected_revision: after_revision,
        previous_nodes: previous.nodes,
        previous_relationships: previous.relationships,
        changes: changes.clone(),
    };
    Ok(CommittedBatch {
        before_revision: expected_revision,
        after_revision,
        result: ChangeResult { changes },
        undo,
    })
}

pub fn preview_undo(
    state: &DomainState,
    entry: &UndoEntry,
) -> Result<UndoPreview, TransactionError> {
    check_revision(state.revision(), entry.expected_revision)?;
    let next_revision = state.revision().next();
    let projected = DomainState {
        nodes: entry.previous_nodes.clone(),
        relationships: entry.previous_relationships.clone(),
        revision: next_revision,
    };
    Ok(UndoPreview {
        base_revision: entry.expected_revision,
        next_revision,
        reverted_changes: entry.changes.clone(),
        projected,
    })
}

pub fn undo(state: &mut DomainState, entry: &UndoEntry) -> Result<UndoResult, TransactionError> {
    check_revision(state.revision(), entry.expected_revision)?;
    let before_revision = state.revision();
    let after_revision = before_revision.next();
    let next_state = DomainState {
        nodes: entry.previous_nodes.clone(),
        relationships: entry.previous_relationships.clone(),
        revision: after_revision,
    };
    let previous = std::mem::replace(state, next_state);
    let redo = UndoEntry {
        expected_revision: after_revision,
        previous_nodes: previous.nodes,
        previous_relationships: previous.relationships,
        changes: entry.changes.clone(),
    };
    Ok(UndoResult {
        before_revision,
        after_revision,
        reverted_changes: entry.changes.clone(),
        redo,
    })
}

fn check_revision(actual: Revision, expected: Revision) -> Result<(), TransactionError> {
    if actual != expected {
        return Err(TransactionError::StaleRevision { expected, actual });
    }
    Ok(())
}

fn simulate_batch(
    state: &DomainState,
    workflow: &Workflow,
    commands: impl IntoIterator<Item = Command>,
) -> Result<(DomainState, Vec<Change>), TransactionError> {
    let commands: Vec<_> = commands.into_iter().collect();
    if commands.is_empty() {
        return Err(TransactionError::EmptyBatch);
    }
    let mut projected = state.clone();
    let mut changes = Vec::with_capacity(commands.len());
    for (index, command) in commands.into_iter().enumerate() {
        let change = apply_step(&mut projected, workflow, command)
            .map_err(|error| TransactionError::StepFailed { index, error })?;
        changes.push(change);
    }
    projected.revision = state.revision().next();
    Ok((projected, changes))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        EntityKind, EntityType, NodeId, NodeRelationship, Relationship, WorkflowDeclaration,
        WorkflowState,
    };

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

    fn task(id: &str, state: WorkflowState, parent: Option<NodeRef>) -> DomainNode {
        DomainNode {
            id: node_ref(id),
            title: id.into(),
            entity_type: EntityType::new(EntityKind::Task, Some(state)).unwrap(),
            parent,
            archived: false,
            rank: None,
        }
    }

    #[test]
    fn preview_computes_projected_state_without_mutating_live_state_and_rejects_stale_revision() {
        let workflow = workflow();
        let todo = workflow.recognize("TODO").unwrap();
        let active = workflow.recognize("ACTIVE").unwrap();
        let state = DomainState::new([task("a", todo, None)]).unwrap();
        let before = state.clone();

        let projected = preview(
            &state,
            &workflow,
            state.revision(),
            Command::SetWorkflowState {
                target: node_ref("a"),
                state: active.clone(),
            },
        )
        .unwrap();

        assert_eq!(state, before);
        assert_eq!(projected.base_revision, Revision::new(0));
        assert_eq!(projected.next_revision, Revision::new(1));
        assert_eq!(
            projected
                .resulting_state()
                .get(&node_ref("a"))
                .unwrap()
                .entity_type
                .state(),
            Some(&active)
        );
        assert_eq!(
            preview(
                &state,
                &workflow,
                Revision::new(9),
                Command::EditTitle {
                    target: node_ref("a"),
                    title: "Renamed".into(),
                },
            ),
            Err(TransactionError::StaleRevision {
                expected: Revision::new(9),
                actual: Revision::new(0),
            })
        );
    }

    #[test]
    fn batch_applies_dependent_steps_atomically_and_rolls_back_on_mid_batch_error() {
        let workflow = workflow();
        let todo = workflow.recognize("TODO").unwrap();
        let mut state = DomainState::new([task("root", todo.clone(), None)]).unwrap();
        let initial_rev = state.revision();

        let committed = apply_batch(
            &mut state,
            &workflow,
            initial_rev,
            [
                Command::CreateNode {
                    id: node_ref("child"),
                    title: "Child".into(),
                    entity_type: EntityType::new(EntityKind::Task, Some(todo.clone())).unwrap(),
                    parent: Some(node_ref("root")),
                },
                Command::AddRelationship(NodeRelationship {
                    source: node_ref("child"),
                    kind: Relationship::DependsOn,
                    target: node_ref("root"),
                }),
            ],
        )
        .unwrap();

        assert_eq!(committed.before_revision, Revision::new(0));
        assert_eq!(committed.after_revision, Revision::new(1));
        assert_eq!(state.revision(), Revision::new(1));
        assert_eq!(committed.result.changes.len(), 2);
        assert!(state.get(&node_ref("child")).is_some());

        let before_failure = state.clone();
        let rev = state.revision();
        let err = apply_batch(
            &mut state,
            &workflow,
            rev,
            [
                Command::EditTitle {
                    target: node_ref("child"),
                    title: "Updated".into(),
                },
                Command::AddRelationship(NodeRelationship {
                    source: node_ref("root"),
                    kind: Relationship::DependsOn,
                    target: node_ref("child"),
                }),
            ],
        )
        .unwrap_err();

        assert!(matches!(
            err,
            TransactionError::StepFailed {
                index: 1,
                error: LifecycleError::DependencyCycle(_),
            }
        ));
        assert_eq!(state, before_failure);
    }

    #[test]
    fn undo_restores_deleted_node_and_relationships_advances_revision_and_supports_redo() {
        let workflow = workflow();
        let todo = workflow.recognize("TODO").unwrap();
        let mut state =
            DomainState::new([task("a", todo.clone(), None), task("b", todo, None)]).unwrap();
        let rev = state.revision();
        apply_checked(
            &mut state,
            &workflow,
            rev,
            Command::AddRelationship(NodeRelationship {
                source: node_ref("a"),
                kind: Relationship::DependsOn,
                target: node_ref("b"),
            }),
        )
        .unwrap();

        let before_delete_nodes = state.get(&node_ref("a")).cloned();
        let before_delete_edges = state.relationships().to_vec();
        let rev = state.revision();
        let committed = apply_checked(
            &mut state,
            &workflow,
            rev,
            Command::DeleteNode {
                target: node_ref("a"),
            },
        )
        .unwrap();
        assert!(state.get(&node_ref("a")).is_none());
        assert!(state.relationships().is_empty());

        let previewed = preview_undo(&state, &committed.undo).unwrap();
        assert_eq!(
            previewed.resulting_state().get(&node_ref("a")),
            before_delete_nodes.as_ref()
        );

        let undone = undo(&mut state, &committed.undo).unwrap();
        assert_eq!(undone.before_revision, committed.after_revision);
        assert_eq!(undone.after_revision, committed.after_revision.next());
        assert_eq!(state.get(&node_ref("a")), before_delete_nodes.as_ref());
        assert_eq!(state.relationships(), before_delete_edges.as_slice());

        assert_eq!(
            undo(&mut state, &committed.undo),
            Err(TransactionError::StaleRevision {
                expected: committed.after_revision,
                actual: undone.after_revision,
            })
        );

        let redone = undo(&mut state, &undone.redo).unwrap();
        assert_eq!(redone.after_revision, undone.after_revision.next());
        assert!(state.get(&node_ref("a")).is_none());
    }

    #[test]
    fn external_revision_advance_invalidates_pending_edits_and_undo() {
        let workflow = workflow();
        let todo = workflow.recognize("TODO").unwrap();
        let mut state = DomainState::new([task("a", todo, None)]).unwrap();
        let rev = state.revision();
        let committed = apply_checked(
            &mut state,
            &workflow,
            rev,
            Command::EditTitle {
                target: node_ref("a"),
                title: "Edited".into(),
            },
        )
        .unwrap();

        let external_rev = state.record_external_change();
        assert_eq!(
            undo(&mut state, &committed.undo),
            Err(TransactionError::StaleRevision {
                expected: committed.after_revision,
                actual: external_rev,
            })
        );
        assert_eq!(state.get(&node_ref("a")).unwrap().title, "Edited");
    }

    #[test]
    fn empty_batch_is_rejected_without_advancing_revision() {
        let workflow = workflow();
        let mut state = DomainState::default();
        let rev = state.revision();
        assert_eq!(
            apply_batch(&mut state, &workflow, rev, []),
            Err(TransactionError::EmptyBatch)
        );
        assert_eq!(state.revision(), Revision::new(0));
    }
}
