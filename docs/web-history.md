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
revisions and their byte sizes, `undo_token` and delete/destructive flags.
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
in `#history-feedback`, announces it assertively and includes it in the
disabled Undo reason once no undo entry remains. A delete entry larger than the
history byte limit is not recorded and warns
`A deleted item can no longer be undone because it exceeds the history limit.`

## Keybindings, capability gating and controls

- `Mod+Z` dispatches `edit.undo`; `Mod+Shift+Z` dispatches `edit.redo`, and on
  Windows/Linux `Ctrl+Y` (`Mod+Y` on non-mac platforms) is the redo alias.
  `Ctrl+R`/`Mod+R` is never bound or intercepted and remains browser reload.
  Text inputs, editable fields, composition, dead keys, AltGraph and text
  editing keys keep native `Mod+Z` undo/redo; shortcuts never fire inside them.
- The topbar exposes keyboard-accessible Undo and Redo buttons
  (`#history-undo`, `#history-redo`) that dispatch the same named commands as
  the keyboard, palette, `:undo`/`:redo` command line and Help. Disabled
  buttons and key presses announce an explicit reason: nothing to undo/redo,
  read-only vault, stale view, disconnected, pending save/history step,
  unavailable service capability, or evicted delete warning.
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
duplicate undo/redo requests are suppressed. They never send a retry envelope
to `command.preview` and never replay automatically. The dispatcher's
`onApplied` hook commits the local entry move only after the daemon accepts the
step; refresh runs afterwards (`vault.snapshot` in fallback mode, the current
route's `view.query`/`node.detail`/peek reload in paged mode) and selection and
focus are restored by the recorded target ID when it still exists.

- **Undo** calls `history.undo`; the daemon restores exact before bytes only
  when every affected current file revision and byte image equals the recorded
  after image. **Redo** calls `history.redo` and requires every current file to
  equal the recorded before image. On success the page shows
  `Undid <label>.` / `Redid <label>.` in `#history-feedback`, announces it
  politely and refreshes authoritative views before claiming completion.
- **External edits / multi-file refusal**: a `-32003` refusal from the daemon
  leaves every file and both history stacks unchanged. The page displays and
  assertively announces `Undo refused; files changed externally: <paths>.
  Nothing was changed.` (or `Redo refused; ...`), naming every changed path
  returned by the daemon, marks the view stale and requires an explicit Reload
  before another mutation. A multi-file entry refuses as a whole if any file
  changed; no partial restore is attempted.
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
- Undo/redo feed events are published by the daemon with `"undo": true` so
  declarative rules never re-trigger; the browser does not subscribe to or
  evaluate rules.

## Verification

```sh
node --check crates/daemon/web/history.js
node --test crates/daemon/web/history.test.js
node --test crates/daemon/web/web-history.test.js
nix develop -c cargo test -p exponential-daemon --test commands --locked multi_file_history_refuses_external_edit_and_marks_undo_redo_events
```

`history.test.js` covers entry labels/revisions/byte sizes, entry and byte caps,
oldest eviction, redo clearing, delete eviction and oversized-delete warnings,
configuration shrinking, multi-file response matching and changed-path error
parsing. `web-history.test.js` drives `createApp` with deterministic DOM,
clock, delayed/failed transport, two-tab shared history, external edits,
multi-file refusal, paged and fallback refresh, capability/read-only gating,
Windows/Linux `Ctrl+Y`, `Ctrl+R` non-interception, editable/IME guards, delete
eviction warning UI and palette/Help/registry parity. The Rust
`multi_file_history_refuses_external_edit_and_marks_undo_redo_events` test
verifies temp-vault multi-file external-edit refusal with zero byte changes and
`"undo": true` feed events on undo and redo.

## Limitations

Only title editing is wired to an editor and therefore records history today;
future VIM-4/VIM-9/VIM-10/VIM-11/VIEW-4 mutation tickets should record their
applied results through the same `recordAppliedMutation` hook and dispatcher
without adding a second vault state or history path. The browser session
history is intentionally lost on page reload, and daemon history is
process-local and lost on service restart, matching RPC-6; retained cross-file
move journals still require CLI acknowledgement. Real-browser IME, screen
reader and cross-browser shortcut conflict behavior remain platform
verification rather than claimed by the Node DOM harness.
