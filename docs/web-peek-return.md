# Web Peek return context

**Task:** VIEW-11 applied the §2.9 Return contract from
[the frontend design guide](frontend-design.md#return) to the paged web Peek
sheet in `crates/daemon/web/app.js`, `app.css`, `views.js`, `commands.js` and
`workspace.js`.

## Context and nested frames

Opening Peek remains a non-routing sheet. Before the sheet opens, the app
captures the route, query, group, layout, logical item ID, pixel offset,
vertical list scroll, board scroll on both axes, checked IDs and the invoking
control. Duplicate titles are never used as identity: managed items restore by
Org ID (`nodeSelector` / `nodeMatchesSelector` in `workspace.js`) and distinct
IDs keep distinct rows and cards.

A single sheet tracks an ordered frame stack A → B → C. Each frame stores its
own scroll offset and detail request token. Back pops one frame and restores
that frame's scroll offset; closing from any depth returns to the original A
context. `[` dispatches the named `peek.back` command from the task scope, and
the existing header Back button uses the same frame stack. Space at the sheet
root closes the sheet, and Escape closes the top layer before any underlying
Peek state changes.

Each `node.detail` request increments the Peek request sequence and records
the frame token. Replies whose token is stale or whose frame is no longer the
current frame are ignored, so a late reply for B cannot overwrite C or reopen
a closed sheet. Returning to an ignored frame triggers a fresh detail read.

## Desktop and narrow presentation

At desktop widths (≥1024 px) Peek is non-modal: `role="complementary"`,
`aria-modal="false"`, no scrim, and no background inert. The list and sheet
scroll independently (`overscroll-behavior: contain` on both scrollers); the
sheet has its own body scroll, the list keeps its own scroll position, and
board horizontal/vertical scroll is captured separately. While the desktop
sheet is open, `data-peek="open"` on the shell clips trailing list metadata
under the fixed overlay so the originating title stays visible without
reflowing rows.

Below 1024 px Peek renders inside `.exp-peek-layer` with a scrim, `role="dialog"`,
`aria-modal="true"`, inert background regions and a Tab/Shift+Tab focus trap
over the panel's focusable controls. The existing `.exp-scrim` styling and
design tokens are reused; focus still enters the sheet and Escape/Space or the
scrim closes it and restores the originating row/card.

## Return and deletion

On close, selection is restored by ID (managed ID or exact unmanaged
path/span/source revision), checked IDs that still exist in the view are
preserved, and the originating row/card or its invoking Peek control regains
focus without scrolling the viewport. Scroll is restored to the captured
value; when row geometry is available the same visible ID is realigned to its
captured pixel offset within 1 CSS px. A manually scrolled offscreen cursor is
never pulled back into view because the capture marks the origin offscreen and
only raw scroll offsets are restored.

Explicit reload runs the same reconciliation for the view response:

- A surviving target keeps Peek open, refreshes its detail, restores list/board
  scroll and pixel offset, and preserves focus in the sheet.
- A missing managed target closes the sheet, chooses the next surviving visible
  neighbor in old order, then the previous one, then the group header or
  empty-view heading. `Moved out of this view.` is announced once.
- Other checked IDs still in scope remain selected.
- An unmanaged source selector requires the exact path, byte span and file
  source revision; a mismatch clears selection and announces that the task must
  be reselected instead of guessing by title or span.
- No pending write or operation is transferred; this ticket adds no mutation
  RPCs or vault writes.

## Commands and ownership

Peek uses the existing named command/key-engine path: `peek.open` (visible row
and board-card Peek buttons), `peek.toggle` (`Space` and the toolbar control),
`peek.back` (`[`) and `peek.close` (Escape/layer close).
The board card gains the same visible Peek action as list rows. Title editing,
selection/triage/delete commands and quick-open remain owned by their own
command tickets; no write commands were added.

## Verification

Deterministic DOM harness coverage in `crates/daemon/web/web-workspace.test.js`
checks:

- duplicate-title capture/restore by ID, focus/scroll/checked-state return and
  route/query/group/checked-ID context;
- A → B → C nested frames with per-frame scroll, `[`/Back popping and late
  `node.detail` reply suppression on list and board;
- desktop independent sheet/list/board scrolling, board two-axis scroll return
  and desktop non-modal attributes;
- narrow scrim, dialog semantics, background inert and Tab/Shift+Tab focus
  trapping;
- explicit reload keeping Peek and the same ID within 1 CSS px, board and list
  deletion neighbor/previous fallbacks, `Moved out of this view.` announced
  once, preserved checked IDs, and offscreen-cursor stability;
- unmanaged exact source revision/span mismatch asking for reselection.

Unit coverage in `crates/daemon/web/workspace.test.js` covers managed-ID
selectors, unmanaged revision/span matching and neighbor resolution. No
mutations or RPC writes are exercised by Peek.

Limitations: quick-open recent-target cancellation is tracked by VIEW-9 and is
not implemented here; confirmation-driven deletion comes from mutation
tickets, while this ticket provides the reusable reconcile path and verifies
explicit reload deletion. Real-browser screen-reader announcements, native IME
and cross-browser scrollbar behavior remain platform checks.
