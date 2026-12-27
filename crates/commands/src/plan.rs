use std::collections::{BTreeMap, HashMap, HashSet, VecDeque};
use std::path::Path;

use exponential_core::{
    Command, CompletionLogEntry, DomainState, EntityKind, EntityType, LifecycleError, LocalNow,
    NodeId, NodeRelationship, Relationship as CoreRelationship, TransitionError,
    WorkflowTransitionKind, apply, format_org_timestamp, plan_workflow_transition,
};
use exponential_index::VaultConfig;
use exponential_org::{
    CheckboxState, DuplicatePlacement, Edit, EditTarget, FileRevision, LogEntry, PlanningKind,
    RelationshipKind as OrgRelationship, ReorderPlacement, Section, TaskPlacement, append_capture,
    delete_subtree, demote_subtree, duplicate_subtree, edit, insert_task_with_placement, parse,
    promote_subtree, refile_subtree, refile_subtree_to_checked, reorder_subtree,
};
use serde_json::{Map, Value, json};

use super::spec::{DuplicatePlacementParam, PlacementParam, Spec};
use super::vault::{
    Snapshot, check_expected, ensure_single_expected_map, headline_at, locate, locate_headline,
    precheck_expected, reject_diagnostics, transition_subject, workflow_states,
};
use crate::{CommandError, edit_error};

pub struct FilePlan {
    pub path: String,
    pub before: String,
    pub after: String,
    pub before_revision: FileRevision,
    pub after_revision: FileRevision,
}

impl FilePlan {
    pub fn changed(&self) -> bool {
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

pub struct Plan {
    pub method: &'static str,
    pub files: Vec<FilePlan>,
    pub extras: Map<String, Value>,
    pub(crate) action: PlanAction,
    pub journal_retained: bool,
}

impl Plan {
    pub fn changed(&self) -> bool {
        self.files.iter().any(FilePlan::changed)
    }

    pub fn move_pair(&self) -> Option<(String, String)> {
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

fn placement_name(placement: TaskPlacement<'_>) -> &'static str {
    match placement {
        TaskPlacement::EndOfFile => "end_of_file",
        TaskPlacement::After(_) => "after",
        TaskPlacement::Before(_) => "before",
        TaskPlacement::LastChild(_) => "last_child",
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

pub fn plan(vault: &VaultConfig, spec: &Spec) -> Result<Plan, CommandError> {
    let snapshot = Snapshot::load(vault)?;
    let base = snapshot.base_revisions();
    plan_in_snapshot(&snapshot, spec, &base)
}

pub fn plan_in_snapshot(
    snapshot: &Snapshot,
    spec: &Spec,
    base: &BTreeMap<String, FileRevision>,
) -> Result<Plan, CommandError> {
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
            extras.insert("path".into(), json!(&target.path));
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
            priority,
            placement,
            anchor_id,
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
                    CommandError::invalid_params(format!(
                        "state {state:?} is not a declared active workflow state"
                    ))
                })?;
            let generated_id = match id {
                Some(id) => id.clone(),
                None => uuid::Uuid::now_v7().to_string(),
            };
            if let Some(existing) = snapshot
                .index
                .nodes_by_id(&generated_id)
                .map_err(|error| CommandError::unavailable(error.to_string()))?
                .first()
            {
                let existing_source = snapshot.file(&existing.path)?;
                let offset = existing.byte_start.min(existing_source.len());
                let line = existing_source.as_bytes()[..offset]
                    .iter()
                    .filter(|&&byte| byte == b'\n')
                    .count()
                    + 1;
                return Err(CommandError::conflict(format!(
                    "generated task ID already exists at {}:{}",
                    existing.path, line
                )));
            }
            let entity_type =
                EntityType::new(EntityKind::Task, Some(state_obj.clone())).map_err(|error| {
                    CommandError::invalid_params(format!("invalid task type: {error:?}"))
                })?;
            let command = Command::CreateNode {
                id: NodeId::parse(&generated_id)
                    .map_err(|_| CommandError::invalid_params("invalid generated ID"))?
                    .into(),
                title: title.clone(),
                entity_type,
                parent: None,
            };
            command.validate().map_err(|error| {
                CommandError::invalid_params(format!("invalid create command: {error:?}"))
            })?;
            let mut domain = DomainState::default();
            apply(&mut domain, &workflow, command).map_err(|error| {
                CommandError::invalid_params(format!("cannot create task: {error:?}"))
            })?;
            let priority_flag = priority.map(|value| match value.as_str() {
                "high" => "A",
                "medium" => "B",
                _ => "C",
            });
            let anchor = match placement {
                PlacementParam::EndOfFile => None,
                _ => {
                    let anchor_id = anchor_id.as_deref().ok_or_else(|| {
                        CommandError::invalid_params(
                            "placement after, before or last_child requires anchor_id",
                        )
                    })?;
                    let anchor = locate_headline(snapshot, anchor_id)?;
                    if anchor.path != *path {
                        return Err(CommandError::invalid_params(
                            "create anchor must be in the same Org file as path",
                        ));
                    }
                    Some(anchor_id)
                }
            };
            let placement = match (placement, anchor) {
                (PlacementParam::EndOfFile, _) => TaskPlacement::EndOfFile,
                (PlacementParam::After, Some(anchor)) => TaskPlacement::After(anchor),
                (PlacementParam::Before, Some(anchor)) => TaskPlacement::Before(anchor),
                (PlacementParam::LastChild, Some(anchor)) => TaskPlacement::LastChild(anchor),
                _ => {
                    return Err(CommandError::invalid_params(
                        "placement after, before or last_child requires anchor_id",
                    ));
                }
            };
            let after = insert_task_with_placement(
                source,
                placement,
                state,
                title,
                &generated_id,
                priority_flag,
            )
            .map_err(edit_error)?;
            let mut extras = Map::new();
            extras.insert("id".into(), json!(generated_id));
            extras.insert("path".into(), json!(path));
            extras.insert("state".into(), json!(state));
            extras.insert("title".into(), json!(title));
            if let Some(priority) = priority {
                extras.insert("priority".into(), json!(priority.as_str()));
            }
            extras.insert("placement".into(), json!(placement_name(placement)));
            if let Some(anchor_id) = anchor_id
                && !matches!(placement, TaskPlacement::EndOfFile)
            {
                extras.insert("anchor_id".into(), json!(anchor_id));
            }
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
            completed_at,
            expected_revisions,
        } => plan_transition(
            snapshot,
            base,
            TransitionPlan {
                method,
                id,
                requested: state.as_deref(),
                completed_at: *completed_at,
                expected_revisions,
                complete: true,
            },
        ),
        Spec::Reopen {
            id,
            state,
            completed_at,
            expected_revisions,
        } => plan_transition(
            snapshot,
            base,
            TransitionPlan {
                method,
                id,
                requested: state.as_deref(),
                completed_at: *completed_at,
                expected_revisions,
                complete: false,
            },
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
        Spec::PromoteSubtree {
            id,
            expected_revisions,
        } => plan_promote_demote(snapshot, base, method, id, expected_revisions, -1),
        Spec::DemoteSubtree {
            id,
            expected_revisions,
        } => plan_promote_demote(snapshot, base, method, id, expected_revisions, 1),
        Spec::ReorderSubtree {
            id,
            before,
            after,
            expected_revisions,
        } => plan_reorder_subtree(
            snapshot,
            base,
            method,
            id,
            before.as_deref(),
            after.as_deref(),
            expected_revisions,
        ),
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
                .ok_or_else(|| {
                    CommandError::invalid_params("checklist item not found at offset")
                })?;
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
                    CommandError::invalid_params(format!("invalid relationship: {error:?}"))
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
        Spec::DeleteSubtree {
            id,
            expected_revisions,
        } => plan_delete_subtree(snapshot, base, method, id, expected_revisions),
        Spec::DuplicateSubtree {
            id,
            placement,
            anchor_id,
            expected_revisions,
        } => plan_duplicate_subtree(
            snapshot,
            base,
            method,
            id,
            *placement,
            anchor_id.as_deref(),
            expected_revisions,
        ),
    }
}

fn subtree_headline_range(
    doc: &exponential_org::Document<'_>,
    byte_start: usize,
) -> Result<(usize, usize), CommandError> {
    let root = doc
        .headlines
        .iter()
        .position(|headline| headline.source.span().start == byte_start)
        .ok_or_else(|| CommandError::unavailable("parsed headline is missing from outline"))?;
    let level = doc.headlines[root].level;
    let end = doc.headlines[root + 1..]
        .iter()
        .position(|headline| headline.level <= level)
        .map_or(doc.headlines.len(), |offset| root + 1 + offset);
    Ok((root, end))
}

fn line_for_byte(source: &str, byte_start: usize) -> usize {
    source.as_bytes()[..byte_start.min(source.len())]
        .iter()
        .filter(|&&byte| byte == b'\n')
        .count()
        + 1
}

fn subtitle_ids(section: &Section<'_>) -> Result<Vec<String>, CommandError> {
    let Some(drawer) = section.properties.as_ref() else {
        return Ok(Vec::new());
    };
    let mut ids = Vec::new();
    for entry in &drawer.entries {
        if entry.name.as_str().eq_ignore_ascii_case("ID+") {
            return Err(CommandError::invalid_params(
                "additive ID property is unsupported for subtree edits",
            ));
        }
        if entry.name.as_str().eq_ignore_ascii_case("ID") {
            if entry.value.as_str().is_empty() {
                return Err(CommandError::invalid_params("empty ID property in subtree"));
            }
            ids.push(entry.value.as_str().to_owned());
        }
    }
    if ids.len() > 1 {
        return Err(CommandError::invalid_params(
            "duplicate ID property in subtree",
        ));
    }
    Ok(ids)
}

fn validate_subtree_vault_ids(
    snapshot: &Snapshot,
    target_path: &str,
    doc: &exponential_org::Document<'_>,
    root: usize,
    end: usize,
    action: &str,
) -> Result<Vec<String>, CommandError> {
    let mut ids = Vec::new();
    for headline in &doc.headlines[root..end] {
        for value in subtitle_ids(&headline.section)? {
            let matches = snapshot
                .index
                .nodes_by_id(&value)
                .map_err(|error| CommandError::unavailable(error.to_string()))?;
            let matches_in_subtree = matches
                .iter()
                .filter(|node| {
                    node.path == target_path && node.byte_start == headline.source.span().start
                })
                .count();
            if matches.len() != 1 || matches_in_subtree != 1 {
                let location = matches
                    .first()
                    .map(|node| {
                        let line = snapshot
                            .files
                            .get(&node.path)
                            .map_or(0, |text| line_for_byte(text, node.byte_start));
                        format!(" at {}:{}", node.path, line)
                    })
                    .unwrap_or_default();
                return Err(CommandError::conflict(format!(
                    "duplicate node ID {value:?} in {action} subtree{location}"
                )));
            }
            ids.push(value);
        }
    }
    Ok(ids)
}

fn plan_delete_subtree(
    snapshot: &Snapshot,
    base: &BTreeMap<String, FileRevision>,
    method: &'static str,
    id: &str,
    expected_revisions: &BTreeMap<String, String>,
) -> Result<Plan, CommandError> {
    let target = locate_headline(snapshot, id)?;
    check_expected(snapshot, base, expected_revisions, &[&target.path])?;
    let source = snapshot.file(&target.path)?;
    let doc = parse(source);
    let (root, end) = subtree_headline_range(&doc, target.byte_start)?;
    let deleted_ids =
        validate_subtree_vault_ids(snapshot, &target.path, &doc, root, end, "deleted")?;
    let mut titles = Vec::new();
    for headline in &doc.headlines[root..end] {
        titles.push(headline.title.as_str().to_owned());
    }
    let after = delete_subtree(source, source, EditTarget::Id(id)).map_err(edit_error)?;
    let subtree_text = &source[doc.headlines[root].subtree.span()];
    let deleted_count = end - root;
    let risky = deleted_count > 1 || subtree_text.contains("[[id:");
    let large = deleted_count > 20;
    let titles_truncated = titles.len() > 20;
    titles.truncate(20);
    let mut extras = Map::new();
    extras.insert("id".into(), json!(id));
    extras.insert("path".into(), json!(&target.path));
    extras.insert("deleted_count".into(), json!(deleted_count));
    extras.insert("deleted_ids".into(), json!(deleted_ids));
    extras.insert("deleted_titles".into(), json!(titles));
    extras.insert("titles_truncated".into(), json!(titles_truncated));
    extras.insert("has_children".into(), json!(deleted_count > 1));
    extras.insert("risky".into(), json!(risky));
    extras.insert("large".into(), json!(large));
    extras.insert("requires_confirmation".into(), json!(risky || large));
    Ok(make_plan(
        snapshot,
        method,
        vec![(&target.path, after)],
        extras,
        PlanAction::Write,
    ))
}

fn plan_duplicate_subtree(
    snapshot: &Snapshot,
    base: &BTreeMap<String, FileRevision>,
    method: &'static str,
    id: &str,
    placement: DuplicatePlacementParam,
    anchor_id: Option<&str>,
    expected_revisions: &BTreeMap<String, String>,
) -> Result<Plan, CommandError> {
    let target = locate_headline(snapshot, id)?;
    let anchor_id = anchor_id.unwrap_or(id);
    let anchor = locate_headline(snapshot, anchor_id)?;
    if anchor.path != target.path {
        return Err(CommandError::invalid_params(
            "duplicate target and anchor must be in the same Org file",
        ));
    }
    check_expected(snapshot, base, expected_revisions, &[&target.path])?;
    let source = snapshot.file(&target.path)?;
    let doc = parse(source);
    let (root, end) = subtree_headline_range(&doc, target.byte_start)?;
    validate_subtree_vault_ids(snapshot, &target.path, &doc, root, end, "copied")?;
    let count = end - root;
    let mut generated = Vec::with_capacity(count);
    for _ in 0..count {
        let candidate = loop {
            let candidate = uuid::Uuid::now_v7().to_string();
            if snapshot
                .index
                .nodes_by_id(&candidate)
                .map_err(|error| CommandError::unavailable(error.to_string()))?
                .is_empty()
                && !generated.contains(&candidate)
            {
                break candidate;
            }
        };
        generated.push(candidate);
    }
    let mut cursor = 0usize;
    let mut allocate = || {
        let id = generated[cursor].clone();
        cursor += 1;
        id
    };
    let placement_org = match placement {
        DuplicatePlacementParam::After => DuplicatePlacement::After,
        DuplicatePlacementParam::Before => DuplicatePlacement::Before,
        DuplicatePlacementParam::LastChild => DuplicatePlacement::LastChild,
    };
    let result = duplicate_subtree(
        source,
        source,
        EditTarget::Id(id),
        EditTarget::Id(anchor_id),
        placement_org,
        &mut allocate,
    )
    .map_err(edit_error)?;
    let new_ids: Vec<Value> = result
        .nodes
        .iter()
        .map(|node| {
            json!({
                "old_id": node.old_id,
                "new_id": node.new_id,
            })
        })
        .collect();
    let mut extras = Map::new();
    extras.insert("id".into(), json!(id));
    extras.insert("path".into(), json!(&target.path));
    extras.insert("placement".into(), json!(placement.as_str()));
    extras.insert("anchor_id".into(), json!(anchor_id));
    extras.insert("new_id".into(), json!(result.root_id));
    extras.insert("new_ids".into(), json!(new_ids));
    extras.insert("copied_count".into(), json!(result.nodes.len()));
    Ok(make_plan(
        snapshot,
        method,
        vec![(&target.path, result.source)],
        extras,
        PlanAction::Write,
    ))
}

fn plan_simple_edit(
    snapshot: &Snapshot,
    base: &BTreeMap<String, FileRevision>,
    method: &'static str,
    id: &str,
    expected_revisions: &BTreeMap<String, String>,
    change: Edit<'_>,
    extras: impl FnOnce() -> Result<Map<String, Value>, CommandError>,
) -> Result<Plan, CommandError> {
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

fn transition_error(error: TransitionError) -> CommandError {
    CommandError::invalid_params(error.to_string())
}

struct TransitionPlan<'a> {
    method: &'static str,
    id: &'a str,
    requested: Option<&'a str>,
    completed_at: LocalNow,
    expected_revisions: &'a BTreeMap<String, String>,
    complete: bool,
}

fn plan_transition(
    snapshot: &Snapshot,
    base: &BTreeMap<String, FileRevision>,
    request: TransitionPlan<'_>,
) -> Result<Plan, CommandError> {
    let TransitionPlan {
        method,
        id,
        requested,
        completed_at,
        expected_revisions,
        complete,
    } = request;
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
    let previous_keyword = planned.previous.keyword().to_owned();
    let next_keyword = planned.next.keyword().to_owned();
    let has_closed = headline
        .section
        .planning
        .iter()
        .any(|item| item.kind == PlanningKind::Closed);
    let timestamp = format_org_timestamp(completed_at);
    let log_entry = CompletionLogEntry {
        from_state: previous_keyword.clone(),
        to_state: next_keyword.clone(),
        completed_at,
        note: None,
    }
    .format_org_entry();
    let log_body = log_entry.strip_prefix("- ").unwrap_or(&log_entry);
    let mut after = edit(
        source,
        source,
        EditTarget::Id(id),
        Edit::Keyword(&next_keyword),
    )
    .map_err(edit_error)?;
    if complete {
        if !has_closed {
            after = edit(
                &after,
                &after,
                EditTarget::Id(id),
                Edit::Planning(PlanningKind::Closed, &timestamp),
            )
            .map_err(edit_error)?;
        }
    } else if has_closed {
        after = edit(
            &after,
            &after,
            EditTarget::Id(id),
            Edit::RemovePlanning(PlanningKind::Closed),
        )
        .map_err(edit_error)?;
    }
    after = edit(
        &after,
        &after,
        EditTarget::Id(id),
        Edit::PrependLog(LogEntry::Note(log_body)),
    )
    .map_err(edit_error)?;
    let mut extras = Map::new();
    extras.insert("id".into(), json!(id));
    extras.insert("previous_state".into(), json!(previous_keyword));
    extras.insert("state".into(), json!(next_keyword));
    extras.insert("completed_at".into(), json!(timestamp));
    Ok(make_plan(
        snapshot,
        method,
        vec![(&target.path, after)],
        extras,
        PlanAction::Write,
    ))
}

fn plan_promote_demote(
    snapshot: &Snapshot,
    base: &BTreeMap<String, FileRevision>,
    method: &'static str,
    id: &str,
    expected_revisions: &BTreeMap<String, String>,
    delta: isize,
) -> Result<Plan, CommandError> {
    let target = locate_headline(snapshot, id)?;
    check_expected(snapshot, base, expected_revisions, &[&target.path])?;
    let source = snapshot.file(&target.path)?;
    let after = if delta < 0 {
        promote_subtree(source, source, EditTarget::Id(id))
    } else {
        demote_subtree(source, source, EditTarget::Id(id))
    }
    .map_err(edit_error)?;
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

fn plan_reorder_subtree(
    snapshot: &Snapshot,
    base: &BTreeMap<String, FileRevision>,
    method: &'static str,
    id: &str,
    before: Option<&str>,
    after: Option<&str>,
    expected_revisions: &BTreeMap<String, String>,
) -> Result<Plan, CommandError> {
    let target = locate_headline(snapshot, id)?;
    let anchor_id = before.or(after).ok_or_else(|| {
        CommandError::invalid_params("node.reorder_subtree requires exactly one of before or after")
    })?;
    let anchor = locate_headline(snapshot, anchor_id)?;
    if target.path != anchor.path {
        return Err(CommandError::invalid_params(
            "reorder target and anchor must be in the same Org file",
        ));
    }
    check_expected(snapshot, base, expected_revisions, &[&target.path])?;
    let source = snapshot.file(&target.path)?;
    let placement = if before.is_some() {
        ReorderPlacement::Before
    } else {
        ReorderPlacement::After
    };
    let updated = reorder_subtree(
        source,
        source,
        EditTarget::Id(id),
        EditTarget::Id(anchor_id),
        placement,
    )
    .map_err(edit_error)?;
    let mut extras = Map::new();
    extras.insert("id".into(), json!(id));
    if let Some(before) = before {
        extras.insert("before".into(), json!(before));
    } else if let Some(after) = after {
        extras.insert("after".into(), json!(after));
    }
    Ok(make_plan(
        snapshot,
        method,
        vec![(&target.path, updated)],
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
) -> Result<Plan, CommandError> {
    let moving = locate_headline(snapshot, id)?;
    let destination = locate_headline(snapshot, parent)?;
    if moving.path == destination.path {
        check_expected(snapshot, base, expected_revisions, &[&moving.path])?;
        let source = snapshot.file(&moving.path)?;
        let after = refile_subtree(source, source, EditTarget::Id(id), EditTarget::Id(parent))
            .map_err(edit_error)?;
        validate_parent_change(snapshot, &moving, &destination)?;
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
        validate_parent_change(snapshot, &moving, &destination)?;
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

fn validate_parent_change(
    snapshot: &Snapshot,
    moving: &super::vault::Located,
    parent: &super::vault::Located,
) -> Result<(), CommandError> {
    let nodes = snapshot
        .index
        .all_nodes()
        .map_err(|error| CommandError::unavailable(error.to_string()))?;
    crate::validate_parent_graph(&nodes, &moving.node, &parent.node, |path| {
        snapshot.files.get(path).map(String::as_str)
    })
}

fn plan_archive(
    snapshot: &Snapshot,
    base: &BTreeMap<String, FileRevision>,
    method: &'static str,
    id: &str,
    expected_revisions: &BTreeMap<String, String>,
    archive: bool,
) -> Result<Plan, CommandError> {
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
        return Err(CommandError::invalid_params("node is already archived"));
    }
    if !archive && !tags.iter().any(|tag| tag == "ARCHIVE") {
        return Err(CommandError::invalid_params("node is not archived"));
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

fn reject_children(snapshot: &Snapshot, id: &str) -> Result<(), CommandError> {
    let nodes = snapshot
        .index
        .all_nodes()
        .map_err(|error| CommandError::unavailable(error.to_string()))?;
    if nodes
        .iter()
        .any(|node| node.level > 0 && node.parent_id.as_deref() == Some(id))
    {
        return Err(CommandError::invalid_params(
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

pub fn apply_plan_in_memory(snapshot: &mut Snapshot, plan: &Plan) -> Result<(), CommandError> {
    for file in plan.files.iter().filter(|file| file.changed()) {
        snapshot.update_file(&file.path, file.after.clone(), file.after_revision);
    }
    snapshot.rebuild_index()
}

pub fn precheck_spec(
    snapshot: &Snapshot,
    base: &BTreeMap<String, FileRevision>,
    spec: &Spec,
) -> Result<(), CommandError> {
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
            return Err(CommandError::conflict(
                "source revision changed; inspect the source again",
            ));
        }
    }
    Ok(())
}

pub fn translate_offsets(
    snapshot: &Snapshot,
    base: &BTreeMap<String, FileRevision>,
    spec: &mut Spec,
    transforms: &BTreeMap<String, Vec<(String, String)>>,
) -> Result<(), CommandError> {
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
        .ok_or_else(|| CommandError::invalid_params("missing expected revision"))?;
    let evolving = snapshot.revision(&target.path)?;
    let base_revision = base
        .get(&target.path)
        .ok_or_else(|| CommandError::conflict(format!("{} changed or was removed", target.path)))?;
    if expected == &evolving.to_string() && expected != &base_revision.to_string() {
        return Ok(());
    }
    if let Some(patches) = transforms.get(&target.path) {
        let mut translated = *offset;
        for (before, after) in patches {
            translated = crate::diff::map_offset(before, after, translated).ok_or_else(|| {
                CommandError::conflict(format!(
                    "{} changed before checklist edit; offset is stale or ambiguous",
                    target.path
                ))
            })?;
        }
        *offset = translated;
    }
    Ok(())
}

pub fn is_cross_file_move(snapshot: &Snapshot, spec: &Spec) -> bool {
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
    let source_id = NodeId::parse(source).map_err(|_| LifecycleError::UnknownRelationshipSource)?;
    let target_id = NodeId::parse(target).map_err(|_| LifecycleError::UnknownTarget)?;
    let edge = NodeRelationship {
        source: source_id.clone().into(),
        kind: CoreRelationship::DependsOn,
        target: target_id.clone().into(),
    };
    Command::AddRelationship(edge)
        .validate()
        .map_err(LifecycleError::InvalidCommand)?;
    let nodes = snapshot
        .index
        .all_nodes()
        .map_err(|_| LifecycleError::UnknownTarget)?;
    let known: HashSet<&str> = nodes.iter().filter_map(|node| node.id.as_deref()).collect();
    let mut outgoing: HashMap<NodeId, Vec<NodeId>> = HashMap::new();
    for document in snapshot.files.values() {
        let parsed = parse(document);
        collect_dependency_targets(&parsed.preamble, &known, &mut outgoing);
        for headline in &parsed.headlines {
            collect_dependency_targets(&headline.section, &known, &mut outgoing);
        }
    }
    let Some(path) = dependency_path(&target_id, &source_id, &outgoing) else {
        return Ok(());
    };
    let cycle = std::iter::once(source_id)
        .chain(path)
        .map(Into::into)
        .collect();
    Err(LifecycleError::DependencyCycle(cycle))
}

fn collect_dependency_targets(
    section: &Section<'_>,
    known: &HashSet<&str>,
    outgoing: &mut HashMap<NodeId, Vec<NodeId>>,
) {
    let Some(source) = section_id(section) else {
        return;
    };
    if !known.contains(source) {
        return;
    }
    let Ok(source_id) = NodeId::parse(source) else {
        return;
    };
    for relationship in &section.relationships {
        if relationship.kind != OrgRelationship::DependsOn {
            continue;
        }
        let Some(link) = section.links.get(relationship.link) else {
            continue;
        };
        let target = link.target.as_str();
        if !known.contains(target) {
            continue;
        }
        let Ok(target_id) = NodeId::parse(target) else {
            continue;
        };
        outgoing
            .entry(source_id.clone())
            .or_default()
            .push(target_id);
    }
}

fn dependency_path(
    start: &NodeId,
    target: &NodeId,
    outgoing: &HashMap<NodeId, Vec<NodeId>>,
) -> Option<Vec<NodeId>> {
    let mut pending = VecDeque::from([start.clone()]);
    let mut previous: HashMap<NodeId, Option<NodeId>> = HashMap::from([(start.clone(), None)]);
    while let Some(current) = pending.pop_front() {
        if &current == target {
            let mut path = vec![current.clone()];
            let mut cursor = current;
            while let Some(Some(parent)) = previous.get(&cursor) {
                let parent = parent.clone();
                path.push(parent.clone());
                cursor = parent;
            }
            path.reverse();
            return Some(path);
        }
        if let Some(next_nodes) = outgoing.get(&current) {
            for next in next_nodes {
                if !previous.contains_key(next) {
                    previous.insert(next.clone(), Some(current.clone()));
                    pending.push_back(next.clone());
                }
            }
        }
    }
    None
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
