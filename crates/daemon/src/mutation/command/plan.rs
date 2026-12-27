use std::collections::BTreeMap;
use std::path::Path;

use exponential_core::{
    Command, DomainNode, DomainState, EntityKind, EntityType, LifecycleError, NodeId,
    NodeRelationship, Relationship as CoreRelationship, TransitionError, Workflow,
    WorkflowDeclaration, WorkflowTransitionKind, apply, plan_workflow_transition,
};
use exponential_index::VaultConfig;
use exponential_org::{
    CheckboxState, Edit, EditTarget, FileRevision, PlanningKind,
    RelationshipKind as OrgRelationship, Section, append_capture, append_task, edit, parse,
    refile_subtree, refile_subtree_to_checked,
};
use serde_json::{Map, Value, json};

use super::conflict;
use super::spec::Spec;
use super::unavailable_message;
use super::vault::{
    Snapshot, check_expected, ensure_single_expected_map, headline_at, locate, locate_headline,
    precheck_expected, reject_diagnostics, transition_subject, workflow_states,
};
use crate::RpcError;
use crate::mutation::edit_error;

pub(crate) struct FilePlan {
    pub(crate) path: String,
    pub(crate) before: String,
    pub(crate) after: String,
    pub(crate) before_revision: FileRevision,
    pub(crate) after_revision: FileRevision,
}

impl FilePlan {
    pub(crate) fn changed(&self) -> bool {
        self.before != self.after
    }
}

pub(crate) enum PlanAction {
    None,
    Write,
    Move {
        source: String,
        destination: String,
        source_target: usize,
        destination_target: usize,
    },
}

pub(crate) struct Plan {
    pub(crate) method: &'static str,
    pub(crate) files: Vec<FilePlan>,
    pub(crate) extras: Map<String, Value>,
    pub(crate) action: PlanAction,
    pub(crate) journal_retained: bool,
}

impl Plan {
    pub(crate) fn changed(&self) -> bool {
        self.files.iter().any(FilePlan::changed)
    }

    pub(crate) fn move_pair(&self) -> Option<(String, String)> {
        match &self.action {
            PlanAction::Move {
                source,
                destination,
                ..
            } => Some((source.clone(), destination.clone())),
            _ => None,
        }
    }
}

fn make_plan(
    snapshot: &Snapshot,
    method: &'static str,
    files: Vec<(&str, String)>,
    extras: Map<String, Value>,
    action: PlanAction,
) -> Plan {
    let file_plans = files
        .into_iter()
        .map(|(path, after)| {
            let before = snapshot.files[path].clone();
            let before_revision = snapshot.revisions[path];
            let after_revision = FileRevision::from_bytes(after.as_bytes());
            FilePlan {
                path: path.to_owned(),
                before,
                after,
                before_revision,
                after_revision,
            }
        })
        .collect::<Vec<_>>();
    let changed = file_plans.iter().any(FilePlan::changed);
    let action = if changed { action } else { PlanAction::None };
    let journal_retained = matches!(action, PlanAction::Move { .. });
    Plan {
        method,
        files: file_plans,
        extras,
        action,
        journal_retained,
    }
}

pub(crate) fn plan(vault: &VaultConfig, spec: &Spec) -> Result<Plan, RpcError> {
    let snapshot = Snapshot::load(vault)?;
    let base = snapshot.base_revisions();
    plan_in_snapshot(&snapshot, spec, &base)
}

pub(crate) fn plan_in_snapshot(
    snapshot: &Snapshot,
    spec: &Spec,
    base: &BTreeMap<String, FileRevision>,
) -> Result<Plan, RpcError> {
    precheck_spec(snapshot, base, spec)?;
    let method = spec.method();
    match spec {
        Spec::EditTitle {
            id,
            expected_revision,
            title,
        } => {
            let target = locate_headline(snapshot, id)?;
            ensure_single_expected_map(snapshot, base, &target.path, expected_revision)?;
            let source = snapshot.file(&target.path)?;
            let after =
                edit(source, source, EditTarget::Id(id), Edit::Title(title)).map_err(edit_error)?;
            let mut extras = Map::new();
            extras.insert("id".into(), json!(id));
            Ok(make_plan(
                snapshot,
                method,
                vec![(&target.path, after)],
                extras,
                PlanAction::Write,
            ))
        }
        Spec::Create {
            path,
            state,
            title,
            expected_revisions,
            id,
        } => {
            let source = snapshot.file(path)?;
            check_expected(snapshot, base, expected_revisions, &[path])?;
            reject_diagnostics(path, source)?;
            let (workflow, active) = workflow_states(source)?;
            let state_obj = workflow
                .recognize(state)
                .filter(|state| {
                    !state.is_terminal() && active.iter().any(|name| name == state.keyword())
                })
                .ok_or_else(|| {
                    RpcError::invalid_params(format!(
                        "state {state:?} is not a declared active workflow state"
                    ))
                })?;
            let generated_id = match id {
                Some(id) => id.clone(),
                None => uuid::Uuid::now_v7().to_string(),
            };
            if !snapshot
                .index
                .nodes_by_id(&generated_id)
                .map_err(|error| unavailable_message(error.to_string()))?
                .is_empty()
            {
                return Err(conflict("generated task ID already exists"));
            }
            let entity_type =
                EntityType::new(EntityKind::Task, Some(state_obj.clone())).map_err(|error| {
                    RpcError::invalid_params(format!("invalid task type: {error:?}"))
                })?;
            let command = Command::CreateNode {
                id: NodeId::parse(&generated_id)
                    .map_err(|_| RpcError::invalid_params("invalid generated ID"))?
                    .into(),
                title: title.clone(),
                entity_type,
                parent: None,
            };
            command.validate().map_err(|error| {
                RpcError::invalid_params(format!("invalid create command: {error:?}"))
            })?;
            let mut domain = DomainState::default();
            apply(&mut domain, &workflow, command).map_err(|error| {
                RpcError::invalid_params(format!("cannot create task: {error:?}"))
            })?;
            let after = append_task(source, state, title, &generated_id).map_err(edit_error)?;
            let mut extras = Map::new();
            extras.insert("id".into(), json!(generated_id));
            extras.insert("path".into(), json!(path));
            extras.insert("state".into(), json!(state));
            extras.insert("title".into(), json!(title));
            Ok(make_plan(
                snapshot,
                method,
                vec![(path.as_str(), after)],
                extras,
                PlanAction::Write,
            ))
        }
        Spec::Capture {
            path,
            title,
            expected_revisions,
        } => {
            let source = snapshot.file(path)?;
            check_expected(snapshot, base, expected_revisions, &[path])?;
            let appended = append_capture(source, title).map_err(edit_error)?;
            reject_diagnostics(path, &appended.source)?;
            let after = appended.source;
            let mut extras = Map::new();
            extras.insert("path".into(), json!(path));
            extras.insert("state".into(), json!(appended.state));
            extras.insert("title".into(), json!(title));
            Ok(make_plan(
                snapshot,
                method,
                vec![(path.as_str(), after)],
                extras,
                PlanAction::Write,
            ))
        }
        Spec::SetWorkflowState {
            id,
            state,
            expected_revisions,
        } => {
            let target = locate_headline(snapshot, id)?;
            check_expected(snapshot, base, expected_revisions, &[&target.path])?;
            let source = snapshot.file(&target.path)?;
            let (workflow, _) = workflow_states(source)?;
            let doc = parse(source);
            let headline = headline_at(&doc, target.byte_start)?;
            let planned = plan_workflow_transition(
                &workflow,
                transition_subject(headline),
                WorkflowTransitionKind::SetWorkflowState,
                Some(state),
            )
            .map_err(transition_error)?;
            let next_keyword = planned.next.keyword().to_owned();
            let after = edit(
                source,
                source,
                EditTarget::Id(id),
                Edit::Keyword(&next_keyword),
            )
            .map_err(edit_error)?;
            let mut extras = Map::new();
            extras.insert("id".into(), json!(id));
            extras.insert("previous_state".into(), json!(planned.previous.keyword()));
            extras.insert("state".into(), json!(next_keyword));
            Ok(make_plan(
                snapshot,
                method,
                vec![(&target.path, after)],
                extras,
                PlanAction::Write,
            ))
        }
        Spec::Complete {
            id,
            state,
            expected_revisions,
        } => plan_transition(
            snapshot,
            base,
            method,
            id,
            state.as_deref(),
            expected_revisions,
            true,
        ),
        Spec::Reopen {
            id,
            state,
            expected_revisions,
        } => plan_transition(
            snapshot,
            base,
            method,
            id,
            state.as_deref(),
            expected_revisions,
            false,
        ),
        Spec::SetRank {
            id,
            rank,
            expected_revisions,
        } => plan_simple_edit(
            snapshot,
            base,
            method,
            id,
            expected_revisions,
            Edit::Property {
                name: "EXP_RANK",
                value: rank,
            },
            || {
                let mut extras = Map::new();
                extras.insert("id".into(), json!(id));
                extras.insert("rank".into(), json!(rank));
                Ok(extras)
            },
        ),
        Spec::SetParent {
            id,
            parent,
            expected_revisions,
        } => plan_set_parent(snapshot, base, id, parent, expected_revisions),
        Spec::SetPriority {
            id,
            priority,
            expected_revisions,
        } => plan_simple_edit(
            snapshot,
            base,
            method,
            id,
            expected_revisions,
            Edit::Priority(priority.to_org()),
            || {
                let mut extras = Map::new();
                extras.insert("id".into(), json!(id));
                extras.insert("priority".into(), json!(priority.as_str()));
                Ok(extras)
            },
        ),
        Spec::SetTags {
            id,
            tags,
            expected_revisions,
        } => {
            let target = locate_headline(snapshot, id)?;
            check_expected(snapshot, base, expected_revisions, &[&target.path])?;
            if tags.iter().any(|tag| tag == "ARCHIVE") {
                reject_children(snapshot, id)?;
            }
            let source = snapshot.file(&target.path)?;
            let group = format_tags(tags);
            let after =
                edit(source, source, EditTarget::Id(id), Edit::Tags(&group)).map_err(edit_error)?;
            let mut extras = Map::new();
            extras.insert("id".into(), json!(id));
            extras.insert("tags".into(), json!(tags));
            Ok(make_plan(
                snapshot,
                method,
                vec![(&target.path, after)],
                extras,
                PlanAction::Write,
            ))
        }
        Spec::SetScheduled {
            id,
            timestamp,
            expected_revisions,
        } => plan_simple_edit(
            snapshot,
            base,
            method,
            id,
            expected_revisions,
            Edit::Planning(PlanningKind::Scheduled, timestamp),
            || {
                let mut extras = Map::new();
                extras.insert("id".into(), json!(id));
                extras.insert("scheduled".into(), json!(timestamp));
                Ok(extras)
            },
        ),
        Spec::SetDeadline {
            id,
            timestamp,
            expected_revisions,
        } => plan_simple_edit(
            snapshot,
            base,
            method,
            id,
            expected_revisions,
            Edit::Planning(PlanningKind::Deadline, timestamp),
            || {
                let mut extras = Map::new();
                extras.insert("id".into(), json!(id));
                extras.insert("deadline".into(), json!(timestamp));
                Ok(extras)
            },
        ),
        Spec::SetEffort {
            id,
            effort,
            expected_revisions,
        } => plan_simple_edit(
            snapshot,
            base,
            method,
            id,
            expected_revisions,
            Edit::Property {
                name: "EFFORT",
                value: effort,
            },
            || {
                let mut extras = Map::new();
                extras.insert("id".into(), json!(id));
                extras.insert("effort".into(), json!(effort));
                Ok(extras)
            },
        ),
        Spec::SetEnergy {
            id,
            energy,
            expected_revisions,
        } => plan_simple_edit(
            snapshot,
            base,
            method,
            id,
            expected_revisions,
            Edit::Property {
                name: "EXP_ENERGY",
                value: energy,
            },
            || {
                let mut extras = Map::new();
                extras.insert("id".into(), json!(id));
                extras.insert("energy".into(), json!(energy));
                Ok(extras)
            },
        ),
        Spec::SetProperty {
            id,
            name,
            value,
            expected_revisions,
        } => plan_simple_edit(
            snapshot,
            base,
            method,
            id,
            expected_revisions,
            Edit::Property { name, value },
            || {
                let mut extras = Map::new();
                extras.insert("id".into(), json!(id));
                extras.insert("name".into(), json!(name));
                extras.insert("value".into(), json!(value));
                Ok(extras)
            },
        ),
        Spec::EditBody {
            id,
            body,
            expected_revisions,
        } => plan_simple_edit(
            snapshot,
            base,
            method,
            id,
            expected_revisions,
            Edit::Body(body),
            || {
                let mut extras = Map::new();
                extras.insert("id".into(), json!(id));
                Ok(extras)
            },
        ),
        Spec::ToggleChecklist {
            id,
            offset,
            state,
            expected_revisions,
        } => {
            let target = locate_headline(snapshot, id)?;
            check_expected(snapshot, base, expected_revisions, &[&target.path])?;
            let source = snapshot.file(&target.path)?;
            let doc = parse(source);
            let headline = headline_at(&doc, target.byte_start)?;
            let checkbox = headline
                .section
                .checkboxes
                .iter()
                .find(|item| item.source.span().start == *offset)
                .ok_or_else(|| RpcError::invalid_params("checklist item not found at offset"))?;
            let next = match state {
                Some(state) => state.to_org(),
                None => match checkbox.state {
                    CheckboxState::Checked => CheckboxState::Unchecked,
                    CheckboxState::Unchecked | CheckboxState::Partial => CheckboxState::Checked,
                },
            };
            let after = edit(
                source,
                source,
                EditTarget::Id(id),
                Edit::Checkbox {
                    line: *offset,
                    state: next,
                },
            )
            .map_err(edit_error)?;
            let next_name = match next {
                CheckboxState::Unchecked => "unchecked",
                CheckboxState::Partial => "partial",
                CheckboxState::Checked => "checked",
            };
            let mut extras = Map::new();
            extras.insert("id".into(), json!(id));
            extras.insert("state".into(), json!(next_name));
            Ok(make_plan(
                snapshot,
                method,
                vec![(&target.path, after)],
                extras,
                PlanAction::Write,
            ))
        }
        Spec::RelationshipAdd {
            id,
            kind,
            target,
            expected_revisions,
        } => {
            let source_located = locate_headline(snapshot, id)?;
            let _target = locate(snapshot, target)?;
            check_expected(snapshot, base, expected_revisions, &[&source_located.path])?;
            if *kind == super::spec::RelationshipParam::DependsOn {
                validate_dependency_addition(snapshot, id, target).map_err(|error| {
                    RpcError::invalid_params(format!("invalid relationship: {error:?}"))
                })?;
            }
            let source = snapshot.file(&source_located.path)?;
            let after = edit(
                source,
                source,
                EditTarget::Id(id),
                Edit::AddRelationship {
                    kind: kind.to_org(),
                    target,
                },
            )
            .map_err(edit_error)?;
            let mut extras = Map::new();
            extras.insert("id".into(), json!(id));
            extras.insert("kind".into(), json!(kind.as_str()));
            extras.insert("target".into(), json!(target));
            Ok(make_plan(
                snapshot,
                method,
                vec![(&source_located.path, after)],
                extras,
                PlanAction::Write,
            ))
        }
        Spec::RelationshipRemove {
            id,
            kind,
            target,
            expected_revisions,
        } => {
            let source_located = locate_headline(snapshot, id)?;
            check_expected(snapshot, base, expected_revisions, &[&source_located.path])?;
            let source = snapshot.file(&source_located.path)?;
            let after = edit(
                source,
                source,
                EditTarget::Id(id),
                Edit::RemoveRelationship {
                    kind: kind.to_org(),
                    target,
                },
            )
            .map_err(edit_error)?;
            let mut extras = Map::new();
            extras.insert("id".into(), json!(id));
            extras.insert("kind".into(), json!(kind.as_str()));
            extras.insert("target".into(), json!(target));
            Ok(make_plan(
                snapshot,
                method,
                vec![(&source_located.path, after)],
                extras,
                PlanAction::Write,
            ))
        }
        Spec::Archive {
            id,
            expected_revisions,
        } => plan_archive(snapshot, base, method, id, expected_revisions, true),
        Spec::Unarchive {
            id,
            expected_revisions,
        } => plan_archive(snapshot, base, method, id, expected_revisions, false),
        Spec::Delete {
            id,
            expected_revisions,
        } => {
            let target = locate_headline(snapshot, id)?;
            check_expected(snapshot, base, expected_revisions, &[&target.path])?;
            reject_children(snapshot, id)?;
            let source = snapshot.file(&target.path)?;
            let after =
                edit(source, source, EditTarget::Id(id), Edit::Delete).map_err(edit_error)?;
            let mut extras = Map::new();
            extras.insert("id".into(), json!(id));
            Ok(make_plan(
                snapshot,
                method,
                vec![(&target.path, after)],
                extras,
                PlanAction::Write,
            ))
        }
    }
}

fn plan_simple_edit(
    snapshot: &Snapshot,
    base: &BTreeMap<String, FileRevision>,
    method: &'static str,
    id: &str,
    expected_revisions: &BTreeMap<String, String>,
    change: Edit<'_>,
    extras: impl FnOnce() -> Result<Map<String, Value>, RpcError>,
) -> Result<Plan, RpcError> {
    let target = locate_headline(snapshot, id)?;
    check_expected(snapshot, base, expected_revisions, &[&target.path])?;
    let source = snapshot.file(&target.path)?;
    let after = edit(source, source, EditTarget::Id(id), change).map_err(edit_error)?;
    Ok(make_plan(
        snapshot,
        method,
        vec![(&target.path, after)],
        extras()?,
        PlanAction::Write,
    ))
}

fn transition_error(error: TransitionError) -> RpcError {
    RpcError::invalid_params(error.to_string())
}

fn plan_transition(
    snapshot: &Snapshot,
    base: &BTreeMap<String, FileRevision>,
    method: &'static str,
    id: &str,
    requested: Option<&str>,
    expected_revisions: &BTreeMap<String, String>,
    complete: bool,
) -> Result<Plan, RpcError> {
    let target = locate_headline(snapshot, id)?;
    check_expected(snapshot, base, expected_revisions, &[&target.path])?;
    let source = snapshot.file(&target.path)?;
    let (workflow, _) = workflow_states(source)?;
    let doc = parse(source);
    let headline = headline_at(&doc, target.byte_start)?;
    let kind = if complete {
        WorkflowTransitionKind::Complete
    } else {
        WorkflowTransitionKind::Reopen
    };
    let planned =
        plan_workflow_transition(&workflow, transition_subject(headline), kind, requested)
            .map_err(transition_error)?;
    let next_keyword = planned.next.keyword().to_owned();
    let after = edit(
        source,
        source,
        EditTarget::Id(id),
        Edit::Keyword(&next_keyword),
    )
    .map_err(edit_error)?;
    let mut extras = Map::new();
    extras.insert("id".into(), json!(id));
    extras.insert("previous_state".into(), json!(planned.previous.keyword()));
    extras.insert("state".into(), json!(next_keyword));
    Ok(make_plan(
        snapshot,
        method,
        vec![(&target.path, after)],
        extras,
        PlanAction::Write,
    ))
}

fn plan_set_parent(
    snapshot: &Snapshot,
    base: &BTreeMap<String, FileRevision>,
    id: &str,
    parent: &str,
    expected_revisions: &BTreeMap<String, String>,
) -> Result<Plan, RpcError> {
    let moving = locate_headline(snapshot, id)?;
    let destination = locate_headline(snapshot, parent)?;
    if moving.path == destination.path {
        check_expected(snapshot, base, expected_revisions, &[&moving.path])?;
        let source = snapshot.file(&moving.path)?;
        let after = refile_subtree(source, source, EditTarget::Id(id), EditTarget::Id(parent))
            .map_err(edit_error)?;
        let mut extras = Map::new();
        extras.insert("id".into(), json!(id));
        extras.insert("parent".into(), json!(parent));
        Ok(make_plan(
            snapshot,
            "node.set_parent",
            vec![(&moving.path, after)],
            extras,
            PlanAction::Write,
        ))
    } else {
        let paths = [moving.path.as_str(), destination.path.as_str()];
        check_expected(snapshot, base, expected_revisions, &paths)?;
        let source = snapshot.file(&moving.path)?;
        let target_doc = snapshot.file(&destination.path)?;
        let same_directory =
            Path::new(&moving.path).parent() == Path::new(&destination.path).parent();
        let result = refile_subtree_to_checked(
            source,
            source,
            EditTarget::Id(id),
            target_doc,
            target_doc,
            EditTarget::Id(parent),
            same_directory,
        )
        .map_err(edit_error)?;
        let mut extras = Map::new();
        extras.insert("id".into(), json!(id));
        extras.insert("parent".into(), json!(parent));
        Ok(make_plan(
            snapshot,
            "node.set_parent",
            vec![
                (moving.path.as_str(), result.source),
                (destination.path.as_str(), result.destination),
            ],
            extras,
            PlanAction::Move {
                source: moving.path.clone(),
                destination: destination.path.clone(),
                source_target: moving.byte_start,
                destination_target: destination.byte_start,
            },
        ))
    }
}

fn plan_archive(
    snapshot: &Snapshot,
    base: &BTreeMap<String, FileRevision>,
    method: &'static str,
    id: &str,
    expected_revisions: &BTreeMap<String, String>,
    archive: bool,
) -> Result<Plan, RpcError> {
    let target = locate_headline(snapshot, id)?;
    check_expected(snapshot, base, expected_revisions, &[&target.path])?;
    if archive {
        reject_children(snapshot, id)?;
    }
    let source = snapshot.file(&target.path)?;
    let doc = parse(source);
    let headline = headline_at(&doc, target.byte_start)?;
    let mut tags: Vec<String> = headline
        .tags
        .iter()
        .map(|tag| tag.as_str().to_owned())
        .collect();
    if archive && tags.iter().any(|tag| tag == "ARCHIVE") {
        return Err(RpcError::invalid_params("node is already archived"));
    }
    if !archive && !tags.iter().any(|tag| tag == "ARCHIVE") {
        return Err(RpcError::invalid_params("node is not archived"));
    }
    if archive {
        tags.push("ARCHIVE".to_owned());
    } else {
        tags.retain(|tag| tag != "ARCHIVE");
    }
    let group = format_tags(&tags);
    let after = edit(source, source, EditTarget::Id(id), Edit::Tags(&group)).map_err(edit_error)?;
    let mut extras = Map::new();
    extras.insert("id".into(), json!(id));
    Ok(make_plan(
        snapshot,
        method,
        vec![(&target.path, after)],
        extras,
        PlanAction::Write,
    ))
}

fn reject_children(snapshot: &Snapshot, id: &str) -> Result<(), RpcError> {
    let nodes = snapshot
        .index
        .all_nodes()
        .map_err(|error| unavailable_message(error.to_string()))?;
    if nodes
        .iter()
        .any(|node| node.level > 0 && node.parent_id.as_deref() == Some(id))
    {
        return Err(RpcError::invalid_params(
            "target has child nodes; archive or delete children first",
        ));
    }
    Ok(())
}

fn format_tags(tags: &[String]) -> String {
    if tags.is_empty() {
        return String::new();
    }
    let mut out = String::from(":");
    for tag in tags {
        out.push_str(tag);
        out.push(':');
    }
    out
}

pub(crate) fn apply_plan_in_memory(snapshot: &mut Snapshot, plan: &Plan) -> Result<(), RpcError> {
    for file in plan.files.iter().filter(|file| file.changed()) {
        snapshot.update_file(&file.path, file.after.clone(), file.after_revision);
    }
    snapshot.rebuild_index()
}

pub(crate) fn precheck_spec(
    snapshot: &Snapshot,
    base: &BTreeMap<String, FileRevision>,
    spec: &Spec,
) -> Result<(), RpcError> {
    if let Some(expected) = spec.expected_revisions() {
        precheck_expected(snapshot, base, expected)?;
    }
    if let Spec::EditTitle {
        expected_revision, ..
    } = spec
    {
        let present = base
            .values()
            .chain(snapshot.revisions.values())
            .any(|revision| revision.to_string() == *expected_revision);
        if !present {
            return Err(conflict(
                "source revision changed; inspect the source again",
            ));
        }
    }
    Ok(())
}

pub(crate) fn translate_offsets(
    snapshot: &Snapshot,
    base: &BTreeMap<String, FileRevision>,
    spec: &mut Spec,
    transforms: &BTreeMap<String, Vec<(String, String)>>,
) -> Result<(), RpcError> {
    let Spec::ToggleChecklist {
        id,
        offset,
        expected_revisions,
        ..
    } = spec
    else {
        return Ok(());
    };
    let target = locate_headline(snapshot, id)?;
    let expected = expected_revisions
        .get(&target.path)
        .ok_or_else(|| RpcError::invalid_params("missing expected revision"))?;
    let evolving = snapshot.revision(&target.path)?;
    let base_revision = base
        .get(&target.path)
        .ok_or_else(|| conflict(format!("{} changed or was removed", target.path)))?;
    if expected == &evolving.to_string() && expected != &base_revision.to_string() {
        return Ok(());
    }
    if let Some(patches) = transforms.get(&target.path) {
        let mut translated = *offset;
        for (before, after) in patches {
            translated =
                crate::mutation::diff::map_offset(before, after, translated).ok_or_else(|| {
                    conflict(format!(
                        "{} changed before checklist edit; offset is stale or ambiguous",
                        target.path
                    ))
                })?;
        }
        *offset = translated;
    }
    Ok(())
}

pub(crate) fn is_cross_file_move(snapshot: &Snapshot, spec: &Spec) -> bool {
    let Spec::SetParent {
        id,
        parent,
        expected_revisions,
        ..
    } = spec
    else {
        return false;
    };
    if expected_revisions.len() != 1 {
        return true;
    }
    match (
        locate_headline(snapshot, id),
        locate_headline(snapshot, parent),
    ) {
        (Ok(source), Ok(destination)) => source.path != destination.path,
        _ => true,
    }
}

fn validate_dependency_addition(
    snapshot: &Snapshot,
    source: &str,
    target: &str,
) -> Result<(), LifecycleError> {
    let workflow = Workflow::new(WorkflowDeclaration {
        active: vec!["TODO".to_owned()],
        terminal: vec!["DONE".to_owned()],
    })
    .expect("default workflow is valid");
    let todo = workflow.recognize("TODO").expect("default active state");
    let entity_type =
        EntityType::new(EntityKind::Task, Some(todo)).expect("task with state is valid");
    let nodes = snapshot
        .index
        .all_nodes()
        .map_err(|_| LifecycleError::UnknownTarget)?;
    let mut domain_nodes = Vec::new();
    for node in nodes {
        let Some(id) = node.id else {
            continue;
        };
        let Ok(id) = NodeId::parse(id) else {
            continue;
        };
        domain_nodes.push(DomainNode {
            id: id.into(),
            title: node.title,
            entity_type: entity_type.clone(),
            parent: None,
            archived: node.tags.iter().any(|tag| tag == "ARCHIVE"),
            rank: None,
        });
    }
    let mut domain = DomainState::new(domain_nodes)?;
    for document in snapshot.files.values() {
        let parsed = parse(document);
        collect_dependency_edges(&parsed.preamble, &mut domain, &workflow)?;
        for headline in &parsed.headlines {
            collect_dependency_edges(&headline.section, &mut domain, &workflow)?;
        }
    }
    let edge = NodeRelationship {
        source: NodeId::parse(source)
            .map_err(|_| LifecycleError::UnknownRelationshipSource)?
            .into(),
        kind: CoreRelationship::DependsOn,
        target: NodeId::parse(target)
            .map_err(|_| LifecycleError::UnknownTarget)?
            .into(),
    };
    apply(&mut domain, &workflow, Command::AddRelationship(edge))?;
    Ok(())
}

fn collect_dependency_edges(
    section: &Section<'_>,
    domain: &mut DomainState,
    workflow: &Workflow,
) -> Result<(), LifecycleError> {
    let Some(source) = section_id(section) else {
        return Ok(());
    };
    let Ok(source_id) = NodeId::parse(source) else {
        return Ok(());
    };
    for relationship in &section.relationships {
        if relationship.kind != OrgRelationship::DependsOn {
            continue;
        }
        let Some(link) = section.links.get(relationship.link) else {
            continue;
        };
        let Ok(target_id) = NodeId::parse(link.target.as_str()) else {
            continue;
        };
        let edge = NodeRelationship {
            source: source_id.clone().into(),
            kind: CoreRelationship::DependsOn,
            target: target_id.into(),
        };
        apply(domain, workflow, Command::AddRelationship(edge))?;
    }
    Ok(())
}

fn section_id<'s>(section: &Section<'s>) -> Option<&'s str> {
    let drawer = section.properties.as_ref()?;
    drawer
        .entries
        .iter()
        .find(|field| {
            field.name.as_str().eq_ignore_ascii_case("ID") && !field.value.as_str().is_empty()
        })
        .map(|field| field.value.as_str())
}
