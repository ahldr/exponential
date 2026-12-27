use std::fmt;

use crate::{EntityKind, EntityType, Workflow, WorkflowState};

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ExpTypeProperty<'a> {
    Missing,
    Value(&'a str),
    Ambiguous,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum WorkflowTransitionKind {
    Complete,
    Reopen,
    SetWorkflowState,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct LifecycleSupport {
    pub habit: bool,
    pub repeating: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct TransitionSubject<'a> {
    pub current_keyword: Option<&'a str>,
    pub exp_type: ExpTypeProperty<'a>,
    pub support: LifecycleSupport,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkflowTransition {
    pub previous: WorkflowState,
    pub next: WorkflowState,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum TransitionError {
    AmbiguousEntityType,
    UnsupportedEntityType(String),
    UnsupportedWorkflow,
    MissingWorkflowState,
    UnknownWorkflowState {
        state: String,
        role_plural: &'static str,
        declared: Vec<String>,
    },
    WrongPolarity {
        verb: &'static str,
        wrong: &'static str,
        state: String,
        role_plural: &'static str,
        declared: Vec<String>,
    },
    NoDeclaredState {
        role_singular: &'static str,
    },
    AmbiguousState {
        action_label: &'static str,
        role_plural: &'static str,
        declared: Vec<String>,
    },
    AlreadyTerminal {
        state: String,
    },
    AlreadyActive {
        state: String,
    },
    InvalidWorkflowTransition,
    HabitUnsupported {
        action: &'static str,
    },
    RepeatingUnsupported {
        action: &'static str,
    },
}

impl fmt::Display for TransitionError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::AmbiguousEntityType => {
                formatter.write_str("ambiguous duplicate or additive EXP_TYPE property")
            }
            Self::UnsupportedEntityType(raw) => {
                write!(formatter, "unsupported EXP_TYPE: {raw:?}")
            }
            Self::UnsupportedWorkflow => {
                formatter.write_str("file has an unsupported or ambiguous workflow declaration")
            }
            Self::MissingWorkflowState => {
                formatter.write_str("target has no recognized workflow state")
            }
            Self::UnknownWorkflowState {
                state,
                role_plural,
                declared,
            } => write!(
                formatter,
                "unknown workflow state {state:?}; declared {role_plural}: {}",
                format_state_list(declared)
            ),
            Self::WrongPolarity {
                verb,
                wrong,
                state,
                role_plural,
                declared,
            } => write!(
                formatter,
                "cannot {verb} with {wrong} state {state:?}; declared {role_plural}: {}",
                format_state_list(declared)
            ),
            Self::NoDeclaredState { role_singular } => {
                write!(formatter, "workflow declares no {role_singular} state")
            }
            Self::AmbiguousState {
                action_label,
                role_plural,
                declared,
            } => write!(
                formatter,
                "ambiguous {action_label} state: workflow declares multiple {role_plural} ({}); specify one explicitly",
                declared.join(", ")
            ),
            Self::AlreadyTerminal { state } => {
                write!(
                    formatter,
                    "cannot complete task already in terminal state {state:?}"
                )
            }
            Self::AlreadyActive { state } => {
                write!(
                    formatter,
                    "cannot reopen task already in active state {state:?}"
                )
            }
            Self::InvalidWorkflowTransition => formatter.write_str("invalid workflow transition"),
            Self::HabitUnsupported { action } => {
                write!(formatter, "habit tasks are not supported by {action}")
            }
            Self::RepeatingUnsupported { action } => {
                write!(formatter, "repeating tasks are not supported by {action}")
            }
        }
    }
}

impl std::error::Error for TransitionError {}

pub fn resolve_entity_kind(
    has_keyword: bool,
    exp_type: ExpTypeProperty<'_>,
) -> Result<EntityKind, TransitionError> {
    match exp_type {
        ExpTypeProperty::Ambiguous => Err(TransitionError::AmbiguousEntityType),
        ExpTypeProperty::Value(raw) => EntityKind::parse(raw)
            .ok_or_else(|| TransitionError::UnsupportedEntityType(raw.to_owned())),
        ExpTypeProperty::Missing => Ok(if has_keyword {
            EntityKind::Task
        } else {
            EntityKind::Note
        }),
    }
}

pub fn plan_workflow_transition(
    workflow: &Workflow,
    subject: TransitionSubject<'_>,
    intent: WorkflowTransitionKind,
    requested: Option<&str>,
) -> Result<WorkflowTransition, TransitionError> {
    let entity_kind = resolve_entity_kind(subject.current_keyword.is_some(), subject.exp_type)?;
    let Some(current_name) = subject.current_keyword else {
        return Err(TransitionError::MissingWorkflowState);
    };
    let current = workflow
        .recognize(current_name)
        .ok_or(TransitionError::MissingWorkflowState)?;
    EntityType::new(entity_kind, Some(current.clone()))
        .map_err(|_| TransitionError::InvalidWorkflowTransition)?;

    let active: Vec<String> = workflow
        .states()
        .iter()
        .filter(|state| !state.is_terminal())
        .map(|state| state.keyword().to_owned())
        .collect();
    let terminal: Vec<String> = workflow
        .states()
        .iter()
        .filter(|state| state.is_terminal())
        .map(|state| state.keyword().to_owned())
        .collect();

    let next = match intent {
        WorkflowTransitionKind::Complete => {
            if requested.is_none() && current.is_terminal() {
                return Err(TransitionError::AlreadyTerminal {
                    state: current.keyword().to_owned(),
                });
            }
            let target = resolve_target(
                workflow,
                requested,
                TargetPolicy {
                    candidates: &terminal,
                    role_singular: "terminal",
                    role_plural: "terminal states",
                    verb: "complete",
                    action_label: "completion",
                    terminal_role: true,
                },
            )?;
            if current.is_terminal() && target.is_terminal() {
                return Err(TransitionError::AlreadyTerminal {
                    state: current.keyword().to_owned(),
                });
            }
            target
        }
        WorkflowTransitionKind::Reopen => {
            if requested.is_none() && !current.is_terminal() {
                return Err(TransitionError::AlreadyActive {
                    state: current.keyword().to_owned(),
                });
            }
            let target = resolve_target(
                workflow,
                requested,
                TargetPolicy {
                    candidates: &active,
                    role_singular: "active",
                    role_plural: "active states",
                    verb: "reopen",
                    action_label: "reopen",
                    terminal_role: false,
                },
            )?;
            if !current.is_terminal() {
                return Err(TransitionError::AlreadyActive {
                    state: current.keyword().to_owned(),
                });
            }
            target
        }
        WorkflowTransitionKind::SetWorkflowState => {
            let Some(name) = requested else {
                return Err(TransitionError::InvalidWorkflowTransition);
            };
            let declared: Vec<String> = workflow
                .states()
                .iter()
                .map(|state| state.keyword().to_owned())
                .collect();
            let target =
                workflow
                    .recognize(name)
                    .ok_or_else(|| TransitionError::UnknownWorkflowState {
                        state: name.to_owned(),
                        role_plural: "workflow states",
                        declared,
                    })?;
            if current.is_terminal() && target.is_terminal() {
                return Err(TransitionError::InvalidWorkflowTransition);
            }
            target
        }
    };

    let guarded = match intent {
        WorkflowTransitionKind::Complete | WorkflowTransitionKind::Reopen => true,
        WorkflowTransitionKind::SetWorkflowState => current.is_terminal() || next.is_terminal(),
    };
    if guarded {
        let action = match intent {
            WorkflowTransitionKind::Complete => "complete",
            WorkflowTransitionKind::Reopen => "reopen",
            WorkflowTransitionKind::SetWorkflowState => {
                if next.is_terminal() {
                    "complete"
                } else {
                    "reopen"
                }
            }
        };
        if subject.support.habit {
            return Err(TransitionError::HabitUnsupported { action });
        }
        if subject.support.repeating {
            return Err(TransitionError::RepeatingUnsupported { action });
        }
    }
    Ok(WorkflowTransition {
        previous: current,
        next,
    })
}

struct TargetPolicy<'a> {
    candidates: &'a [String],
    role_singular: &'static str,
    role_plural: &'static str,
    verb: &'static str,
    action_label: &'static str,
    terminal_role: bool,
}

fn resolve_target(
    workflow: &Workflow,
    requested: Option<&str>,
    policy: TargetPolicy<'_>,
) -> Result<WorkflowState, TransitionError> {
    let TargetPolicy {
        candidates,
        role_singular,
        role_plural,
        verb,
        action_label,
        terminal_role,
    } = policy;
    match requested {
        Some(name) => {
            let state =
                workflow
                    .recognize(name)
                    .ok_or_else(|| TransitionError::UnknownWorkflowState {
                        state: name.to_owned(),
                        role_plural,
                        declared: candidates.to_vec(),
                    })?;
            let valid = if terminal_role {
                state.is_terminal()
            } else {
                !state.is_terminal()
            };
            if !valid {
                let wrong = if state.is_terminal() {
                    "terminal"
                } else {
                    "active"
                };
                return Err(TransitionError::WrongPolarity {
                    verb,
                    wrong,
                    state: name.to_owned(),
                    role_plural,
                    declared: candidates.to_vec(),
                });
            }
            Ok(state)
        }
        None => match candidates {
            [only] => {
                workflow
                    .recognize(only)
                    .ok_or_else(|| TransitionError::UnknownWorkflowState {
                        state: only.clone(),
                        role_plural,
                        declared: candidates.to_vec(),
                    })
            }
            [] => Err(TransitionError::NoDeclaredState { role_singular }),
            many => Err(TransitionError::AmbiguousState {
                action_label,
                role_plural,
                declared: many.to_vec(),
            }),
        },
    }
}

fn format_state_list(states: &[String]) -> String {
    if states.is_empty() {
        "(none)".to_owned()
    } else {
        states.join(", ")
    }
}
