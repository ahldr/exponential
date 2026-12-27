# Web board moves

The paged web workspace and the snapshot fallback move board cards between
states and manual rank slots through shared validated commands:

- `node.set_workflow_state` replaces the headline keyword when the destination
  column maps to a different declared state.
- `node.set_rank` writes `:EXP_RANK:` for the destination manual slot.
- Cross-state moves and rank normalization use one `batch.apply` with every
  command carrying the captured source file revision; a single `node.set_rank`
  or `node.set_workflow_state` uses that command directly.

Every route shares the same target and preview planner in `workspace.js`:

- **Keyboard**: `Shift+H` / `Shift+L` move the selected card to the previous or
  next visible column and append it at the bottom of that column; `Shift+J` /
  `Shift+K` reorder within the manual column; `s` opens a focus-trapped status
  picker of declared workflow states. `j/k` and `h/l` still only move
  selection.
- **Palette**: **Set status**, **Reorder into previous/next column** and
  **Reorder active task** open the same pickers or run the same moves. The
  reorder picker offers top and bottom positions in the current column.
- **Pointer drag**: dragging a card starts after a 4 px threshold, keeps the
  source slot height (`data-slot-height`), lifts the card with `data-dragging`,
  highlights the destination column with `data-drop-target="true"` and moves
  the 2 px `.exp-drop-indicator` between the stable neighbors (including empty
  columns). Hovering announces the target column and destination position.
  `Esc` / `drag.cancel` clears the target and indicator, leaves vault bytes and
  order untouched, restores focus and suppresses only the immediate post-drag
  click. Dropping on the current slot is a no-op with no preview, write or
  history entry. Read-only and unmanaged cards cannot start a drag.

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

Filtered flat board responses are regrouped into the declared workflow columns
(or standard category columns) using the returned file metadata, so filtering
keeps board columns and their visible neighbors. Rank placement uses only the
visible neighbors; hidden cards are never rewritten. Ranks are 1–64 ASCII
alphanumeric bytes sorted bytewise. A move generates a rank strictly between
the destination neighbors, or before/after the first/last card. When neighbors
have equal ranks, invalid ranks, or no representable gap, the whole affected
column is normalized deterministically (`001024`, `002048`, …) in the same
previewed batch and only `EXP_RANK` lines change. Normalization is refused when
the view is filtered or incomplete because hidden column members cannot be
safely rewritten; a cross-column move then falls back to a state-only change
when valid. Non-manual ordering disables rank changes with an explanation,
while cross-column state-only moves remain available. Multi-card board moves
are refused in this ticket instead of moving a subset silently.

## Preview, feedback and history

Cross-state batches have no `batch.preview` RPC (RPC-6 does not supply one), so
the shared dispatcher previews each command through `command.preview` before
sending one `batch.apply`; any stale preview aborts before apply. Batches that
are rejected with `-32003` after preview (for example a race) are treated as
stale refusals, never as success. All moves capture the source file revision
and fail closed on stale, retry-conflict, read-only, missing retry scope or
unmanaged targets with zero writes.

The affected card is marked `data-pending="true"` / `aria-busy="true"` with
**Moving…** immediately and **Saving…** after 300 ms; duplicate submits are
suppressed and the previous authoritative board remains visible until
refresh. After confirmation the authoritative board view reloads, selection
and focus follow the moved card by ID (or the surviving neighbor with “Moved
out of this view.” when a filter no longer includes it), the result is
announced and shown in the banner, and a toast offers one-step Undo. History
records one entry per applied move or normalization batch (with aggregated
before/after file revisions); Undo/Redo restore exact bytes and column order
when revisions match. Uncertain/lost replies keep the last readable board,
show “We couldn’t confirm the move. Check the file before trying again.”,
block replay until explicit Reload reconciliation and never auto-retry.

## Verification

```sh
node --check crates/daemon/web/app.js
node --test crates/daemon/web/web-board.test.js
node --test crates/daemon/web/workspace.test.js
nix develop -c cargo test -p exponential-daemon --test commands --locked board_moves_preserve_exact_bytes_ranks_empty_columns_fresh_order_and_undo
```

`web-board.test.js` covers keyboard state+rank batch preview/apply/refresh,
focus/undo/redo, equal-rank normalization limited to the column, empty columns,
custom workflow refusal, filtered neighbors and flat-response regrouping,
stale preview and batch-stale rejection, read-only S1 and unmanaged zero-RPC
refusals, pointer threshold/slot height/drop indicator/Esc cancellation/click
suppression/drop focus, pending Moving/Saving timing, duplicate suppression and
uncertain blocked replay. `workspace.test.js` covers rank bounds/gaps and the
pure planner. The Rust temp-vault test covers exact CRLF/Unicode/comment bytes,
multi-file equal-rank normalization, declared empty columns, filtered-neighbor
rank placement without rewriting hidden duplicates, stale refusal, fresh
index/board order and undo.

## Limitations

VIEW-2 owns configurable advanced column behaviour: hidden/collapsed default
columns (`INBOX`, `CANCELLED`), WIP limits, column widths, persisted ordering
preferences and device-local column configuration. The standard category board
labels come from the existing shared evaluator rather than exact per-keyword
columns. Terminal drops use `node.set_workflow_state` (and rank) through the
state/rank command contract, not repeat-aware `node.complete`, so repeater
advancement/logging on terminal drops and cross-column non-state grouping moves
remain follow-up work. Real-browser pointer capture, touch long-press drag,
screen-reader announcements and IME locales remain platform verification.
