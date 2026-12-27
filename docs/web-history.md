# Web session undo and redo

`crates/daemon/web/history.js` mirrors applied web mutations in a
session-local history and executes undo/redo through the existing RPC-6
`history.undo` and `history.redo` methods. The browser never writes vault bytes
optimistically, never keeps a second vault state and never copies file bytes
into browser storage.

## Storage and ownership

The daemon owns the authoritative undo/redo stack and the exact before/after
file bytes and revisions for every applied action (`crates/daemon/src/mutation/history.rs`).
The browser keeps only in-memory session metadata for entries applied in this
page: a plain label, command name, target ID, affected paths, before/after
revisions and their byte sizes, `undo_token` and delete/destructive flags. Delete/duplicate subtree commands
(`node.delete_subtree`/`node.duplicate_subtree`, see
[web subtree delete and duplicate](web-tree.md)) record one session entry each
with exact before/after revisions; delete entries stay flagged for eviction
warnings and structural duplicate entries clear redo on every new mutation.
Nothing from the history is written to `localStorage`, `sessionStorage`,
IndexedDB, cookies, service-worker caches or the vault. This follows ADR 0015
(device/session-local history, tokens and parsed vault snapshots never
persisted) and keeps vault content out of persistent browser storage. Reloading
the page or restarting the service loses the session history; Org remains the
source of truth.

The store uses the default RPC-6 limits of 200 entries and 20 MiB
(`20 * 1024 * 1024` bytes), updated from
`system.capabilities.limits.history_entries` and `history_bytes` when the
service advertises them. Entry size is derived from the byte counts in the
full revision tokens (`<sha256> (<n> bytes)`) for before and after images, so
the browser's oldest-entry eviction matches the daemon's history bounds. Each
new applied mutation clears the local redo stack, matching the daemon's redo
clear on a changed apply. A new mutation also evicts the oldest entries past
the cap; when an evicted entry is a delete, the page keeps the warning
`A deleted item can no longer be undone because history was evicted.` visible
in `#history-feedback` (alongside any later transient undo/redo notice),
announces it assertively and includes it in the disabled Undo reason once no
undo entry remains. A delete entry larger than the history byte limit is not
recorded, warns
`A deleted item can no longer be undone because it exceeds the history limit.`
and includes that warning in the disabled Undo reason as well. Warnings remain
until the vault identity resets the session history.

## Keybindings, capability gating and controls

- `Mod+Z` dispatches `edit.undo`; `Mod+Shift+Z` dispatches `edit.redo`, and on
  Windows/Linux `Ctrl+Y` (`Mod+Y` on non-mac platforms) is the redo alias.
  `Ctrl+R`/`Mod+R` is never bound or intercepted and remains browser reload.
  Text inputs, editable fields, composition, dead keys, AltGraph and text
  editing keys keep native `Mod+Z` undo/redo; shortcuts never fire inside them.
- The topbar exposes keyboard-accessible Undo and Redo buttons
  (`#history-undo`, `#history-redo`) that dispatch the same named commands as
  the keyboard, palette, `:undo`/`:redo` command line and Help. Disabled
  buttons stay focusable with `aria-disabled="true"` rather than native
  `disabled`, carry a visually hidden accessible description
  (`#history-undo-reason`/`#history-redo-reason`) linked by
  `aria-describedby`, and guard activation so pointer or keyboard activation
  announces the explicit reason instead of sending an RPC. Reasons cover
  disconnected (including before connecting), read-only vault, unavailable
  service capability, stale view, pending save/history step, nothing to
  undo/redo, and evicted or oversized delete warnings.
- Global `Mod+Z`, `Mod+Shift+Z` and non-mac `Mod+Y` resolve before native
  control shortcut suppression, so they work while focus is on topbar buttons,
  checkboxes, group headers or other native controls, but stay suppressed on
  controls inside open palette, help, modal or editor overlays; the
  native-control path inspects the matched binding without dispatching and
  only invokes it when the command is `edit.undo`/`edit.redo`, so a VIM-5 remap
  of these chords to another command never fires from a native control.
  Board cards and list rows are application item controls rather than native
  controls, so all global shortcuts, including a remapped `Mod+Z`, dispatch
  from them like from the view surface. Editable inputs and IME composition
  still keep native undo/redo. Undo/redo are disabled with `Finish or cancel
  the active edit before changing history.` while an inline title editor is
  open, so Enter cannot re-apply an undone title and native field undo
  continues to work inside the editor.
- Capability gating uses `system.capabilities`: the service must advertise
  `editing: true`, `undo: true` and the registered `history.undo` /
  `history.redo` methods (plus `mutations.retry_scope` through the existing
  editing capability). Read-only paged services, read-only snapshots and
  services without history methods keep undo/redo disabled with zero
  `history.*` RPCs. Legacy snapshot-only services without a capabilities
  response retain the pre-existing "Nothing to undo." behavior and rely on the
  service response.

## Execution, refusal and feedback

Undo and redo go through the shared command dispatcher with preview disabled
(history methods accept only the retry envelope), a fresh `retry_key`,
`retry_scope`, `actor_label` and a single shared dispatch key so concurrent or
duplicate undo/redo requests are suppressed. Retry-key fingerprints include the
captured history direction and entry ID (`fingerprintKey: "<direction>:<id>"`)
so an uncertain step can reuse its key on explicit retry after Reload, while a
new history entry gets a fresh key; recording any changed apply forgets the
history retry key even when the entry is too large to keep locally, and before
reusing a persisted history retry key after Reload the page verifies the
refreshed authoritative revisions for every affected file equal the captured
entry's expected post-step revisions (before revisions for undo, after
revisions for redo). If another tab changed the vault, the stale key is
forgotten and the fresh step's response mismatch leaves the other tab's
change intact. While a history step is pending, mutating commands and title
editing/saving are gated with an explicit reason; local stack moves also verify
the captured entry ID so a changed top entry is never popped by position. They
never send a retry envelope to `command.preview` and never replay
automatically. The dispatcher's `onApplied` hook commits the local entry move
only after the daemon accepts the step and the captured entry is still on top;
refresh runs afterwards (`vault.snapshot` in fallback mode, the current
route's `view.query`/`node.detail`/peek reload in paged mode) and selection and
focus are restored by the recorded target ID only when the response matched
this tab's entry. Starting a history step and paged Reload clear stale title,
lifecycle and composer feedback banners (and dismiss the lifecycle toast) so
confirmation copy from the previous mutation cannot linger past undo, redo or
reload. Paged connect and Reload refresh `mutations.retry_scope`
unconditionally when editing is enabled so a replaced service retry ledger is
picked up before the next history or edit request. Title edits record the
daemon's `files`/`undo_token` result when present and synthesize the `files`
entry from the captured before revision and returned revision for older
minimal `node.edit_title` responses; new mutations clear transient
`#history-feedback` notices while preserving eviction warnings.

- **Undo** calls `history.undo`; the daemon restores exact before bytes only
  when every affected current file revision and byte image equals the recorded
  after image. **Redo** calls `history.redo` and requires every current file to
  equal the recorded before image. On success the page shows
  `Undid <label>.` / `Redid <label>.` in `#history-feedback`, announces it
  politely and refreshes authoritative views before claiming completion.
- **External edits, missing files and multi-file refusal**: a `-32003`
  refusal from the daemon leaves every file and both history stacks unchanged.
  The page displays and assertively announces `Undo refused; files changed
  externally: <paths>. Nothing was changed.` (or `Redo refused; ...`), naming
  every changed or unavailable path from the daemon's structured error data,
  matching against the entry's known affected paths (so commas in paths are
  not split), or parsing `files changed externally:` / `changed or unavailable:`
  messages. It marks the view stale and requires an explicit Reload before
  another mutation. A multi-file entry refuses as a whole if any file changed
  or is missing; no partial restore is attempted.
- **Two tabs**: the daemon's history stack is shared by all tabs. The browser
  matches the response's paths and before/after revisions against its local top
  entry. If another tab's entry was undone/redone instead, the local entry is
  not popped and the page reports `Undid a change made in another tab.` (or
  `Redid ...`), clears a stale local redo branch on undo mismatch and keeps
  the remaining local entries for the next step.
- **Service history empty**: `-32602` `nothing to undo`/`nothing to redo`
  clears the stale local stack branch and reports
  `Nothing to undo; the service history has no matching entry.` truthfully
  rather than claiming success.
- **Stale/uncertain/reload**: an uncertain transport or `-32006`/`-32007`/
  `-32008` outcome shows `We couldn’t confirm the undo. Check the file before
  trying again.`, preserves the last readable view, blocks history steps until
  explicit Reload reconciles the dispatcher and sends zero automatic mutations
  on reconnect. A refresh failure after an accepted history step reports that
  the step completed but reloading failed, marks disconnected/stale and leaves
  the moved local entry truthful. Explicit Reload reconciles the dispatcher
  and clears the transient history notice while keeping eviction warnings.
- Undo/redo feed events are published by the daemon with `"undo": true,
  "redo": false` for undo and `"undo": false, "redo": true` for redo so
  declarative rules suppress both replay directions; the browser does not
  subscribe to or evaluate rules.

## Verification

```sh
node --check crates/daemon/web/history.js
node --test crates/daemon/web/history.test.js
node --test crates/daemon/web/web-history.test.js
nix develop -c cargo test -p exponential-daemon --test commands --locked multi_file_history_refuses_external_edit_and_marks_undo_redo_events
```

`history.test.js` covers entry labels/revisions/byte sizes, entry and byte caps,
oldest eviction, redo clearing, expected-ID stack commits, delete eviction and
oversized-delete warnings, configuration shrinking, multi-file response
matching, missing-file and comma-containing-path error parsing and structured
path data. `web-history.test.js` drives `createApp` with deterministic DOM,
clock, delayed/failed transport, ledger replay checks, two-tab shared history
and uncertain-undo-plus-other-tab-mutation reload, oversized unrecorded change
key forgetting, external edits, missing-file and multi-file refusal, paged and
fallback refresh, replaced retry-scope reload, capability/read-only gating,
focused board-card/topbar-button undo/redo on mac and Windows/Linux, overlay
suppression, active-editor blocking, Mod+Z remapping away from edit.undo on
native controls and board cards,
Ctrl+R non-interception, editable/IME guards, minimal title response history
synthesis, persistent delete eviction/oversized warnings, focusable accessible
disabled controls with reasons and palette/Help/registry parity. The Rust
`multi_file_history_refuses_external_edit_and_marks_undo_redo_events` test
verifies temp-vault multi-file external-edit refusal with zero byte changes and
distinct `"undo": true`/`"redo": true` feed events on undo and redo; the
`web_coordination` HTTP test
asserts real daemon `node.edit_title` `files`/`undo_token` results and
history.undo/redo byte restoration.

## Limitations

Title editing, list/detail/Peek status changes (`node.set_workflow_state`
through the non-board state picker), detail/Peek field edits (priority, labels,
scheduled, deadline, effort, energy, body and checklist toggles), capture/new task
(`inbox.capture` and `node.create` including relative sibling/sub-task
placement), task Complete/Reopen, in-file structure edits and paged bulk
field/state/archive/delete batches (one combined entry per `batch.apply`,
including a stopped batch's applied prefix) record history through the same
`recordAppliedMutation` hook and dispatcher without adding a second vault state
or history path; future VIM-11 mutation tickets should use the same hook. The
browser session
history is intentionally lost on page reload, and daemon history is
process-local and lost on service restart, matching RPC-6; retained cross-file
move journals still require CLI acknowledgement. Real-browser IME, screen
reader and cross-browser shortcut conflict behavior remain platform
verification rather than claimed by the Node DOM harness.
