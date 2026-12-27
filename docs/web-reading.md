# Web reading surface and fixture evidence

**Task:** WEB-15 applied the §2.9 Reading contract from
[the frontend design guide](frontend-design.md#29-daily-use-and-visual-direction)
to `crates/daemon/web/index.html`, `app.css`, `app.js` and `views.js`.

## Reading surface

- The view header keeps the view name and count together (`#view-title` plus
  `#view-count` in `.exp-view-heading`), groups Filter, Display, layout, search
  and Peek at the other end, and exposes a keyboard-accessible **More** overflow
  menu (`#view-overflow`). CSV and Markdown exports live under
  **More → Export** with the protected-vault warning visible in the submenu and
  retained on both items through `aria-describedby="export-warning"`. The
  unavailable toolbar Save view control is removed; device-local saved views
  remain available through `Alt-V`, the palette and the existing modal.
- The active query remains in `#view-query` and is also shown in the filter bar
  as a readable query label, with the filter input linked to `#view-query`;
  active temporary constraints remain removable chips. `#modal-root` and the
  display/save dialogs are unchanged.
- Rows use the §2.6 grid with a fixed action slot reserved for Peek/overflow
  controls, a stable gutter, padded priority slot shown only when set (low
  priority keeps its status glyph), right-aligned tabular dates, a single
  pseudo-element accent rail for the current Peek target, a separate checked
  checkbox for bulk membership and an independent focus outline. Hover only
  changes the row/action opacity and never moves the keyboard target.
- Group headings are quieter than titles, short lists end in open space, the
  Normal mode indicator stays quiet until a pending sequence/mode is active,
  and empty query/filter bars collapse.

## Fixture evidence per §2.9

`crates/daemon/web/test-fixtures/visual.js` adds a synthetic `reading` fixture
with two groups (Field notes and House repairs), five tasks including the
checked + Peek row, low priority, unset priority, a long title and a duplicate
title with another ID, and the menu/export open state. `node --test
crates/daemon/web/visual.test.js` drives it through headless Chrome
159.0.8154.113 at 1x with reduced motion emulation and records these checks:

| Scenario | Viewport | Verified evidence |
| --- | --- | --- |
| `reading-dark-1440x900` | 1440×900 dark comfortable | No horizontal page scroll; view header 48 px; five rows at 40 px; first title glyph x equal across both groups (0.5 px tolerance); last date digit right edge equal for all dated rows; checked + Peek row retains its accent rail (`::before`), checked box and focus outline (2 px solid); unset priority rows hide the glyph placeholder. |
| `reading-light-dense-1280x800` | 1280×800 light dense | View header 44 px; rows 32 px; title glyph alignment holds; no horizontal scroll. |
| `reading-menu-dark-1440x900` | 1440×900 dark comfortable | More menu and Export submenu are open and fully inside the viewport; menu opens below the trigger anchor; submenu text includes “Exports leave the protected vault”; focused menu item shows the 2 px focus ring. |
| `reading-menu-zoom-720x450` | 720×450 (200% zoom equivalent) | No horizontal page scroll; focused menu item is fully inside the 720×450 viewport. |
| `reading-narrow-900x720` | 900×720 dark comfortable | No horizontal scroll; rows stay 40 px with the same title alignment. |
| `reading-geometry-1280x800` | 1280×800 active hover/focus probe | Hovering row 2 reveals reserved actions (`opacity: 1`) while the active keyboard row and every title x/width and row height stay identical; focusing row 2 reveals actions and a 2 px solid outline with zero title/row shift; focusing the checked + Peek row shows the accent rail, checked box and focus outline together. |

Deterministic Node tests cover the interactive menu behavior that the static
headless fixture does not run: `web-workspace.test.js` opens **More →
Export** from pointer and keyboard, checks arrow/Home/End navigation, submenu
open/close, `Esc` focus return to the submenu item and then the More trigger,
outside-click dismissal, below/start to above/end edge flipping with mock
rectangles, byte-for-byte export parity with `view.exportCsv` /
`view.exportMarkdown`, zero RPC/mutation calls, filter query/accessible query
preservation, and saved-view modal access through `Alt-V`.
`components.test.js` verifies the static shell, warning retention, row grid
reservation, rail/focus styling and DOM priority/date semantics. `cargo test
--locked -p exponential-daemon --test web_assets` verifies the bundled shell
and updated menu markup/assets.

Limitations: the headless fixture is static shell HTML and does not run the
interactive app menu or native screen reader; keyboard menu/focus behavior is
proven by the deterministic DOM harness. Real IME, VoiceOver and other browser
engines remain unverified here. Screenshots are written to a temporary
directory during the visual test run and are not committed.
