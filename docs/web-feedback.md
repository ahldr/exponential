# Shared web command feedback

`crates/daemon/web/dispatcher.js` is the shared browser command dispatcher
for revision-checked writes. It implements the §2.9 Feedback lifecycle over
the RPC-6 command surface, including the shared pending, acknowledged,
refreshing, stale and uncertain transitions consumed through
`createCommandFeedbackHandler` by title, workflow and board edits while each
feature keeps its previews, batch results, draft contents and focus targets.
It is wired to the inline Solid title editor in both
the bundled paged workspace and the snapshot fallback, and to the detail/Peek
field editors (priority, labels, scheduled/deadline dates, effort, energy,
body and checklist toggles) and the capture/new task composer (see
[web capture](web-capture.md)). Paged title editing is
enabled only when `system.capabilities` advertises `editing: true` together
with `node.edit_title` and `mutations.retry_scope` and `mutations.retry_scope`
returns a scope; each detail/Peek field is enabled only when the same editing
capability also advertises its shared RPC method (`node.set_priority`,
`node.set_tags`, `node.set_scheduled`, `node.set_deadline`, `node.set_effort`,
`node.set_energy`, `node.edit_body` or `node.toggle_checklist`). Missing
capabilities, file-level nodes, missing Org IDs and unsupported body structures
render disabled controls with an explicit inline reason. Complete/reopen is
enabled only when the service also advertises `node.complete` and `node.reopen`
(see [web complete and reopen](web-completion.md)); board moves are enabled
only when the same editing capability and `mutations.retry_scope` advertise
the shared `node.set_workflow_state` and/or `node.set_rank` methods (single
card moves, see [web board moves](web-board.md)). Other paged mutations stay
disabled with a readable reason. A genuinely read-only paged service
(`editing: false` or missing methods) never calls the dispatcher or sends
preview/mutation RPCs from rows, board cards, peek or detail.

## Detail and Peek field editors

`fields.js` owns the shared field validation and display helpers, and
`app.mjs` builds the field descriptors that `ui/task-surface.jsx` renders as the
fixed detail property order and Peek property grid through shared Solid
detail/Peek components; list rows and board cards render in `ui/list-view.jsx`
and `ui/board-view.jsx`, while `ui/states.jsx`, `ui/shell.jsx` and
`ui/workspace.jsx` render the shared banner, toast, empty, loading and error
states. Peek always renders its
Description section when editing is available, including empty bodies with
`Edit description` and `No description yet.` (no `Show more`); disabled
body/checklist controls link their visible reason through
`aria-describedby`. Priority and energy use accessible select controls; labels
edit only local tags as comma/space-separated text while inherited tags stay
locked with a visible origin (`file tags (#+FILETAGS)` or parent/ancestor task
title) and are never sent in `node.set_tags`; scheduled and deadline accept
`YYYY-MM-DD`, `today`, `tomorrow`, `+Nd`, weekday names or an Org timestamp and
normalize quick dates to `<YYYY-MM-DD Day>`; effort validates `H:MM` within 16
bytes; description uses an explicit multiline editor (Mod+Enter or Save,
Enter inserts a newline); checklist items toggle immediately with an explicit
checked/unchecked target state. Clearing priority, energy-to-inherit and
planning dates is unsupported by the shared commands and stays disabled or
rejected inline with that reason; body edits preserve CRLF by delegating
normalization to `node.edit_body` and render unsupported existing structures
disabled with the daemon's reason.

Each field opens in the shared `editor` key-engine layer so keyboard Enter or
Mod+Enter commits, Esc cancels and restores focus to the detail/Peek trigger,
IME composition/dead keys/AltGraph and text-editing keys never dispatch
shortcuts, and selection/navigation/Peek close/popstate remain blocked while a
field edit is active (palette-over-editor focus returns to the active field
input, and palette commands such as refused edits or `:reload` keep focus
there instead of falling back to `#view-title`). A service that advertises `editing: true`, retry scope and field
methods without `node.edit_title` still fetches the retry scope and enables
those field controls while title editing reports the missing title command.
Pending or failed selects reset to the captured draft, and capture ignores
locked values. Pointer triggers, Save/Cancel buttons, checklist toggles
and the shared task shortcuts (`p`, `t`, `Shift+D`, `Shift+S`, `Shift+E`, `i`;
energy through its palette command) invoke the same preview/apply dispatcher
path. The `s` status shortcut and the detail/Peek State trigger use the same
preview/apply dispatcher, retry envelope, pending/stale/uncertain handling,
refresh-gated confirmation, history label (`Set status`) and focus/scroll
restoration on list/detail/Peek as well as board columns; explicit targets win
over another open Peek frame, unsupported/no-alternative workflow declarations
disable the trigger with a reason, missing, read-only, archived, note,
unmanaged, multi-selection and pending-edit states refuse with explicit
reasons and zero RPCs. Detail/Peek picker cancellation and stale/error paths
restore focus to the surface trigger or heading rather than an underlying row.
Pending structure, subtree, board, lifecycle, history, composer and bulk
writes block overlapping title/field/status/capture actions with named wait
reasons, and applying any mutation, undo/redo or paged reload clears stale
title/composer status banners while preserving persistent history eviction
warnings. Scheduled and deadline commands are gated independently by their
advertised `node.set_scheduled` and `node.set_deadline` methods. Every mutation captures the task ID and current `node.detail` file
revision, sends `command.preview` with no retry envelope, then applies with the
shared retry envelope; duplicate submits suppress, pending controls stay
usable/focused with `data-pending`/`aria-busy`, and `Saving…` appears after the
300 ms delay. Confirmed edits refresh the current detail/Peek model and the
list/board view where present while preserving selection, main/Peek scroll and
field or checklist focus; confirmed copy appears only after that refresh and
applied results record a session history entry (`Set priority`, `Edit labels`,
`Set scheduled date`, `Set deadline`, `Set effort`, `Set energy`, `Edit body`
or `Toggle checklist`).

Stale (`-32003`), retry-conflict, failed, uncertain/lost and acknowledged
refresh-failure outcomes use the same §2.9 Feedback copy and draft retention:
field drafts stay in the editor and vault-keyed device storage (300 ms
debounce); editors show Reload latest and Copy mine beside the field, while
checklist toggles keep no draft and show only Reload latest. An
uncertain intent never replays automatically and stays blocked until explicit
Reload or a successful reconcile, and explicit resubmit after Reload uses the
fresh revision (or reuses the original retry key for identical intent).
Checklist toggles never optimistically change `aria-checked`; stale/uncertain
toggles show the reload action and are never replayed automatically.

The IME-safe inline title editor is shared across list rows, board cards, Peek
and detail surfaces through the single-input control in `ui/inline-title.jsx`:
list rows and board cards render `InlineTitleEditor` from `ui/list-view.jsx` and
`ui/board-view.jsx`, while detail and Peek render the same Solid component
inside `ui/task-surface.jsx`. `app.mjs` moves the single `#edit-title` input
between the panel and the active inline slot. In both
editable paged targets and the editable snapshot
fallback, `e`/`node.edit_title` opens the editor on the active row, board card,
peek title or detail title; `Enter`
or `Mod+Enter` commits and `Esc` restores the authoritative title while
preserving a local draft. Before any preview or apply, title submits trim
leading/trailing whitespace using the daemon's Unicode White_Space set (edge
U+0085 is trimmed; BOM/U+FEFF is not) and reject blank, multi-line, C0/C1/DEL
control characters (`U+0000`–`U+001F`, `U+007F`–`U+009F`) or over-4096 UTF-8
byte titles inline, matching the daemon's `node.edit_title` validation rules.
Read-only snapshots, read-only paged capabilities, unmanaged nodes without an
Org ID and unsupported targets refuse without opening an editor, sending
preview/mutation RPCs, or writing bytes.

Paged rows/cards capture the file revision from the loaded `view.query` paged
view response (`workspace.files`); search results do not open the title editor.
Peek and detail capture `node.detail` model revisions. After an acknowledged
apply the editor refreshes through the same paged read paths (`view.query`,
`node.detail`, current peek frame) while preserving selection, focus, text
selection and scroll, and shows confirmed file-revision feedback only after
that refresh succeeds. On paged surfaces the confirmed copy (including the
refreshed file revision) is rendered in the visible polite success-styled
`#title-feedback` status banner in `#banner-region` (the region collapses when
every banner child is hidden); it clears on route changes, reloads, stale
transitions and new edits. The fallback panel also shows it in the visible
field status. Selection changes (row/card clicks, checkboxes,
navigation, view/layout changes, Peek close/open controls, palette
Peek actions and `popstate` route changes) are blocked while the inline editor
is open so the captured node ID cannot be retargeted; a blocked `popstate`
restores the previous URL with `history.pushState` (or the test-double
location). `Esc` is ignored while a save is pending or awaiting refresh and
cannot cancel a write that the dispatcher is still confirming. A detached
Peek/detail model invalidates and closes/replaces the editor rather than
falling back to a workspace row.

Completion/reopen uses the same dispatcher preview/apply lifecycle,
pending/acknowledged/stale/uncertain/refresh-failed outcomes and refresh-gated
confirmation; see [web complete and reopen](web-completion.md). Conflict dialogs
beyond the inline stale copy, other surfaces and bulk actions remain in their
own tickets; session undo/redo history is provided by `history.js` (see
[web session undo and redo](web-history.md)). Durable device-local drafts are
provided by `drafts.js` for paged and fallback title editors, for paged
detail/Peek field editors and for the capture composer (see
[web device-local drafts](web-drafts.md)); this module owns the request state
machine and feedback semantics shared by all surfaces.

## Request lifecycle

For a command such as `node.edit_title`:

1. **Preview.** `command.preview` is sent with
   `{ command, params }` and no retry envelope. Preview validation runs before
   apply, writes no bytes and consumes no retry key. A stale preview (`-32003`)
   enters the stale state without sending apply. If a snapshot-only service
   does not register `command.preview` (`-32601`), the dispatcher records that
   once and falls back to direct apply for that app instance.
2. **Pending.** The affected control immediately disables and carries
   `data-pending="true"` and `aria-busy="true"`; the authoritative snapshot and
   rendered rows keep the previous confirmed value. Duplicate submits for the
   same dispatch key (button, Enter or Mod-Enter) are suppressed and return
   without another RPC; if a suppressed outcome reaches `saveTitle` directly it
   preserves pending state and announces that a save is already in progress.
   After 300 ms of an unfinished attempt, the field shows `Saving…`. Timer
   hooks are injectable for deterministic tests.
3. **Apply.** The command is sent with the captured `retry_scope`, a fresh
   `retry_key`, the command parameters (including the exact captured file
   revision(s)) and optional `actor_label`.
4. **Acknowledged, awaiting refresh.** After an apply response the dispatcher
   marks the state `acknowledged` and `refreshing`, announces
   `Save accepted; refreshing the current vault…` and keeps the pending control
   disabled. It does not announce success or claim confirmation before the
   refresh completes. Only the `confirmed` phase can show success; stale,
   retry-conflict, uncertain and refresh-failed states carry
   `reloadRequired: true` until an explicit reload calls `reconcile()`, which
   marks the state reconciled, clears `reloadRequired` and re-emits the
   updated snapshot through `intent.onState` while preserving uncertain
   retry-key reuse.
5. **Confirmed refresh.** `vault.snapshot` (or a later surface's equivalent
   refresh) must complete successfully. The caller must provide a refresh
   callback; a missing callback fails closed into `refresh-failed` instead of
   confirming. Only after a successful refresh does the dispatcher emit the
   confirmed phase: the browser clears the preserved draft, shows the changed
   authoritative value and its confirmed file revision in the field status,
   announces `Saved.` politely, restores focus to the row/card and lets the new
   view speak for itself. A refresh failure is reported separately as
   acknowledged but not reflected; no `Saved` state or revision feedback is
   shown. Once the apply was acknowledged, the written title is never re-stored
   as a stale draft under the pre-save revision: deferred local draft storage is
   cleared, the editor keeps its text for an explicit Reload, and only a
   transport error marks the shell disconnected. Non-transport refresh RPC
   failures stay connected with `Connected — reload failed` while the stale
   banner still requires Reload. An HTTP 401 during the refresh remains
   `Disconnected: authentication required` with the re-authentication gate
   visible instead of reporting a connected reload failure.

A preview that reports `changed: false` skips apply, still refreshes, and
confirms as `No change` rather than claiming a write. It clears any reconciled
retry-key entry for that intent before confirming so a later explicit change
gets a fresh key.

## Stale and lost replies

- **Stale (`-32003`)** covers both preview and apply races, including another
  tab writing after a relaxed preview. The draft stays in the field and session
  draft map, the editor stays open, selection/focus is preserved, the stale
  banner remains role `alert`, the existing status reports the conflict, and
  the field shows `This file changed. Your draft is here.`.
  No automatic replay or reload occurs. The inline editor keeps its draft text
  and offers **Reload latest** (and **Copy mine**); explicit Reload
  (`vault.reload`) refreshes the snapshot, preserves the dirty draft, focus and
  text selection, clears the stale gate and allows an explicit resubmit
  against the new revision with a fresh key.
- **Retry conflict (`-32004`)** is a permanent refusal until the user reloads
  and starts a new intent; the draft is preserved.
- **Uncertain outcome** covers transport loss during apply and `-32006`,
  `-32007`/`-32008` outcomes that may have executed. The field shows `We
  couldn’t confirm the save. Check the file before trying again.`, keeps the
  last readable view and draft, does not optimistically update the snapshot and
  blocks resubmit until an explicit Reload or a successful fallback Connect
  refresh reconciles the view. A blocked dispatch is never silent: `saveTitle`
  restores the stale/uncertain feedback and assertive announcement. Automatic
  reconnect/poll probes send only `system.ping`/revision reads and zero
  mutations; timers never replay.
- After explicit Reload (or a successful fallback Connect refresh), a
  reconciled uncertain intent is unlocked. If the user explicitly resubmits
  identical command parameters, the dispatcher reuses the original retry key
  as RPC-6 requires; a different intent gets a fresh key. An explicit resubmit
  whose preview shows the lost write already landed becomes a confirmed no-op
  without a second apply, and its reconciled retry-key entry is cleared.

## Draft preservation

Dirty title input is kept in session memory and, when browser storage is
available, in the vault-keyed device-local draft store from `drafts.js`
(300 ms debounce, base revisions and seven-day default expiry). Drafts are
preserved across snapshot refresh and failed/retried Reload; the snapshot
refresh never overwrites a dirty draft with a different authoritative title.
Confirmed refresh removes the draft. If a refresh makes the authoritative
title equal a stored draft, the stored draft entry is removed too so a later
edit does not report a non-dirty ghost draft as recovered. Only draft records
are persisted to browser storage; this module writes no token, vault snapshot
or optimistic second vault state.

## Verification

```sh
node --check crates/daemon/web/dispatcher.js
node --test crates/daemon/web/dispatcher.test.js
node --test crates/daemon/web/web-feedback.test.js
node --test crates/daemon/web/web-title-editor.test.js
cargo test -p exponential-cli --test web_coordination --locked
```

`dispatcher.test.js` covers the generic state machine: delayed preview and
apply, 300 ms Saving timing, duplicate suppression, preview-before-apply,
refresh-gated confirmation, missing or failed refresh refusal without replay,
unchanged preview no-op clearing a reconciled retry key, stale reload
requirement and fresh retry keys, uncertain lock/reconcile with re-emitted
state, reconciled `reloadRequired` clearing for stale, retry-conflict and
refresh-failed without replay, retry-key reuse only for identical intent and
`-32601` preview fallback.

`web-feedback.test.js` drives `createApp` with a deterministic DOM, clock and
delayed transport:

- preview ordering, immediate pending attributes, exact `Saving…` timing,
  delayed apply and held refresh with `Save accepted; refreshing…` (never
  `Save confirmed`/`Saved`) and no optimistic view update before refresh;
- repeated button and keyboard Enter/Mod-Enter submits with held gates sending
  exactly one preview and one apply while keeping pending/`aria-busy` state;
- two tabs sharing a vault where stale preview preserves the draft, sends zero
  apply, announces the exact stale copy assertively and requires explicit
  Reload before resubmit;
- two tabs where a delayed apply races another tab’s write, returns stale,
  keeps the draft and never replays;
- a lost reply after the write and a transport failure before the write,
  preserving the draft, showing/announcing the exact uncertain copy, sending
  zero mutations on reconnect, clearing a ghost draft when the refreshed title
  matches it, reconciling on explicit Reload, blocked/suppressed visible
  feedback, successful fallback Connect reconciliation and (for the pre-write
  failure) reusing the retry key only on explicit resubmit;
- an acknowledged apply whose refresh fails, keeping the written value out of
  stale drafts, claiming no success, offering Reload, recording the history
  entry once and sending zero writes on reconnect, reload or later resubmit.

`web-title-editor.test.js` drives the inline DOM editor on paged and fallback
list rows, board cards, real peek and detail targets with deterministic DOM,
clock, gates, storage and clipboard fixtures, covering IME composition, dead
keys, AltGraph and text-editing key suppression; Enter/Mod-Enter
preview-before-apply with the captured view/detail revision and fresh retry
keys; delayed `Saving…` and duplicate suppression; refresh-gated confirmation
and revision feedback; paged `view.query`/`node.detail` refresh with focus,
selection, text selection and scroll preservation; Esc restore with local
draft retention; stale draft retention plus Reload latest/Copy mine and
refreshed-revision resubmit on both paged and fallback targets; selection
clicks/checkbox blocking during edits; Peek close/scrim/Open/toolbar/
`peek.close` blocking during Peek edits; blocked `popstate` route changes with
previous-URL restoration for detail and Peek edits; pending/awaiting-refresh
Esc suppression; focus retention after failed preview through emulated browser
blur-on-disable; title trim/control validation before dispatch; paged draft
hydration/recovery, off-view verification and stale rejection; acknowledged
refresh-failed draft clearing plus non-transport vs transport disconnect
classification; inline editor single draft sync and palette cleanup removing
the editor layer by kind; visible paged revision feedback in `#title-feedback`
after refresh; read-only refresh closing the live editor and direct commit
refusal; read-only and no-ID refusals; peek/detail surface primitives; and
zero preview/mutation calls on read-only paged rows, cards, peek and detail.

`web-workspace.test.js` additionally asserts that paged S1 edit attempts and
Reload send zero `command.preview` and `node.edit_title` RPCs. The Rust
`web_coordination` integration test
`web_title_edit_preview_and_apply_preserve_surrounding_vault_bytes` verifies
preview without writes, exact temp-vault byte diffs preserving CRLF, Unicode,
drawers, unsupported blocks, comments, tables and child tasks, retry replay and
stale revision refusal.

`fields.test.js` covers shared field validation/date normalization and the
energy command capability. `web-fields.test.js` drives `createApp` with the
deterministic DOM, clock, gates, storage and field fixture server on detail and
Peek, covering priority, inherited/local tags, scheduled/deadline dates, effort,
energy, multiline Mod+Enter body edits with discarded/recovered drafts and
unsupported-body reasons, checklist toggles, exact preview/apply payloads,
300 ms `Saving…`, duplicate suppression, detail/Peek/list scroll and focus
preservation, history labels, stale draft retention plus explicit Reload and
revision-checked reapply, lost-reply uncertain reconciliation through a
preview no-op with no second apply, inline validation, pointer/keyboard cancel
and IME/composition suppression, debounced device-local field drafts and
read-only/missing-capability/file-level disabled reasons with zero RPCs, empty
Peek description editing without Show more, palette-over-field-editor focus/Esc,
field-editor popstate blocking, field-capable service without
`node.edit_title`, independent scheduled/deadline method gating, aria-describedby
reason links and pending/failed select reset. Focused `crates/org/tests/edit.rs`
tests cover `body_text` spans, CRLF, trailing blank-line trimming, metadata
exclusion and structural/file-level refusals. The
Rust `field_commands_preserve_crlf_drawers_and_undo_exact_bytes` temp-vault test
drives the RPC command surface through preview/apply for every field, checking
exact CRLF bytes, drawer lines, sibling tasks, stale refusal and undo;
`node_detail_exposes_editable_body_tag_origins_and_checklist_offsets` checks the
read response consumed by the editors.

All tests use temporary in-memory fixtures, never `TODO.org` or a personal
vault.

## Limitations

- Title editing is enabled when the service advertises `editing: true` with
  `node.edit_title` and `mutations.retry_scope`; detail and Peek field editing
  is enabled per advertised field method with the same editing capability and
  retry scope, capture and managed create additionally require
  `inbox.capture`/`node.create` (see [web capture](web-capture.md)),
  complete/reopen additionally require `node.complete` and `node.reopen` (see
  [web complete and reopen](web-completion.md)), board moves require
  `node.set_workflow_state`/`node.set_rank` (see [web board moves](web-board.md)),
  in-file structure edits use their advertised shared commands, and paged
  selection bulk field/state/archive/delete previews and `batch.apply` use this
  dispatcher as documented in [web bulk selection](web-bulk.md). Other paged
  mutations, conflict dialogs, multi-card board moves and move/complete bulk
  actions remain disabled/read-only until later tickets. A paged
  service without editing capabilities and an unmanaged/no-ID target refuse
  without writes. Durable 7-day drafts live in `drafts.js` for paged and
  fallback title editors, paged detail/Peek field editors and the capture
  composer, and are documented in
  [web device-local drafts](web-drafts.md); session undo/redo history lives in
  `history.js` and is documented in [web session undo and redo](web-history.md).
- Priority clearing, removing `EXP_ENERGY` to inherit, clearing planning dates
  and editing bodies with drawers, logbooks, links or relationships remain
  unsupported by the shared RPC-6 commands and are disabled or rejected with
  explicit reasons.
- Node DOM tests prove structure, copy, request ordering, IME/dead-key/AltGraph
  suppression and state transitions with synthetic events. The served-build
  Chrome headless run in
  [web browser verification](web-browser-verification.md) adds browser-level
  clipboard allow/deny fallback, synthetic composition, multi-tab stale and
  reserved-shortcut evidence; native browser transport loss, real OS IME
  composition across locales, VoiceOver announcements and Safari/Gecko behavior
  remain unverified platform checks.
