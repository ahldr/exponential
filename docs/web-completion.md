# Web Complete and Reopen

`crates/daemon/web/app.js` completes and reopens managed tasks from task detail
and Peek through the shared RPC-6 lifecycle commands, `node.complete` and
`node.reopen`. The browser sends preview then apply through the shared command
dispatcher with the captured file revision, `mutations.retry_scope`, a fresh
`retry_key` and `actor_label`, refreshes the authoritative views/detail/Peek,
and records the applied result in the session history so Undo/Redo and the undo
toast use the existing history flow.

## Key and command contract

- On task detail and Peek (including board-card task focus), `x` (`node.complete`
  in the task scope) is contextual: it completes an active task or reopens a
  terminal task. On list rows, board cards and other view contexts, `x` remains
  `selection.toggle` and never sends a mutation.
- The command registry exposes explicit **Complete task** (`node.complete`,
  bound to `x` in the task scope) and **Reopen task** (`node.reopen`) actions
  with palette, Help, `:` command-line (`:complete`, `:reopen`) and disabled
  reason parity. Palette/command-line Complete on a terminal task or Reopen on
  an active task reports the terminal/active mismatch with zero previews or
  writes. Contextual `x` chooses the matching direction from the target's
  refreshed detail state.
- Commands are enabled only when the paged service advertises `editing: true`,
  `node.complete`, `node.reopen` and `mutations.retry_scope`, and the view is
  connected, non-stale and free of an active title editor or pending
  history/save step. Read-only services, missing-capability services, unmanaged
  nodes without an Org ID and conflicts routes refuse with a readable reason
  and zero preview/apply/history RPCs.

## Workflow and lifecycle resolution

`node.detail` now additively reports `workflow` (`supported`, `declaration`,
`active`, `terminal`), `lifecycle` (`habit`, `repeating`), direct `children`
(id, key, title, keyword, terminal flag, level, location) and
`open_subtasks` (open descendant task count). The browser resolves the target
from this metadata (with the detail `node.keyword`/`is_terminal` and standard
`#+TODO` declarations as fallback):

- **Complete** sends the first declared terminal workflow state (for example
  `SHIPPED` in `#+TODO: OPEN REVIEW | SHIPPED REJECTED`) as `state`.
- **Reopen** uses the most recent non-terminal `from` state in LOGBOOK/state
  history when it is declared active, otherwise the first declared active state
  after `INBOX` (or the first active state when `INBOX` is absent).
- Unsupported declarations, undeclared current states and missing active or
  terminal states refuse locally with a readable reason and no RPC.
- Habit and repeating tasks are refused on plain completion/reopen with a
  readable reason before any preview or write; they require the repeat-aware
  lifecycle path when the service supports it. The current daemon/core policy
  rejects habit/repeating transitions identically.

## Parent confirmation, exact bytes and refresh

Completing a parent with one or more open sub-tasks (from `node.detail`
`open_subtasks`/`children`, or visible workspace descendants) opens a focus-
trapped confirmation dialog (`role="alertdialog"`, Cancel focused by default,
Esc/scrim cancels with zero RPCs). Confirming completes only the parent task;
children are never completed implicitly and remain open after refresh.

Preview and apply target only the task's file with its full captured revision.
The daemon's Org span edit changes only the workflow keyword and preserves
surrounding bytes, line endings, drawers, blocks, comments and child subtasks;
stale revisions (`-32003`), retry conflicts (`-32004`), failed validation and
uncertain/transport outcomes surface the standard stale/disconnected feedback,
keep the last readable view, never optimistically update rows and never replay
automatically. Pending state marks the active detail/Peek surface with
`data-pending="true"`/`aria-busy="true"`, suppresses duplicate submits and
shows `Saving…` after 300 ms. True yields to IME composition, dead keys,
AltGraph, editable fields and native input.

After an acknowledged apply, the page refreshes the current view query and/or
`node.detail`/Peek frame, restores selection and focus to the detail heading,
Peek panel or surviving row, announces the result politely, shows the
`#lifecycle-feedback` banner, records one undoable history entry (label
`Complete task` or `Reopen task`) and pops a polite toast with a one-step
**Undo** action. Undo/Redo use the existing revision-checked history path.

## Verification

```sh
node --check crates/daemon/web/app.js
node --check crates/daemon/web/commands.js
node --check crates/daemon/web/workspace.js
node --test crates/daemon/web/web-complete.test.js
nix develop -c cargo test -p exponential-daemon --test web --locked browser_complete_reopen_custom_workflow_preserves_exact_bytes_and_reports_detail_metadata
```

`web-complete.test.js` covers registry/key-context/palette/Help parity, detail
and Peek complete/reopen refreshes with focus and history/toast undo, list and
board selection behavior, custom `#+TODO` terminal/reopen resolution including
LOGBOOK replay, explicit terminal/active errors with zero RPCs, repeater/habit
refusal, parent confirmation without completing children, stale preview/apply
revisions and explicit resubmit after reload, uncertain outcomes and duplicate
submit suppression, read-only/missing capability refusal, and IME/editable
suppression. The Rust temp-vault HTTP test covers `node.detail` metadata,
preview/apply/reopen exact CRLF bytes, stale/active/terminal/repeater refusals.
