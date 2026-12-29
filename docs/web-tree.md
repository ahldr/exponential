# Web subtree delete, structural duplicate and text copy

`crates/daemon/web/app.mjs` exposes web delete and duplicate/paste commands
analogous to the old `dd`/`p` workflow through shared validated commands,
exact previews, confirmation for destructive edits, fresh UUIDv7 IDs and the
existing session undo/redo history.

## Shared commands

Two shared RPC-6 command methods live in `crates/commands` and work through
`command.preview`, direct apply, `batch.apply` and the CLI (`exp preview`,
`exp apply`, `exp batch`):

- `node.delete_subtree` accepts `id` and `expected_revisions` for the target
  file. It removes only the selected headline subtree after validating Org
  structure, the unique target/descendant IDs across the vault, and the exact
  file revision. Preview returns the exact byte diff plus `deleted_count`,
  `deleted_ids`, bounded `deleted_titles`/`titles_truncated`, `has_children`,
  `risky` (more than one node or an internal `id:` link), `large` (more than 20
  nodes) and `requires_confirmation`. The existing single-node `node.delete`
  command is unchanged and still refuses nodes with children.
- `node.duplicate_subtree` accepts `id`, optional `placement` (`after` default,
  `before` or `last_child`), optional same-file `anchor_id` (defaults to the
  source) and `expected_revisions`. It copies the selected subtree, inserts it
  at the requested same-file placement, preserves every unrelated byte, CRLF/LF
  style, indentation, drawers, planning lines, blocks, comments and metadata,
  and allocates a fresh canonical UUIDv7 `ID` for every copied headline
  (inserting a property drawer when a copied node had no ID). It validates
  every subtree headline's local ID against the vault index, refusing
  duplicate or cross-file descendant IDs, additive `ID+`/mixed `ID`/`ID+`
  properties and empty ID values before planning. Internal `[[id:...]]` links
  inside the copied subtree are rewritten to the copied node IDs across active
  non-literal lines including property/logbook/other drawer entries; links in
  literal blocks and comments stay literal, while links to nodes outside the
  subtree, unresolved id links in active lines and cross-file anchors are
  refused with zero writes. Preview/apply report `new_id`, `new_ids`,
  `copied_count`, `placement` and `anchor_id`.

Both commands reject stale revisions (`-32003` in RPC, conflict exit in CLI),
duplicate/additive IDs, malformed/unsupported layouts such as unclosed Org
structure, BOM, lone CR, conflict markers, COMMENT subtree or a Local
Variables footer, and placement that would silently change inherited tags,
energy or attachment context. Preview never writes bytes or consumes a retry
key; successful applies record exact before/after file revisions and bytes in
daemon history so `history.undo`/`history.redo` restore or reapply exact bytes
when revisions match.

## Web commands, bindings and menu

- `node.delete` keeps its existing `dd` and `Backspace` bindings and palette
  **Delete task** entry (aliases include `delete subtree`), and dispatches the
  subtree-capable RPC (`node.delete_subtree`, falling back to legacy
  `node.delete` only when that is the advertised method). On a paged task row,
  board card, detail or Peek it first requests `command.preview` with the
  captured file revision and opens a focus-trapped `alertdialog` showing the
  subtree count, titles, risky/large warnings and exact removed-byte hunks.
  Cancel writes nothing and restores row focus; Confirm applies with the shared
  retry envelope, refreshes the view/detail/Peek and selects the nearest
  surviving row. Deleting from a detail page returns to the recorded invoking
  view and restores its selected task by ID; when that task was itself deleted,
  it selects the nearest surviving neighbor by the same removal order (falling
  back to the first visible row only when no neighbor remains).
  Deletion records undoable history with the delete flag so eviction/oversize
  warnings stay truthful.
- `node.duplicate_subtree` is **Duplicate task below**, bound to `Alt+P`
  (Option+P on macOS via the key engine's code-based Option resolution),
  available from palette/Help/command names. It runs preview then apply
  through the shared dispatcher, refreshes the view and selects the created
  root copy by its new ID; from a detail page it opens the new copy's detail.
  History records one undoable duplicate entry and shows an Undo toast only
  when the entry was actually recorded.
- `clipboard.copyText` is **Copy task text**, bound to `y` on views and task
  surfaces (detail/Peek). It writes plain task text (title, key/state/ID,
  location and vault link) through the shared clipboard helper only; it never
  sends preview/mutation RPCs, never writes vault bytes and never acts as
  structural duplicate. When `navigator.clipboard.writeText` is denied or
  unavailable, the helper selects a temporary off-screen textarea, runs the
  selection copy fallback, announces that selection fallback was used, restores
  focus and removes the temporary field; if both paths fail it announces that
  the copy failed. Copy ID/link, draft/capture copy controls share the same
  helper; copy ID/link buttons remain separate from `y`.
- The VIEW-4 shared context menu carries the active task's Duplicate, Copy
  task text and Delete items alongside bulk selection actions. Row overflow
  **Actions**, right-click on list rows/cards (`contextmenu`), `Shift+F10` and
  the `ContextMenu` key open the same row-anchored menu with pointer
  positioning, ArrowUp/Down/Home/End navigation, Enter/Space activation and
  Esc dismissal; Escape, Copy and Duplicate restore focus to the row (and
  Duplicate then selects/focuses the created copy). Delete routes through the
  same preview confirmation. None of these bindings clash with existing `p`
  priority, `m p`/`Shift+P` project move or `Mod+P` browser print shortcuts.

## Safety, drafts and feedback

Subtree commands require a paged writable service with `editing: true`,
`mutations.retry_scope` and the advertised method; a service advertising only
legacy `node.delete` still confirms and applies leaf deletes, while partial
capabilities keep unsupported duplicate/delete items disabled with reasons.
Read-only services, missing methods, conflicts routes, stale views, active
title/field/composer edits, pending saves/history/lifecycle/tree edits and
unmanaged nodes without an Org ID refuse with a readable reason and zero
preview/apply/write RPCs: explicit context-menu/shortcut targets resolve by
real ID or node key and missing targets never fall back to a selected node, and
unmanaged rows never pass synthetic `path\0offset` keys as IDs. Copy text for
an unmanaged row omits the ID and task URL and still sends no RPC. Text inputs,
IME composition, dead keys, AltGraph and pointer focus keep native behavior
and never trigger delete/duplicate/copy. Stale preview or apply states keep
the selection and any draft text, show the stale banner and require Reload;
uncertain/lost replies keep the last readable view, draft and selection, show
the uncertain copy with no automatic replay and block retry until an explicit
Reload reconciles. Confirmed edits refresh from authoritative reads before
clearing pending state or showing the success/undo toast.

## Tests

`crates/org/tests/structure.rs` covers exact delete/duplicate bytes, CRLF,
internal property/other-drawer link rewriting, literal/comment preservation,
fresh ID insertion for unmanaged children, mixed `ID`/`ID+`/additive ID
refusals, stale and duplicate-ID refusals, external drawer id links and
inheritance changes. `crates/daemon/tests/commands.rs` covers RPC
preview/apply/undo/redo exact bytes, UUIDv7 versions, cross-file descendant-ID
refusals, duplicate/legacy/delete guards, external-link/duplicate-ID/
cross-file-anchor refusals, large preview flags and history flags.
`crates/cli/tests/commands.rs` covers CLI preview/apply/batch/undo parity and
refusals with zero writes. `crates/daemon/web/web-tree.test.js` covers
registry/key/palette/Help parity and non-clashing bindings, confirmation and
cancel focus/preview diff, delete refresh/selection/history/undo, duplicate
preview/apply/id selection/undo, separate text copy, shared context menu
keyboard/navigation/focus/pointer actions, unmanaged zero-RPC copy/delete/
duplicate guards, missing explicit target non-retargeting, legacy
`node.delete`-only and partial capability fallback, IME/editable suppression,
large/stale/lost/dirty-draft behavior, explicit reload reconciliation and
read-only/missing-capability zero-RPC refusals.

## Limits

Subtree delete and duplicate are wired on paged task views; the legacy snapshot
fallback remains read-only for these commands. Cross-file refile, extraction
and inlining remain VIM-13. External `id:` links inside a copied subtree are
refused rather than preserved or mapped to new files; non-`id:` links and
metadata are copied unchanged, and placement that changes inherited
tags/energy/attachment context is refused. Right-click and keyboard context
menus share VIEW-4's row-anchored menu and CSS anchor positioning; real-browser
IME, screen-reader, native pointer anchoring and context-menu verification
remain platform work.
