# Shared web command feedback

`crates/daemon/web/dispatcher.js` is the shared browser command dispatcher
for revision-checked writes. It implements the §2.9 Feedback lifecycle over
the RPC-6 command surface and is wired to the existing title submit path in the
legacy snapshot fallback. The S1 paged workspace remains read-only: it never
calls the dispatcher or sends mutation/preview RPCs.

Field UI beyond the existing title panel (inline row editing, conflict
dialogs, copy-mine controls) and undo history remain in their own tickets
(VIM-3 and VIM-8). Durable device-local drafts for the title panel are now
provided by `drafts.js` (see [web device-local drafts](web-drafts.md)); this
module owns the request state machine and feedback semantics shared by later
surfaces.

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
   announces `Save accepted; refreshing the current vault…` and keeps the
   pending control disabled. It does not announce success or claim confirmation
   before the refresh completes.
5. **Confirmed refresh.** `vault.snapshot` (or a later surface's equivalent
   refresh) must complete successfully. The caller must provide a refresh
   callback; a missing callback fails closed into `refresh-failed` instead of
   confirming. Only after a successful refresh does the dispatcher emit the
   confirmed phase: the browser clears the preserved draft, shows the changed
   authoritative value, announces `Saved.` politely and lets the new view speak
   for itself. A refresh failure is reported separately as acknowledged but
   not reflected; the draft is preserved and no `Saved` state is shown.

A preview that reports `changed: false` skips apply, still refreshes, and
confirms as `No change` rather than claiming a write. It clears any reconciled
retry-key entry for that intent before confirming so a later explicit change
gets a fresh key.

## Stale and lost replies

- **Stale (`-32003`)** covers both preview and apply races, including another
  tab writing after a relaxed preview. The draft stays in the field and session
  draft map, the stale banner remains role `alert`, the existing status reports
  the conflict, and the field shows `This file changed. Your draft is here.`.
  No automatic replay or reload occurs. Explicit Reload (`vault.reload`)
  refreshes the snapshot, preserves the dirty draft, clears the stale gate and
  allows an explicit resubmit against the new revision with a fresh key.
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
```

`dispatcher.test.js` covers the generic state machine: delayed preview, 300 ms
Saving timing, duplicate suppression, preview-before-apply, refresh-gated
confirmation, missing-refresh refusal, unchanged preview no-op clearing a
reconciled retry key, uncertain lock/reconcile, retry-key reuse only for
identical intent and `-32601` preview fallback.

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
  failure) reusing the retry key only on explicit resubmit.

`web-workspace.test.js` additionally asserts that paged S1 edit attempts and
Reload send zero `command.preview` and `node.edit_title` RPCs.

All tests use temporary in-memory fixtures, never `TODO.org` or a personal
vault.

## Limitations

- Only the existing legacy fallback title panel is wired; field UI, inline
  editors, conflict dialogs and Copy mine remain VIM-3 work. Durable 7-day
  drafts live in `drafts.js` and are documented in
  [web device-local drafts](web-drafts.md); undo affordance and history remain
  VIM-8.
- The S1 paged workspace stays read-only and does not expose this dispatcher.
- Node DOM tests prove structure, copy, request ordering and state transitions.
  Native browser transport loss, real IME, screen-reader announcements and
  cross-browser platform behavior remain manual verification.
