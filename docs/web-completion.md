# Web Complete and Reopen

`crates/daemon/web/app.mjs` completes and reopens managed tasks from task detail
and Peek through the shared RPC-6 lifecycle commands, `node.complete` and
`node.reopen`. The browser sends preview then apply through the shared command
dispatcher with the captured file revision, `mutations.retry_scope`, a fresh
`retry_key`, `actor_label` and an explicit local `completed_at`
(`YYYY-MM-DD HH:MM`), refreshes the authoritative views/detail/Peek, and
records the applied result in the session history so Undo/Redo and the undo
toast use the existing history flow.

## Key and command contract

- On task detail and Peek, `x` (`node.complete` in the task scope) is
  contextual: it completes an active task or reopens a terminal task. On list
  rows and board cards, `x` remains `selection.toggle` and never sends a
  mutation.
- The command registry exposes explicit **Complete task** (`node.complete`,
  bound to `x` in the task scope) and **Reopen task** (`node.reopen`) actions
  with palette, Help, `:` command-line (`:complete`, `:reopen`) and disabled
  reason parity. Palette/command-line Complete on a terminal task or Reopen on
  an active task reports the terminal/active mismatch with zero previews or
  writes. Contextual `x` chooses the matching direction from the target's
  refreshed detail state.
- Commands are enabled only when the paged service advertises `editing: true`,
  `node.complete`, `node.reopen` and `mutations.retry_scope`, the retry scope is
  loaded, and the view is connected, non-stale and free of an active title
  editor, pending save, pending history step or pending lifecycle request.
  Palette and Help report explicit reasons while an edit or save is active
  (`Finish or cancel the active edit before changing status.`,
  `Wait for the current save before changing status.`,
  `Wait for the active status change to finish before changing status.`).
  Read-only services, missing-capability services, missing/empty Org IDs,
  notes/non-task nodes without a workflow state, archived tasks, missing retry
  scope and conflicts routes refuse with a readable reason and zero
  preview/apply/history RPCs.

## Workflow and lifecycle resolution

`node.detail` additively reports `workflow` (`supported`, `declaration`,
`active`, `terminal`), `lifecycle` (`habit`, `repeating`), direct `children`
(id, key, title, keyword, terminal flag, level, location) and
`open_subtasks` (open descendant task count). Workflow and child strings and
lists share the bounded detail caps (200 items and 4,096 characters); any
truncation sets `truncated: true`, and `open_subtasks` counts only keywords
whose workflow terminal flag is `false` (notes/no-keyword children are never
counted).

The browser resolves the target from this metadata (with the detail
`node.keyword`/`is_terminal` for polarity and older services that omit
`workflow` deferring explicit state choice to the daemon):

- **Complete** sends the first declared terminal workflow state (for example
  `SHIPPED` in `#+TODO: OPEN REVIEW | SHIPPED REJECTED`) as `state`.
- **Reopen** uses the most recent non-terminal `from` state in the detail
  LOGBOOK/state-log activity when it is declared active, otherwise the first
  declared active state after `INBOX` (or the first active state when `INBOX`
  is absent).
- Unsupported declarations, undeclared current states and missing active or
  terminal states refuse locally with a readable reason and no RPC.
- Habit and repeating tasks are refused on plain completion and reopen with a
  readable reason before any preview or write. Current shared core/commands
  policy refuses habit/repeater transitions identically and does not yet
  advance repeaters; repeat-aware completion remains a separate limitation.

## Lifecycle metadata, parent confirmation and refresh

Ordinary (non-repeating, non-habit) completion changes only the task's
workflow-file spans: it replaces the workflow keyword with the resolved
terminal state, adds `CLOSED: [YYYY-MM-DD Day HH:MM]` when absent (preserving
existing planning fields and bytes), and prepends one structured `:LOGBOOK:`
state entry (`- State "<new>" from "<old>" [<stamp>]`) while preserving existing
entries and content. Reopen replaces the keyword with the resolved active
state, removes the `CLOSED` planning token, and prepends the corresponding
LOGBOOK state entry; it does not touch repeaters or children. Both require the
explicit `completed_at` local wall-clock time (CLI `--at "YYYY-MM-DD HH:MM"`,
MCP `completed_at`); invalid or missing time is rejected before writes.

Completing a parent with one or more open sub-tasks (from `node.detail`
`open_subtasks`/`children` or visible workspace descendants with a non-empty
keyword and terminal flag `false`) opens a focus-trapped confirmation dialog
(`role="alertdialog"`, Cancel focused by default, Esc/scrim cancels with zero
RPCs). Confirming completes only the parent task; children are never completed
implicitly and remain open after refresh.

Preview and apply target only the task's file with its full captured revision.
Stale revisions (`-32003`), retry conflicts (`-32004`), failed validation and
uncertain/transport outcomes surface the standard stale/disconnected feedback,
keep the last readable view, never optimistically update rows and never replay
automatically. Pending state marks the active detail/Peek surface or
row/card target with `data-pending="true"`/`aria-busy="true"`, suppresses
duplicate submits, renders a visible `Updating status…`/`Saving…` label inside
the target (styling in `app.css`) and shows `Saving…` after 300 ms. True yields
to IME composition, dead keys, AltGraph, editable fields and native input.

After an acknowledged apply, the page refreshes the current view query and/or
`node.detail`/Peek frame, restores selection and focus to the detail heading,
Peek panel or surviving row, announces the result politely, shows the
`#lifecycle-feedback` banner, records one undoable history entry (label
`Complete task` or `Reopen task`) and pops a polite toast with a one-step
**Undo** action. Undo/Redo use the existing revision-checked history path; any
history step, new mutation, route change or vault reset dismisses the toast
and clears the lifecycle banner, and a stale toast undo never applies to a
different newest history entry. History refresh reloads Peek even over
detail/key routes and restores Peek/detail focus.

## Verification

```sh
node --check crates/daemon/web/app.mjs
node --check crates/daemon/web/commands.js
node --check crates/daemon/web/workspace.js
node --test crates/daemon/web/web-complete.test.js
nix develop -c cargo test -p exponential-daemon --test web --locked browser_complete_reopen_custom_workflow_preserves_exact_bytes_and_reports_detail_metadata
nix develop -c cargo test -p exponential-daemon --test web_read --locked node_detail_
nix develop -c cargo test -p exponential-cli --test mutations --locked complete_
```

`web-complete.test.js` covers registry/key-context/palette/Help parity, detail
and Peek complete/reopen refreshes with focus and history/toast undo, list and
board selection behavior, custom `#+TODO` terminal/reopen resolution including
LOGBOOK activity, explicit terminal/active errors with zero RPCs, repeater/habit
refusal, parent confirmation without completing children, note-child and
no-workflow handling, stale preview/apply revisions and explicit resubmit after
reload, uncertain outcomes and duplicate submit suppression, read-only/missing
capability and missing retry scope refusal, unmanaged/note/archived refusal,
stale-toast/Mod-Z/new-mutation dismissal, Peek-over-detail undo refresh and
focus, pending/Saving labels on detail/Peek/row/card targets with pending CSS, and
IME/editable suppression. Rust temp-vault tests cover `node.detail` metadata
caps and LOGBOOK activity, preview/apply/reopen exact CRLF bytes, history undo,
and stale/active/terminal/repeater refusals; CLI tests cover existing LOGBOOK
preservation, CLOSED removal on reopen, explicit `--at` timestamps, missing
time refusal and metadata protection.
