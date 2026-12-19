//! Supply time explicitly so previews and execution can use the same instant.

mod model;

pub use model::{
    EntityKind, EntityType, ModelError, NodeId, NodeRef, NodeRelationship, ProvisionalId,
    Relationship, Workflow, WorkflowDeclaration, WorkflowState,
};
