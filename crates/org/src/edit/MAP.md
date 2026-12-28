# Source edit routing

`mod.rs::edit` applies `Edit` to an `EditTarget`. `HeadlineAt` is the byte
offset of the first star in the expected revision, not a row number.

| Operation | File |
|---|---|
| Capture or managed insertion | `create.rs`: `append_capture`, `insert_task_with_placement` |
| Headline, drawer or dates | `heading.rs::patch`, `metadata.rs::property_patch`, `planning_patch` |
| Body, logbook or checkbox | `body.rs`: `body_bounds`, `checkbox_patch` |
| Typed relationship | `relationships.rs::relationship_patch` |
| Promote, demote, reorder, refile | `structure.rs`; `refile_context.rs` checks inherited context and `preserve.rs` guards workflow/tags |
| Duplicate or delete | `tree.rs`: `duplicate_subtree`, `delete_subtree` |
| Extract or inline | `boundary.rs`: `extract_subtree`, `inline_subtree` |

For cross-file edits start at `mod.rs::refile_subtree_to_checked`. Both
revisions must match. These functions produce bytes; [the writer](../../MAP.md)
owns persistence. Test exact spans in `../../tests/edit.rs` or `structure.rs`,
including unrelated CRLF, drawers and unsupported syntax.
