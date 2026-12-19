use crate::command::{valid_rank, validate_title};
use crate::{
    Change, Command, CommandValidationError, EntityKind, EntityType, LocalDate, LocalNow,
    LocalTime, NodeRef, QueryFilter, QueryItem, Workflow,
};

#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct RuleId(String);

impl RuleId {
    pub fn parse(value: impl Into<String>) -> Result<Self, RuleValidationError> {
        let value = value.into();
        if value.trim().is_empty() {
            return Err(RuleValidationError::EmptyId);
        }
        Ok(Self(value))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum Weekday {
    Monday,
    Tuesday,
    Wednesday,
    Thursday,
    Friday,
    Saturday,
    Sunday,
}

impl Weekday {
    /// Derive the weekday using proleptic Gregorian day numbers where 1970-01-01 (day 0) is Thursday.
    pub const fn from_date(date: LocalDate) -> Self {
        match (date.day_number() as i64 + 3).rem_euclid(7) {
            0 => Self::Monday,
            1 => Self::Tuesday,
            2 => Self::Wednesday,
            3 => Self::Thursday,
            4 => Self::Friday,
            5 => Self::Saturday,
            _ => Self::Sunday,
        }
    }

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Monday => "monday",
            Self::Tuesday => "tuesday",
            Self::Wednesday => "wednesday",
            Self::Thursday => "thursday",
            Self::Friday => "friday",
            Self::Saturday => "saturday",
            Self::Sunday => "sunday",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "monday" => Some(Self::Monday),
            "tuesday" => Some(Self::Tuesday),
            "wednesday" => Some(Self::Wednesday),
            "thursday" => Some(Self::Thursday),
            "friday" => Some(Self::Friday),
            "saturday" => Some(Self::Saturday),
            "sunday" => Some(Self::Sunday),
            _ => None,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum RuleEvent {
    NodeCreated,
    WorkflowStateChanged,
    TitleChanged,
    ParentChanged,
    RankChanged,
    RelationshipAdded,
    NodeArchived,
    NodeDeleted,
    DeadlinePassed,
    ScheduledReached,
}

impl RuleEvent {
    pub const ALL: &'static [Self] = &[
        Self::NodeCreated,
        Self::WorkflowStateChanged,
        Self::TitleChanged,
        Self::ParentChanged,
        Self::RankChanged,
        Self::RelationshipAdded,
        Self::NodeArchived,
        Self::NodeDeleted,
        Self::DeadlinePassed,
        Self::ScheduledReached,
    ];

    pub const fn as_str(self) -> &'static str {
        match self {
            Self::NodeCreated => "node.created",
            Self::WorkflowStateChanged => "node.workflow_state_changed",
            Self::TitleChanged => "node.title_changed",
            Self::ParentChanged => "node.parent_changed",
            Self::RankChanged => "node.rank_changed",
            Self::RelationshipAdded => "relationship.added",
            Self::NodeArchived => "node.archived",
            Self::NodeDeleted => "node.deleted",
            Self::DeadlinePassed => "planning.deadline_passed",
            Self::ScheduledReached => "planning.scheduled_reached",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "node.created" => Some(Self::NodeCreated),
            "node.workflow_state_changed" => Some(Self::WorkflowStateChanged),
            "node.title_changed" => Some(Self::TitleChanged),
            "node.parent_changed" => Some(Self::ParentChanged),
            "node.rank_changed" => Some(Self::RankChanged),
            "relationship.added" => Some(Self::RelationshipAdded),
            "node.archived" => Some(Self::NodeArchived),
            "node.deleted" => Some(Self::NodeDeleted),
            "planning.deadline_passed" => Some(Self::DeadlinePassed),
            "planning.scheduled_reached" => Some(Self::ScheduledReached),
            _ => None,
        }
    }

    pub const fn from_change(change: &Change) -> Self {
        match change {
            Change::NodeCreated { .. } => Self::NodeCreated,
            Change::WorkflowStateChanged { .. } => Self::WorkflowStateChanged,
            Change::TitleChanged { .. } => Self::TitleChanged,
            Change::ParentChanged { .. } => Self::ParentChanged,
            Change::RankChanged { .. } => Self::RankChanged,
            Change::RelationshipAdded(_) => Self::RelationshipAdded,
            Change::NodeArchived { .. } => Self::NodeArchived,
            Change::NodeDeleted { .. } => Self::NodeDeleted,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RuleSchedule {
    Daily {
        at: LocalTime,
    },
    Weekly {
        weekday: Weekday,
        at: LocalTime,
    },
    Monthly {
        day: u8,
        at: LocalTime,
    },
    IntervalDays {
        every: u16,
        anchor: LocalDate,
        at: LocalTime,
    },
}

impl RuleSchedule {
    pub fn validate(self) -> Result<(), RuleValidationError> {
        match self {
            Self::Daily { .. } | Self::Weekly { .. } => Ok(()),
            Self::Monthly { day, .. } => {
                if (1..=31).contains(&day) {
                    Ok(())
                } else {
                    Err(RuleValidationError::InvalidMonthDay(day))
                }
            }
            Self::IntervalDays { every, .. } => {
                if every > 0 {
                    Ok(())
                } else {
                    Err(RuleValidationError::ZeroInterval)
                }
            }
        }
    }

    /// Evaluate against caller-supplied local time using proleptic Gregorian day numbers (1970-01-01 = 0).
    pub fn matches(self, now: LocalNow) -> bool {
        let current = now.0;
        match self {
            Self::Daily { at } => current.time == at,
            Self::Weekly { weekday, at } => {
                current.time == at && Weekday::from_date(current.date) == weekday
            }
            Self::Monthly { day, at } => {
                (1..=31).contains(&day) && current.time == at && day_of_month(current.date) == day
            }
            Self::IntervalDays { every, anchor, at } => {
                if every == 0 || current.time != at {
                    return false;
                }
                let delta = i64::from(current.date.day_number()) - i64::from(anchor.day_number());
                delta >= 0 && delta % i64::from(every) == 0
            }
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RuleTrigger {
    Event(RuleEvent),
    Schedule(RuleSchedule),
}

impl RuleTrigger {
    pub fn matches(self, input: RuleTriggerInput, now: LocalNow) -> bool {
        match (self, input) {
            (Self::Event(expected), RuleTriggerInput::Event(actual)) => expected == actual,
            (Self::Schedule(schedule), RuleTriggerInput::Schedule) => schedule.matches(now),
            _ => false,
        }
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RuleTriggerInput {
    Event(RuleEvent),
    Schedule,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RulePredicate {
    Filter(QueryFilter),
    PreviousState(String),
    NewState(String),
    HasParent(Option<NodeRef>),
    All(Vec<RulePredicate>),
    Any(Vec<RulePredicate>),
    Not(Box<RulePredicate>),
}

impl RulePredicate {
    pub fn matches(&self, context: &RuleContext, now: LocalNow) -> bool {
        match self {
            Self::Filter(filter) => filter.matches(&context.item, context.archived, now.0.date),
            Self::PreviousState(expected) => context.previous_state.as_deref() == Some(expected),
            Self::NewState(expected) => context.new_state.as_deref() == Some(expected),
            Self::HasParent(expected) => context.parent == *expected,
            Self::All(predicates) => predicates
                .iter()
                .all(|predicate| predicate.matches(context, now)),
            Self::Any(predicates) => predicates
                .iter()
                .any(|predicate| predicate.matches(context, now)),
            Self::Not(predicate) => !predicate.matches(context, now),
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RuleContext {
    pub item: QueryItem,
    pub parent: Option<NodeRef>,
    pub archived: bool,
    pub previous_state: Option<String>,
    pub new_state: Option<String>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RuleTarget<'a> {
    pub context: Option<&'a RuleContext>,
    pub now: LocalNow,
}

impl<'a> RuleTarget<'a> {
    pub const fn for_node(context: &'a RuleContext, now: LocalNow) -> Self {
        Self {
            context: Some(context),
            now,
        }
    }

    pub const fn scheduled(now: LocalNow) -> Self {
        Self { context: None, now }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RuleAction {
    ExecuteCommand(Command),
    SetWorkflowState { state: String },
    SetParent(Option<NodeRef>),
    SetRank(Option<String>),
    ArchiveTarget,
    CreateChildTask { title: String, state: String },
    Notify { message: String },
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ResolvedRuleAction {
    Command(Command),
    Notify { message: String },
}

impl RuleAction {
    pub fn validate(&self) -> Result<(), RuleValidationError> {
        match self {
            Self::ExecuteCommand(command) => command
                .validate()
                .map_err(RuleValidationError::InvalidCommand),
            Self::SetWorkflowState { state } => validate_workflow_keyword(state),
            Self::SetParent(_) | Self::ArchiveTarget => Ok(()),
            Self::SetRank(Some(rank)) if !valid_rank(rank) => Err(
                RuleValidationError::InvalidCommand(CommandValidationError::InvalidRank),
            ),
            Self::SetRank(_) => Ok(()),
            Self::CreateChildTask { title, state } => {
                validate_title(title).map_err(RuleValidationError::InvalidCommand)?;
                validate_workflow_keyword(state)
            }
            Self::Notify { message } => {
                if message.trim().is_empty() {
                    return Err(RuleValidationError::EmptyNotificationMessage);
                }
                Ok(())
            }
        }
    }

    pub fn resolve(
        &self,
        target: Option<&NodeRef>,
        workflow: &Workflow,
        child_id: Option<NodeRef>,
    ) -> Result<ResolvedRuleAction, RuleActionError> {
        match self {
            Self::ExecuteCommand(command) => {
                command
                    .validate()
                    .map_err(RuleActionError::InvalidCommand)?;
                Ok(ResolvedRuleAction::Command(command.clone()))
            }
            Self::SetWorkflowState { state } => {
                let target = target.ok_or(RuleActionError::MissingTarget)?.clone();
                let resolved_state = workflow
                    .recognize(state)
                    .ok_or_else(|| RuleActionError::UnknownWorkflowState(state.clone()))?;
                let command = Command::SetWorkflowState {
                    target,
                    state: resolved_state,
                };
                command
                    .validate()
                    .map_err(RuleActionError::InvalidCommand)?;
                Ok(ResolvedRuleAction::Command(command))
            }
            Self::SetParent(parent) => {
                let target = target.ok_or(RuleActionError::MissingTarget)?.clone();
                let command = Command::SetParent {
                    target,
                    parent: parent.clone(),
                };
                command
                    .validate()
                    .map_err(RuleActionError::InvalidCommand)?;
                Ok(ResolvedRuleAction::Command(command))
            }
            Self::SetRank(rank) => {
                let target = target.ok_or(RuleActionError::MissingTarget)?.clone();
                let command = Command::SetRank {
                    target,
                    rank: rank.clone(),
                };
                command
                    .validate()
                    .map_err(RuleActionError::InvalidCommand)?;
                Ok(ResolvedRuleAction::Command(command))
            }
            Self::ArchiveTarget => {
                let target = target.ok_or(RuleActionError::MissingTarget)?.clone();
                let command = Command::ArchiveNode { target };
                command
                    .validate()
                    .map_err(RuleActionError::InvalidCommand)?;
                Ok(ResolvedRuleAction::Command(command))
            }
            Self::CreateChildTask { title, state } => {
                let parent = target.ok_or(RuleActionError::MissingTarget)?.clone();
                let id = child_id.ok_or(RuleActionError::MissingChildId)?;
                let resolved_state = workflow
                    .recognize(state)
                    .ok_or_else(|| RuleActionError::UnknownWorkflowState(state.clone()))?;
                let entity_type = EntityType::new(EntityKind::Task, Some(resolved_state))
                    .expect("task constructed with recognized workflow state");
                let command = Command::CreateNode {
                    id,
                    title: title.clone(),
                    entity_type,
                    parent: Some(parent),
                };
                command
                    .validate()
                    .map_err(RuleActionError::InvalidCommand)?;
                Ok(ResolvedRuleAction::Command(command))
            }
            Self::Notify { message } => {
                if message.trim().is_empty() {
                    return Err(RuleActionError::EmptyNotificationMessage);
                }
                Ok(ResolvedRuleAction::Notify {
                    message: message.clone(),
                })
            }
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Rule {
    pub id: RuleId,
    pub name: String,
    pub enabled: bool,
    pub trigger: RuleTrigger,
    pub predicates: Vec<RulePredicate>,
    pub actions: Vec<RuleAction>,
}

impl Rule {
    pub fn validate(&self) -> Result<(), RuleValidationError> {
        if self.name.trim().is_empty() {
            return Err(RuleValidationError::EmptyName);
        }
        if self.name.contains(['\r', '\n']) {
            return Err(RuleValidationError::MultilineName);
        }
        if let RuleTrigger::Schedule(schedule) = self.trigger {
            schedule.validate()?;
        }
        for predicate in &self.predicates {
            validate_predicate(predicate)?;
        }
        if self.actions.is_empty() {
            return Err(RuleValidationError::EmptyActions);
        }
        for action in &self.actions {
            action.validate()?;
        }
        Ok(())
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RuleMatch {
    pub rule_id: RuleId,
    pub rule_name: String,
    pub target: Option<NodeRef>,
    pub actions: Vec<RuleAction>,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum RuleValidationError {
    EmptyId,
    EmptyName,
    MultilineName,
    EmptyActions,
    InvalidMonthDay(u8),
    ZeroInterval,
    InvalidCommand(CommandValidationError),
    EmptyWorkflowState,
    EmptyNotificationMessage,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum RuleActionError {
    MissingTarget,
    MissingChildId,
    UnknownWorkflowState(String),
    InvalidCommand(CommandValidationError),
    EmptyNotificationMessage,
}

/// Evaluate rules in slice order against explicit trigger input and local time.
/// Node-scoped predicates require a `RuleContext` and never match a node-less target.
pub fn evaluate_rules(
    rules: &[Rule],
    trigger: RuleTriggerInput,
    target: &RuleTarget<'_>,
) -> Vec<RuleMatch> {
    let mut matches = Vec::new();
    for rule in rules {
        if !rule.enabled || !rule.trigger.matches(trigger, target.now) {
            continue;
        }
        let predicates_match = match target.context {
            Some(context) => rule
                .predicates
                .iter()
                .all(|predicate| predicate.matches(context, target.now)),
            None => rule.predicates.is_empty(),
        };
        if predicates_match {
            matches.push(RuleMatch {
                rule_id: rule.id.clone(),
                rule_name: rule.name.clone(),
                target: target.context.map(|context| context.item.id.clone()),
                actions: rule.actions.clone(),
            });
        }
    }
    matches
}

fn validate_workflow_keyword(keyword: &str) -> Result<(), RuleValidationError> {
    if keyword.trim().is_empty() {
        return Err(RuleValidationError::EmptyWorkflowState);
    }
    Ok(())
}

fn validate_predicate(predicate: &RulePredicate) -> Result<(), RuleValidationError> {
    match predicate {
        RulePredicate::Filter(QueryFilter::State(state))
        | RulePredicate::PreviousState(state)
        | RulePredicate::NewState(state) => validate_workflow_keyword(state),
        RulePredicate::Filter(_) | RulePredicate::HasParent(_) => Ok(()),
        RulePredicate::All(predicates) | RulePredicate::Any(predicates) => {
            for inner in predicates {
                validate_predicate(inner)?;
            }
            Ok(())
        }
        RulePredicate::Not(inner) => validate_predicate(inner),
    }
}

fn day_of_month(date: LocalDate) -> u8 {
    let z = i64::from(date.day_number()) + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    (doy - (153 * mp + 2) / 5 + 1) as u8
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        LocalDateTime, NodeId, NodeRelationship, PlanningTime, Relationship, RelativeDate,
        WorkflowDeclaration,
    };

    const DAY_1969_12_31: i32 = -1;
    const DAY_1970_01_01: i32 = 0;
    const DAY_2000_02_29: i32 = 11_016;
    const DAY_2026_02_28: i32 = 20_512;
    const DAY_2026_04_30: i32 = 20_573;
    const DAY_2026_12_19: i32 = 20_806;
    const DAY_2026_12_21: i32 = 20_808;

    fn node(id: &str) -> NodeRef {
        NodeId::parse(id).unwrap().into()
    }

    fn rule_id(id: &str) -> RuleId {
        RuleId::parse(id).unwrap()
    }

    fn time(hour: u16, minute: u16) -> LocalTime {
        LocalTime::from_minutes(hour * 60 + minute).unwrap()
    }

    fn now(day: i32, hour: u16, minute: u16) -> LocalNow {
        LocalNow(LocalDateTime {
            date: LocalDate::from_day_number(day),
            time: time(hour, minute),
        })
    }

    fn workflow() -> Workflow {
        Workflow::new(WorkflowDeclaration {
            active: vec!["TODO".into(), "ACTIVE".into()],
            terminal: vec!["DONE".into(), "CANCELLED".into()],
        })
        .unwrap()
    }

    fn sample_context(workflow: &Workflow) -> RuleContext {
        RuleContext {
            item: QueryItem {
                id: node("task-1"),
                title: "Ship release".into(),
                kind: EntityKind::Task,
                state: workflow.recognize("DONE"),
                priority: Some('A'),
                tags: vec!["release".into(), "backend".into()],
                scheduled: Some(PlanningTime::Date(LocalDate::from_day_number(
                    DAY_2026_12_19,
                ))),
                deadline: Some(PlanningTime::Date(LocalDate::from_day_number(
                    DAY_2026_12_21,
                ))),
            },
            parent: Some(node("epic-1")),
            archived: false,
            previous_state: Some("ACTIVE".into()),
            new_state: Some("DONE".into()),
        }
    }

    fn valid_rule(id: &str, trigger: RuleTrigger, actions: Vec<RuleAction>) -> Rule {
        Rule {
            id: rule_id(id),
            name: format!("Rule {id}"),
            enabled: true,
            trigger,
            predicates: Vec::new(),
            actions,
        }
    }

    #[test]
    fn event_and_schedule_triggers_evaluate_against_explicit_local_time() {
        let event_trigger = RuleTrigger::Event(RuleEvent::DeadlinePassed);
        assert!(event_trigger.matches(
            RuleTriggerInput::Event(RuleEvent::DeadlinePassed),
            now(DAY_2026_12_19, 9, 0)
        ));
        assert!(!event_trigger.matches(
            RuleTriggerInput::Event(RuleEvent::ScheduledReached),
            now(DAY_2026_12_19, 9, 0)
        ));
        assert!(!event_trigger.matches(RuleTriggerInput::Schedule, now(DAY_2026_12_19, 9, 0)));

        let daily = RuleTrigger::Schedule(RuleSchedule::Daily { at: time(9, 0) });
        assert!(daily.matches(RuleTriggerInput::Schedule, now(DAY_2026_12_19, 9, 0)));
        assert!(!daily.matches(RuleTriggerInput::Schedule, now(DAY_2026_12_19, 9, 1)));
        assert!(!daily.matches(
            RuleTriggerInput::Event(RuleEvent::NodeCreated),
            now(DAY_2026_12_19, 9, 0)
        ));

        let weekly_monday = RuleSchedule::Weekly {
            weekday: Weekday::Monday,
            at: time(8, 30),
        };
        assert!(weekly_monday.matches(now(DAY_2026_12_21, 8, 30)));
        assert!(!weekly_monday.matches(now(DAY_2026_12_19, 8, 30)));
        assert!(
            RuleSchedule::Weekly {
                weekday: Weekday::Wednesday,
                at: time(0, 0),
            }
            .matches(now(DAY_1969_12_31, 0, 0))
        );

        let monthly_leap = RuleSchedule::Monthly {
            day: 29,
            at: time(10, 0),
        };
        assert!(monthly_leap.matches(now(DAY_2000_02_29, 10, 0)));
        assert!(!monthly_leap.matches(now(DAY_2026_02_28, 10, 0)));
        assert!(
            !RuleSchedule::Monthly {
                day: 31,
                at: time(10, 0),
            }
            .matches(now(DAY_2026_04_30, 10, 0))
        );
        assert!(
            RuleSchedule::Monthly {
                day: 31,
                at: time(23, 59),
            }
            .matches(now(DAY_1969_12_31, 23, 59))
        );

        let interval = RuleSchedule::IntervalDays {
            every: 3,
            anchor: LocalDate::from_day_number(DAY_1970_01_01),
            at: time(7, 15),
        };
        assert!(!interval.matches(now(DAY_1969_12_31, 7, 15)));
        assert!(interval.matches(now(DAY_1970_01_01, 7, 15)));
        assert!(!interval.matches(now(DAY_1970_01_01 + 2, 7, 15)));
        assert!(interval.matches(now(DAY_1970_01_01 + 6, 7, 15)));
        assert!(!interval.matches(now(DAY_1970_01_01 + 6, 7, 16)));
    }

    #[test]
    fn compound_predicates_combine_query_filters_transitions_and_parent_checks() {
        let workflow = workflow();
        let context = sample_context(&workflow);
        let current = now(DAY_2026_12_19, 9, 0);

        let predicate = RulePredicate::All(vec![
            RulePredicate::Filter(QueryFilter::Kind(EntityKind::Task)),
            RulePredicate::Filter(QueryFilter::Scheduled(RelativeDate::Today)),
            RulePredicate::Filter(QueryFilter::Deadline(RelativeDate::AfterToday { days: 2 })),
            RulePredicate::PreviousState("ACTIVE".into()),
            RulePredicate::NewState("DONE".into()),
            RulePredicate::HasParent(Some(node("epic-1"))),
            RulePredicate::Any(vec![
                RulePredicate::Filter(QueryFilter::HasTag("missing".into())),
                RulePredicate::Filter(QueryFilter::HasTag("release".into())),
            ]),
            RulePredicate::Not(Box::new(RulePredicate::Filter(QueryFilter::Archived(true)))),
        ]);
        assert!(predicate.matches(&context, current));

        assert!(
            !RulePredicate::Filter(QueryFilter::Deadline(RelativeDate::AfterToday { days: 1 }))
                .matches(&context, current)
        );
        assert!(!RulePredicate::HasParent(None).matches(&context, current));
        assert!(!RulePredicate::PreviousState("TODO".into()).matches(&context, current));

        let mut scheduled_with_predicate = valid_rule(
            "needs-node",
            RuleTrigger::Schedule(RuleSchedule::Daily { at: time(9, 0) }),
            vec![RuleAction::ArchiveTarget],
        );
        scheduled_with_predicate.predicates = vec![RulePredicate::Not(Box::new(
            RulePredicate::Filter(QueryFilter::Archived(true)),
        ))];
        let unconditional_schedule = valid_rule(
            "daily-digest",
            RuleTrigger::Schedule(RuleSchedule::Daily { at: time(9, 0) }),
            vec![RuleAction::Notify {
                message: "Daily review".into(),
            }],
        );
        let matches = evaluate_rules(
            &[scheduled_with_predicate, unconditional_schedule],
            RuleTriggerInput::Schedule,
            &RuleTarget::scheduled(current),
        );
        assert_eq!(matches.len(), 1);
        assert_eq!(matches[0].rule_id, rule_id("daily-digest"));
        assert_eq!(matches[0].target, None);
    }

    #[test]
    fn rule_validation_rejects_empty_fields_bad_schedules_and_invalid_actions() {
        assert_eq!(RuleId::parse(""), Err(RuleValidationError::EmptyId));
        assert_eq!(RuleId::parse(" \t"), Err(RuleValidationError::EmptyId));

        let base = valid_rule(
            "r1",
            RuleTrigger::Event(RuleEvent::NodeCreated),
            vec![RuleAction::ArchiveTarget],
        );
        assert!(base.validate().is_ok());

        let mut blank_name = base.clone();
        blank_name.name = "  ".into();
        assert_eq!(blank_name.validate(), Err(RuleValidationError::EmptyName));

        let mut multiline_name = base.clone();
        multiline_name.name = "Line 1\nLine 2".into();
        assert_eq!(
            multiline_name.validate(),
            Err(RuleValidationError::MultilineName)
        );

        let mut no_actions = base.clone();
        no_actions.actions.clear();
        assert_eq!(
            no_actions.validate(),
            Err(RuleValidationError::EmptyActions)
        );

        for invalid_day in [0, 32] {
            let mut bad_month = base.clone();
            bad_month.trigger = RuleTrigger::Schedule(RuleSchedule::Monthly {
                day: invalid_day,
                at: time(9, 0),
            });
            assert_eq!(
                bad_month.validate(),
                Err(RuleValidationError::InvalidMonthDay(invalid_day))
            );
        }

        let mut zero_interval = base.clone();
        zero_interval.trigger = RuleTrigger::Schedule(RuleSchedule::IntervalDays {
            every: 0,
            anchor: LocalDate::from_day_number(DAY_1970_01_01),
            at: time(9, 0),
        });
        assert_eq!(
            zero_interval.validate(),
            Err(RuleValidationError::ZeroInterval)
        );

        let mut bad_command = base.clone();
        bad_command.actions = vec![RuleAction::ExecuteCommand(Command::EditTitle {
            target: node("task-1"),
            title: "  ".into(),
        })];
        assert_eq!(
            bad_command.validate(),
            Err(RuleValidationError::InvalidCommand(
                CommandValidationError::EmptyTitle
            ))
        );

        let mut bad_rank = base.clone();
        bad_rank.actions = vec![RuleAction::SetRank(Some("not-valid!".into()))];
        assert_eq!(
            bad_rank.validate(),
            Err(RuleValidationError::InvalidCommand(
                CommandValidationError::InvalidRank
            ))
        );

        let mut bad_child_title = base.clone();
        bad_child_title.actions = vec![RuleAction::CreateChildTask {
            title: "Line\nbreak".into(),
            state: "TODO".into(),
        }];
        assert_eq!(
            bad_child_title.validate(),
            Err(RuleValidationError::InvalidCommand(
                CommandValidationError::MultilineTitle
            ))
        );

        let mut empty_notify = base.clone();
        empty_notify.actions = vec![RuleAction::Notify {
            message: "\t".into(),
        }];
        assert_eq!(
            empty_notify.validate(),
            Err(RuleValidationError::EmptyNotificationMessage)
        );

        let mut empty_predicate_state = base;
        empty_predicate_state.predicates = vec![RulePredicate::Not(Box::new(
            RulePredicate::NewState(" ".into()),
        ))];
        assert_eq!(
            empty_predicate_state.validate(),
            Err(RuleValidationError::EmptyWorkflowState)
        );
    }

    #[test]
    fn disabled_rules_never_fire_and_evaluation_preserves_deterministic_order() {
        let workflow = workflow();
        let context = sample_context(&workflow);
        let target = RuleTarget::for_node(&context, now(DAY_2026_12_19, 9, 0));

        let first = valid_rule(
            "z-first",
            RuleTrigger::Event(RuleEvent::WorkflowStateChanged),
            vec![RuleAction::Notify {
                message: "Completed".into(),
            }],
        );
        let mut disabled = valid_rule(
            "a-disabled",
            RuleTrigger::Event(RuleEvent::WorkflowStateChanged),
            vec![RuleAction::ArchiveTarget],
        );
        disabled.enabled = false;
        let wrong_event = valid_rule(
            "other-event",
            RuleTrigger::Event(RuleEvent::NodeDeleted),
            vec![RuleAction::ArchiveTarget],
        );
        let second = Rule {
            id: rule_id("b-second"),
            name: "Archive release".into(),
            enabled: true,
            trigger: RuleTrigger::Event(RuleEvent::WorkflowStateChanged),
            predicates: vec![RulePredicate::NewState("DONE".into())],
            actions: vec![RuleAction::SetRank(None), RuleAction::ArchiveTarget],
        };

        let matches = evaluate_rules(
            &[first, disabled, wrong_event, second],
            RuleTriggerInput::Event(RuleEvent::WorkflowStateChanged),
            &target,
        );
        assert_eq!(
            matches
                .iter()
                .map(|m| m.rule_id.as_str())
                .collect::<Vec<_>>(),
            ["z-first", "b-second"]
        );
        assert_eq!(matches[0].target, Some(node("task-1")));
        assert_eq!(
            matches[1].actions,
            [RuleAction::SetRank(None), RuleAction::ArchiveTarget]
        );
    }

    #[test]
    fn actions_resolve_to_validated_core_commands_and_notifications() {
        let workflow = workflow();
        let target = node("epic-1");

        let created = RuleAction::CreateChildTask {
            title: "Write release notes".into(),
            state: "TODO".into(),
        }
        .resolve(Some(&target), &workflow, Some(node("task-2")))
        .unwrap();
        assert_eq!(
            created,
            ResolvedRuleAction::Command(Command::CreateNode {
                id: node("task-2"),
                title: "Write release notes".into(),
                entity_type: EntityType::new(EntityKind::Task, workflow.recognize("TODO")).unwrap(),
                parent: Some(node("epic-1")),
            })
        );

        let moved = RuleAction::SetWorkflowState {
            state: "ACTIVE".into(),
        }
        .resolve(Some(&target), &workflow, None)
        .unwrap();
        assert_eq!(
            moved,
            ResolvedRuleAction::Command(Command::SetWorkflowState {
                target: node("epic-1"),
                state: workflow.recognize("ACTIVE").unwrap(),
            })
        );

        assert_eq!(
            RuleAction::SetParent(Some(node("epic-1"))).resolve(Some(&target), &workflow, None),
            Err(RuleActionError::InvalidCommand(
                CommandValidationError::SelfParent
            ))
        );
        assert_eq!(
            RuleAction::ArchiveTarget.resolve(None, &workflow, None),
            Err(RuleActionError::MissingTarget)
        );
        assert_eq!(
            RuleAction::CreateChildTask {
                title: "Follow up".into(),
                state: "TODO".into(),
            }
            .resolve(Some(&target), &workflow, None),
            Err(RuleActionError::MissingChildId)
        );
        assert_eq!(
            RuleAction::SetWorkflowState {
                state: "UNKNOWN".into(),
            }
            .resolve(Some(&target), &workflow, None),
            Err(RuleActionError::UnknownWorkflowState("UNKNOWN".into()))
        );
        assert_eq!(
            RuleAction::Notify {
                message: "Check inbox".into(),
            }
            .resolve(None, &workflow, None),
            Ok(ResolvedRuleAction::Notify {
                message: "Check inbox".into(),
            })
        );
    }

    #[test]
    fn portable_event_and_weekday_names_round_trip_and_map_from_changes() {
        for &event in RuleEvent::ALL {
            assert_eq!(RuleEvent::parse(event.as_str()), Some(event));
        }
        assert_eq!(RuleEvent::parse("unknown.event"), None);

        for weekday in [
            Weekday::Monday,
            Weekday::Tuesday,
            Weekday::Wednesday,
            Weekday::Thursday,
            Weekday::Friday,
            Weekday::Saturday,
            Weekday::Sunday,
        ] {
            assert_eq!(Weekday::parse(weekday.as_str()), Some(weekday));
        }
        assert_eq!(Weekday::parse("funday"), None);

        let edge = NodeRelationship {
            source: node("a"),
            kind: Relationship::DependsOn,
            target: node("b"),
        };
        assert_eq!(
            RuleEvent::from_change(&Change::RelationshipAdded(edge)),
            RuleEvent::RelationshipAdded
        );
        assert_eq!(
            RuleEvent::from_change(&Change::NodeArchived { target: node("a") }),
            RuleEvent::NodeArchived
        );
    }
}
