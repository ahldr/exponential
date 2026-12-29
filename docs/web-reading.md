# Web reading surface and fixture evidence

**Task:** WEB-15 applied the §2.9 Reading contract from
[the frontend design guide](frontend-design.md#29-daily-use-and-visual-direction)
to `crates/daemon/web/index.html`, `app.css`, `app.mjs` and the Solid
`crates/daemon/web/ui/` components (`ui/list-view.jsx`, `ui/board-view.jsx`,
`ui/view-chrome.jsx`).

The nested Peek return contract is documented separately in
[web Peek return](web-peek-return.md).

## Reading surface

- The view header keeps the view name and count together (`#view-title` plus
  `#view-count` in `.exp-view-heading`), groups Filter, Display, layout, search
  and Peek at the other end, and exposes a keyboard-accessible **More** overflow
  menu (`#view-overflow`). CSV and Markdown exports live under
  **More → Export** with the protected-vault warning visible in the submenu and
  retained on both items through `aria-describedby="export-warning"`. The
  overflow root itself is not a scroll container; the submenu owns its bounded
  vertical scroll so focus and hit-testing stay on visible export items. The
  unavailable toolbar Save view control is removed; device-local saved views
  remain available through `Alt-V`, the palette, `:save` on the command line and
  the existing modal. The modal captures only a live, visible opener, prefers
  the palette/command-line pre-open return target, verifies focus lands on a
  visible non-inert control with fallback to the view heading, and leaves modal
  focus untouched while open.
- The active query remains in `#view-query` and is also shown in the filter bar
  as a readable query label, with the filter input linked to `#view-query`;
  active temporary constraints remain removable chips. Filter input sends
  debounced `view.query` requests, keeps the raw focused input text and
  selection mounted across replies, triggers a query on IME composition end,
  and shows partial-clause validation errors inline in the filter bar without
  clearing the last valid workspace or disabling Filter. The List/Board layout
  segments are explicit: clicking the active segment is a no-op. `#modal-root`
  and the display/save dialogs are unchanged except for using the bundled
  `save-view` icon in the save-view dialog heading and ignoring composing Enter
  while saving a view label.
- Rows use the §2.6 grid with a fixed action slot reserved for Peek/overflow
  controls, a stable gutter, padded priority slot shown only when set (low
  priority keeps its status glyph), right-aligned tabular dates, a single
  pseudo-element accent rail for the current Peek target, a separate checked
  checkbox for bulk membership and an independent focus outline. Hover only
  changes the row/action opacity and never moves the keyboard target.
- Group headings are quieter than titles, short lists end in open space, the
  Normal mode indicator stays quiet until a pending sequence/mode is active,
  and empty query/filter bars collapse.
- `Tab`/`Shift+Tab` in the open menu closes it without suppressing the
  browser's default focus advancement (the trigger is refocused first so the
  default moves to the next/previous control in one press).

## Fixture evidence per §2.9

`crates/daemon/web/test-fixtures/visual.mjs` (compiled to
`$EXP_WEB_BUILD/visual.js`) provides a synthetic `reading` fixture with a fixed
`today` label of 2026-12-23 and three groups:

- **Field notes** (5): Check tide tables for Saturday (`fn-32`, checked +
  Peek), Print the estuary map with the new hide and footpath marked
  (`fn-33`, low priority), Pack spare batteries (`fn-34`), an unbroken
  90-character title with no spaces (`fn-35`), and a custom workflow keyword
  `REVIEW` (`fn-36`, overdue deadline 2026-12-20).
- **House repairs** (3): Measure the kitchen window (`hr-08`), a second
  “Pack spare batteries” with another ID (`hr-09`), and Ask Jo about the spare
  latch (`hr-10`).
- **Later work** (97): synthetic filler rows so the fixture has 105 rows —
  three pages at a 50-row page size (50 + 50 + 5).

The fixture also has a filtered-empty mode (`filter=empty`) with a temporary
`status:REVIEW` chip and “No tasks match …” / “Clear filters” state.

`node --test crates/daemon/web/visual.test.js` drives it through headless
Chrome 159.0.8154.113 at 1x with reduced motion emulation and asserts the
following; the tests report an explicit skip when no Chrome/Chromium binary is
found (set `CHROME_PATH` to choose one):

| Scenario | Viewport | Verified evidence |
| --- | --- | --- |
| `reading-dark-1440x900` | 1440×900 dark comfortable | No horizontal page scroll; header 48 px; all 105 rows at 40 px; fixture spans 3 pages; first title glyph x equal across all three groups (0.5 px tolerance); last date digit right edge equal for all dated rows; duplicate “Pack spare batteries” has distinct IDs `fn-34`/`hr-09`; custom `REVIEW` keyword, unbroken 90-character title and overdue date present; `fn-32` shows checked + Peek + focus together (rail `::before`, checked box, 2 px solid outline); unset priority placeholder hidden while low priority glyph remains. |
| `reading-light-dense-1280x800` | 1280×800 light dense | Same 105-row/3-page content and alignment assertions at 32 px rows and 44 px header in the light dense theme; checked + Peek + focus states hold; no horizontal scroll. |
| `reading-empty-dark-1440x900` | 1440×900 dark comfortable | Filtered-empty state with 0 rows, temporary filter bar at 40 px, “No tasks match” and “Clear filters” copy, no horizontal scroll. |
| `reading-empty-light-dense-1280x800` | 1280×800 light dense | Same filtered-empty state with 36 px dense filter bar, no horizontal scroll. |
| `reading-menu-dark-1440x900` | 1440×900 dark comfortable | Root menu and Export submenu, visible warning and both CSV/Markdown items are fully inside the viewport and inside the submenu bounds; `elementFromPoint` at each item/warning center hits a descendant of the export menu; root menu computed `overflow-y` is `visible` with `scrollTop` 0; submenu `scrollTop` 0; menu opens below the trigger anchor; focused item shows the 2 px focus ring. |
| `reading-menu-zoom-720x450` | 720×450 (200% zoom equivalent) | Same menu/submenu/warning/item viewport and hit-test assertions; focused item is fully inside the viewport; no horizontal page scroll. |
| `reading-narrow-900x720` | 900×720 dark comfortable | No horizontal scroll; 105 rows stay 40 px; title glyph x and date right edges align across all rows. |
| `reading-probe-dark-1440x900` and `reading-probe-light-dense-1280x800` | 1440×900 dark comfortable / 1280×800 light dense | All 105 rows' title x/width and row x/y/width/height compared before and after hovering row 2, focusing row 3, and focusing the checked + Peek row 1: zero geometry shift; hover leaves the active keyboard row `fn-32` unchanged; hover/focus reveal reserved actions (`opacity: 1`); focused rows keep the 2 px solid outline; checked + Peek + focus + action visibility coexist. |

Deterministic Node tests cover the interactive menu and modal behavior that the
static headless fixture does not run: `web-workspace.test.js` opens **More →
Export** from pointer and keyboard, checks ArrowRight/ArrowLeft, ArrowDown/Up,
Home/End, Enter/Space opening the Export submenu and activating CSV/Markdown
with confirmation/download/focus assertions, submenu close back to the Export
item, `Esc` focus return to the submenu item and then the More trigger,
outside-click dismissal, `Tab`/`Shift+Tab` closing without `preventDefault`,
below/start to above/end edge flipping with mock rectangles, byte-for-byte
export parity with `view.exportCsv` / `view.exportMarkdown`, and zero
RPC/mutation calls. It also covers filter query/accessible query preservation,
saved-view modal focus return to its actual invoking control through `Esc` and
the Close button, and opening Save view through palette accept and `:save`
command line: the modal input keeps focus while open and dismissal restores a
live control rather than hidden `#palette-input`.
`components.test.js` verifies the static shell, warning retention, row grid
reservation, rail/focus styling and DOM priority/date semantics. `cargo test
--locked -p exponential-daemon --test web_assets` verifies the bundled shell
and updated menu markup/assets.

Limitations: the headless fixture is static shell HTML and measures layout,
scrolling and hit-testing of the rendered menu markup; it does not run the
interactive app menu or a native screen reader. Keyboard menu/Tab behavior,
focus return and export parity are proven by the deterministic DOM harness.
Real IME, VoiceOver and other browser engines remain unverified here, and the
105-row fixture demonstrates three-page volume without rendering pagination
controls. Screenshots are written to a temporary directory during the visual
test run and are not committed.
