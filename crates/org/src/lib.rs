//! Source spans are valid only for the file revision from which they were parsed.

mod diagnostics;
mod links;
mod outline;
mod regions;
mod section;
mod text;
mod workflow;

pub use diagnostics::{Diagnostic, diagnose};
pub use links::{IdLink, Relationship, RelationshipKind};
pub use outline::{Document, Headline, Priority, parse};
pub use section::{
    Checkbox, CheckboxState, Clock, Planning, PlanningKind, Progress, Properties, Property, Section,
};
pub use text::Text;
pub use workflow::{Workflow, WorkflowKeyword};
