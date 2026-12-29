# Web Peek return context

**Task:** VIEW-11 applied the §2.9 Return contract from
[the frontend design guide](frontend-design.md#return) to the paged web Peek
sheet in `crates/daemon/web/app.mjs`, `app.css`, `commands.js`,
`workspace.js` and the Solid `ui/task-surface.jsx` / `ui/board-view.jsx`
components.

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
Explicit reload reconciles every frame selector: missing nested frames are
pruned, the sheet pops to the nearest surviving frame (normally the origin) and
refreshes its detail. If no nested frame survives, the origin deletion path
closes the sheet and moves to the neighbor fallback below.

## Desktop and narrow presentation

At desktop widths (≥1024 px) Peek is non-modal: `role="complementary"`,
`aria-modal="false"`, no scrim, and no background inert. The list and sheet
use separate scroller elements with independent vertical overflow and
`overscroll-behavior: contain`; the sheet owns `.exp-peek-body`, the list owns
the main scroller, and board horizontal/vertical scroll is captured separately.
While the desktop sheet is open, `data-peek="open"` on the shell applies the
desktop-only view clipping rule so trailing list metadata is clipped under the
fixed overlay without reflowing rows.

Below 1024 px Peek renders inside `.exp-peek-layer` with a scrim, `role="dialog"`,
`aria-modal="true"`, inert background regions and a Tab/Shift+Tab focus trap
over the panel's real header controls (Back when stacked, Copy ID, Open and
Close). The non-functional resize handle is omitted from the modal DOM and
hidden by narrow CSS. The existing `.exp-scrim` styling and design tokens are
reused; focus enters the dialog, the scrim or Escape/Space closes it, and
closing restores the originating row/card and clears all background barriers.

## Return and deletion

On close, selection is restored by ID (managed ID or exact unmanaged
path/span/source revision), checked IDs that still exist in the view are
preserved, and the recorded invoking control regains focus without scrolling
the viewport: `#peek-toggle`/generic live trigger by ID, focus key or class,
row/card Peek buttons and row/card checkboxes by their item container, then the
row/card control as fallback. Scroll is restored to the captured value; when
row geometry is available the same visible ID is realigned to its captured
pixel offset within 1 CSS px. A manually scrolled offscreen cursor is never
pulled back into view because the capture marks the origin offscreen and only
raw scroll offsets are restored.

Explicit reload runs the same reconciliation for the view response:

- A surviving target keeps Peek open, refreshes its detail, restores list/board
  scroll and pixel offset, and preserves focus in the sheet. If a nested frame
  disappeared while the origin survived, the sheet pops to the nearest
  surviving frame, selects it and refreshes its detail without moving to a list
  neighbor or announcing a view deletion. If only a non-current middle frame
  was pruned while the current frame survived, the current frame, its captured
  scroll and its detail refresh are retained.
- A `node.detail` reload failure is not hidden behind the old model: `-32009`,
  ambiguous/network failures and disconnects render the Peek error state,
  discard the stale model and fold into the normal reload-failure stale/error
  handling.
- A missing managed target closes the sheet, chooses the next surviving visible
  neighbor in old group order, then the previous one, then the matching group
  header, board column title or empty-view heading. `Moved out of this view.`
  is announced once.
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
- desktop independent sheet/list/board scrolling and separate-scroller state,
  board two-axis scroll return, desktop non-modal attributes, `data-peek` open
  state and CSS assertions for independent overflow, `overscroll-behavior:
  contain`, the desktop overlay clipping rule and narrow resize hiding;
- narrow scrim, dialog semantics, initial focus in the dialog, background
  inert and barrier cleanup, and Tab/Shift+Tab trapping across real Back/Close
  header controls with no resize endpoint; scrim and Escape return focus to
  the originating row;
- explicit reload keeping Peek and the same ID within 1 CSS px, nested frame
  reconciliation (including middle-frame pruning without scroll jump),
  detail reload failure folding, board and list deletion
  neighbor/previous fallbacks, group header, board column title and empty-view
  heading fallbacks with `Moved out of this view.` once, preserved checked IDs,
  and offscreen-cursor stability;
- invoking-control restoration for the toolbar toggle, focused row checkbox,
  row Peek button and generic live trigger before row fallback;
- unmanaged Peek open/close exact source revision/span restoration and
  reselection after revision or span mismatch, including title-identical rows.

Unit coverage in `crates/daemon/web/workspace.test.js` covers managed-ID
selectors, unmanaged revision/span matching and neighbor resolution. No
mutations or RPC writes are exercised by Peek.

Limitations: quick-open recent-target cancellation is tracked by VIEW-9 and is
not implemented here; confirmation-driven deletion comes from mutation
tickets, while this ticket provides the reusable reconcile path and verifies
explicit reload deletion. The DOM harness proves scroller structure, CSS rules
and state separation for desktop independent scrolling, but actual browser
clipping geometry, wheel/trackpad overscroll chaining and scrollbar behavior are
platform-only and remain unverified. Real-browser screen-reader announcements,
native IME and cross-browser behavior also remain platform checks.
