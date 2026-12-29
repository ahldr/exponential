# Device-local web drafts

`crates/daemon/web/drafts.js` owns the browser draft store for capture and edit
drafts, keyed per vault on the device. Drafts never enter Org files or sync,
and saving a draft sends no JSON-RPC write. `crates/daemon/web/ui/drafts.jsx`
renders the sidebar drafts list, status and comparison region from the
`ui/model.js` drafts signal; `app.mjs` publishes descriptors and routes button
actions back through the existing draft helpers. Both the paged workspace (list
rows, board cards, peek and detail when title editing is enabled) and the
legacy snapshot fallback wire it to the inline Solid title editor; the same store
also persists field drafts for priority, labels, dates, effort, energy and body
editors on paged detail and Peek (`field` is the field name). The shared command
dispatcher stays the only path that submits a write. A read-only paged service
without editing capabilities keeps drafts listed but refuses recovery.

## Records and storage

Drafts live in `localStorage` under
`exponential.web.drafts.<normalized-vault>` with a versioned envelope:

```json
{
  "schema": "exponential.web.drafts",
  "schemaVersion": 1,
  "drafts": [
    {
      "id": "edit:task-1:title",
      "kind": "edit",
      "target": "task-1",
      "field": "title",
      "content": "Draft title",
      "base_revisions": { "TODO.org": "file-rev-1" },
      "created_at": 1798372800000,
      "updated_at": 1798372800000,
      "expires_at": 1798977600000
    }
  ]
}
```

- `kind` is `capture` (target `new`, default field `capture`) or `edit`
  (durable Org node ID target and field such as `title`, `priority`, `tags`,
  `scheduled`, `deadline`, `effort`, `energy` or `body`). Capture drafts also
  accept plain-text `fields` when a future composer needs them.
- `content` is the draft text. Empty content is never stored; saving empty
  content removes the entry and the sidebar section hides when no drafts
  remain.
- `base_revisions` maps affected vault paths to the file revisions observed
  when the draft was created or last explicitly rebased on reapply. Saving a
  capture or edit draft requires at least one non-empty base revision. A
  stored draft with missing/empty bases is treated as unverifiable and stale,
  never current or automatically recoverable. A draft whose base revision no
  longer matches the current vault snapshot is stale.
- `created_at`, `updated_at` and `expires_at` are epoch milliseconds. The
  default retention is seven days (`expires_at = updated_at + 7 days`);
  `createDraftStore({ retentionDays, retentionMs })` can override it for a
  future retention preference. Expired entries are pruned on load and the key
  is removed when nothing remains.
- Storage holds only draft records and their base revisions. Session tokens,
  snapshots, parsed vault replicas, search results and logs are never written.
  Draft storage failures never crash the app. Corrupt or unknown-schema stored
  envelopes are left untouched on read and reported in
  `#draft-storage-status`; a later successful draft save replaces the corrupt
  envelope. Unavailable or throwing `localStorage` and rejected writes also
  surface `#draft-storage-status` and keep the draft in session memory until a
  later save succeeds.

The vault key uses the same normalized identity as other device preferences
(`capabilities.vault_id`/`capabilities.vault`, else the snapshot vault name),
so two vaults on one browser profile keep separate drafts. Reconnecting the
same page to a different vault identity cancels pending draft timers, closes
an open title editor and clears session drafts, edit bases, comparison state
and stored draft lists before loading the new vault key. Corrupt or
unknown-schema stored drafts are not rendered and are not overwritten by a
read; a new explicit draft save replaces the unreadable envelope.

## Debounce and recovery

- Typing or changing a title/field editor marks the session draft immediately
  and schedules local persistence after **300 ms**. Empty input or returning to
  the original value removes the draft immediately; body/field cancellation
  flushes any dirty draft.
- Explicit dismissal (`Esc` cancel) and explicit submit flush the draft before
  closing or sending so a save inside the debounce window is not lost. Cancel
  announces `Draft saved locally` when the flush reached device storage and
  `Draft kept in this session` when storage was unavailable or rejected it.
- On connect/reload a new page instance loads non-expired drafts from storage.
  Current-revision edit drafts hydrate the editor draft map and recover when
  the title editor opens (`Recovered local draft.`); a restart shares the same
  storage and recovers the same draft without writing vault bytes.
- A confirmed save clears both session and stored drafts. If a snapshot refresh
  shows the authoritative title already equals a stored draft, the ghost draft
  is removed.
- `storage` events and the optional `BroadcastChannel` notification refresh
  the drafts list in other tabs. Broadcast messages carry only a change marker
  (the vault-change marker carries only the vault identity, never draft text,
  vault content or a token). Applying or undoing/redoing a vault mutation
  broadcasts `vault-changed` to same-vault tabs through the same channel;
  receivers require an exact non-empty matching vault identity and ignore
  missing, malformed or other-vault markers. Matching tabs mark their retained
  view stale with `The vault changed in another tab.` without reloading, preserve dirty title/field drafts and associations, and
  require an explicit Reload before reapply (the stale write refusal and draft
  retention remain revision-checked by the daemon). Before reloading the list,
  a tab with dirty session or editor drafts re-persists them with their
  original base revisions so a confirmation or clear in another tab cannot
  hide or erase its dirty draft; reassertion bypasses broadcast and uses a
  per-draft signature guard to avoid event loops. Because one draft key exists
  per target/field, simultaneous different dirty texts in two tabs still share
  that key; each tab keeps its editor text and the last reassertion owns
  storage. External vault changes preserve the dirty editor and re-persist it
  with its original base revision.

## Stale drafts and explicit reapply

The sidebar **Drafts** section appears only when non-empty. Each entry shows
the draft text and a status: `Draft saved locally`, the paged off-view
verification hint, or `Based on an older revision`.

- A draft is stale when the view is marked stale after an external edit, it
  has empty/unverifiable base revisions, its edit target node is missing in
  the legacy snapshot fallback, or any captured base revision differs from the
  current authoritative view/detail revision. Stale entries offer **Compare**,
  **Discard** and **Copy text**, never a recover/apply action and never
  automatic submission.
- In the paged workspace, a stored edit draft whose target node is not in the
  currently loaded workspace/detail/peek data is **off-view** rather than
  stale. Off-view entries show `Task not in the current view; open it to verify
  the draft` and offer **Open task**, **Copy text** and **Discard** (no
  **Recover** or **Compare** yet). **Open task** opens the task detail route so
  `node.detail` verifies the current file revision; a matching base hydrates
  the draft into the recoverable session state, while a mismatched base or a
  `-32009` not-found detail response marks the target as missing and the draft
  stale for explicit compare/discard instead of repeatedly offering Open task.
  Missing or empty base revisions remain unverifiable and stale even when the
  node is off-view. Paged edit
  drafts use `view.query` file revisions or `node.detail` model revisions as
  their base and hydrate per draft whenever the target node loads (initial
  page, later page, detail or peek), not only on the first paged route.
- **Compare** shows a read-only panel with the draft text, the current title
  from the loaded snapshot when available, the draft/current revision per
  affected path and a reminder that the draft is not applied automatically.
  It sends no RPC. **Copy text** uses the shared clipboard helper on explicit
  click; denial or an unavailable clipboard API uses the announced
  selection-based textarea fallback described in [web tree](web-tree.md) and
  [web browser verification](web-browser-verification.md). **Discard** removes
  only the local draft; it resets an open editor
  and session draft only when that editor/session draft content equals the
  discarded draft, restoring the title from the last loaded snapshot (the
  stale snapshot title when the view has not been reloaded). A newer or
  different dirty editor text is kept and its pending save continues.
- Stale submit conflicts (`-32003`) keep both the editor content and stored
  draft with the old base revision, send zero stale applies and require an
  explicit **Reload** before editing again. Reload preserves the dirty editor
  and draft. Resubmitting is a separate explicit action that re-captures the
  fresh file revision, sends the preview/apply through the shared dispatcher,
  and only then clears the draft on confirmed refresh.
- Explicit **Save title** on a fresh snapshot rebases the stored draft to the
  revision being submitted. Failed or uncertain outcomes keep the draft and
  its submitted base until Reload reconciliation, matching
  [web command feedback](web-feedback.md).

## Tests and limits

```sh
node --check crates/daemon/web/drafts.js
node --test crates/daemon/web/drafts.test.js
node --test crates/daemon/web/web-drafts.test.js
```

`drafts.test.js` covers per-vault keying, capture/edit records, required base
revisions, seven-day expiry, empty removal, unavailable/corrupt storage and
revision matching. `web-drafts.test.js` drives `createApp` with deterministic
DOM, clock, shared fake storage, clipboard and optional shared
`BroadcastChannel`, covering 299/300 ms debounce, zero RPC/vault writes while
drafting, no token or snapshot persistence, empty removal, reload/restart
recovery, seven-day expiry, external edits with Compare/Copy/Discard and no
auto-apply, explicit Reload plus reapply, stale preview preservation, discard
without vault changes (including retaining newer dirty editor text), vault
identity switch reset, missing-base/missing-node stale handling, clean-editor
reload rebasing, cancel copy based on real storage outcome, corrupt storage
read/write behavior, unavailable/throwing storage session fallback and
explicit save, multi-tab stale invalidation with dirty-draft reassertion
before reload and storage-event list refresh. `web-title-editor.test.js`
covers paged off-view draft classification with **Open task**,
`node.detail` revision verification, per-draft hydration and recovery,
not-found task verification marking drafts stale, plus preserving an
in-debounce draft before a paged stale poll. `web-fields.test.js` covers
per-field 300 ms persistence for effort, field recovery, stale draft retention
on detail/Peek and no token/snapshot persistence in draft storage.

Capture drafts are wired to the capture/create composer (see
[web capture](web-capture.md)): title, destination, state, priority and
relative intent/placement/anchor fields persist
with the destination file revision from the bounded paged `vault.files`
metadata index (or the fallback snapshot), the composer offers explicit
**Resume draft** with destination and age without swapping into fresh typing,
revalidates stale offers after held metadata refreshes, stale capture drafts
offer Compare/Copy text/Discard, and confirmed creates remove the draft.
Limits: title drafts are wired on paged/fallback inline rows/board cards plus
paged detail/Peek; field drafts are wired for priority, labels, dates, effort,
energy and body on paged detail and Peek (checklist toggles are immediate and
keep no draft). Modal conflict dialogs and other mutations remain later
tickets; session undo/redo history is implemented in `history.js` and
documented in [web session undo and redo](web-history.md). Clipboard allow/deny
with the announced selection fallback is covered by DOM tests and the headless
Chrome served-build run in
[web browser verification](web-browser-verification.md); native screen-reader
announcements and cross-browser storage/BroadcastChannel behavior remain
unverified platform checks rather than claimed by the Node DOM harness.
