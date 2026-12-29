# Web board moves

The paged web workspace and the snapshot fallback move board cards between
states and manual rank slots through shared validated commands:

- `node.set_workflow_state` replaces the headline keyword when the destination
  column maps to a different declared state.
- `node.set_rank` writes `:EXP_RANK:` for the destination manual slot.
- Cross-state moves and rank normalization use one `batch.apply` with every
  command carrying the captured source file revision; a single `node.set_rank`
  or `node.set_workflow_state` uses that command directly.

The built-in Board layout renders through the Solid `ui/board-view.jsx` view
with shell-owned `#view`; cards keep stable vault + Org ID (or source
revision-bound unmanaged) identity across refreshes, and drag target, pending
and selection state travel through the workspace view model rather than DOM
patches. Every input shares the same target and preview planner in
`workspace.js`:

- **Keyboard**: `Shift+H` / `Shift+L` move the selected card to the previous or
  next visible column and append it at the bottom of that column; `Shift+J` /
  `Shift+K` reorder within the manual column; `s` opens a focus-trapped status
  picker of declared workflow states. `j/k` and `h/l` still only move
  selection. On list, detail and Peek surfaces (where there is no board column
  to rank into), `s` and the detail/Peek State property trigger open the same
  focus-trapped declared-state picker and apply one shared
  `node.set_workflow_state` preview/apply through the command dispatcher,
  recording history and restoring row or detail/Peek trigger/heading focus
  without a rank batch; explicit detail targets win even while another Peek
  frame is open, and unsupported or no-alternative workflows keep the trigger
  disabled with a reason. The board-only reorder keys retain their column
  checks.
- **Palette**: **Set status**, **Reorder into previous/next column** and
  **Reorder active task** open the same pickers or run the same moves. The
  reorder picker offers top and bottom positions in the current column.
- **Pointer drag**: dragging a card starts after an exact 4 px threshold,
  keeps the source slot height (`data-slot-height`), lifts the card with
  `data-dragging`, highlights the destination column with
  `data-drop-target="true"` and moves the 2 px `.exp-drop-indicator` between
  the stable neighbors (including empty columns). Touch/pen pointers with
  `pointerType: "touch"` require a 300 ms stationary long-press before drag
  starts and cancel that timer on movement; mouse/pen drags use the 4 px
  threshold. Hovering announces the target column and destination position.
  A stale poll during an active drag cancels it immediately. `Esc` /
  `drag.cancel` clears the target and indicator, leaves vault bytes and order
  untouched, restores focus and suppresses only the immediate post-drag click.
  Dropping on the current slot is a no-op with no preview, write or history
  entry. Read-only, unmanaged and multi-selected cards cannot start a drag.

## Columns, workflows and ranks

Board columns come from the shared `view.query` board evaluator. Custom
workflow files produce their declared keyword columns, including empty columns,
in vault path order; standard workflows keep the shared evaluator's category
columns (`TO DO`, `IN PROGRESS`, `WAITING`, `COMPLETE`). Move targets validate
against the card file's declared workflow states. Snapshot, view and file
metadata now also expose `terminal_states` alongside `active_states` and
`workflow_supported`, so custom workflows and empty terminal columns are known
without a detail read. Moving a card into a keyword not declared by that card's
file is refused locally with the file's valid states and zero RPCs.

`view.query` accepts an additive `layout: "board"` hint for ad-hoc/filtered
board queries, evaluates the shared Board column evaluator, and includes
vault-wide file workflow metadata (including empty files and zero-result
queries) so custom/empty declared columns survive filtering and mixed standard
and custom workflows never fall back to four standard columns from empty
metadata. The browser also merges loaded workflow metadata across responses and
regroups legacy flat board responses into declared workflow columns (or
standard category columns only when non-empty standard workflow metadata is
present). Rank placement uses only the visible neighbors; hidden cards are
never rewritten. Ranks are 1–64 ASCII
alphanumeric bytes sorted bytewise. A move generates a rank strictly between
the destination neighbors, or before/after the first/last card. When neighbors
have equal ranks, invalid ranks, or no representable gap, the whole affected
column is normalized deterministically (`001024`, `002048`, …) in the same
previewed batch and only `EXP_RANK` lines change. Normalization is refused when
the view is filtered or incomplete because hidden column members cannot be
safely rewritten; a cross-column move then falls back to a state-only change
when valid. Non-manual ordering disables rank changes with an explanation,
while cross-column state-only moves remain available. Multi-card board moves
are refused for keyboard, palette and drag on state picker, rank/column
commands and pointer-down with zero RPCs or writes instead of moving a subset
silently.

## Preview, feedback and history

Cross-state batches have no `batch.preview` RPC (RPC-6 does not supply one), so
the shared dispatcher previews each command through `command.preview` before
sending one `batch.apply`; any stale preview aborts before apply. Batches that
are rejected with `-32003` after preview (for example a race) are treated as
stale refusals, never as success. All moves capture the source file revision
and fail closed on stale, retry-conflict, read-only, missing retry scope or
unmanaged targets with zero writes.

The affected card is marked `data-pending="true"` / `aria-busy="true"` with
an out-of-flow absolutely positioned overlay showing **Moving…** immediately
and **Saving…** after 300 ms, so card and following-card geometry do not shift;
duplicate submits are suppressed and the previous authoritative board remains
visible until refresh. The `data-draggable` affordance targets the
`.exp-board-card` button matched by the grab cursor CSS. After confirmation the
authoritative board view reloads, selection and focus follow the moved card by
ID (or the surviving neighbor with one single “Moved out of this view.”
announcement when a filter no longer includes it), the result is announced and
shown in the banner, and a toast offers one-step Undo. History
records one entry per applied move or normalization batch (with aggregated
before/after file revisions); Undo/Redo restore exact bytes and column order
when revisions match. Uncertain/lost replies keep the last readable board and
selection, show “We couldn’t confirm the move. Check the file before trying
again.”, block replay until explicit Reload reconciliation and never
auto-retry. An acknowledged move whose refresh fails offers Reload without
claiming success or replaying the write; the same shared dispatcher transition
rules cover row state-picker changes through `node.set_workflow_state`.

## Verification

```sh
node --check crates/daemon/web/app.mjs
node --test crates/daemon/web/web-board.test.js
node --test crates/daemon/web/workspace.test.js
nix develop -c cargo test -p exponential-daemon --test commands --locked board_moves_preserve_exact_bytes_ranks_empty_columns_fresh_order_and_undo
```

`web-board.test.js` covers keyboard state+rank batch preview/apply/refresh,
previous-column movement, palette top/bottom reorder, focus/undo/redo,
equal-rank normalization limited to the column, empty columns, custom workflow
refusal, filtered neighbors and flat-response regrouping, zero-result custom
columns, filtered move-out single announcement and neighbor focus, stale
preview, batch-stale rejection, stale-during-drag cancellation, read-only S1,
unmanaged and multi-selection zero-RPC refusals, exact 4 px threshold,
drop-on-current-slot no-op, pointer drop into empty columns, 300 ms touch
long-press start/cancel, slot height/drop indicator/Esc cancellation/click
suppression, `data-draggable` CSS targeting, absolutely positioned pending
overlay geometry, Moving/Saving timing, duplicate suppression, stale selection
preservation, uncertain pre-write Reload plus retry-key reuse, lost-reply
Reload with no replay, failed-refresh reload without replay and uncertain
blocked replay, plus row workflow delayed-apply duplicate suppression,
dropped-response retry-key reuse and failed-refresh reload. `workspace.test.js` covers rank bounds/gaps, the pure
planner, zero/mixed custom file regrouping and legacy `active_states`-only
metadata fallback. The Rust temp-vault test covers exact
CRLF/Unicode/comment bytes, multi-file equal-rank normalization, declared
empty columns, filtered-neighbor rank placement without rewriting hidden
duplicates, stale refusal, fresh index/board order and undo; `web_read` covers
`terminal_states` in snapshot/detail metadata and board-layout queries with
vault-wide metadata for filtered, mixed and zero-result views.

`web_journey.rs` also exercises the real Rust HTTP temp vault journey including
list/detail state picker, move, complete, reopen, duplicate, delete, undo/redo
and a stale second tab with exact bytes. Non-board state changes share the
same validated workflow command and capability gating as board state moves;
cross-file moves still remain VIM-13.

### Headless Chrome browser verification

`crates/daemon/web/board_browser.mjs` is the repeatable opt-in browser check for
VIEW-7. It writes a temporary vault copy, creates private `0700` coordination
directories outside it, spawns the served release build with
`cargo run --release --locked -p exponential-daemon --example web -- --vault TMP --lock-dir COORD`
(or read-only without `--lock-dir`), parses the printed URL and token, and
drives an isolated headless Chrome through CDP with real
`Input.dispatchKeyEvent` and `Input.dispatchMouseEvent` input and an ephemeral
temporary profile. It never opens a host browser profile or reads a personal
vault, and removes the temporary root and browser profile on exit. Run it from
the repository root:

```sh
nix develop -c node crates/daemon/web/board_browser.mjs
```

Optional flags are `--chrome PATH` (or `CHROME_PATH`), `--web-bin PATH`,
`--exp-bin PATH`, `--keep` and `--verbose`; the script prints a JSON report and
exits non-zero on any failed assertion or unconfirmed cleanup. It resolves
`target/release/exp` when built, otherwise falls back to
`cargo run --release --locked --bin exp --`. `--keep` retains the temporary
vault root and `--verbose` logs its path; the ephemeral Chrome profile is
always removed. The script checks post-cleanup existence instead of assuming
removal, and `board_browser.test.mjs` covers CDP command timeouts and
cleanup/failure reporting.

Recorded run, 2026-12-29, macOS 27.3 (26C62) arm64, rustc 1.99.1, Node
v24.22.3, isolated headless Chrome
`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`
(`Chrome/159.0.8154.113`, revision `@d5259508ce2741a8a95a777bc5322901f84ffbf2`,
`HeadlessChrome/159.0.0.0` UA), ephemeral temp profile removed. The served
release command printed `Editing: revision-checked title edits enabled` for the
editing runs and `Editing: read-only (pass --lock-dir PATH to enable title
edits)` for the read-only run; all coordination directories were `0700`. The
browser made 131 requests, all loopback, with zero console errors or page
exceptions and 69 JSON-RPC calls.

The fixture used two temporary Org files with `#+TODO: OPEN WORK | SHIPPED`:
`a.org` (CRLF, Unicode `café ☕`, comment, `:OWNER:` property and IDs `alpha`,
`beta`, `gamma`, `delta`) and `b.org` (LF, IDs `echo`, `foxtrot`). A disposable
SQLite index built with `exp index rebuild` reported 2 files and 6 nodes before
the moves. Every move asserted exact after bytes, byte-minimal changed lines
(only the headline keyword and/or `:EXP_RANK:` lines), preserved IDs and line
endings, the byte-identical untouched file, focus following the card, and the
resulting board columns:

| Check | Input and RPCs | Exact intended byte change | Board result |
| --- | --- | --- | --- |
| `keyboard_shift_l_state_and_rank` | Select `Alpha`, `Shift+L`; `command.preview` ×2 then `batch.apply` | `a.org`: `* OPEN Alpha` → `* WORK Alpha`; `:EXP_RANK: A` → `O` | `Alpha` appended to `WORK`; focus follows it there; `b.org` unchanged |
| `keyboard_shift_k_reorder_up` | `Shift+K`; `command.preview` then `node.set_rank` | `a.org`: `:EXP_RANK: O` → `MV` | `WORK`: `Delta`, `Alpha`, `Foxtrot` |
| `keyboard_shift_j_reorder_down` | `Shift+J`; `command.preview` then `node.set_rank` | `a.org`: `:EXP_RANK: MV` → `O` | `WORK`: `Delta`, `Foxtrot`, `Alpha` |
| `keyboard_shift_h_previous_column` | Select `Foxtrot`, `Shift+H`; `command.preview` ×2 then `batch.apply` | `b.org`: `* WORK Foxtrot` → `* OPEN Foxtrot`; `:EXP_RANK: N` → `F` | `Foxtrot` appended to `OPEN`; focus follows it there; `a.org` unchanged |
| `keyboard_state_picker_work` | Select `Beta`, `s`; picker options `OPEN (current)`, `WORK`, `SHIPPED`, `ArrowDown`, `Enter`; `command.preview` ×2 then `batch.apply` | `a.org`: `* OPEN Beta` → `* WORK Beta`; `:EXP_RANK: B` → `P` | `Beta` appended to `WORK`; focus follows it there |
| `pointer_drag_threshold` | CDP mouse press + 3 px move on `Gamma`, release | None | Zero `data-dragging`, drop targets or visible indicators, zero mutation RPCs, bytes unchanged |
| `pointer_drag_slot_between_neighbors` | CDP mouse drag `Gamma` over lower half of `Delta` in `WORK`; `command.preview` ×2 then `batch.apply` on release | `a.org`: `* OPEN Gamma` → `* WORK Gamma`; `:EXP_RANK: C` → `N` | During drag `data-dragging="true"`, `data-slot-height="88"`, `WORK` `data-drop-target="true"`, insertion index 1, visible indicator `WORK`/1 and announcement `Drop to move “Gamma” to WORK, between “Delta” and “Alpha”. Updates state and rank.`; bytes stayed unchanged until drop; after drop no drag indicators remain, route stays `/board` with no detail page, focus follows `Gamma` into `WORK` |
| `pointer_drag_empty_column` | CDP mouse drag `Echo` to empty `SHIPPED` column; `command.preview` ×2 then `batch.apply` on release | `b.org`: `* OPEN Echo` → `* SHIPPED Echo`; `:EXP_RANK: E` → `V` | During drag source dragging/slot height 88, `SHIPPED` drop target/insertion index 0, visible indicator `SHIPPED`/0 over the `No tasks` placeholder; release appends `Echo` to `SHIPPED`, focus follows it there |

Final board after the moves was `OPEN`: `Foxtrot`; `WORK`: `Delta`, `Gamma`,
`Alpha`, `Beta`; `SHIPPED`: `Echo`. All six IDs remained present in original
order and both files preserved their line-ending style. Final bytes were
`a.org` 402 bytes (SHA-256
`6a7ca75f779d1d24eb9e56db4e0ccfe06817dd5e40e646c5981f67e53e1c1310`) and
`b.org` 166 bytes (SHA-256
`047d806b5297ec0314b953d25d1be0a024c1a62a4e337060fb4e606ec5889da2`).

- **Outline:** clicking the Outline tab rendered all six `.exp-task-row`
  rows by ID with updated state metadata (`alpha · WORK · a.org:4`, `beta ·
  WORK · a.org:11`, `gamma · WORK · a.org:17`, `delta · WORK · a.org:22`,
  `echo · SHIPPED · b.org:3`, `foxtrot · OPEN · b.org:8`), with only a
  read-only `view.query` RPC and unchanged bytes; returning to Board restored
  the same final order.
- **Undo/redo:** `Mod+Z` sent `history.undo`, restored the exact pre-`Echo`
  `b.org` bytes and board (`SHIPPED` empty, `OPEN` holding `Echo` and
  `Foxtrot`) with banner `Undid Move task.`; `Mod+Shift+Z` sent
  `history.redo`, restored the exact final bytes/board with banner
  `Redid Move task.`
- **Delete index and fresh scan:** after the moves the disposable SQLite index
  and sidecars were deleted; `exp query 'kind:task archived:false' --vault TMP --json`
  (fresh in-memory scan) returned all 6 tasks with the expected titles, states,
  ranks and IDs; `exp index rebuild` recreated a 2-file/6-node index without
  changing vault bytes. A fresh served release process with a new `0700`
  coordination directory plus a fresh browser connect and direct `view.query`
  returned the identical `OPEN`/`WORK`/`SHIPPED` order and IDs with bytes
  unchanged.
- **Stale refusal:** after a board load and an external append to the temp
  vault (timed immediately after a status poll), keyboard `Shift+L` sent only
  `command.preview` (server revision-conflict path), showed `Move refused; this
  file changed. Reload before editing. Nothing was changed.` in the stale and
  lifecycle banners with status `Connected — stale board move`, sent zero write
  RPCs and left the external bytes intact. After Reload latest and a second
  external edit, CDP pointer drag showed `dragging: 1`, `dropTargets: 1` while
  active, then the same preview-only stale refusal on release with zero writes
  and external bytes intact.
- **Read-only refusal:** served without `--lock-dir` (`editing: false`,
  capabilities without `node.set_workflow_state`, `node.set_rank` or
  `batch.apply`), cards exposed `data-draggable="false"`. Keyboard `Shift+L`
  announced `Vault is read-only.`, pointer drag started no drag/targets or
  indicators, and `s` opened no picker; all sent zero mutation RPCs and left
  both files byte-identical.

**Unverified platform checks:** Safari/WebKit 27.3 is installed on this host
but was not automated because this verification was constrained to isolated
headless Chromium CDP; Firefox/Gecko, other Chromium versions and Linux
browsers were not tested. Physical mouse/trackpad, touch/pen pointer hardware,
300 ms touch long-press behavior, native pointer capture outside headless
Chrome, real IME composition/dead keys/AltGraph, VoiceOver or other macOS
screen-reader announcements, and mobile/Android device browsers remain
unverified.

## Limitations

VIEW-2 owns configurable advanced column behaviour: hidden/collapsed default
columns (`INBOX`, `CANCELLED`), WIP limits, column widths, persisted ordering
preferences and device-local column configuration. The standard category board
labels come from the existing shared evaluator rather than exact per-keyword
columns. Terminal drops use `node.set_workflow_state` (and rank) through the
state/rank command contract, not repeat-aware `node.complete`, so repeater
advancement/logging on terminal drops and cross-column non-state grouping moves
remain follow-up work. Touch long-press drag is implemented for
`pointerType: "touch"` with a 300 ms timer and covered by deterministic DOM
tests; VIEW-7 verifies keyboard and mouse pointer moves in isolated headless
Chrome 159 CDP, while real-device touch/pen, physical display-rate pointer
capture, Safari/WebKit, Gecko, screen-reader announcements and IME locales
remain platform verification.
