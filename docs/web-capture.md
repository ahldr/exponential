# Web capture and new task composer

`crates/daemon/web/composer.js` holds the pure capture helpers and validation used by the bundled shell's `c` and sidebar **New task** composer. The composer is a keyboard-first modal `role="dialog"` in `#modal-root` backed by the shared command dispatcher, device-local draft store and session history. It never writes vault files optimistically or keeps a second vault copy.

## Entry, destination and mode

`c` (global Normal mode), the sidebar **New task** button and the palette **New task** command open the composer through the same `node.create` command. Opening it focuses Title immediately, traps focus inside the dialog, and captures the interrupted view's active target so closing or confirming returns focus to the invoking view without changing its route or filter. Secondary fields stay folded behind **More fields** until requested.

The destination is the device-local `capture.inbox_file` preference (default `inbox.org`), persisted in `exponential.web.capture.<normalized-vault>` as `{ "inbox_file": "<vault-relative path>" }`. It must name an existing discovered Org file. In paged mode the composer reads `vault.snapshot` to obtain all discovered files and their `capture_state`/`active_states` metadata; the daemon's `vault.snapshot` and `view.query` file records expose `capture_state` (`INBOX`/`TODO`/null) and `active_states` derived from the parsed workflow. Older or minimal snapshots fall back to inferring the state from nodes in the path. When the preferred file is missing the composer prompts for another existing file rather than creating a file or header during this slice.

The footer previews the exact destination and resulting keyword before submit:

- Quick capture shows `Destination: <path> · Goes to INBOX` or `Goes to TODO` when intake is bypassed (default workflow or a file declaring active `TODO` without active `INBOX`). Unquick capture appends one unmanaged `* INBOX <title>` or `* TODO <title>` headline with no `ID`, drawer, timestamp or properties, matching `crates/cli/src/capture.rs`. A destination with no active `INBOX`/`TODO` workflow cannot be used.
- Setting **State** or **Priority** switches the mode to managed create. The preview shows `Managed task · Destination: <path> · Goes to <state> · fresh UUIDv7 ID`. Managed create generates one canonical lowercase UUIDv7 client-side when first submitting, keeps that ID across explicit retries of the same intent, and submits `node.create`. `node.create` now accepts an optional `priority` (`high`/`medium`/`low`), inserting `[#A]`/`[#B]`/`[#C]` before the title and the fixed-order `ID`/`EXP_TYPE: task` drawer. State defaults to the destination's capture keyword when only Priority is set and must be a declared active state otherwise.
- After a confirmed capture/create, **Review in Triage** is offered only when the resulting keyword is `INBOX`. A managed task created by confirmed ID outside the current view offers **Open task**; an unmanaged task outside the view offers **Open List** and never guesses an ID.

## Submit, feedback, drafts and history

Submit uses `Mod+Enter` (and Enter in the Title field); IME composition, `keyCode 229`, dead keys and AltGraph never submit or send RPCs. Title validation trims Unicode outer whitespace, rejects blank, CR/LF, C0/C1/DEL controls, >4096 UTF-8 bytes, leading `*` and titles interpreted as Org metadata before any RPC. Empty titles, missing/invalid destinations and undeclared states never call preview or mutation RPCs.

Quick capture submits `inbox.capture` with `{ path, title, expected_revisions: { [path]: revision } }`; managed create submits `node.create` with `{ path, state, title, expected_revisions, id, priority? }`. Both go through `dispatcher.js`: `command.preview` runs before apply with no retry envelope (except direct-apply fallback on `-32601`), duplicate submits are suppressed while pending, the primary control is pending/`aria-busy` immediately and shows `Saving…` after 300 ms, `Save accepted; refreshing the current vault…` follows acknowledgement, and success/draft clearing happens only after the authoritative route refresh (`view.query`/`node.detail`/peek on paged routes, `vault.snapshot` in fallback). A confirmed write records one session history entry so `Mod-Z`, the topbar Undo button and `:undo` restore exact bytes through the daemon history.

Dirty content is persisted after a 300 ms debounce in `drafts.js` as a device-local `capture:new:capture` record with the destination revision as `base_revisions` and destination/state/priority in `fields` (never tokens or vault snapshots). Explicit submit and **Save draft** flush before dismissal. A dirty close (`Esc` or Close/scrim) offers **Save draft**, **Discard** and **Continue editing**. On interruption or restart the composer shows **Resume draft** with the destination and age while keeping a fresh blank capture available; typing a fresh title never swaps in the old draft. The sidebar Drafts list also offers explicit **Resume draft** for current capture drafts. Stale capture drafts show Compare/Copy text/Discard and are never auto-applied.

- Stale preview/apply (`-32003`) keeps all composer fields and the draft, shows `This file changed. Your draft is here.` with **Reload latest** and **Copy text**, sends zero apply, and requires an explicit reload and resubmit against the refreshed revision.
- Retry conflict (`-32004`) preserves the draft and blocks submit until reload.
- Lost replies/transport uncertainty (`-32007`/`-32006`/disconnect) keep the composer, draft and last readable view, show `We couldn’t confirm the save. Check the file before trying again.`, block automatic replay and send zero mutations on reconnect. After explicit reload the possible match is shown as `Possible match: <path>:<line>` (or by confirmed ID); an explicit resubmit previews an already-applied capture as unchanged and performs no second write. Pre-write failures reuse the original RPC-6 retry key on identical explicit resubmit.
- A read-only/paged S1 service without editing capability, a service without the required capture/create methods, or a snapshot with `editing: false` disables **New task** and refuses `c`/palette composer opening with a readable reason and zero preview/mutation RPCs.

## Tests

```sh
node --check crates/daemon/web/composer.js
node --test crates/daemon/web/composer.test.js
node --test crates/daemon/web/web-capture.test.js
nix develop -c cargo test -p exponential-daemon --test commands --locked create_command_accepts_optional_priority_and_records_undo
nix develop -c cargo test -p exponential-cli --test web_coordination --locked web_inbox_capture_matches_cli_bytes_and_undo_restores
```

`web-capture.test.js` drives the real app with deterministic DOM, clock, transport gates, shared storage and two tabs, covering focus/destination preview, folded fields, quick and managed paths, empty/IME validation, 300 ms draft debounce and explicit resume, stale target and reload/resubmit, lost reply possible-match/no duplicate, pre-write retry-key reuse, history undo, read-only refusal and TODO intake bypass. The Rust `web_inbox_capture_matches_cli_bytes_and_undo_restores` test compares CLI `exp capture` and web `inbox.capture` bytes on identical temporary CRLF fixtures, asserts one unmanaged append without ID/drawer and verifies exact undo/redo restoration.

## Limits

Only State and Priority structured fields are wired in this composer; Project/Milestone/Labels/dates/effort/recurrence/templates and missing-file creation or workflow header insertion remain follow-up work, and VIM-10 owns relative sibling/sub-task insertion through the shared composer surface. Real-browser IME locales, native focus/screen-reader behavior and cross-browser storage/transport behavior remain platform verification rather than claimed by the Node DOM harness.
