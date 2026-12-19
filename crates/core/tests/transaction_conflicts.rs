use exponential_core::{
    Command, DomainNode, DomainState, EntityKind, EntityType, LifecycleError, NodeId, NodeRef,
    Revision, TransactionError, Workflow, WorkflowDeclaration, apply_batch, apply_checked, preview,
    preview_undo, undo,
};

fn id(value: &str) -> NodeRef {
    NodeId::parse(value).unwrap().into()
}

fn workflow() -> Workflow {
    Workflow::new(WorkflowDeclaration {
        active: vec!["TODO".into()],
        terminal: vec!["DONE".into(), "CANCELLED".into()],
    })
    .unwrap()
}

fn state(workflow: &Workflow, title: &str, keyword: &str) -> DomainState {
    DomainState::new([DomainNode {
        id: id("task"),
        title: title.into(),
        entity_type: EntityType::new(EntityKind::Task, workflow.recognize(keyword)).unwrap(),
        parent: None,
        archived: false,
        rank: None,
    }])
    .unwrap()
}

fn rename(title: &str) -> Command {
    Command::EditTitle {
        target: id("task"),
        title: title.into(),
    }
}

#[test]
fn invalid_terminal_transition_rolls_back_earlier_batch_edits() {
    let workflow = workflow();
    let mut state = state(&workflow, "Original", "DONE");
    let original = state.clone();
    let revision = state.revision();
    let error = apply_batch(
        &mut state,
        &workflow,
        revision,
        [
            rename("Should not persist"),
            Command::SetWorkflowState {
                target: id("task"),
                state: workflow.recognize("CANCELLED").unwrap(),
            },
        ],
    );
    assert_eq!(
        error,
        Err(TransactionError::StepFailed {
            index: 1,
            error: LifecycleError::InvalidWorkflowTransition,
        })
    );
    assert_eq!(state, original);
}

#[test]
fn competing_previews_cannot_overwrite_the_first_committed_edit() {
    let workflow = workflow();
    let mut state = state(&workflow, "Original", "TODO");
    let revision = state.revision();
    preview(&state, &workflow, revision, rename("First")).unwrap();
    preview(&state, &workflow, revision, rename("Second")).unwrap();
    let first = apply_checked(&mut state, &workflow, revision, rename("First")).unwrap();
    let after_first = state.clone();

    assert_eq!(
        apply_checked(&mut state, &workflow, revision, rename("Second")),
        Err(TransactionError::StaleRevision {
            expected: revision,
            actual: first.after_revision,
        })
    );
    assert_eq!(state, after_first);
    assert_eq!(state.get(&id("task")).unwrap().title, "First");
}

#[test]
fn undo_and_its_preview_reject_reloaded_external_content() {
    let workflow = workflow();
    let mut state = state(&workflow, "Original", "TODO");
    let revision = state.revision();
    let committed = apply_checked(&mut state, &workflow, revision, rename("Local")).unwrap();

    let external_revision = state.record_external_change();
    let mut reloaded = self::state(&workflow, "External", "DONE").with_revision(external_revision);
    let external = reloaded.clone();
    let conflict = TransactionError::StaleRevision {
        expected: committed.after_revision,
        actual: Revision::new(2),
    };
    assert_eq!(
        preview_undo(&reloaded, &committed.undo),
        Err(conflict.clone())
    );
    assert_eq!(undo(&mut reloaded, &committed.undo), Err(conflict));
    assert_eq!(reloaded, external);
    assert_eq!(reloaded.get(&id("task")).unwrap().title, "External");
}
