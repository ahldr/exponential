//! Source spans are valid only for the file revision from which they were parsed.

mod atomic;
mod attach;
mod diagnostics;
mod edit;
mod fold;
mod links;
mod move_recovery;
mod outline;
mod regions;
mod roam;
mod section;
mod template;
mod text;
mod views;
mod workflow;

pub use atomic::{
    BatchWrite, FileRevision, FileSnapshot, WriteCoordinator, WriteError, WriterGuard,
    create_resolution, read_revision,
};
pub use attach::{
    AttachmentPathError, attachment_base_dir, resolve_attachment_path, section_attach_dir,
};
pub use diagnostics::{Diagnostic, diagnose, is_syncthing_conflict_copy};
pub use edit::{
    AppendCapture, DuplicateNode, DuplicatePlacement, DuplicateResult, Edit, EditError, EditTarget,
    ExtractKind, ExtractResult, LogEntry, RefileResult, ReorderPlacement, TaskPlacement,
    append_capture, append_task, append_task_with_priority, body_text, count_id_occurrences,
    delete_subtree, demote_subtree, duplicate_subtree, edit, extract_subtree, inline_subtree,
    insert_task_with_placement, promote_subtree, refile_subtree, refile_subtree_to,
    refile_subtree_to_checked, reorder_subtree,
};
pub use fold::{FoldState, Visibility, fold_visibility};
pub use links::{AttachmentLink, IdLink, Relationship, RelationshipKind};
pub use move_recovery::{
    MoveEndpoint, MoveError, MoveJournal, MoveRecovery, MoveRevisions, PendingMove, RecordedMove,
};
pub use outline::{Document, ExpTypeError, Headline, Priority, parse};
pub use roam::{RoamAliasError, parse_roam_aliases, section_roam_aliases};
pub use section::{
    Checkbox, CheckboxState, Clock, Planning, PlanningKind, Progress, Properties, Property,
    Section, timestamp_has_repeater,
};
pub use template::{
    InstancedLink, InstancedNode, InstancedTemplate, TEMPLATE_FILE, TemplateDefinition,
    TemplateError, TemplateKind, instance_template, parse_template_file,
};
pub use text::Text;
pub use views::{
    PreservedProperty, SavedViewEntry, SavedViewsNote, format_saved_view, parse_saved_views,
    parse_saved_views_documents,
};
pub use workflow::{UnsupportedWorkflow, Workflow, WorkflowKeyword};
