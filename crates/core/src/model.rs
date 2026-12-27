use std::collections::HashSet;

#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct NodeId(String);

impl NodeId {
    pub fn parse(value: impl Into<String>) -> Result<Self, ModelError> {
        let value = value.into();
        if value.is_empty() {
            return Err(ModelError::EmptyIdentity);
        }
        Ok(Self(value))
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub struct ProvisionalId(u64);

impl ProvisionalId {
    pub const fn new(value: u64) -> Self {
        Self(value)
    }
}

#[derive(Clone, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum NodeRef {
    Existing(NodeId),
    Provisional(ProvisionalId),
}

impl From<NodeId> for NodeRef {
    fn from(value: NodeId) -> Self {
        Self::Existing(value)
    }
}

#[derive(Clone, Copy, Debug, Eq, Hash, Ord, PartialEq, PartialOrd)]
pub enum EntityKind {
    Area,
    Goal,
    Project,
    Epic,
    Milestone,
    Task,
    Note,
}

impl EntityKind {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Area => "area",
            Self::Goal => "goal",
            Self::Project => "project",
            Self::Epic => "epic",
            Self::Milestone => "milestone",
            Self::Task => "task",
            Self::Note => "note",
        }
    }

    pub fn parse(value: &str) -> Option<Self> {
        match value {
            "area" => Some(Self::Area),
            "goal" => Some(Self::Goal),
            "project" => Some(Self::Project),
            "epic" => Some(Self::Epic),
            "milestone" => Some(Self::Milestone),
            "task" => Some(Self::Task),
            "note" => Some(Self::Note),
            _ => None,
        }
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct EntityType {
    kind: EntityKind,
    state: Option<WorkflowState>,
}

impl EntityType {
    pub fn new(kind: EntityKind, state: Option<WorkflowState>) -> Result<Self, ModelError> {
        if kind == EntityKind::Task && state.is_none() {
            return Err(ModelError::TaskRequiresState);
        }
        Ok(Self { kind, state })
    }

    pub const fn kind(&self) -> EntityKind {
        self.kind
    }

    pub fn state(&self) -> Option<&WorkflowState> {
        self.state.as_ref()
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkflowState {
    keyword: String,
    terminal: bool,
}

impl WorkflowState {
    pub fn keyword(&self) -> &str {
        &self.keyword
    }

    pub const fn is_terminal(&self) -> bool {
        self.terminal
    }
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Workflow {
    states: Vec<WorkflowState>,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct WorkflowDeclaration {
    pub active: Vec<String>,
    pub terminal: Vec<String>,
}

impl WorkflowDeclaration {
    pub fn standard() -> Self {
        Self {
            active: vec!["TODO".into()],
            terminal: vec!["DONE".into()],
        }
    }
}

impl Workflow {
    pub fn new(declaration: WorkflowDeclaration) -> Result<Self, ModelError> {
        let mut seen = HashSet::new();
        let mut states = Vec::new();
        for (keywords, terminal) in [(&declaration.active, false), (&declaration.terminal, true)] {
            for keyword in keywords {
                if keyword.is_empty() || !seen.insert(keyword.clone()) {
                    return Err(ModelError::InvalidWorkflow);
                }
                states.push(WorkflowState {
                    keyword: keyword.clone(),
                    terminal,
                });
            }
        }
        if states.is_empty() {
            return Err(ModelError::InvalidWorkflow);
        }
        Ok(Self { states })
    }

    pub fn recognize(&self, keyword: &str) -> Option<WorkflowState> {
        self.states
            .iter()
            .find(|state| state.keyword == keyword)
            .cloned()
    }

    pub fn first_active(&self) -> Option<WorkflowState> {
        self.states
            .iter()
            .find(|state| !state.is_terminal())
            .cloned()
    }

    pub fn states(&self) -> &[WorkflowState] {
        &self.states
    }
}

#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq)]
pub enum Relationship {
    DependsOn,
    RelatedTo,
    DuplicateOf,
    ContributesTo,
    PartOf,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NodeRelationship {
    pub source: NodeRef,
    pub kind: Relationship,
    pub target: NodeRef,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum ModelError {
    EmptyIdentity,
    InvalidWorkflow,
    TaskRequiresState,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn existing_ids_are_opaque_and_case_sensitive() {
        let id = NodeId::parse("Org-ID:MixedCase").unwrap();
        assert_eq!(id.as_str(), "Org-ID:MixedCase");
        assert_ne!(id, NodeId::parse("org-id:mixedcase").unwrap());
        assert!(NodeId::parse("").is_err());
    }

    #[test]
    fn workflow_recognizes_only_declared_keywords_and_terminal_semantics() {
        let workflow = Workflow::new(WorkflowDeclaration {
            active: vec!["INBOX".into(), "ACTIVE".into()],
            terminal: vec!["DONE".into(), "CANCELLED".into()],
        })
        .unwrap();
        assert!(!workflow.recognize("ACTIVE").unwrap().is_terminal());
        assert!(workflow.recognize("CANCELLED").unwrap().is_terminal());
        assert!(workflow.recognize("UPPERCASE").is_none());
    }

    #[test]
    fn tasks_require_workflow_state_but_epics_may_have_one() {
        let state = Workflow::new(WorkflowDeclaration::standard())
            .unwrap()
            .recognize("TODO")
            .unwrap();
        assert_eq!(
            EntityType::new(EntityKind::Task, None),
            Err(ModelError::TaskRequiresState)
        );
        assert!(EntityType::new(EntityKind::Epic, Some(state)).is_ok());
    }
}
