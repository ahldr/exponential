use std::collections::BTreeMap;

use exponential_core::{LocalNow, parse_local_datetime};
use exponential_org::{CheckboxState, Priority, RelationshipKind};
use serde::Deserialize;
use serde_json::{Map, Value};

use super::validate::{
    validate_effort, validate_energy, validate_expected_revisions, validate_generated_id,
    validate_id_field, validate_path_field, validate_property, validate_rank,
    validate_single_revision, validate_state_name, validate_tags, validate_timestamp_field,
    validate_title, validate_title_value,
};
use crate::CommandError;

use crate::MAX_BODY_BYTES;

pub const COMMAND_METHODS: &[&str] = &[
    "node.create",
    "inbox.capture",
    "node.set_workflow_state",
    "node.complete",
    "node.reopen",
    "node.set_rank",
    "node.set_parent",
    "node.promote_subtree",
    "node.demote_subtree",
    "node.reorder_subtree",
    "node.set_priority",
    "node.set_tags",
    "node.set_scheduled",
    "node.set_deadline",
    "node.set_effort",
    "node.set_energy",
    "node.set_property",
    "node.edit_body",
    "node.toggle_checklist",
    "relationship.add",
    "relationship.remove",
    "node.archive",
    "node.unarchive",
    "node.delete",
    "node.delete_subtree",
    "node.duplicate_subtree",
];

pub fn is_command_method(method: &str) -> bool {
    COMMAND_METHODS.contains(&method) || method == "node.edit_title"
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum PriorityParam {
    High,
    Medium,
    Low,
}

impl PriorityParam {
    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::High => "high",
            Self::Medium => "medium",
            Self::Low => "low",
        }
    }

    pub(crate) fn to_org(self) -> Priority {
        match self {
            Self::High => Priority::High,
            Self::Medium => Priority::Normal,
            Self::Low => Priority::Low,
        }
    }
}

impl<'de> Deserialize<'de> for PriorityParam {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = String::deserialize(deserializer)?;
        match value.as_str() {
            "high" => Ok(Self::High),
            "medium" => Ok(Self::Medium),
            "low" => Ok(Self::Low),
            _ => Err(serde::de::Error::custom(
                "priority must be high, medium or low",
            )),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PlacementParam {
    EndOfFile,
    After,
    Before,
    LastChild,
}

impl PlacementParam {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::EndOfFile => "end_of_file",
            Self::After => "after",
            Self::Before => "before",
            Self::LastChild => "last_child",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DuplicatePlacementParam {
    After,
    Before,
    LastChild,
}

impl DuplicatePlacementParam {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::After => "after",
            Self::Before => "before",
            Self::LastChild => "last_child",
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RelationshipParam {
    DependsOn,
    RelatedTo,
    DuplicateOf,
    ContributesTo,
    PartOf,
}

impl RelationshipParam {
    pub(crate) fn to_org(self) -> RelationshipKind {
        match self {
            Self::DependsOn => RelationshipKind::DependsOn,
            Self::RelatedTo => RelationshipKind::RelatedTo,
            Self::DuplicateOf => RelationshipKind::DuplicateOf,
            Self::ContributesTo => RelationshipKind::ContributesTo,
            Self::PartOf => RelationshipKind::PartOf,
        }
    }

    pub(crate) fn as_str(self) -> &'static str {
        match self {
            Self::DependsOn => "depends_on",
            Self::RelatedTo => "related_to",
            Self::DuplicateOf => "duplicate_of",
            Self::ContributesTo => "contributes_to",
            Self::PartOf => "part_of",
        }
    }
}

impl<'de> Deserialize<'de> for RelationshipParam {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = String::deserialize(deserializer)?;
        match value.as_str() {
            "depends_on" => Ok(Self::DependsOn),
            "related_to" => Ok(Self::RelatedTo),
            "duplicate_of" => Ok(Self::DuplicateOf),
            "contributes_to" => Ok(Self::ContributesTo),
            "part_of" => Ok(Self::PartOf),
            _ => Err(serde::de::Error::custom("unknown relationship kind")),
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CheckboxParam {
    Unchecked,
    Partial,
    Checked,
}

impl CheckboxParam {
    pub(crate) fn to_org(self) -> CheckboxState {
        match self {
            Self::Unchecked => CheckboxState::Unchecked,
            Self::Partial => CheckboxState::Partial,
            Self::Checked => CheckboxState::Checked,
        }
    }
}

impl<'de> Deserialize<'de> for CheckboxParam {
    fn deserialize<D: serde::Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let value = String::deserialize(deserializer)?;
        match value.as_str() {
            "unchecked" => Ok(Self::Unchecked),
            "partial" => Ok(Self::Partial),
            "checked" => Ok(Self::Checked),
            _ => Err(serde::de::Error::custom(
                "checklist state must be unchecked, partial or checked",
            )),
        }
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EditTitleSpec {
    id: String,
    expected_revision: String,
    title: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CreateSpec {
    path: String,
    state: String,
    title: String,
    expected_revisions: BTreeMap<String, String>,
    #[serde(default)]
    id: Option<String>,
    #[serde(default)]
    priority: Option<PriorityParam>,
    #[serde(default)]
    placement: Option<PlacementParam>,
    #[serde(default)]
    anchor_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct CaptureSpec {
    path: String,
    title: String,
    expected_revisions: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct StateSpec {
    id: String,
    state: String,
    expected_revisions: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TransitionSpec {
    id: String,
    #[serde(default)]
    state: Option<String>,
    #[serde(default)]
    completed_at: Option<String>,
    expected_revisions: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RankSpec {
    id: String,
    rank: String,
    expected_revisions: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ParentSpec {
    id: String,
    parent: String,
    expected_revisions: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PrioritySpec {
    id: String,
    priority: PriorityParam,
    expected_revisions: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TagsSpec {
    id: String,
    tags: Vec<String>,
    expected_revisions: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TimestampSpec {
    id: String,
    timestamp: String,
    expected_revisions: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EffortSpec {
    id: String,
    effort: String,
    expected_revisions: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct EnergySpec {
    id: String,
    energy: String,
    expected_revisions: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct PropertySpec {
    id: String,
    name: String,
    value: String,
    expected_revisions: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct BodySpec {
    id: String,
    body: String,
    expected_revisions: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ChecklistSpec {
    id: String,
    offset: usize,
    #[serde(default)]
    state: Option<CheckboxParam>,
    expected_revisions: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct RelationshipSpec {
    id: String,
    kind: RelationshipParam,
    target: String,
    expected_revisions: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct TargetSpec {
    id: String,
    expected_revisions: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct ReorderSpec {
    id: String,
    #[serde(default)]
    before: Option<String>,
    #[serde(default)]
    after: Option<String>,
    expected_revisions: BTreeMap<String, String>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct DuplicateSpec {
    id: String,
    #[serde(default)]
    placement: Option<DuplicatePlacementParam>,
    #[serde(default)]
    anchor_id: Option<String>,
    expected_revisions: BTreeMap<String, String>,
}

#[derive(Debug, Clone)]
pub enum Spec {
    EditTitle {
        id: String,
        expected_revision: String,
        title: String,
    },
    Create {
        path: String,
        state: String,
        title: String,
        expected_revisions: BTreeMap<String, String>,
        id: Option<String>,
        priority: Option<PriorityParam>,
        placement: PlacementParam,
        anchor_id: Option<String>,
    },
    Capture {
        path: String,
        title: String,
        expected_revisions: BTreeMap<String, String>,
    },
    SetWorkflowState {
        id: String,
        state: String,
        expected_revisions: BTreeMap<String, String>,
    },
    Complete {
        id: String,
        state: Option<String>,
        completed_at: LocalNow,
        expected_revisions: BTreeMap<String, String>,
    },
    Reopen {
        id: String,
        state: Option<String>,
        completed_at: LocalNow,
        expected_revisions: BTreeMap<String, String>,
    },
    SetRank {
        id: String,
        rank: String,
        expected_revisions: BTreeMap<String, String>,
    },
    SetParent {
        id: String,
        parent: String,
        expected_revisions: BTreeMap<String, String>,
    },
    PromoteSubtree {
        id: String,
        expected_revisions: BTreeMap<String, String>,
    },
    DemoteSubtree {
        id: String,
        expected_revisions: BTreeMap<String, String>,
    },
    ReorderSubtree {
        id: String,
        before: Option<String>,
        after: Option<String>,
        expected_revisions: BTreeMap<String, String>,
    },
    SetPriority {
        id: String,
        priority: PriorityParam,
        expected_revisions: BTreeMap<String, String>,
    },
    SetTags {
        id: String,
        tags: Vec<String>,
        expected_revisions: BTreeMap<String, String>,
    },
    SetScheduled {
        id: String,
        timestamp: String,
        expected_revisions: BTreeMap<String, String>,
    },
    SetDeadline {
        id: String,
        timestamp: String,
        expected_revisions: BTreeMap<String, String>,
    },
    SetEffort {
        id: String,
        effort: String,
        expected_revisions: BTreeMap<String, String>,
    },
    SetEnergy {
        id: String,
        energy: String,
        expected_revisions: BTreeMap<String, String>,
    },
    SetProperty {
        id: String,
        name: String,
        value: String,
        expected_revisions: BTreeMap<String, String>,
    },
    EditBody {
        id: String,
        body: String,
        expected_revisions: BTreeMap<String, String>,
    },
    ToggleChecklist {
        id: String,
        offset: usize,
        state: Option<CheckboxParam>,
        expected_revisions: BTreeMap<String, String>,
    },
    RelationshipAdd {
        id: String,
        kind: RelationshipParam,
        target: String,
        expected_revisions: BTreeMap<String, String>,
    },
    RelationshipRemove {
        id: String,
        kind: RelationshipParam,
        target: String,
        expected_revisions: BTreeMap<String, String>,
    },
    Archive {
        id: String,
        expected_revisions: BTreeMap<String, String>,
    },
    Unarchive {
        id: String,
        expected_revisions: BTreeMap<String, String>,
    },
    Delete {
        id: String,
        expected_revisions: BTreeMap<String, String>,
    },
    DeleteSubtree {
        id: String,
        expected_revisions: BTreeMap<String, String>,
    },
    DuplicateSubtree {
        id: String,
        placement: DuplicatePlacementParam,
        anchor_id: Option<String>,
        expected_revisions: BTreeMap<String, String>,
    },
}

impl Spec {
    pub fn expected_revisions(&self) -> Option<&BTreeMap<String, String>> {
        match self {
            Self::EditTitle { .. } => None,
            Self::Create {
                expected_revisions, ..
            }
            | Self::Capture {
                expected_revisions, ..
            }
            | Self::SetWorkflowState {
                expected_revisions, ..
            }
            | Self::Complete {
                expected_revisions, ..
            }
            | Self::Reopen {
                expected_revisions, ..
            }
            | Self::SetRank {
                expected_revisions, ..
            }
            | Self::SetParent {
                expected_revisions, ..
            }
            | Self::PromoteSubtree {
                expected_revisions, ..
            }
            | Self::DemoteSubtree {
                expected_revisions, ..
            }
            | Self::ReorderSubtree {
                expected_revisions, ..
            }
            | Self::SetPriority {
                expected_revisions, ..
            }
            | Self::SetTags {
                expected_revisions, ..
            }
            | Self::SetScheduled {
                expected_revisions, ..
            }
            | Self::SetDeadline {
                expected_revisions, ..
            }
            | Self::SetEffort {
                expected_revisions, ..
            }
            | Self::SetEnergy {
                expected_revisions, ..
            }
            | Self::SetProperty {
                expected_revisions, ..
            }
            | Self::EditBody {
                expected_revisions, ..
            }
            | Self::ToggleChecklist {
                expected_revisions, ..
            }
            | Self::RelationshipAdd {
                expected_revisions, ..
            }
            | Self::RelationshipRemove {
                expected_revisions, ..
            }
            | Self::Archive {
                expected_revisions, ..
            }
            | Self::Unarchive {
                expected_revisions, ..
            }
            | Self::Delete {
                expected_revisions, ..
            }
            | Self::DeleteSubtree {
                expected_revisions, ..
            }
            | Self::DuplicateSubtree {
                expected_revisions, ..
            } => Some(expected_revisions),
        }
    }

    pub fn method(&self) -> &'static str {
        match self {
            Self::EditTitle { .. } => "node.edit_title",
            Self::Create { .. } => "node.create",
            Self::Capture { .. } => "inbox.capture",
            Self::SetWorkflowState { .. } => "node.set_workflow_state",
            Self::Complete { .. } => "node.complete",
            Self::Reopen { .. } => "node.reopen",
            Self::SetRank { .. } => "node.set_rank",
            Self::SetParent { .. } => "node.set_parent",
            Self::PromoteSubtree { .. } => "node.promote_subtree",
            Self::DemoteSubtree { .. } => "node.demote_subtree",
            Self::ReorderSubtree { .. } => "node.reorder_subtree",
            Self::SetPriority { .. } => "node.set_priority",
            Self::SetTags { .. } => "node.set_tags",
            Self::SetScheduled { .. } => "node.set_scheduled",
            Self::SetDeadline { .. } => "node.set_deadline",
            Self::SetEffort { .. } => "node.set_effort",
            Self::SetEnergy { .. } => "node.set_energy",
            Self::SetProperty { .. } => "node.set_property",
            Self::EditBody { .. } => "node.edit_body",
            Self::ToggleChecklist { .. } => "node.toggle_checklist",
            Self::RelationshipAdd { .. } => "relationship.add",
            Self::RelationshipRemove { .. } => "relationship.remove",
            Self::Archive { .. } => "node.archive",
            Self::Unarchive { .. } => "node.unarchive",
            Self::Delete { .. } => "node.delete",
            Self::DeleteSubtree { .. } => "node.delete_subtree",
            Self::DuplicateSubtree { .. } => "node.duplicate_subtree",
        }
    }
}

pub fn parse_spec(method: &str, params: Option<Value>) -> Result<Spec, CommandError> {
    let Some(Value::Object(map)) = params else {
        return Err(CommandError::invalid_params(
            "expected command parameters object",
        ));
    };
    parse_spec_map(method, map)
}

pub fn parse_spec_map(method: &str, map: Map<String, Value>) -> Result<Spec, CommandError> {
    let value = Value::Object(map);
    let spec = match method {
        "node.edit_title" => {
            let parsed: EditTitleSpec = serde_json::from_value(value).map_err(params_error)?;
            validate_single_revision(&parsed.expected_revision)?;
            let spec = Spec::EditTitle {
                id: parsed.id,
                expected_revision: parsed.expected_revision,
                title: parsed.title,
            };
            validate_title(&spec)?;
            spec
        }
        "node.create" => {
            let parsed: CreateSpec = serde_json::from_value(value).map_err(params_error)?;
            validate_path_field(&parsed.path)?;
            validate_expected_revisions(&parsed.expected_revisions)?;
            validate_state_name(&parsed.state)?;
            validate_title_value(&parsed.title)?;
            if let Some(id) = &parsed.id {
                validate_generated_id(id)?;
            }
            let placement = parsed.placement.unwrap_or(PlacementParam::EndOfFile);
            match placement {
                PlacementParam::EndOfFile => {
                    if parsed.anchor_id.is_some() {
                        return Err(CommandError::invalid_params(
                            "anchor_id requires placement after, before or last_child",
                        ));
                    }
                }
                _ => {
                    let anchor = parsed.anchor_id.as_deref().ok_or_else(|| {
                        CommandError::invalid_params(
                            "placement after, before or last_child requires anchor_id",
                        )
                    })?;
                    validate_id_field(anchor)?;
                }
            }
            Spec::Create {
                path: parsed.path,
                state: parsed.state,
                title: parsed.title,
                expected_revisions: parsed.expected_revisions,
                id: parsed.id,
                priority: parsed.priority,
                placement,
                anchor_id: parsed.anchor_id,
            }
        }
        "inbox.capture" => {
            let parsed: CaptureSpec = serde_json::from_value(value).map_err(params_error)?;
            validate_path_field(&parsed.path)?;
            validate_expected_revisions(&parsed.expected_revisions)?;
            validate_title_value(&parsed.title)?;
            Spec::Capture {
                path: parsed.path,
                title: parsed.title,
                expected_revisions: parsed.expected_revisions,
            }
        }
        "node.set_workflow_state" => {
            let parsed: StateSpec = serde_json::from_value(value).map_err(params_error)?;
            validate_id_field(&parsed.id)?;
            validate_expected_revisions(&parsed.expected_revisions)?;
            validate_state_name(&parsed.state)?;
            Spec::SetWorkflowState {
                id: parsed.id,
                state: parsed.state,
                expected_revisions: parsed.expected_revisions,
            }
        }
        "node.complete" | "node.reopen" => {
            let parsed: TransitionSpec = serde_json::from_value(value).map_err(params_error)?;
            validate_id_field(&parsed.id)?;
            validate_expected_revisions(&parsed.expected_revisions)?;
            if let Some(state) = &parsed.state {
                validate_state_name(state)?;
            }
            let completed_at_raw = parsed.completed_at.as_deref().ok_or_else(|| {
                CommandError::invalid_params(
                    "completed_at is required in YYYY-MM-DD HH:MM local time format",
                )
            })?;
            let completed_at = parse_local_datetime(completed_at_raw)
                .map(LocalNow)
                .ok_or_else(|| {
                    CommandError::invalid_params(
                        "completed_at must be a valid local time in YYYY-MM-DD HH:MM format",
                    )
                })?;
            if method == "node.complete" {
                Spec::Complete {
                    id: parsed.id,
                    state: parsed.state,
                    completed_at,
                    expected_revisions: parsed.expected_revisions,
                }
            } else {
                Spec::Reopen {
                    id: parsed.id,
                    state: parsed.state,
                    completed_at,
                    expected_revisions: parsed.expected_revisions,
                }
            }
        }
        "node.set_rank" => {
            let parsed: RankSpec = serde_json::from_value(value).map_err(params_error)?;
            validate_id_field(&parsed.id)?;
            validate_expected_revisions(&parsed.expected_revisions)?;
            validate_rank(&parsed.rank)?;
            Spec::SetRank {
                id: parsed.id,
                rank: parsed.rank,
                expected_revisions: parsed.expected_revisions,
            }
        }
        "node.set_parent" => {
            let parsed: ParentSpec = serde_json::from_value(value).map_err(params_error)?;
            validate_id_field(&parsed.id)?;
            validate_id_field(&parsed.parent)?;
            validate_expected_revisions(&parsed.expected_revisions)?;
            if parsed.id == parsed.parent {
                return Err(CommandError::invalid_params(
                    "node cannot be its own parent",
                ));
            }
            Spec::SetParent {
                id: parsed.id,
                parent: parsed.parent,
                expected_revisions: parsed.expected_revisions,
            }
        }
        "node.promote_subtree" | "node.demote_subtree" => {
            let parsed: TargetSpec = serde_json::from_value(value).map_err(params_error)?;
            validate_id_field(&parsed.id)?;
            validate_expected_revisions(&parsed.expected_revisions)?;
            if method == "node.promote_subtree" {
                Spec::PromoteSubtree {
                    id: parsed.id,
                    expected_revisions: parsed.expected_revisions,
                }
            } else {
                Spec::DemoteSubtree {
                    id: parsed.id,
                    expected_revisions: parsed.expected_revisions,
                }
            }
        }
        "node.reorder_subtree" => {
            let parsed: ReorderSpec = serde_json::from_value(value).map_err(params_error)?;
            validate_id_field(&parsed.id)?;
            validate_expected_revisions(&parsed.expected_revisions)?;
            match (parsed.before.as_deref(), parsed.after.as_deref()) {
                (Some(before), None) => {
                    validate_id_field(before)?;
                    if before == parsed.id {
                        return Err(CommandError::invalid_params(
                            "reorder anchor must differ from target",
                        ));
                    }
                    Spec::ReorderSubtree {
                        id: parsed.id,
                        before: Some(before.to_owned()),
                        after: None,
                        expected_revisions: parsed.expected_revisions,
                    }
                }
                (None, Some(after)) => {
                    validate_id_field(after)?;
                    if after == parsed.id {
                        return Err(CommandError::invalid_params(
                            "reorder anchor must differ from target",
                        ));
                    }
                    Spec::ReorderSubtree {
                        id: parsed.id,
                        before: None,
                        after: Some(after.to_owned()),
                        expected_revisions: parsed.expected_revisions,
                    }
                }
                _ => {
                    return Err(CommandError::invalid_params(
                        "node.reorder_subtree requires exactly one of before or after",
                    ));
                }
            }
        }
        "node.set_priority" => {
            let parsed: PrioritySpec = serde_json::from_value(value).map_err(params_error)?;
            validate_id_field(&parsed.id)?;
            validate_expected_revisions(&parsed.expected_revisions)?;
            Spec::SetPriority {
                id: parsed.id,
                priority: parsed.priority,
                expected_revisions: parsed.expected_revisions,
            }
        }
        "node.set_tags" => {
            let parsed: TagsSpec = serde_json::from_value(value).map_err(params_error)?;
            validate_id_field(&parsed.id)?;
            validate_expected_revisions(&parsed.expected_revisions)?;
            validate_tags(&parsed.tags)?;
            Spec::SetTags {
                id: parsed.id,
                tags: parsed.tags,
                expected_revisions: parsed.expected_revisions,
            }
        }
        "node.set_scheduled" | "node.set_deadline" => {
            let parsed: TimestampSpec = serde_json::from_value(value).map_err(params_error)?;
            validate_id_field(&parsed.id)?;
            validate_expected_revisions(&parsed.expected_revisions)?;
            validate_timestamp_field(&parsed.timestamp)?;
            if method == "node.set_scheduled" {
                Spec::SetScheduled {
                    id: parsed.id,
                    timestamp: parsed.timestamp,
                    expected_revisions: parsed.expected_revisions,
                }
            } else {
                Spec::SetDeadline {
                    id: parsed.id,
                    timestamp: parsed.timestamp,
                    expected_revisions: parsed.expected_revisions,
                }
            }
        }
        "node.set_effort" => {
            let parsed: EffortSpec = serde_json::from_value(value).map_err(params_error)?;
            validate_id_field(&parsed.id)?;
            validate_expected_revisions(&parsed.expected_revisions)?;
            validate_effort(&parsed.effort)?;
            Spec::SetEffort {
                id: parsed.id,
                effort: parsed.effort,
                expected_revisions: parsed.expected_revisions,
            }
        }
        "node.set_energy" => {
            let parsed: EnergySpec = serde_json::from_value(value).map_err(params_error)?;
            validate_id_field(&parsed.id)?;
            validate_expected_revisions(&parsed.expected_revisions)?;
            validate_energy(&parsed.energy)?;
            Spec::SetEnergy {
                id: parsed.id,
                energy: parsed.energy,
                expected_revisions: parsed.expected_revisions,
            }
        }
        "node.set_property" => {
            let parsed: PropertySpec = serde_json::from_value(value).map_err(params_error)?;
            validate_id_field(&parsed.id)?;
            validate_expected_revisions(&parsed.expected_revisions)?;
            if parsed.name.is_empty()
                || parsed.name.len() > 64
                || !parsed
                    .name
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'_' | b'-'))
            {
                return Err(CommandError::invalid_params("invalid property name"));
            }
            if parsed.value.is_empty()
                || parsed.value.len() > 4096
                || parsed.value.contains(['\r', '\n', '\0'])
                || parsed.value.trim() != parsed.value
            {
                return Err(CommandError::invalid_params("invalid property value"));
            }
            validate_property(&parsed.name, &parsed.value)?;
            Spec::SetProperty {
                id: parsed.id,
                name: parsed.name,
                value: parsed.value,
                expected_revisions: parsed.expected_revisions,
            }
        }
        "node.edit_body" => {
            let parsed: BodySpec = serde_json::from_value(value).map_err(params_error)?;
            validate_id_field(&parsed.id)?;
            validate_expected_revisions(&parsed.expected_revisions)?;
            if parsed.body.len() > MAX_BODY_BYTES || parsed.body.contains('\0') {
                return Err(CommandError::invalid_params(
                    "body exceeds limit or contains NUL",
                ));
            }
            Spec::EditBody {
                id: parsed.id,
                body: parsed.body,
                expected_revisions: parsed.expected_revisions,
            }
        }
        "node.toggle_checklist" => {
            let parsed: ChecklistSpec = serde_json::from_value(value).map_err(params_error)?;
            validate_id_field(&parsed.id)?;
            validate_expected_revisions(&parsed.expected_revisions)?;
            Spec::ToggleChecklist {
                id: parsed.id,
                offset: parsed.offset,
                state: parsed.state,
                expected_revisions: parsed.expected_revisions,
            }
        }
        "relationship.add" | "relationship.remove" => {
            let parsed: RelationshipSpec = serde_json::from_value(value).map_err(params_error)?;
            validate_id_field(&parsed.id)?;
            validate_expected_revisions(&parsed.expected_revisions)?;
            validate_id_field(&parsed.target)?;
            if parsed.id == parsed.target {
                return Err(CommandError::invalid_params(
                    "relationship target must differ from source",
                ));
            }
            if method == "relationship.add" {
                Spec::RelationshipAdd {
                    id: parsed.id,
                    kind: parsed.kind,
                    target: parsed.target,
                    expected_revisions: parsed.expected_revisions,
                }
            } else {
                Spec::RelationshipRemove {
                    id: parsed.id,
                    kind: parsed.kind,
                    target: parsed.target,
                    expected_revisions: parsed.expected_revisions,
                }
            }
        }
        "node.archive" | "node.unarchive" | "node.delete" | "node.delete_subtree" => {
            let parsed: TargetSpec = serde_json::from_value(value).map_err(params_error)?;
            validate_id_field(&parsed.id)?;
            validate_expected_revisions(&parsed.expected_revisions)?;
            match method {
                "node.archive" => Spec::Archive {
                    id: parsed.id,
                    expected_revisions: parsed.expected_revisions,
                },
                "node.unarchive" => Spec::Unarchive {
                    id: parsed.id,
                    expected_revisions: parsed.expected_revisions,
                },
                "node.delete_subtree" => Spec::DeleteSubtree {
                    id: parsed.id,
                    expected_revisions: parsed.expected_revisions,
                },
                _ => Spec::Delete {
                    id: parsed.id,
                    expected_revisions: parsed.expected_revisions,
                },
            }
        }
        "node.duplicate_subtree" => {
            let parsed: DuplicateSpec = serde_json::from_value(value).map_err(params_error)?;
            validate_id_field(&parsed.id)?;
            validate_expected_revisions(&parsed.expected_revisions)?;
            if let Some(anchor) = &parsed.anchor_id {
                validate_id_field(anchor)?;
            }
            Spec::DuplicateSubtree {
                id: parsed.id,
                placement: parsed.placement.unwrap_or(DuplicatePlacementParam::After),
                anchor_id: parsed.anchor_id,
                expected_revisions: parsed.expected_revisions,
            }
        }
        _ => return Err(CommandError::invalid_params("unregistered command method")),
    };
    Ok(spec)
}

fn params_error(error: serde_json::Error) -> CommandError {
    CommandError::invalid_params(format!("invalid command parameters: {error}"))
}
