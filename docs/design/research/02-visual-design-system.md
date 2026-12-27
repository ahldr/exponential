# Visual design system for the Exponential web frontend

Research appendix; `docs/frontend-design.md` is normative.

Status: implementation specification for `FRONT-2`. Companion documents own
product model, workflows, keyboard interaction and feature inventory. This file
owns visual tokens, layout metrics, typography, color, component anatomy,
accessibility and screenshot acceptance.

Evidence labels:

- **Observed**: public screenshots, product documentation, marketing tokens and
  the shipped client stylesheet of the benchmark issue tracker, reviewed
  2026-12-24. No benchmark assets, icons, copy, colors or CSS are copied.
- **Current**: existing Exponential theme values (from the removed native prototype) and
  browser preview (`crates/daemon/web/app.css`, `index.html`).
- **Recommended**: decisions in this specification.

## 1. Direction and baseline

The visual direction is a graphite operator console: near-black surfaces, thin
borders, one bright signal blue, monospaced identifiers, dense scan-friendly
rows and visible keyboard state. Color is reserved for state, identity and
action; generous whitespace is replaced by aligned density. The benchmark's
structural patterns are adopted (recessed sidebar, one-row view header, flat
cards on columns, right-side peek, command overlay, ring status glyphs), while
the palette, typography, logo, icon geometry and status mapping are original and
derive from Exponential's existing IBM Plex + blue identity.

Baseline audit:

| Surface | Current state | Decision |
| --- | --- | --- |
| Removed native prototype theme | IBM Plex Sans/Mono; 10.5–18 px type; near-black `#0e1014`; blue `#709cff`; AA-tested palette | Keep fonts, dark tone and blue family. Evolve into the tokens below in CSS; the prototype implementation is removed |
| `crates/daemon/web/app.css` | Minimal `system-ui`, `currentColor` borders, 0.4–0.5 rem padding, `72rem` main | Superseded by this system; preserve `[hidden]{display:none!important}` |
| `crates/daemon/web/index.html` | Semantic sections, token gate, `#tabs[role=tablist]`, `#status`, `#stale`, `#edit-panel` | Keep IDs and roles during migration; add `.exp-*` classes and ARIA state |
| Assets | Prototype font assets removed with the native GUI | Serve local WOFF2/TTF copies under the web asset directory; no CDN or remote fetch |

Non-negotiable visual rules:

1. No gradients, glass blur, colored glows or decorative shadows. Only the
   skeleton sweep uses a radial highlight.
2. Every interactive control has hover, focus-visible, active and disabled
   states. Focus is never removed.
3. Status and priority always combine shape + text/ARIA label + color.
4. Numbers, keys, timestamps and counts use tabular numerals.
5. Motion is short, purposeful and removed under reduced motion.
6. No status, person, team, assignee, reaction or activity is invented when the
   data contract does not supply it. Absent fields are omitted, not dashed.

## 2. Layout and app shell

### 2.1 Shell dimensions

| Token | Comfortable | Dense | Use |
| --- | --- | --- | --- |
| `--topbar-h` | 48 px | 44 px | Global bar across the top, full width |
| `--sidebar-w` | 232 px | 232 px | Expanded sidebar, below topbar |
| `--sidebar-collapsed-w` | 48 px | 48 px | Icon rail, below topbar |
| `--sidebar-header-h` | 0 px | 0 px | Vault identity lives in the topbar; sidebar starts with actions |
| `--view-header-h` | 48 px | 44 px | Sticky view title, tabs and toolbar |
| `--filterbar-h` | 40 px | 36 px | Appears only when ≥1 filter is active |
| `--group-header-h` | 38 px | 32 px | Sticky list group / board column header |
| `--row-h` | 40 px | 32 px | List/sub-task row |
| `--detail-header-h` | 44 px | 40 px | Sticky full-task page header |
| `--peek-w` | 560 px default, 440–760 px resizable | same | Right sheet below topbar |
| `--drawer-w` | 232 px | — | Overlay sidebar <1024 px |
| `--content-max` | 1480 px | — | Task list width cap |
| `--view-pad-x` | 16 px | 12 px | Board, filter bar, view header side inset |
| `--list-pad-x` | 8 px | 4 px | List outer inset; text starts at +8 px row pad |
| `--detail-max-w` | 1120 px | 1120 px | Full task page width including 16 px side padding |
| `--detail-props-w` | 300 px | 300 px | Full task page right rail |
| `--detail-gap` | 32 px | 32 px | Gutter between detail columns |
| `--detail-left-max-w` | 760 px | 760 px | Max left column; fluid down to viewport breakpoint |
| `--board-col-w` | 276 px | 252 px | Board column width, fixed |
| `--board-gap` | 12 px | 10 px | Gap between columns |
| `--card-gap` | 8 px | 6 px | Gap between cards in a column |
| `--card-pad` | 12 px | 8 px 10 px | Card inner padding |
| `--card-min-h` | 88 px | 72 px | Card minimum height |
| `--col-h` | 36 px | 32 px | Column header height |
| `--control-sm` / `-md` / `-lg` | 24 / 28 / 32 px | 22 / 24 / 28 px | Buttons, inputs, pickers |
| `--hit-min` | 24 px | 24 px | Minimum pointer target (WCAG 2.2 AA) |
| `--touch-min` | 44 px | forced 44 px | Coarse pointer / touch target |
| `--scrollbar-w` | 10 px | 8 px | Overlay scrollbar |
| `--toast-w` | 360 px | 360 px | Toast max width |
| `--palette-w` | 640 px | 640 px | Command palette and create composer |
| `--modal-w-s/m/l/xl` | 400 / 520 / 640 / 760 px | same | Confirmation, picker dialog, composer, previews |
| `--inbox-list-w` | 360 px | 320 px | Inbox split list |

Sidebar is fixed 232 px in v1, not drag-resizable. Persist expanded/collapsed in
device-local storage keyed by vault identity. Collapse via `Mod-\` and the rail
toggle. Topbar spans the whole viewport; the left 232 px cluster aligns exactly
with the expanded sidebar.

### 2.2 Desktop shell (≥1200 px)

```text
┌──────────────────────────────────────────────────────────────────────────────────┐
│ [▲] exponential ▾       [ Search tasks, projects, notes…              / ]  ● Connected  ↻  ? │ 48
├────────────────────┬─────────────────────────────────────────────────────────────┤
│ [ + New task     C ]│  All tasks  ★  ⋯   48          [F Filter] [⇧V Display] [▤|▦] │
│  Inbox           3 │  All tasks · 42 open                                         │ 48 view header
│  My work           ├─────────────────────────────────────────────────────────────┤
│  Triage          4 │  [Funnel x Status is any of ACTIVE · WAITING  ×]  + Filter  │ 40 filter bar (optional)
│  VIEWS             ├─────────────────────────────────────────────────────────────┤
│   All tasks        │  ◐ ACTIVE  8                                              +  │ 38 group header
│   Backlog          │  ☐  ⋮  HIGH  CORE-12  ◐  Draft launch note     #writing  Dec 31│ 40 row
│   Board            │  ▸  ▮  —     VIEW-3   ○  Ship checklist        #docs     2/4  │ 40 row
│   + New view       │  ◌ SOMEDAY  4                                              +  │ 38 group header
│  PLANNING          │  ▸  ▮  —     IDX-8   ◌  Parse grouped queries              │ 40 row
│   Projects       5 │                                                             │
│   Cycles           │                                                             │
│   Roadmap          │                                                             │
│   Calendar         │                                                             │
│  DOCS   Notes      │                                                             │
│  FAVORITES ★ CORE-12│                                                            │
│  RECENTS           │                                                             │
│  ? Help      ⚙     │                                                             │
└────────────────────┴─────────────────────────────────────────────────────────────┘
```

Main region is the only vertical scroll container on a view. Topbar is fixed.
Inside the view scroller: view header `position: sticky; top: 0`; filter bar
`sticky; top: 48px` (44 dense) when present; group/column headers `sticky; top:
48px` without filters or `88px` with filters (dense: 44 / 80). Content beneath
uses `padding-bottom: 48px` so the last row clears the scroll edge. The main
region never scrolls horizontally; board scroller handles its own horizontal
overflow.

### 2.3 Sidebar expanded (232 px) and rail (48 px)

- Background `--bg-sidebar` (`#080A0D`), right border `--border-subtle`.
- Top padding 8 px, side padding 8 px; sections separated by 12 px plus a 24 px
  header row (`11/16`, 500, uppercase, tracking `.06em`, `--text-tertiary`,
  optional 12 px chevron). Collapsible header is a 24 px button, full width.
- Primary `New task` button: 32 px high, full width, radius 6, `--accent-solid`
  fill, `--text-on-accent` 13/20 500, plus icon 14 px left, `C` hint 11 px mono
  right at 80% opacity. Hover/pressed per buttons. Disabled when read-only:
  `--bg-surface-2`, `--text-disabled`; explanatory tooltip.
- Nav item: height 32 (28 dense), padding `0 8px`, radius 6, gap 8, icon 16 px
  `--text-tertiary`, label 13/20 400 `--text-secondary`, count badge right
  (20 px high, min 20 px, radius full, bg `--bg-surface-3`, border
  `--border-subtle`, 11/16 500 mono tabular `--text-secondary`).
- States: hover `--bg-hover` + label `--text-primary`; active `--bg-selected`,
  label `--text-primary` 500, icon `--accent`; focus-visible inset 2 px
  `--focus`; pressed `--bg-selected-hover`; disabled `--text-disabled`, no
  hover. Trailing hover-only buttons are 20×20 and also appear on
  `:focus-within`.
- Tree children indent 16 px per level with a 1 px `--border-subtle` guide at
  x = 15 px; deeper than 4 levels scrolls horizontally within the item's label.
- Favorites use 14 px star or entity glyph; Recents use no glyph beyond document
  or task icon. Empty Favorites/Recents sections are omitted entirely.
- Footer: 40 px high, top border `--border-subtle`, side padding 8 px; `Help ?`
  and `Settings` ghost buttons left, connection dot right.
- Collapsed rail 48 px: hide labels, counts, section titles, primary button text
  and footer text. Show mark/workspace button 32×32, primary `+` 32×32, 32×32
  nav items with 18 px icons centered, active item `--bg-selected` plus 2 px
  `--accent` rail at x = 4, icon `--accent`; hover/focus tooltip opens right
  with the item name and shortcut. Section gaps become 8 px + 1 px dividers.
  Never hide active state or focus.
- Below 1024 px the sidebar becomes an overlay drawer: fixed below topbar,
  left 0, width 232, height calc(100dvh - 48px), `--bg-sidebar`,
  border-right, `--shadow-4`, scrim `--bg-scrim`. Trigger button in topbar
  (`aria-expanded`, `aria-controls`), focus trapped while open, Escape closes
  and restores focus.

### 2.4 Topbar (48 px)

Left cluster width 232 px: original brand mark 20 px, vault name 13/20 500
truncated, chevron 14 px; read-only/stale chip appended when applicable. Right
cluster: connection status pill 24 px high (dot 6 px + label 12 px + optional
read-only), Reload icon button 28 px (`↻`, disabled while request pending),
Help button 28 px (`?`). Search trigger fills remaining space, max-width 520 px,
height 28 px, radius 6, bg `--bg-input`, border `--border-control`, icon 14 px
`--text-tertiary`, placeholder `Search tasks, projects, notes…` 13 px
`--text-tertiary`, right key hint `/`. Hover border `--border-control-hover`;
focus ring.

Status pill semantics: Connected = dot `--success`, text `--text-secondary`;
Stale/reload required = dot `--warning`, text `--warning-text`, bg
`--warning-bg`, border `--warning-border`; Offline = dot `--danger`, text
`--danger-text`; Read-only = lock icon + text, bg `--bg-surface-2`.

<1024 px: hide search placeholder and show icon button; hide connection text
(keep colored dot with accessible name and tooltip); topbar left shows drawer
button 32×32 before the brand mark, left cluster auto width.

### 2.5 View header, tabs and filter bar

View header 48 px (44 dense), sticky. Left to right:

1. Optional drawer button on narrow widths.
2. View icon 16 px `--text-tertiary`, view name 13/20 500 `--text-primary`
   (inline-editable for saved views), count text 12/16 mono `--text-tertiary`,
   favorite star button 24×24, overflow button 24×24.
3. Inline tabs (optional; My work, Inbox, project sub-tabs): pill tabs height
   28, radius 6, padding `0 10px`, gap 4, 13/20 400. Inactive: transparent bg,
   border transparent, `--text-tertiary`; hover `--bg-hover`,
   `--text-secondary`. Active: `--bg-surface-2`, border `--border-default`,
   `--text-primary` 500. Counts inside a tab are 11 px mono, `--text-tertiary`,
   4 px gap. Focus-visible ring. Overflow: single-line horizontal scroll,
   hidden scrollbar, 24 px right fade using `mask-image` (not a colored
   gradient); keyboard tabbing scrolls the active tab into view. Max tab width
   200 px, ellipsis.
4. Spacer.
5. `Filter` button (28 px, funnel 14 px, label hidden <1200 px; active state
   `--bg-selected`, `--text-primary`, border `--accent-subtle-border`),
   `Display` button (28 px, sliders 14 px, chevron 12 px; menu icon-only
   <1200 px), layout segmented control (56×28, list/board icons 16 px),
   in-view search icon button 28 px, `Save view` icon button 28 px only when
   the view is filtered or modified. Hide unavailable controls, never disable
   without a reason tooltip.

Filter bar appears when ≥1 filter is active, 40 px (36 dense), sticky under the
view header, border-bottom `--border-subtle`, padding `6px 16px`, flex wrap
gap 6. Contents: compact `Filter` button 28 px, active filter chips, `+ Filter`
ghost button 28 px, spacer, `Match all` / `Match any` select 28 px, `Clear`
ghost button 28 px. With more than two wrapped rows, overflow chips into a
`+N filters` popover. On <1024 px the bar is one horizontally scrollable row
with edge fade and no wrapping.

Filter chip anatomy (minimum height 28, radius 6, border `--border-default`,
bg `--bg-surface-1`, overflow hidden, flex): segments separated by 1 px
`--border-subtle`: property (`funnel` 12 px optional + name, 12 px 500
`--text-tertiary`, padding `0 8px`), operator (12 px 400 `--text-tertiary`,
padding `0 7px`), value (optional 6 px tag/state swatch + value 12 px 500
`--text-primary`, padding `0 8px`, max-width 180 px ellipsis), remove button
20×24 with X 12 px `--text-tertiary`, hover bg `--bg-hover`, X becomes
`--text-primary`. Hover border `--border-strong`; editing focus ring around the
whole chip; invalid value uses `--danger-border` and error text in popover.

### 2.6 List layout and density

List max-width 1480 px centered; padding `4px 8px 48px`. Each group: sticky
header 38 px (32 dense) spans full list width with negative horizontal margin
`-8px`, padding `0 16px`, background `--bg-group` (mix of canvas + 2.5%
surface), bottom border `--border-subtle`. Header: collapse chevron 12 px
(rotates -90° when collapsed), status glyph 14 px or property swatch, exact
group label 13/20 500 `--text-primary`, count 12/16 mono `--text-tertiary`
(`8`), optional progress `2/8` after a middle dot, spacer, add button 24×24
showing on hover/focus-within, overflow button 24×24. Collapsed header raises
its bottom border.

Rows sit on canvas with 8 px list inset; row hover/focus background is the row
box itself, radius 8. There is no 1 px separator between rows. Manual ordering
shows a drag grip 12 px on hover in the 24 px gutter; multi-select checkbox
replaces priorities/grip in the gutter when hovered, when any row is checked, or
when `Shift` is held. Rows never reflow when the checkbox appears.

Property visibility adapts through a container query on `.exp-list`: hide in
order (1) cycle, (2) project, (3) labels, (4) date, (5) sub-task progress at
<1040, <940, <860, <760, <660 px list width. Never hide state glyph or title.
Key column hides at <560 px. Below 480 px title wraps to two lines, trailing
metadata reduces to overdue/blocked signal + assignee-free count. See §7.6.

### 2.7 Board layout

Board scroller padding `16px 16px 40px`; display flex; align-items flex-start;
gap `--board-gap`; horizontal scroll with `scroll-padding-inline: 16px`; column
headers and the scroller both support trackpad, Shift+wheel, scrollbar, and
pointer drag-scroll from empty column space. No nested vertical column scroll:
columns grow and the whole board scrolls vertically so cards never disappear
into hidden inner scrollers. Column width fixed 276 px (252 dense), radius 12,
bg `--bg-column`, border 1 px `--border-subtle`, padding `0 8px 8px`. Header:
sticky top offset, 36 px (32 dense), padding `0 4px`, status glyph 14 px, label
13/20 500, count 12/16 mono tertiary, add button 24 and overflow 24 on
hover/focus-within. Cards gap 8 px (6 dense). Empty column body min-height
64 px, radius 8, dashed 1 px `--border-default`, centered text 12/16
`--text-tertiary` ("No tasks") that disappears during drag-over. Drop target:
column bg `--bg-column-hover`, border `--border-accent`, body dashed accent;
insertion line 2 px `--accent` full card width with 4 px end caps. Dragged card:
`--shadow-3`, border `--border-strong`, opacity .94, no rotation, cursor
grabbing; original slot keeps its height (no layout jump).

At 1440 px with sidebar expanded, four 276 px columns fit (`4×276+3×12=1140`
inside 1176 px). At <1024 px columns become `min(84vw, 300px)` with
`scroll-snap-type: x proximity` and `scroll-snap-align: start` on columns;
snap is disabled under reduced motion. Board columns are never narrower than
240 px.

### 2.8 Detail, peek and responsive breakpoints

| Breakpoint | Sidebar | Peek | Detail | Board / list |
| --- | --- | --- | --- | --- |
| ≥1440 XL | 232 expanded | 560 default, overlay, non-modal | 300 rail + 32 gap + ≤760 left, 1120 max | 4 columns visible on board |
| 1200–1439 LG | 232 expanded | Overlay, non-modal | Same, left column fluid ≥684 at 1280 | Toolbar labels visible ≥1200; list hides props by container width |
| 1024–1199 MD | 232 expanded; user may collapse | Overlay, non-modal | Same; left column fluid | Toolbar labels hidden, icon buttons keep tooltips |
| 720–1023 SM | Overlay drawer, closed by default; 48 rail not used | Full-screen modal sheet below topbar with scrim, focus trapped | Single column; properties become two-column grid under title | Board snap scroll; list compact, 44 px touch rows |
| <720 XS | Overlay drawer 232 | Replaces content; back button in header, no scrim | Single column, 16 px padding | Board column `min(84vw, 300px)`; command/modal full-screen; touch rows 44 px |

Coarse pointer (`pointer: coarse`) forces comfortable density, hides hover-only
affordances until focus, and gives every control a 44×44 hit area without
necessarily enlarging its visible box (pseudo-element expansion allowed when
targets do not overlap). Modal dialog widths: confirmation 400 px; picker
preview 520 px; create composer 640 px with `top: 12vh`; command palette 640 px
with `top: 12vh`; large preview 760 px. All cap at `calc(100vw - 32px)` and
`max-height: calc(100dvh - 64px)`; on XS they become inset 0, full-screen,
radius 0. Create composer fields use a two-column 1fr/1fr grid with 16 px
column gap, 12 px row gap; single column below 600 px.

## 3. Typography

Fonts, bundled locally, `font-display: swap`, offline only:

```css
--font-sans: "IBM Plex Sans", system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
--font-mono: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
```

Weights available and used: 400 regular, 500 medium, 600 semibold. No 700 in
application UI. No italics except user-authored emphasis. Sans for everything
except keys/IDs, code, timestamps in dense tables, counts, keyboard keycaps and
mode badges. `font-variant-numeric: tabular-nums` on counts, dates, progress and
metrics. Body text is never letter-spaced positively.

| Role | Font | Size / line | Weight | Tracking | Case | Where |
| --- | --- | --- | --- | --- | --- | --- |
| `2xs` overline | Sans | 11 / 16 | 500 | `.06em` | UPPER | Sidebar section headers, property group headings, table headers |
| `xs` metadata | Sans | 12 / 16 | 400 | `0` | Sentence | Captions, timestamps, helper text, badges, empty-state body |
| `sm` UI | Sans | 13 / 20 | 400/500 | `-.003em` | Sentence | Rows, nav, buttons, inputs, menu items, tabs, pickers |
| `sm-dense` | Sans | 13 / 18 | 400/500 | `-.003em` | Sentence | Same in dense mode |
| `md` prose | Sans | 14 / 22 | 400 | `-.006em` | Sentence | Descriptions, comments, note bodies, long fields (both densities) |
| `lg` section | Sans | 16 / 24 | 600 | `-.01em` | Sentence | Dialog titles, empty-state title, project section headings |
| `xl` heading | Sans | 18 / 26 | 600 | `-.012em` | Sentence | Settings/page section, compact sheets |
| `2xl` peek title | Sans | 22 / 28 | 600 | `-.015em` | Sentence | Task title in peek |
| `3xl` detail title | Sans | 24 / 32 | 600 | `-.018em` | Sentence | Task title on full page |
| `display` | Sans | 32 / 40 | 600 | `-.022em` | Sentence | Settings landing / empty vault only, never views |
| Key / ID | Mono | 11 / 16 | 500 | `.02em` | UPPER | Row keys, group metadata; 12/18 in detail/peek header |
| Count / metric | Mono | 11–12 / 16 | 500 | `0` | Preserve | Badges, tab counts, progress `2/4`, filter counts |
| Inline code | Mono | `.92em` | 400 | `0` | Preserve | Keys, tags, Org fragments, URLs |
| Code block | Mono | 12 / 19 | 400 | `0` | Preserve | Code blocks, source excerpts |
| Keycap | Mono | 11 / 16 | 500 | `0` | Preserve | `<kbd>`, mode badge |
| Tooltip | Sans | 12 / 16 | 400 | `0` | Sentence | Tooltip body; title 12/16 500 |

Rules:

- Sentence case for every label, button, menu item, tab, heading and toast.
  Uppercase only for overlines, key/ID values, Org workflow keywords, mode
  badges and single-letter keycaps. User content keeps authored case.
- State labels render the exact Org keyword (`INBOX`, `TODO`, `NEXT`, `ACTIVE`,
  `WAITING`, `SOMEDAY`, `DONE`, `CANCELLED`, custom) in 12/16 500; pickers show
  the keyword plus its human description. Group headers use the keyword.
- Truncation: row title single line ellipsis with `min-width: 0`; board card
  title clamps 3 lines comfortable / 2 dense (`-webkit-line-clamp`); sidebar
  label, tab name, chip text single line ellipsis; input values scroll; title
  in detail and peek wraps without clamp (`overflow-wrap: anywhere`); prose
  wraps at 70 ch max; code blocks scroll horizontally, never wrap. Never clamp
  a task title without making the full title available by accessible name,
  tooltip, peek and detail.
- Metadata rows never wrap; chips within a collection may wrap in detail and
  hide overflow behind `+N` in rows. Long unbroken IDs/URLs break with
  `overflow-wrap: anywhere` in prose, tags and comments.
- Blank-task placeholder "Untitled task" is `--text-tertiary`, not italic.

## 4. Color system

### 4.1 Dark theme (primary)

Surfaces, borders and text:

| Token | Hex | Role |
| --- | --- | --- |
| `--bg-canvas` | `#0B0D11` | View canvas, topbar |
| `--bg-sidebar` | `#080A0D` | Sidebar and collapsed rail |
| `--bg-inset` | `#07090C` | Wells, timeline background, pressed inset |
| `--bg-column` | `#0D1015` | Board column |
| `--bg-column-hover` | `#10141A` | Column drag-over |
| `--bg-surface-1` | `#101319` | Rows lifted in panels, cards, inputs-on-panel, comments |
| `--bg-surface-2` | `#151A22` | Menus, popovers, modals, palette, peek, toasts |
| `--bg-surface-3` | `#1B212C` | Hover on surface-2, nested chips, active segmented item |
| `--bg-hover` | `#171C25` | Row/item hover on canvas/column |
| `--bg-hover-strong` | `#1E2530` | Hover on surface-2/3 |
| `--bg-selected` | `#1C2535` | Active nav, current/peek row |
| `--bg-selected-hover` | `#222D40` | Hover on current row |
| `--bg-checked` | `#18253D` | Multi-selected row/card |
| `--bg-visual` | `#1C2B49` | Visual selection range |
| `--bg-group` | `#0E1116` | Sticky list group band |
| `--bg-input` | `#0D1015` | Inputs, textareas, search |
| `--bg-code` | `#151A22` | Inline code/code blocks (`--bg-inset` for blocks) |
| `--bg-disabled` | `#12161D` | Disabled controls |
| `--bg-scrim` | `rgba(4,6,9,.68)` | Modal/overlay scrim |
| `--border-subtle` | `#1E242E` | Dividers, card resting border, sidebar edge |
| `--border-default` | `#2A323F` | Card/menu/popover border |
| `--border-strong` | `#3C4759` | Hover border, contrast separators |
| `--border-control` | `#5B6980` | Input/checkbox/switch boundary (≥3:1) |
| `--border-control-hover` | `#7D8BA3` | Control hover boundary |
| `--border-accent` | `#35538C` | Selected/checked border, accent chip |
| `--border-danger/warning/success/info` | `#6B2F33` / `#5E4A24` / `#255A42` / `#2C4A80` | Semantic banner/chip borders |
| `--border-disabled` | `#232A35` | Disabled boundary |
| `--text-primary` | `#EEF2F8` | Titles, values, active labels |
| `--text-secondary` | `#BAC4D4` | Default labels, body, prose |
| `--text-tertiary` | `#929EB2` | Metadata, icons, placeholders, group counts |
| `--text-disabled` | `#657185` | Disabled text only; never meaningful content |
| `--text-inverse` | `#0A0D12` | Content on light/bright fills |
| `--text-accent` / `--text-link` | `#A3C0FF` | Links, active accents, semantic info text |
| `--text-link-hover` | `#D2E2FF` | Link hover |
| `--accent` | `#7AA2FF` | Active icons, focus rail, links, progress fill |
| `--accent-hover` | `#98B9FF` | Icon/link hover |
| `--accent-pressed` | `#5D87EA` | Accent pressed |
| `--accent-solid` / hover / pressed | `#3F6BD8` / `#4270DB` / `#355CC0` | Primary button, checked control fill |
| `--accent-subtle` / border | `#192846` / `#35538C` | Selected chips, callouts, active filter |
| `--focus` | `#9BBCFF` | 2 px focus ring |
| `--focus-halo` | `rgba(122,162,255,.28)` | Optional 4 px ring halo |
| `--selection-bg` / text | `#253B63` / `#FFFFFF` | Text selection |
| `--search-hit-bg` / text | `#5B4614` / `#FFE8A3` | Search match highlight |
| Tooltip bg / text / border | `#1F2633` / `#EEF2F8` / `#3C4759` | Tooltips in both themes |

Status, priority, semantic and diff colors:

| Token | Hex | Meaning / paired shape |
| --- | --- | --- |
| `--status-triage` | `#F08A5D` | `INBOX` / intake: ring with inward arrow |
| `--status-backlog` | `#9AA7BA` | `SOMEDAY` / backlog: dotted ring |
| `--status-unstarted` | `#C9D2DF` | `TODO` hollow ring; `NEXT` hollow ring + center dot |
| `--status-started` | `#E7B85C` | `ACTIVE` half-filled ring |
| `--status-waiting` | `#6FB7EC` | `WAITING` half-filled ring + pause bars |
| `--status-completed` | `#62C793` | `DONE` filled ring + check |
| `--status-canceled` | `#8B97A9` | `CANCELLED` / closed custom: ring + X |
| `--status-on-glyph` | `#08100B` | Check mark on completed fill |
| `--priority-none` | `#7C889B` | No priority: 8 px dash |
| `--priority-low` | `#9AA7BA` | Low (`[#C]`): one bar |
| `--priority-medium` | `#BAC4D4` | Normal (`[#B]`): two bars |
| `--priority-high` | `#E7B85C` | High (`[#A]`): three bars |
| `--success` / text / bg / border | `#62C793` / `#8FE0B5` / `#10261D` / `#22513C` | Success banners, saved state |
| `--warning` / text / bg / border | `#E7B85C` / `#F1CC82` / `#2A2212` / `#57431F` | Stale, caution, due ≤7 days, blocked |
| `--danger` / text / bg / border | `#F0716C` / `#FF9E99` / `#2E1618` / `#5F292C` | Conflict, errors, overdue, destructive |
| `--danger-solid` / hover / pressed | `#A92B27` / `#B8322E` / `#8E211F` | Destructive confirm buttons, white text |
| `--info` / text / bg / border | `#7AA2FF` / `#A9C4FF` / `#14213A` / `#2B4676` | Info callouts, read-only notice |
| `--diff-added-bg/gutter/word/text` | `#0F2A1E` / `#17402C` / `#1E5A3D` / `#A8E8C5` | Insertions in previews/source views |
| `--diff-removed-bg/gutter/word/text` | `#2C1417` / `#4A1F24` / `#6A2A31` / `#FFB4B0` | Deletions |
| `--diff-modified-bg/gutter/text` | `#2A2211` / `#4F401A` / `#F0D48C` | Changed lines/blocks |

Derived urgency is never a stored priority: `Overdue` uses `--danger` + alert
triangle; `Due today` uses `--danger` + calendar; `Due within 7 days` uses
`--warning` + calendar; `Blocked` uses `--warning` + link-block glyph; `Waiting`
uses `--status-waiting` + pause glyph. Every badge includes its word.

Label palette (pill chip: 6 px dot + label text `#DCE3ED` dark / `#1B2230`
light, 22 px high, radius full, 1 px border):

| Color key | Dark dot / bg / border | Light dot / bg / border |
| --- | --- | --- |
| slate | `#A4B0C2` / `#1B212B` / `#313A48` | `#566479` / `#EDF0F4` / `#D5DBE4` |
| blue | `#7AA2FF` / `#16233D` / `#2B4370` | `#2C58C7` / `#E8EFFC` / `#BDD0F6` |
| cyan | `#62C4D8` / `#10272D` / `#214B56` | `#176A7A` / `#E3F4F7` / `#B4DFE6` |
| green | `#62C793` / `#112A21` / `#234F3E` | `#13734A` / `#E5F5EC` / `#B5E3CC` |
| amber | `#E7B85C` / `#2B2313` / `#574521` | `#855600` / `#FBF2DE` / `#EBD29B` |
| orange | `#F08A5D` / `#2D1D15` / `#5B3727` | `#A6451C` / `#FCEDE5` / `#F0C6B1` |
| rose | `#F27D9B` / `#2D1820` / `#5E2F3E` | `#B23A5E` / `#FBEAEF` / `#F0BFCE` |
| violet | `#B39AEF` / `#221B38` / `#42356B` | `#5A3FA0` / `#EFEAFB` / `#D4C7F2` |

Labels receive a deterministic palette key from their Org tag; tags are never
recolored on rename. Inherited tags use the same pill with a 12 px lock glyph and
source in tooltip.

Avatar / initial circle tokens are invariant across themes because only the
single local profile uses them (topbar account menu, About, keyboard help):
20, 24, 28, 32 px circles; initials in IBM Plex Sans 600 at 42% of diameter,
white. Deterministic tones: blue `#2F5FC4`, cyan `#176A7A`, green `#1F7A54`,
amber `#8A6214`, orange `#A44A22`, rose `#A63A5C`, violet `#6246A8`, slate
`#4A5668`. No avatar appears in rows, cards or detail property rails v1.

### 4.2 Light theme guidance

Set `data-theme="light"` and `color-scheme: light`; honor `prefers-color-scheme`
until the user chooses. Light surfaces are cool paper-white, never pure-white
canvas; cards remain white with visible borders. Shadows carry more weight,
colored text darkens, and status colors switch to darker icon hues; never reuse
dark icon hues on white.

| Token group | Light values |
| --- | --- |
| Surfaces | canvas `#F7F8FA`; sidebar `#F1F3F6`; inset `#ECEFF3`; column `#F1F3F7`; column-hover `#EAEEF5`; surface-1/2 `#FFFFFF`; surface-3 `#F8F9FB`; hover `#EEF1F5`; hover-strong `#E5EAF1`; selected `#E6EEFC`; selected-hover `#DDE8FB`; checked `#E2EBFB`; visual `#D9E6FC`; group `#F1F3F7`; input `#FFFFFF`; code `#F3F5F8`; disabled `#EEF1F4`; scrim `rgba(20,25,34,.36)` |
| Borders | subtle `#E3E7ED`; default `#CDD4DF`; strong `#A9B4C4`; control `#7C8AA0`; control-hover `#5F6F88`; accent `#6E93E6`; danger `#E7A6A4`; warning `#E6C982`; success `#9ED8BE`; info `#A9C5F2`; disabled `#DDE2EA` |
| Text | primary `#141922`; secondary `#3C4759`; tertiary `#586579`; disabled `#8D97A6`; inverse `#FFFFFF`; accent/link `#2854C2`; link-hover `#173E9E`; on-accent `#FFFFFF`; selection `#141922` |
| Accent | accent `#2C58C7`; hover `#2550BA`; pressed `#2047A6`; solid/hover/pressed `#2C58C7` / `#2550BA` / `#2047A6`; subtle `#E8EFFC`; subtle-border `#BDD0F6`; focus `#2C58C7`; halo `rgba(44,88,199,.22)` |
| Status | triage `#A6451C`; backlog `#566479`; unstarted `#4F5D72`; started `#855600`; waiting `#176A9F`; completed `#13734A`; canceled `#5F6B7E`; `--status-on-glyph` `#FFFFFF` |
| Priority | none `#6B778A`; low `#566479`; medium `#4F5D72`; high `#855600` |
| Semantic | success `#13734A` / text `#0F623F` / bg `#E7F6EE` / border `#B5E3CC`; warning `#855600` / `#6B4500` / `#FFF4DC` / `#EBD29B`; danger `#B62E2A` / `#9C2420` / `#FDEBEA` / `#F2BDBB`; info `#2C58C7` / `#1D47B0` / `#E8EFFC` / `#B9CDF5`; danger-solid base/hover/pressed `#B62E2A` / `#A02623` / `#8E211F` |
| Selection / search | selection bg `#C9DBFB` text `#141922`; search-hit bg `#FFE7A3` text `#3A2900` |
| Diff | added bg/gutter/word/text `#E6F6ED` / `#BDE8D0` / `#A6E0C0` / `#124D33`; removed `#FDECEC` / `#F5C2C2` / `#F4B9B9` / `#7D1F1F`; modified bg/gutter/text `#FFF4D6` / `#F0D58B` / `#6B4E00` |

### 4.3 Contrast verification

Computed WCAG 2.x ratios, rounded to 2 decimals. Text requires ≥4.5:1; icons,
control boundaries and focus indicators ≥3:1. Disabled text is exempt but is
never used for meaningful content.

Dark text/icon colors across canvas / surface-1 / surface-2 / hover / selected
/ visual:

| Token | Hex | canvas | s1 | s2 | hover | selected | visual | Min |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| primary | `#EEF2F8` | 17.31 | 16.55 | 15.54 | 15.21 | 13.69 | 12.54 | 12.54 |
| secondary | `#BAC4D4` | 11.05 | 10.57 | 9.92 | 9.71 | 8.74 | 8.00 | 8.00 |
| tertiary | `#929EB2` | 7.18 | 6.87 | 6.45 | 6.31 | 5.68 | 5.20 | 5.20 |
| accent | `#7AA2FF` | 7.82 | 7.47 | 7.02 | 6.87 | 6.18 | 5.66 | 5.66 |
| accent text/link | `#A3C0FF` | 10.69 | 10.22 | 9.60 | 9.39 | 8.45 | 7.74 | 7.74 |
| focus | `#9BBCFF` | 10.21 | 9.77 | 9.17 | 8.97 | 8.08 | 7.40 | 7.40 |
| disabled (exempt) | `#657185` | 3.94 | 3.77 | 3.54 | 3.46 | 3.12 | 2.85 | 2.85 |
| backlog | `#9AA7BA` | 7.97 | 7.63 | 7.16 | 7.00 | 6.31 | 5.77 | 5.67 |
| unstarted | `#C9D2DF` | 12.75 | 12.19 | 11.45 | 11.20 | 10.08 | 9.23 | 9.07 |
| started / high | `#E7B85C` | 10.56 | 10.10 | 9.49 | 9.28 | 8.36 | 7.65 | 7.52 |
| waiting | `#6FB7EC` | 8.95 | 8.56 | 8.03 | 7.86 | 7.08 | 6.48 | 6.37 |
| completed | `#62C793` | 9.36 | 8.95 | 8.41 | 8.22 | 7.40 | 6.78 | 6.66 |
| canceled | `#8B97A9` | 6.57 | 6.29 | 5.90 | 5.77 | 5.20 | 4.76 | 4.68 |
| triage | `#F08A5D` | 7.87 | 7.53 | 7.07 | 6.91 | 6.22 | 5.70 | 5.60 |
| priority none / low / medium | `#7C889B` / `#9AA7BA` / `#BAC4D4` | 5.42 / 7.97 / 11.05 | 5.18 / 7.63 / 10.57 | 4.87 / 7.16 / 9.92 | 4.76 / 7.00 / 9.71 | 4.29 / 6.31 / 8.74 | 3.92 / 5.77 / 8.00 | 3.86 / 5.67 / 7.87 |
| danger / overdue | `#F0716C` | 6.74 | 6.45 | 6.06 | 5.93 | 5.33 | 4.88 | 4.80 |

Dark solid and subtle pairs: white on accent-solid `#3F6BD8` 4.88; on hover
`#4270DB` 4.59; on pressed `#355CC0` 6.10; accent-solid vs surface-2 3.58.
White on danger-solid `#A92B27` / hover `#B8322E` / pressed `#8E211F` = 6.86 /
5.94 / 8.80. Semantic text on subtle bg: success 10.25, warning 10.25, danger
8.52, info 9.19, accent-subtle 8.05, search hit 7.43, text selection 11.14.
Diff text on bg/word: added 10.96/5.81, removed 10.17/6.24, modified 10.86/6.97.
Label chip text on all eight dark bgs is 11.80–12.87. Initials on avatar tones
are 5.29–7.44. Control border `#5B6980` against canvas/s1/s2/hover is
3.50/3.34/3.14/3.07; focus `#9BBCFF` is ≥7.40 on every surface.

Light theme minima across its surfaces: primary 13.99, secondary 7.45,
tertiary 4.69, accent/link `#2C58C7` 5.01, accent-text `#2854C2` 5.31, focus
`#2C58C7` 5.01; statuses triage 4.78, backlog 4.77, unstarted 5.31, started
5.01, waiting 4.63, completed 4.66, canceled 4.29 (icon-only ≥3), priority none
3.60 (icon ≥3), low 4.77, medium 5.31, high 5.01; danger `#B62E2A` 4.89. White
on accent-solid `#2C58C7` 6.31; white on danger-solid `#B62E2A` 6.15; light
control border `#7C8AA0` ≥3.00 on canvas/s1/hover/selected. Light semantic text
on subtle bg: success 6.63, warning 7.76, danger 6.79, info 7.05, search hit
11.50, selection 12.59; labels `#1B2230` on all eight bgs 13.53–14.31.

Usage rules: 90% of pixels are surfaces, borders or neutral text; accent is
limited to primary action, focus, active nav icon, links, selection rail and
progress. Never write status sentences in the status color; color the glyph,
keep text `--text-primary`/`--text-secondary`. Semantic banner/danger colors
are never reused for decoration. On selected, checked and visual backgrounds
all text tokens remain AA, so do not darken text ad hoc. Forced-colors mode must
keep shapes/borders and use system `CanvasText`, `Highlight`, `ButtonText`.

## 5. Foundations

### 5.1 Spacing and sizing

4 px base grid: `--space-0: 0`; `0-5: 2`; `1: 4`; `1-5: 6`; `2: 8`;
`2-5: 10`; `3: 12`; `3-5: 14`; `4: 16`; `5: 20`; `6: 24`; `7: 28`; `8: 32`;
`10: 40`; `12: 48`; `14: 56`; `16: 64`; `20: 80`; `24: 96`.

Common spacing: icon-to-label 6 px (compact 4); row cell gap 8; button gap 6;
chip group gap 6; form field row gap 12; property row gap 8; section gap 24
(dense 16); pane padding 16 (detail 16–24, peek 20 24, modal 20 24); banner
padding 10 12; toast padding 12 14. Control heights are 24/28/32; icon button
width equals height; table/row hit targets never under 24×24 and touch hits
44×44. Minimum modal inset 16; modal header 52, footer 60.

### 5.2 Radii, borders, elevation

| Token | Value | Applied to |
| --- | --- | --- |
| `--radius-xs` | 4 px | Checkbox, inline code, small swatch, keycap |
| `--radius-sm` | 6 px | Buttons, inputs, sidebar items, tabs, menu items, filter chip, property trigger |
| `--radius-md` | 8 px | List rows, cards, comment cards, banner, toast, segmented track, drop indicator |
| `--radius-lg` | 10 px | Popover/menu, toast, comment composer |
| `--radius-xl` | 12 px | Modal, command palette, peek top-left, board column, empty-state tile |
| `--radius-full` | 9999 px | Status glyph circle, avatar, count badge, label pill, switch |

Borders are 1 px everywhere; selected/checked items add a 2 px accent rail or
2 px inset focus ring, never a thicker resting border. Elevation is paired:

| Level | Background | Border | Shadow | Examples |
| --- | --- | --- | --- | --- |
| 0 Canvas | `--bg-canvas` | none | none | View, topbar, list rows resting |
| 0 Sidebar | `--bg-sidebar` | right subtle | none | Sidebar |
| 1 Surface | `--bg-surface-1` | subtle/default | none | Board cards, comments, column, inputs on canvas |
| 2 Raised | `--bg-surface-2` | `--border-default` | `--shadow-2` | Menus, pickers, command palette, toasts, modal, peek |
| 3 Overlay | `--bg-surface-2` | `--border-default`/strong | `--shadow-3`/`--shadow-4` | Peek (`shadow-4`), drag card (`shadow-3`), composition popovers |

Shadows dark: `--shadow-1: 0 1px 2px rgba(0,0,0,.28)`;
`--shadow-2: 0 8px 24px rgba(0,0,0,.42)`;
`--shadow-3: 0 16px 48px rgba(0,0,0,.56)`;
`--shadow-4: 0 24px 72px rgba(0,0,0,.64)`. Light: `0 1px 2px
rgba(16,24,40,.06)`, `0 8px 24px rgba(16,24,40,.12)`, `0 16px 48px
rgba(16,24,40,.18)`, `0 24px 72px rgba(16,24,40,.22)`. Never use blur filters
on surfaces; scrims are solid translucent fills.

Layers, low to high: base 0, sticky group/column headers 10, sticky view header
20, sidebar 30, overlay scrim 40, peek sheet 45, popover/picker/menu 50,
modal/composer 60, command palette 70, toast 80, tooltip 90. Focus order
follows visual z-order. Popovers opened from inside a sheet/palette mount at the
highest open layer (minimum 50); tooltips always 90.

### 5.3 Focus and selection

- Focus ring: `outline: 2px solid var(--focus); outline-offset: 2px` on buttons,
  inputs, tabs, chips, links, checkboxes, menu items. For rows, cards, tabs and
  controls flush to a panel, use inset ring `box-shadow: inset 0 0 0 2px
  var(--focus), inset 0 0 0 3px var(--bg-canvas)` with radius 8 so it is never
  clipped and remains visible on selected/visual fills. Focus is visible only
  for `:focus-visible`; programmatic focus on a dialog container is not ringed.
- Text selection uses `--selection-bg`/`--selection-text`; search hits use
  `--search-hit-bg`/`--search-hit-text`; the current search hit adds a 2 px
  `--accent` inset border.
- Peek row: `--bg-selected` + 2 px accent rail at x = 2, top/bottom 8; the row
  keeps this indicator while focus is inside peek.
- Multi-checked row: `--bg-checked`, checked 16 px checkbox in gutter; hover
  `--bg-selected-hover`; checked + peek row keeps accent rail.
- Visual range: contiguous rows `--bg-visual`; anchor row top and cursor row
  bottom get 2 px `--accent` edge lines and a 6 px endpoint dot in the gutter.
  Visual range is never encoded by fill alone.
- Disabled controls: bg `--bg-disabled`, border `--border-disabled`, text
  `--text-disabled`, cursor not-allowed, no hover change; reason tooltip or
  adjacent explanation. Read-only is not dimmed wholesale; mutation controls
  are disabled with "Vault is read-only" tooltip and a visible read-only chip.

### 5.4 Original brand mark and iconography

Brand mark (`exp-mark.svg`, original): 24×24 grid, rounded tile radius 6, fill
`--bg-surface-1`, 1 px `--border-strong`; three ascending rounded bars 3 px
wide, 1.5 px radius, bottoms aligned at y = 19: heights 5, 8, 12 at x = 6,
10.5, 15; fills `#7AA2FF`, `#98B9FF`, `#D6E4FF`; optional 1.25 px radius dot at
`(18, 4.25)` `#EEF2F8`. Works at 16/20/24/32. Wordmark "Exponential" IBM Plex
Sans 600, 13/18, tracking `-.01em`. Touch icon: 1024 square `#0B0D11`, mark
512 centered, corner radius 224. No gradients, no copied marks. Clearspace ≥
one bar width (3 px at 24); minimum mark size 16 px. Monochrome variant uses
currentColor for bars and drops the dot.

Icons are original inline SVG outlines on a 16×16 grid, 1.5 px stroke, round
caps/joins, 2 px corner radii, `fill="none"`, `currentColor`. Sizes: 12 px
inside metadata chips only; 14 px status glyph in rows/groups and trailing
badges; 16 px default in buttons, menus, nav, properties; 18 px collapsed rail;
20 px empty-state tile glyph; 32 px empty-state tile container. Icons never
scale below 12 or above 24 in app chrome. Filled geometry is allowed only for
status glyph halves, check marks, priority bars, unread dots and panel toggle
indicators. Use an SVG sprite (`<symbol id="i-*">`) bundled locally; icons are
`aria-hidden="true"` and adjacent text supplies the name; icon-only buttons
need `aria-label` and tooltip.

Required icon set (name → use): `mark`; `plus` (new task, add column, add
filter); `search`; `help`; `refresh`; `inbox`; `my-work` (diamond-check);
`triage` (inward arrow); `views` (stacked rows); `project` (cube); `goal`
(flag/target); `cycle` (loop arc); `roadmap` (timeline bars); `calendar`;
`note` (page); `favorite` (star, outline/filled when active); `clock` (recents,
timestamps); `archive`; `settings` (gear); `chevron-up/down/left/right`;
`arrow-left/right`; `more-horizontal`; `filter` (funnel); `sliders` (display);
`sort`; `list`; `board` (four rectangles); `panel-left`; `panel-right`
(peek); `save-view` (bookmark); `close` (×); `check`; `drag-grip`; `lock`;
`link`; `external-link`; `paperclip`; `flag` (blocked); `alert-triangle`;
`alert-circle`; `info`; `ban` (cancel); `copy`; `edit-pencil`; `trash`;
`undo`; `redo`; `command`; `keyboard`; `wifi-off`/offline; `stale`
(clock-rotate); `unfold` (show more); `fold` (show less); `file` (source);
`number` (ID copy); `save`/disk for drafts. Status glyphs and priority signals
are dedicated components specified below, not general icons.

### 5.5 Status and priority glyphs

All glyphs are 16×16 viewBox, rendered 16 px (14 px in list rows/groups, 18 px
in pickers/headers), stroke width 1.75 on the 16 grid. Circle center 8,8 radius
5.25. Fill half paths from top center clockwise to bottom center. Shapes:

| State | Shape | Token | Org mapping |
| --- | --- | --- | --- |
| Triage | Ring + inward arrow from top-right to center | `--status-triage` | `INBOX` |
| Backlog | Dotted ring, dash `1.6 2.1`, round caps | `--status-backlog` | `SOMEDAY` |
| Unstarted | Hollow ring | `--status-unstarted` | `TODO`; custom open keyword fallback |
| Next | Hollow ring + 2 px center dot | `--status-unstarted` | `NEXT` |
| Started | Ring + right half filled | `--status-started` | `ACTIVE` |
| Waiting | Ring + right half filled + two 1.5 px pause bars at x 6.3/9.7 | `--status-waiting` | `WAITING` |
| Completed | Filled circle + check stroke `--status-on-glyph` | `--status-completed` | `DONE` |
| Canceled | Ring + X path (5.6,5.6 to 10.4,10.4 and mirror) | `--status-canceled` | `CANCELLED`; custom terminal fallback |

Priority is shape-only plus reversible color: no priority = 8×1.5 px dash;
low = one 2.5×4 px rounded bar; normal = two bars heights 4/7 px; high = three
bars heights 4/7/10 px, gap 1.5 px, baseline aligned. High uses
`--priority-high`; others use their tokens. No four-bar or exclamation glyph;
Urgent is not a stored priority in schema v1. Derived urgency badges use the
semantic tokens in §4.1.

### 5.6 Chips, badges, counts, progress, separators, scrollbars

- Label pill: height 22 (20 dense), radius full, padding `0 8px 0 7px`, gap 6,
  6 px dot, 12/16 500 text, 1 px border; max-width 168 px, ellipsis; remove `×`
  in picker/editor is 16×16 inside a 24×24 hit area. On cards, label row shows
  max one visual line and a `+N` compact pill.
- Filter chip: see §2.5. Property chip (non-removable trigger in property grid):
  height 28, radius 6, bg `--bg-surface-1`, border default, 12/16, icon 14,
  chevron 12 tertiary; placeholder uses `--text-tertiary`; hover border strong.
- Count badge: height 20, min-width 20, padding `0 6px`, radius full, 11/16
  mono 500, bg `--bg-surface-3`, border subtle, text secondary. Active nav item
  count uses `--accent-subtle` bg, `--accent-subtle-border` border,
  `--text-accent`. Unread dot: 6 px `--accent`, 2 px `--bg-canvas` ring.
- Derived badges: height 22, radius 6, padding `0 6px`, gap 4, 12/16 500, icon
  12 px, bg/border/text from semantic token. Examples: `Overdue` danger,
  `Due today` danger, `Due in 3 days` warning, `Blocked` warning, `WAITING`
  waiting status. Always include the word.
- Progress: section count text `2/4 done · 1 cancelled` 12/16 tertiary mono
  for numbers. Inline ring 12 px, stroke 1.5, track `--border-default`, fill
  `--accent` (complete: `--status-completed`), plus text. Bar height 4 px
  (dense 3), radius full, track `--bg-surface-3`, fill accent; never a bar
  without adjacent `n/m` or percent text. `aria-valuenow/min/max` and
  `aria-label` required. Checklist progress counts only checklist items;
  sub-task progress excludes cancelled work per workflow doc.
- Separators: horizontal 1 px `--border-subtle`; vertical 1 px same; section
  spacing 24 px (16 dense); inline dot separator 3 px dot tertiary with 6 px
  margins. No double rules; sticky header bottom border replaces a separator.
- Scrollbar overlay width 10 px (8 dense), transparent track; thumb radius
  full, 2 px transparent border with background-clip content-box; colors
  `rgba(255,255,255,.12)` / `.20` hover / `.28` active; light
  `rgba(20,25,34,.18)` / `.28` / `.38`; min thumb 32 px. Hidden until scroll on
  macOS-style overlay, always visible when `overflow` is the only affordance.

### 5.7 Loading, skeletons and motion

Skeleton tokens: base `#131821`, highlight `rgba(255,255,255,.06)`; light base
`#E8ECF2`, highlight `rgba(255,255,255,.75)`. Blocks radius 4. Shapes mirror
final geometry: list = 160×16 group header plus 32–40 px rows (16 circle, 48×8
key, 16 status, 42% title 10 px); board = card min-height with two text bars;
detail = 62%×24 title, 40%×12 meta, prose lines 100/96/88/72%, then section
tiles. Shimmer is a 60%-wide radial highlight pseudo-element sweeping
`translateX(-120%)→160%` over 1800 ms ease-in-out, clipped by `overflow:hidden`.
No layout shift when content arrives. Spinners only after 300 ms delay: 16 px
ring, 1.5 px stroke, 800 ms rotation; always paired with text where space
allows. Reduced motion: static skeleton blocks at 60% opacity, no sweep, no
rotation, spinner replaced by static ring + "Loading…" text.

Motion tokens: `--dur-1: 80ms` (hover/press ink), `--dur-2: 120ms`
(menus/tooltips/popover enter), `--dur-3: 180ms` (modal, toast, dialog, banner),
`--dur-4: 240ms` (peek slide, drawer). Easings: `--ease-out:
cubic-bezier(.16,1,.3,1)` for entering; `--ease-standard: cubic-bezier(.2,0,0,1)`
for transforms/opacity; `--ease-exit: cubic-bezier(.4,0,1,1)` for exits.
Transitions: hover bg/border 80 ms standard; pressed background 0 ms; menu
opacity + 4 px upward settle 120 ms out, exit 80 ms no transform; modal/scrim
opacity + scale `.98→1` 180 ms out; peek translateX `16px→0` + opacity 180 ms
out, close 120 ms exit; toast translateY `8px→0` + opacity 180 ms; tooltip
opacity 120 ms after 350 ms hover delay (0 ms on focus); skeleton 1800 ms;
spinner 800 ms rotation. No animation of layout properties, no bounce, no
selection/scroll easing (except `scroll-behavior: smooth` only for explicit
"scroll into view" and disabled under reduced motion).

`@media (prefers-reduced-motion: reduce)`: set all durations to `0.01ms`, all
entrance transforms to `none`, disable skeleton sweep and spinner rotation,
disable scroll snapping and smooth scrolling, keep instant state changes and
visible static loading text. Functionality never depends on animation.

## 6. Core controls

- Button base: inline-flex center, gap 6, height 28, padding `0 10px`, radius
  6, border 1 px transparent, 13/20 500, white-space nowrap, user-select none.
  Small 24 px / 12 px text / padding `0 8px`; large 32 px / padding `0 12px`.
  Icon button width = height, padding 0. Hover transition 80 ms. Pressed moves
  no geometry; darken fill. Focus ring. Disabled tokens; no opacity hacks.
  - Primary: bg `--accent-solid`, text `--text-on-accent`, hover
    `--accent-solid-hover`, pressed pressed token. One primary per region.
  - Secondary: bg `--bg-surface-1`, border `--border-default`, text primary;
    hover bg `--bg-surface-2`, border strong. On raised surface-2 use
    bg `--bg-surface-3`.
  - Ghost: transparent, text secondary; hover bg hover + text primary; active
    bg selected. Toolbar icon buttons are ghost until selected.
  - Danger: secondary geometry, bg `--danger-bg`, border `--danger-border`,
    text `--danger-text`; hover border `--danger`, bg keeps; destructive final
    confirm uses `--danger-solid` + white.
  - Toggle/selected: bg `--bg-selected`, border `--accent-subtle-border`, text
    primary.
- Inputs/textarea: height 28 (24 sm, 32 lg), radius 6, bg `--bg-input`, border
  1 px `--border-control`, padding `0 8px`, 13/20 primary, placeholder
  `--text-tertiary`. Hover `--border-control-hover`; focus border `--accent` +
  focus ring; invalid border `--danger` + 12/16 `--danger-text` message linked
  by `aria-describedby`; disabled tokens. Textarea padding `8px 10px`, 14/22,
  min-height 88, max-height 240 in composer, vertical resize allowed in
  full-page editor only. Select is a button with chevron 14, not a native
  arrow; picker opens popover. Search input has leading 14 px search icon.
- Checkbox 16×16, radius 4, border 1.5 `--border-control`, bg `--bg-input`;
  checked/indeterminate bg `--accent-solid` border `--accent-solid` with
  12 px mark `--text-on-accent`; focus ring; label hit area ≥28 px high.
  Radio 16×16 circle, 6 px inner dot accent when selected. Switch 28×16 track,
  radius full, thumb 12 px at 2 px inset; off bg `--bg-surface-3` + border
  control, on bg `--accent-solid` border accent-solid, thumb white; focus ring;
  label text 13/20 and full label clickable.
- Segmented control: track height 28 (dense 24), padding 2, radius 6, bg
  `--bg-surface-1`, border default, gap 2. Segment height full, min-width 28,
  radius 4, icon 16; selected bg `--bg-surface-3`, icon/text primary, subtle
  `--shadow-1`; unselected tertiary; hover text primary. Each segment is a
  radio/button with `aria-pressed` or `role=radio aria-checked`.
- Keycap: inline-flex center, min-width 20, height 20, padding `0 5px`, radius
  4, bg `--bg-surface-2`, border `--border-default`, bottom inset shadow
  `inset 0 -1px 0 rgba(255,255,255,.06)`, 11/16 500 mono `--text-secondary`.
  Modifier groups use 2 px gap: `⌘ K` on macOS, `Ctrl K` elsewhere; arrows `↑`
  `↓`; Enter `↵`; Escape `Esc`; Space `Space`. In primary buttons hints inherit
  text color and use `rgba(255,255,255,.14)` bg/border. `<kbd>` is `aria-hidden`
  when the action name already conveys it; otherwise include shortcut in
  `aria-keyshortcuts`.

## 7. Component specifications

### 7.1 Issue row (list)

```text
┌ inset 8 ──────────────────────────────────────────────────────────────────────┐
│ [☐/⋮/▮]  HIGH   CORE-12  ◐  Draft launch note          #writing  Dec 31  ⋯    │ 40 px
│  24 gutter 18 prio 68 key 16 glyph flex title          chips      meta        │
└───────────────────────────────────────────────────────────────────────────────┘
```

Grid: `24px 20px 68px 16px minmax(0,1fr) auto`, column-gap 8, align-items
center, min-height `--row-h`, padding `0 8px`, radius 8, `position: relative`.
Left gutter holds drag grip (hover/focus in manual ordering), priority glyph,
or checkbox when hover / any-checked / Shift; one control visible at a time,
always in DOM with accessible names. Key column 11/16 mono 500 uppercase
tertiary ellipsis, `title` and accessible full key. State glyph 14 px. Title
13/20 500 primary single-line ellipsis; completed/canceled rows keep full
contrast but title gets `text-decoration: line-through` with
`text-decoration-color: --text-tertiary` and `text-decoration-thickness: 1px`
(not opacity), plus status glyph and accessible state. Trailing metadata in
fixed order: labels (dot pills, max two + `+N`), project chip, date chip
(calendar icon + `Mon D`; overdue/today danger text on semantic subtle pill,
≤7 days warning, otherwise secondary), progress `2/4` mono with tiny ring,
blocked flag badge. All trailing metadata is hidden per container-query rules
in §2.6. Row click on title/card opens full task; middle click not intercepted;
peek icon (panel-right 14) appears on hover/focus as a 24 px icon button before
overflow; overflow `⋯` 24 px appears on hover/focus and on context-menu key.

States in priority order: dragging (`--bg-surface-2`, `--shadow-3`, border
strong) > inline editing (row expands, title becomes input 28 px; Enter/
Mod-Enter commits, Esc restores, error text below) > visual endpoint > checked
> peek-current > hover > rest. Hover bg `--bg-hover`; peek-current bg
`--bg-selected` + 2 px accent rail; checked bg `--bg-checked` + checked box;
visual bg `--bg-visual`; focus inset ring applies on top of any fill. Child
sub-task rows use 32/28 px height, indent 20 px per level (max visible 4) with
a 1 px vertical guide, omit drag/priority columns unless manually ranked, and
show completion checkbox, key, title, state word or glyph, priority, deadline
badge; canceled children use canceled glyph and strikethrough.

### 7.2 Board column and card

```text
┌ column 276 ──────────────────┐   ┌ 276 ─────────────────────────┐
│ ◐ ACTIVE   3            + ⋯ │36 │ ◌ SOMEDAY   0            + ⋯ │
│ ┌ card 260 ────────────────┐ │   │ ┌ dashed empty body ───────┐ │
│ │ #writing  #launch        │ │   │ │        No tasks          │ │
│ │ Draft launch note,       │ │   │ └──────────────────────────┘ │
│ │ check every link and     │ │   └──────────────────────────────┘
│ │ confirm screenshots.     │ │
│ │ CORE-12  ▮  ⚑ Blocked    │ │
│ │ Dec 31          ◔ 2/4    │ │
│ └──────────────────────────┘ │
└──────────────────────────────┘
```

Card padding `--card-pad`, min-height `--card-min-h`, radius 8, bg
`--bg-surface-1`, border 1 px `--border-subtle`, flex column gap 8 (dense 6).
Contents in order: label pills row (max one line, `+N`); title 13/20 500 primary
(line-height 18 dense), clamp 3 comfortable / 2 dense with ellipsis; footer
flex wrap gap 6: key 11/16 mono tertiary, priority glyph 14, optional state
chip when column grouping is not state, date chip, blocked flag, sub-task
progress; `+N` meta overflow if needed. Description never appears on cards.
Hover border `--border-strong`, bg `--bg-surface-2`; peek-current border
`--accent` + 2 px accent rail at left inset 4 top/bottom 6 + bg selected;
checked border accent + checked checkbox 16 px top-left overlay in a 24 px
hover target (card padding still aligns; checkbox floats at -8px offset inside
card, no reflow); focus inset ring; dragging shadow-3; disabled read-only has
no checkbox or add button. Column header: status glyph 14 (or property swatch),
label 13/20 500 primary, count 12/16 mono tertiary, spacer, add 24, overflow
24. `+` adds a task prefilled to that column group. Column is a `section` with
`aria-label="<Group> · N tasks"`; cards are buttons/links to task detail, not
draggable without keyboard move commands (drag is pointer equivalent only).

### 7.3 Full task page and peek sheet

```text
 FULL TASK PAGE (max 1120, centered, 16 px side pad)              PEEK (560, full height below topbar)
┌ Back  All tasks / CORE-12        Copy link  Copy ID  ⋯ ┐       ┌ Peek                                      ⌘Space × ┐
├──────────────────────────────────────────┬──────────────┤       │ ←  CORE-12  [Copy ID]                  [Open ⏎]  │
│ Draft the launch note                    │ State  [ACTIVE]│      │ Draft the launch note                  (e to edit)│
│                                          │ Priority [High]│      │ ── Properties ─────────────────────────────────── │
│ Description                       [Edit] │ Project [Exp.] │      │ State [ACTIVE]   Priority [High]                  │
│ Prose 14/22, 70 ch max; checklists;      │ Milestone [—]  │      │ Project [Exp.]   Milestone [Private beta]         │
│ inert code/source blocks; unknown Org    │ Cycle  [not set]│     │ Cycle [not configured]   Labels [#writing × +]    │
│ syntax stays verbatim in a mono well.    │ Labels [#writing│      │ Scheduled [Dec 27]  Deadline [Dec 31]             │
│                                          │ Scheduled [Dec]│      │ Effort [1:30]   Energy [high]   Parent [—]        │
│ Sub-tasks 2/4 done · 1 cancelled  [+ Add]│ Deadline [Dec] │      │ ── Relations  Blocked by 2 · Related 1 ────────── │
│ ┌ checklist rows 40 px, nested indent ──┐│ Effort  [1:30] │      │ Blocked by  TASK-7 Ship checklist            ×    │
│ │ ☐ TASK-4 Draft paragraph  NEXT  High ││ Energy  [high] │      │ Related to  TASK-9 Launch copy               ×    │
│ └──────────────────────────────────────┘│ Parent   [—]  │      │ ── Description ───────────────────────────────── │
│                                          │ Relations      │      │ Apply the draft checklist in reverse…             │
│ Activity                                 │  Blocked by 2  │      │ (collapsed at 16 lines → [Show more])              │
│ 2026-12-24 09:10 State "NEXT" from "TODO"│  Blocking 0    │      │ ── Sub-tasks  2/4 done · 1 cancelled      [+ Add] │
│ ┌ Comment card ────────────────────────┐ │  Related 1     │      │ ☐ TASK-4  Draft paragraph      NEXT    High       │
│ │ me · 09:12                    edit ⋯ │ │ Links & source │      │ ☐ TASK-5  Review with self     NEXT                │
│ │ Start with the summary.              │ │  tasks.org:142 │      │ ── Activity ───────────────────────────────────── │
│ └──────────────────────────────────────┘ │  ID 019b3f6e…  │      │ 09:10  State "NEXT" from "TODO" (logbook)         │
│ ┌ Write a comment…            ⌘↵ Post ┐ │                │      │ 09:12  Comment · me: "Start with the summary."    │
└──────────────────────────────────────────┴──────────────┘       │ ┌ Write a comment…                       ⌘↵ Post ┐ │
                                                                   └────────────────────────────────────────────────────┘
```

Full page: top border-bottom, detail header 44 px sticky at top of content
scroller; left breadcrumb ghost button 28 px + 13/20 secondary path, current
key mono 12/18; right Copy link/Copy ID ghost buttons 28 (labels collapse to
icons <1200), overflow icon. Main grid: left `minmax(0,1fr)` capped 760, right
300, gap 32, content max 1120 with 16 side padding (inner 1088). Below 1100 px
viewport (or when main region width <860 px) the right rail moves below the
left column as a two-column property grid; under 640 px one column. Left
sections in order: title (`3xl`, editable, hover shows subtle 6 px radius hover
wash and pencil icon, focus ring), Description, Sub-tasks, Activity. Section
spacing 28 px; section headings 16/24 600 with a 1 px rule below; Description
header includes a 28 px `Edit` ghost button and `i` key hint. Description prose
14/22 secondary, paragraph gap 12, links accent underline on hover, inline code
and code blocks per tokens, checklist rows 32 px with 16 px checkbox and text
wrapping; unsupported Org blocks render in a 12/19 mono well (`--bg-inset`,
border subtle, padding 10 12, horizontal scroll, label "Unsupported Org block
shown as source"). Empty description: tertiary "Add a description…" inside a
40 px dashed-border hover target.

Right rail order is fixed by workflow doc: State, Priority, Project, Milestone,
Cycle (disabled with "Cycle not configured" when unavailable), Labels,
Scheduled, Deadline, Effort, Energy, Parent, then separated relation groups
(Blocked by, Blocking, Duplicate of, Duplicated by, Related to), Links &
attachments, Source & timestamps. Property row: height 32, radius 6, margin
inline -8, padding `0 8px`, display grid `88px minmax(0,1fr)` gap 8, align
center; label 12/16 tertiary; control is a trigger button 28 px high,
gap 6, icon 14, value 13/20 primary or placeholder tertiary, chevron 12 hidden
until hover/focus; hover row bg `--bg-hover`; pending state shows 12 px static
ring + value; stale reverts value and raises inline alert. Relations are 32 px
rows: small glyph, key 11 px mono, title 13 px truncate, remove × 24 px on
hover/focus; `+ Add` 24 px ghost button on group heading. Source rows show
copyable file path:line, full UUID wrapped mono, key, timestamps; missing
timestamps say "not recorded" (never fabricated).

Peek sheet: fixed below topbar, right 0, height calc(100dvh - 48px), width 560
default, min 440, max 760, resizable by an 8 px left-edge handle (visual 2 px
line on hover/focus, keyboard arrows change width by 16 px, persisted per
device). Background `--bg-surface-2`, left border `--border-default`,
top-left radius 12, `--shadow-4`; no backdrop scrim at ≥1024 and no reflow of
the list behind it. Header 44 px sticky inside sheet: back button when stack
depth >1, key mono 12/18, Copy ID 24 px, spacer, Open full page icon + key
hint `↵`, Close ×. Body scrolls independently; padding `16px 20px 48px`.
Title 22/28 600, wraps; then compact Properties two-column grid (label 12/16
tertiary above/beside 28 px trigger, column gap 16, row gap 8; single column
<520), Relations, Description (14/22, clamped to 16 lines with `Show more` /
`Show less` 28 px ghost button), Sub-tasks, Activity and composer. Activity
sits above bottom padding; composer is sticky bottom 0 within the sheet with
bg surface-2 top border subtle, padding 12 20, so it remains reachable without
covering text. At <1024 sheet becomes inset 0 below topbar, width 100%,
radius 0, bg surface-2, with a scrim `--bg-scrim` over content, `role=dialog
aria-modal=true`, focus trapped; Escape/Space close and restore focus to row.
At <720 the sheet replaces content with a back button and no scrim; the route
remains the view route with peek state in history per workflow doc. Long
property pickers open as popovers anchored to the trigger, flipping above when
<320 px remain below.

### 7.4 Activity, comments and thread

```text
Activity                                              [Unsubscribe]
● 09:10   State "NEXT" from "TODO" · logbook                                  (system event)
│
● 09:12   ┌──────────────────────────────────────────────────────────────┐
│         │ me · 2026-12-24 09:12                              edit  ⋯  │
│         │ Start with the summary, then the checklist.                  │
│         │ [Reply]                                                      │
│         └──────────────────────────────────────────────────────────────┘
│           │ (replies indent 28 px, 2 px rule; resolved threads collapse)
● 09:30   ┌ Write a comment…                                      ⌘↵ Post ┐
          └ Draft stored on this device                                  ┘
```

Activity list gap 12 px; vertical 1 px `--border-subtle` connector runs at
x = 13.5 through avatar centers between items. System events (derived LOGBOOK
state changes, closure marker, comment creation/edit/delete if stored) are
minimal: 16 px hollow timeline dot at x = 6 (inside 28 px column), single line
12/16: timestamp sans 12/16 tabular tertiary (`2026-12-24
09:12`), then actor/action: actor 13/20 500 secondary, text 12/16 tertiary,
separator `·`, source label ("logbook") tertiary. No fabricated events; if
timestamp absent, omit event. Comment card: 28 px avatar in left column; card
surface-1, border subtle, radius 8, padding `10px 12px`; header row actor 13/20
500 primary, timestamp 12/16 tertiary tabular, actions Reply/Edit/More 12/16
ghost text buttons 24 px high appearing on hover/focus-within (always present
for keyboard focus order); hover border strong. Body 14/22 secondary, paragraph
gaps 8, inline code/links styled; edited marker "edited" tertiary. Replies
indent 28 px with 2 px `--border-subtle` vertical rule, gap 8, same card
reduced padding `8px 10px`; threads with a resolved comment schema collapse to
a 32 px row: check glyph + "Resolved thread · 3 replies" 12/16 secondary +
chevron; expanding shows cards. Reaction UI is excluded by scope; no placeholder
buttons. Composer when comments storage exists (otherwise omit and show the
12/16 tertiary diagnostic "Comments are not configured for this vault"):
border-control, bg input, radius 10, padding 8 10; textarea 14/22 min-height
56 auto-grow to 240; footer row has no attachments in v1: only draft status
12/16 tertiary left and 28 px primary `Post` button right with key hint.
Post disabled while empty/whitespace or pending; ⌘↵ submits; Esc on dirty
prompts Save draft / Discard / Keep editing (modal confirmation spec). Draft
chip 11 px mono tertiary "Draft saved locally". Stale conflict keeps draft and
shows danger banner inside composer ("File changed on disk. Reload to post."),
never auto-retries.

### 7.5 Property pickers

Picker triggers are 28 px (dense 24) buttons: ghost in property rows, outlined
chip in property grid; 13/20 value, 14 px icon left optional, 12 px chevron
right; pending shows 12 px ring after 300 ms and ignores repeat activation.
Popover: surface-2, border default, radius 10, shadow-2, padding 4, min-width
240, width 280 for state/priority/project/labels, 320 for dates/reminder,
max-width `calc(100vw - 24px)`; opens 4 px below trigger (8 px if room), flips
above with 4 px gap; focus moves to search input (if present) or selected item;
Arrow keys move active option, Enter chooses, Escape closes and restores focus
to trigger, Tab closes. Type-to-filter matches label and aliases (`a/high`,
`b/normal`, `c/low`, `none`; state keywords case-insensitive; numeric prefix
shown for 1–9 quick choices). Option row min-height 32 (dense 28), padding
`0 8px`, radius 6, gap 8, 13/20 primary; leading glyph/icon 16, trailing check
16 accent; selected check + `aria-selected`; active highlight `--bg-selected`;
hover `--bg-hover`; option description 12/16 tertiary under a 2-line option if
needed. Group labels 11/16 overline tertiary; separators 1 px; footer hint row
32 px border-top subtle 12/16 tertiary ("↑↓ move · ↵ select · Esc close").
Empty search: 32 px padding, 13 px "No matches" + 28 px "Create tag \"…\""
ghost (labels only). State picker lists declared keywords in workflow order,
terminal keywords after 1 px divider; footer shows "Terminal" label. Priority
picker lists No priority / High (A) / Normal (B) / Low (C) with priority icons
and cookie hint. Labels picker: multi-select with checkboxes, 6 px dots, remove
chips in trigger; inherited tags listed with lock glyph and file/ancestor
source, not removable. Project picker: searchable flat list grouped by file if
needed; selecting shows destination preview ("Moves task to projects/web.org
under Web") when cross-file; clear "No project" only if not structurally
inside a project. Milestone trigger disabled with reason until project set.
Cycle trigger disabled with "Cycle not configured". Date/time pickers: 320 px
popover, 7-column calendar grid, cells 32×32 radius 6, today ring, selected
accent-solid; quick options list (Today, Tomorrow, Next week, Clear), time
toggle and inputs; invalid date keeps popover open with danger error. Effort
input uses monospace `H:MM`, validation 12/16 danger. Energy picker: Inherit
(shows effective value), Low, Medium, High. Relation/entity pickers: search by
title/key/tag, exclude self/descendants, result row 32 px with key mono 11,
title 13, state glyph 14; selecting cross-file relation opens preview modal
with confirm. Every picker has `role=listbox`, options `role=option`,
`aria-activedescendant` on focusable search/container; trigger has
`aria-haspopup=listbox` and `aria-expanded`.

### 7.6 Remaining overlays and feedback

**Command palette** (`Mod-K`): scrim `--bg-scrim`, panel 640 px wide, top 12vh,
max-height min(560 px, calc(100dvh - 96px)), surface-2, border default, radius
12, shadow-3. Input row 52 px: search/command icon 16, input 15/22 primary,
`Esc` keycap right. Results scroll region with 8 px padding; section labels
24 px overline tertiary with count; item 40 px, radius 6, padding `0 8px`, gap
10, icon 16 tertiary, title 13/20 primary, secondary hint 12/16 tertiary right
or below, keycaps right; active item bg `--bg-selected`, 2 px accent rail
inset left. Footer 32 px border-top subtle: key hints `↑↓ Navigate`, `↵ Run`,
`Tab Complete`, `Esc Close` (hide extra hints <600 px). Empty query shows
Recent commands (max 10) and suggested commands; no matches shows 13 px
tertiary "No commands match “query”". Combobox semantics
(`role=combobox aria-controls aria-expanded aria-activedescendant`), listbox
options; focus stays in input; modal, traps focus; backdrop click closes.
`:` command line reuses the same typings but opens as a single-line palette
with the `:` prefix visible.

**Modal and composer**: scrim + panel surface-2, border default, radius 12,
shadow-3; header 52 px padding `0 20px`, title 16/24 600, close 28 px ghost,
bottom border subtle; body padding `16px 20px`, scrolls; footer 60 px padding
`0 20px`, border-top subtle, actions right gap 8, secondary left of primary,
key hints inside primary (`⌘↵`). Enter opacity+scale(.98→1) 180 ms; focus
moves to first field, trapped; Escape closes if clean, dirty guard opens
400 px three-action prompt (Save draft / Discard / Keep editing — primary
Save draft, danger only Discard). Create composer uses body two-column grid
(see §2.8): title single-line input 32 px autofocus, description disclosure
button 28 px, then paired property pickers 28 px; destination preview line
12/16 tertiary on a subtle inset band; footer left draft state, right
`Create ⌘↵` primary and `Create & next ⇧⌘↵` secondary. Validation summary
inside body on submit with `role=alert`, fields linked; never disable submit
with no reason (disabled while empty + helper below or error on submit).
Confirmations 400 px: title 16/24, body 13/20 secondary, actions right;
destructive primary uses danger-solid.

**Toasts**: viewport bottom-right 16 px, column-reverse stack gap 8, width
360; panel surface-2, border default, radius 10, shadow-2, padding `10px 10px
10px 12px`, display grid `16px 1fr auto`, gap 10. Icon 16 semantic, title
13/20 500 primary, body 12/16 tertiary (optional), action text button 28 px
(`Undo`, `Reload`, `View`) and close 24 px; Toast with Undo (e.g., "Captured to
Inbox · Undo") auto-dismisses after 8 s; success/info 5 s; warning 8 s;
danger/conflict persistent until dismissed or resolved. Hover/focus pauses
timer; `u` activates Undo while toast is focused (per workflow doc). Max 3
visible, older collapse into "+N". `role=status aria-live=polite` for success/
info, `role=alert aria-live=assertive` for errors/conflicts; never move focus
to a toast. Enter translateY(8px→0)+fade 180 ms; exit fade 80 ms.

**Banners**: inline full-width inside content, min-height 44, padding `10px
12px`, radius 8, border 1 px semantic border, bg semantic subtle, icon 16
semantic, text 13/20 `--text-primary` with emphasis 12/16 semantic-text;
actions right 28 px secondary/ghost text buttons; optional dismiss 24 px.
Persistent stale/disconnected banner sits at top of content below topbar
(`role=alert`, focusable, text "Vault changed on disk. Reload before editing."
+ Reload button); read-only info banner uses info tokens; stale never uses
danger red unless a write failed/conflict. Inline field errors use 12/16
danger-text and `aria-describedby`, not a banner. Toasts never substitute for a
persistent stale banner.

**Empty, loading and error states**: block centered in available area,
padding 48 24, max-width 360. Tile 48 px radius 12, bg surface-2, border
default, icon 24 px tertiary (empty), accent (first-run), warning/danger
(error). Title 16/24 600 primary, body 13/20 tertiary (max 40 ch), actions row
28/32 px gap 8 centered (one primary, optional secondary). List-level empty
keeps the view header and shows inside list region; search empty uses same
block with `Clear filters`/`Search all vault`; error adds "Details" disclosure
with copyable error code, never a raw stack trace. Loading shows skeletons
(no spinner takeover), status text `role=status` ("Loading vault…"); reloading
keeps old rows readable but disables mutations and shows the stale banner;
append a skeleton only for first load. Exact
copy examples: "No tasks yet" / "Capture a task with c or create one here." /
`New task`; "No tasks match these filters" / "Remove a filter or clear the
search to see more work." / `Clear filters`; "Could not load this view" /
"<reason>. The vault files were not changed." / `Retry` + `Details`; "Vault is
read-only" / "Browsing and search work; edits are disabled." (banner, not
empty state); "Vault changed on disk" / "Reload to see the latest content
before editing." / `Reload`.

### 7.7 Sidebar item, tooltip and key hints

```text
┌ item 32 px, inset 8 ───────────────────────────────┐     collapsed rail 48:
│ [icon 16]  Label text                     [ 3 ]    │     ┌────┐
└────────────────────────────────────────────────────┘     │ ▣  │ 32×32, active: selected bg + 2px rail
Tooltip: ┌──────────────────────────┐ 350 ms hover        │ ▣  │ tooltip opens right 8 px
         │ Open command palette  ⌘K │ 12/16 + keycaps     └────┘
         └──────────────────────────┘
```

Sidebar item metrics and states are in §2.3. Tooltip: max-width 280, padding
`5px 8px`, radius 6, bg `#1F2633`, text `#EEF2F8`, border `#3C4759`, shadow-1,
12/16; optional second line 12/16 `--text-secondary`; keycaps right with 6 px
gap, top-aligned; placement right/preferred for rail, bottom for toolbar, left
for peek-resize handle; 6 px offset, flips when clipped, hides on scroll, Esc,
blur or pointer leave. 350 ms open delay on hover, 0 ms on focus-visible, no
delay after first tooltip in a group; never interactive; no tooltip on disabled
control unless it explains disabled reason. Key hint chips reuse keycap spec;
in buttons and tooltips, hide keycap hints on coarse pointers, except in
command palette footer and help overlay where shortcuts are the content.

## 8. Accessibility requirements

- **Contrast:** all text pairs in §4.3 pass AA (≥4.5:1 normal, ≥3:1 large);
  non-text icons, control boundaries, focus rings, charts and selection rails
  ≥3:1 against adjacent colors. Do not lower opacity on text; opacity only on
  decorative disabled affordances, never below values that obscure shape.
- **Focus:** every interactive element reachable by Tab in DOM order matching
  visual order; `:focus-visible` ring 2 px `--focus` + 2 px offset or inset
  ring, never clipped; sticky headers/footers sized with `scroll-padding` so
  focused rows/palette items are fully visible. Peek/drawer/modal/palette trap
  focus only when modal (scrim present); desktop peek is non-modal
  (`aria-modal=false`) and focus moves into sheet without hiding list from
  AT. Closing returns focus to the originating row/card/trigger; deleting the
  origin focuses nearest surviving row or view heading.
- **Targets and pointer:** minimum 24×24 px pointer targets (WCAG 2.2 AA) for
  every control; 32/40 px preferred for rows and sidebar; 44×44 effective hit
  area on coarse pointers. Row click targets cover the whole row except
  controls (checkbox, peek, overflow), which stop propagation. Hover-only
  controls are also revealed by `:focus-within` and have tab stops. Drag
  operations always have keyboard commands (move up/down/column) from the
  command layer; pointer drag never the sole route.
- **Color independence:** status and priority carry shape; labels carry text;
  selected/checked/visual range use rail/checkbox/edge lines in addition to
  fill; errors carry icon + text + border; links underline on hover/focus and
  are distinguishable from body text by color plus contextual placement; no
  color-only charts, dots or diff meaning (diff adds `+`/`-` gutters and
  prefixes).
- **Semantics and ARIA:** topbar `<header>`, sidebar `<nav aria-label="Primary">`,
  main view `<main>`, view header tabs `role=tablist` with arrow-key
  activation and `aria-controls`/`aria-selected`, rows/cards as links/buttons
  with full accessible name ("Draft launch note, ACTIVE, High priority,
  CORE-12"), group headers as buttons with `aria-expanded`, pickers as
  combobox+listbox, command palette as combobox+listbox, dialogs as
  `role=dialog` labelled by title, toasts/banners live regions as specified,
  progressbars with values, `<kbd>` hidden when redundant, icon-only buttons
  with `aria-label`. Native `<button>`, `<a>`, `<input>` before ARIA. Do not
  use `aria-disabled` without preventing activation; prefer real `disabled`
  except where focusable explanation is required (then handle activation and
  describe reason).
- **Motion and timing:** honor `prefers-reduced-motion`; no flashing over
  3 Hz; auto-dismiss timing has pause on hover/focus and persistent route for
  errors; no keyboard-command timeouts; debounce draft saves 300 ms but never
  block typing. Sticky headers never cover focused content; reduced motion
  disables smooth scroll, so `scrollIntoView({block:"nearest"})` behaves
  instantly.
- **Zoom, reflow and text resizing:** use rem type tokens, min-height instead
  of fixed height for text-bearing rows/cards, no `maximum-scale=1` or
  `user-scalable=no`; usable at 200% browser zoom (≈640–720 px CSS width) and
  at 200% root font-size. Text never clips: row titles ellipsis with accessible
  full name + peek; detail/prose wraps; buttons grow horizontally; toolbar
  wraps/scrolls; at 320 px CSS width no horizontal page scroll (board itself
  scrolls). Fixed-width columns stay 276 but only inside the board scroller.
  Inputs use 16 px effective font on coarse pointers to avoid mobile zoom.
- **Keyboard/IME:** never intercept keys during `isComposing`, text inputs or
  IME composition; visual mode, peek, palette and pickers have complete
  keyboard contracts in companion workflow doc; key hints use US English glyphs
  as scope note, never assume other layouts. Screen-reader live updates:
  item count and status changes announced politely, never re-announce full
  list on each row.

## 9. Implementation tokens

Copy into `crates/daemon/web/tokens.css` (or inline base layer). This is the
complete dark theme, light override, density, label/avatar tones and reduced
motion. It intentionally contains no remote URLs and no gradients.

```css
:root {
  color-scheme: dark;
  --font-sans: "IBM Plex Sans", system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  --font-mono: "IBM Plex Mono", ui-monospace, SFMono-Regular, Menlo, Consolas, "Liberation Mono", monospace;
  --fw-regular: 400; --fw-medium: 500; --fw-semibold: 600;
  --fs-2xs: .6875rem; --lh-2xs: 1rem;
  --fs-xs: .75rem;    --lh-xs: 1rem;
  --fs-sm: .8125rem;  --lh-sm: 1.25rem;  --lh-sm-dense: 1.125rem;
  --fs-md: .875rem;   --lh-md: 1.375rem;
  --fs-lg: 1rem;      --lh-lg: 1.5rem;
  --fs-xl: 1.125rem;  --lh-xl: 1.625rem;
  --fs-2xl: 1.375rem; --lh-2xl: 1.75rem;
  --fs-3xl: 1.5rem;   --lh-3xl: 2rem;
  --fs-display: 2rem; --lh-display: 2.5rem;
  --space-0-5: 2px; --space-1: 4px; --space-1-5: 6px; --space-2: 8px; --space-2-5: 10px;
  --space-3: 12px; --space-3-5: 14px; --space-4: 16px; --space-5: 20px; --space-6: 24px;
  --space-7: 28px; --space-8: 32px; --space-10: 40px; --space-12: 48px; --space-14: 56px;
  --space-16: 64px; --space-20: 80px; --space-24: 96px;
  --radius-xs: 4px; --radius-sm: 6px; --radius-md: 8px; --radius-lg: 10px;
  --radius-xl: 12px; --radius-full: 9999px;
  --dur-1: 80ms; --dur-2: 120ms; --dur-3: 180ms; --dur-4: 240ms;
  --ease-out: cubic-bezier(.16,1,.3,1); --ease-standard: cubic-bezier(.2,0,0,1); --ease-exit: cubic-bezier(.4,0,1,1);
  --focus-width: 2px; --focus-offset: 2px;

  /* layout */
  --topbar-h: 48px; --sidebar-w: 232px; --sidebar-collapsed-w: 48px; --drawer-w: 232px;
  --view-header-h: 48px; --filterbar-h: 40px; --group-header-h: 38px; --row-h: 40px;
  --detail-header-h: 44px; --peek-w: 560px; --peek-min-w: 440px; --peek-max-w: 760px;
  --content-max: 1480px; --view-pad-x: 16px; --list-pad-x: 8px;
  --detail-max-w: 1120px; --detail-props-w: 300px; --detail-gap: 32px; --detail-left-max-w: 760px;
  --board-col-w: 276px; --board-gap: 12px; --card-gap: 8px; --card-pad: 12px;
  --card-min-h: 88px; --card-clamp: 3; --col-h: 36px;
  --control-sm: 24px; --control-md: 28px; --control-lg: 32px; --hit-min: 24px; --touch-min: 44px;
  --scrollbar-w: 10px; --toast-w: 360px; --palette-w: 640px; --inbox-list-w: 360px;
  --sidebar-item-h: 32px; --peek-pad-x: 20px; --peek-pad-y: 16px;

  /* dark color */
  --bg-canvas: #0B0D11; --bg-sidebar: #080A0D; --bg-inset: #07090C; --bg-column: #0D1015;
  --bg-column-hover: #10141A; --bg-surface-1: #101319; --bg-surface-2: #151A22; --bg-surface-3: #1B212C;
  --bg-hover: #171C25; --bg-hover-strong: #1E2530; --bg-selected: #1C2535; --bg-selected-hover: #222D40;
  --bg-checked: #18253D; --bg-visual: #1C2B49; --bg-group: #0E1116; --bg-input: #0D1015;
  --bg-code: #151A22; --bg-disabled: #12161D; --bg-scrim: rgba(4,6,9,.68);
  --border-subtle: #1E242E; --border-default: #2A323F; --border-strong: #3C4759;
  --border-control: #5B6980; --border-control-hover: #7D8BA3; --border-accent: #35538C;
  --border-danger: #6B2F33; --border-warning: #5E4A24; --border-success: #255A42; --border-info: #2C4A80;
  --border-disabled: #232A35;
  --text-primary: #EEF2F8; --text-secondary: #BAC4D4; --text-tertiary: #929EB2; --text-disabled: #657185;
  --text-inverse: #0A0D12; --text-accent: #A3C0FF; --text-link: #A3C0FF; --text-link-hover: #D2E2FF;
  --text-on-accent: #FFFFFF; --text-on-danger: #FFFFFF; --text-selection: #FFFFFF;
  --accent: #7AA2FF; --accent-hover: #98B9FF; --accent-pressed: #5D87EA;
  --accent-solid: #3F6BD8; --accent-solid-hover: #4270DB; --accent-solid-pressed: #355CC0;
  --accent-subtle: #192846; --accent-subtle-border: #35538C; --accent-text: #A3C0FF;
  --focus: #9BBCFF; --focus-halo: rgba(122,162,255,.28);
  --selection-bg: #253B63; --selection-text: #FFFFFF; --search-hit-bg: #5B4614; --search-hit-text: #FFE8A3;
  --status-triage: #F08A5D; --status-backlog: #9AA7BA; --status-unstarted: #C9D2DF;
  --status-started: #E7B85C; --status-waiting: #6FB7EC; --status-completed: #62C793;
  --status-canceled: #8B97A9; --status-on-glyph: #08100B;
  --priority-none: #7C889B; --priority-low: #9AA7BA; --priority-medium: #BAC4D4; --priority-high: #E7B85C;
  --success: #62C793; --success-text: #8FE0B5; --success-bg: #10261D; --success-border: #22513C;
  --warning: #E7B85C; --warning-text: #F1CC82; --warning-bg: #2A2212; --warning-border: #57431F;
  --danger: #F0716C; --danger-text: #FF9E99; --danger-bg: #2E1618; --danger-border: #5F292C;
  --danger-solid: #A92B27; --danger-solid-hover: #B8322E; --danger-solid-pressed: #8E211F;
  --info: #7AA2FF; --info-text: #A9C4FF; --info-bg: #14213A; --info-border: #2B4676;
  --diff-added-bg: #0F2A1E; --diff-added-gutter: #17402C; --diff-added-word: #1E5A3D; --diff-added-text: #A8E8C5;
  --diff-removed-bg: #2C1417; --diff-removed-gutter: #4A1F24; --diff-removed-word: #6A2A31; --diff-removed-text: #FFB4B0;
  --diff-modified-bg: #2A2211; --diff-modified-gutter: #4F401A; --diff-modified-text: #F0D48C;
  --label-fg: #DCE3ED; --tooltip-bg: #1F2633; --tooltip-fg: #EEF2F8; --tooltip-border: #3C4759;
  --skeleton-base: #131821; --skeleton-highlight: rgba(255,255,255,.06);
  --scrollbar-thumb: rgba(255,255,255,.12); --scrollbar-thumb-hover: rgba(255,255,255,.20); --scrollbar-thumb-active: rgba(255,255,255,.28);
  --shadow-1: 0 1px 2px rgba(0,0,0,.28); --shadow-2: 0 8px 24px rgba(0,0,0,.42);
  --shadow-3: 0 16px 48px rgba(0,0,0,.56); --shadow-4: 0 24px 72px rgba(0,0,0,.64);
  --z-group: 10; --z-view: 20; --z-sidebar: 30; --z-scrim: 40; --z-peek: 45; --z-popover: 50;
  --z-modal: 60; --z-palette: 70; --z-toast: 80; --z-tooltip: 90;
}

[data-theme="light"] {
  color-scheme: light;
  --bg-canvas: #F7F8FA; --bg-sidebar: #F1F3F6; --bg-inset: #ECEFF3; --bg-column: #F1F3F7;
  --bg-column-hover: #EAEEF5; --bg-surface-1: #FFFFFF; --bg-surface-2: #FFFFFF; --bg-surface-3: #F8F9FB;
  --bg-hover: #EEF1F5; --bg-hover-strong: #E5EAF1; --bg-selected: #E6EEFC; --bg-selected-hover: #DDE8FB;
  --bg-checked: #E2EBFB; --bg-visual: #D9E6FC; --bg-group: #F1F3F7; --bg-input: #FFFFFF;
  --bg-code: #F3F5F8; --bg-disabled: #EEF1F4; --bg-scrim: rgba(20,25,34,.36);
  --border-subtle: #E3E7ED; --border-default: #CDD4DF; --border-strong: #A9B4C4;
  --border-control: #7C8AA0; --border-control-hover: #5F6F88; --border-accent: #6E93E6;
  --border-danger: #E7A6A4; --border-warning: #E6C982; --border-success: #9ED8BE; --border-info: #A9C5F2;
  --border-disabled: #DDE2EA;
  --text-primary: #141922; --text-secondary: #3C4759; --text-tertiary: #586579; --text-disabled: #8D97A6;
  --text-inverse: #FFFFFF; --text-accent: #2854C2; --text-link: #2854C2; --text-link-hover: #173E9E;
  --text-on-accent: #FFFFFF; --text-on-danger: #FFFFFF; --text-selection: #141922;
  --accent: #2C58C7; --accent-hover: #2550BA; --accent-pressed: #2047A6;
  --accent-solid: #2C58C7; --accent-solid-hover: #2550BA; --accent-solid-pressed: #2047A6;
  --accent-subtle: #E8EFFC; --accent-subtle-border: #BDD0F6; --accent-text: #2854C2;
  --focus: #2C58C7; --focus-halo: rgba(44,88,199,.22);
  --selection-bg: #C9DBFB; --selection-text: #141922; --search-hit-bg: #FFE7A3; --search-hit-text: #3A2900;
  --status-triage: #A6451C; --status-backlog: #566479; --status-unstarted: #4F5D72;
  --status-started: #855600; --status-waiting: #176A9F; --status-completed: #13734A;
  --status-canceled: #5F6B7E; --status-on-glyph: #FFFFFF;
  --priority-none: #6B778A; --priority-low: #566479; --priority-medium: #4F5D72; --priority-high: #855600;
  --success: #13734A; --success-text: #0F623F; --success-bg: #E7F6EE; --success-border: #B5E3CC;
  --warning: #855600; --warning-text: #6B4500; --warning-bg: #FFF4DC; --warning-border: #EBD29B;
  --danger: #B62E2A; --danger-text: #9C2420; --danger-bg: #FDEBEA; --danger-border: #F2BDBB;
  --danger-solid: #B62E2A; --danger-solid-hover: #A02623; --danger-solid-pressed: #8E211F;
  --info: #2C58C7; --info-text: #1D47B0; --info-bg: #E8EFFC; --info-border: #B9CDF5;
  --diff-added-bg: #E6F6ED; --diff-added-gutter: #BDE8D0; --diff-added-word: #A6E0C0; --diff-added-text: #124D33;
  --diff-removed-bg: #FDECEC; --diff-removed-gutter: #F5C2C2; --diff-removed-word: #F4B9B9; --diff-removed-text: #7D1F1F;
  --diff-modified-bg: #FFF4D6; --diff-modified-gutter: #F0D58B; --diff-modified-text: #6B4E00;
  --label-fg: #1B2230; --skeleton-base: #E8ECF2; --skeleton-highlight: rgba(255,255,255,.75);
  --scrollbar-thumb: rgba(20,25,34,.18); --scrollbar-thumb-hover: rgba(20,25,34,.28); --scrollbar-thumb-active: rgba(20,25,34,.38);
  --shadow-1: 0 1px 2px rgba(16,24,40,.06); --shadow-2: 0 8px 24px rgba(16,24,40,.12);
  --shadow-3: 0 16px 48px rgba(16,24,40,.18); --shadow-4: 0 24px 72px rgba(16,24,40,.22);
}

[data-density="dense"] {
  --topbar-h: 44px; --view-header-h: 44px; --filterbar-h: 36px; --group-header-h: 32px; --row-h: 32px;
  --detail-header-h: 40px; --view-pad-x: 12px; --list-pad-x: 4px; --board-col-w: 252px;
  --board-gap: 10px; --card-gap: 6px; --card-pad: 8px 10px; --card-min-h: 72px; --card-clamp: 2;
  --col-h: 32px; --control-sm: 22px; --control-md: 24px; --control-lg: 28px;
  --scrollbar-w: 8px; --sidebar-item-h: 28px; --peek-pad-x: 20px; --peek-pad-y: 12px;
  --inbox-list-w: 320px;
}

[data-label-color="slate"]  { --label-dot: #A4B0C2; --label-bg: #1B212B; --label-border: #313A48; }
[data-label-color="blue"]   { --label-dot: #7AA2FF; --label-bg: #16233D; --label-border: #2B4370; }
[data-label-color="cyan"]   { --label-dot: #62C4D8; --label-bg: #10272D; --label-border: #214B56; }
[data-label-color="green"]  { --label-dot: #62C793; --label-bg: #112A21; --label-border: #234F3E; }
[data-label-color="amber"]  { --label-dot: #E7B85C; --label-bg: #2B2313; --label-border: #574521; }
[data-label-color="orange"] { --label-dot: #F08A5D; --label-bg: #2D1D15; --label-border: #5B3727; }
[data-label-color="rose"]   { --label-dot: #F27D9B; --label-bg: #2D1820; --label-border: #5E2F3E; }
[data-label-color="violet"] { --label-dot: #B39AEF; --label-bg: #221B38; --label-border: #42356B; }
[data-theme="light"] [data-label-color="slate"]  { --label-dot: #566479; --label-bg: #EDF0F4; --label-border: #D5DBE4; }
[data-theme="light"] [data-label-color="blue"]   { --label-dot: #2C58C7; --label-bg: #E8EFFC; --label-border: #BDD0F6; }
[data-theme="light"] [data-label-color="cyan"]   { --label-dot: #176A7A; --label-bg: #E3F4F7; --label-border: #B4DFE6; }
[data-theme="light"] [data-label-color="green"]  { --label-dot: #13734A; --label-bg: #E5F5EC; --label-border: #B5E3CC; }
[data-theme="light"] [data-label-color="amber"]  { --label-dot: #855600; --label-bg: #FBF2DE; --label-border: #EBD29B; }
[data-theme="light"] [data-label-color="orange"] { --label-dot: #A6451C; --label-bg: #FCEDE5; --label-border: #F0C6B1; }
[data-theme="light"] [data-label-color="rose"]   { --label-dot: #B23A5E; --label-bg: #FBEAEF; --label-border: #F0BFCE; }
[data-theme="light"] [data-label-color="violet"] { --label-dot: #5A3FA0; --label-bg: #EFEAFB; --label-border: #D4C7F2; }
[data-avatar-tone="0"] { --avatar-bg: #2F5FC4; } [data-avatar-tone="1"] { --avatar-bg: #176A7A; }
[data-avatar-tone="2"] { --avatar-bg: #1F7A54; } [data-avatar-tone="3"] { --avatar-bg: #8A6214; }
[data-avatar-tone="4"] { --avatar-bg: #A44A22; } [data-avatar-tone="5"] { --avatar-bg: #A63A5C; }
[data-avatar-tone="6"] { --avatar-bg: #6246A8; } [data-avatar-tone="7"] { --avatar-bg: #4A5668; }

@media (prefers-reduced-motion: reduce) {
  :root { --dur-1: .01ms; --dur-2: .01ms; --dur-3: .01ms; --dur-4: .01ms; }
  *, *::before, *::after { animation-duration: .01ms !important; animation-iteration-count: 1 !important; transition-duration: .01ms !important; scroll-behavior: auto !important; }
  .exp-skeleton::after { display: none; }
  .exp-card, .exp-modal, .exp-toast, .exp-peek { transform: none !important; }
}
```

Foundational CSS hooks (selectors are contract; engineers may add classes but
must keep these attributes):

```css
::selection { background: var(--selection-bg); color: var(--selection-text); }
:focus-visible { outline: var(--focus-width) solid var(--focus); outline-offset: var(--focus-offset); }
.exp-focus-inset:focus-visible, .exp-row:focus-visible, .exp-card:focus-visible {
  outline: none; box-shadow: inset 0 0 0 2px var(--focus), inset 0 0 0 3px var(--bg-canvas);
}
.exp-shell { min-height: 100dvh; background: var(--bg-canvas); color: var(--text-primary); font: var(--fw-regular) var(--fs-sm)/var(--lh-sm) var(--font-sans); }
.exp-topbar { position: fixed; inset: 0 0 auto 0; height: var(--topbar-h); z-index: var(--z-view); display: flex; align-items: center; background: var(--bg-canvas); border-bottom: 1px solid var(--border-subtle); }
.exp-sidebar { position: fixed; top: var(--topbar-h); bottom: 0; left: 0; width: var(--sidebar-w); z-index: var(--z-sidebar); display: flex; flex-direction: column; background: var(--bg-sidebar); border-right: 1px solid var(--border-subtle); }
.exp-main { margin-left: var(--sidebar-w); padding-top: var(--topbar-h); min-width: 0; height: 100dvh; overflow: auto; }
.exp-sidebar[data-collapsed="true"] { width: var(--sidebar-collapsed-w); }
.exp-shell[data-sidebar="collapsed"] .exp-main { margin-left: var(--sidebar-collapsed-w); }
.exp-row[aria-current="true"], .exp-row[data-peek="true"] { background: var(--bg-selected); }
.exp-row[data-peek="true"]::after { content: ""; position: absolute; left: 2px; top: 8px; bottom: 8px; width: 2px; border-radius: 2px; background: var(--accent); }
.exp-row[data-checked="true"] { background: var(--bg-checked); }
.exp-row[data-visual="true"] { background: var(--bg-visual); }
.exp-row[data-visual-edge="true"] { box-shadow: inset 0 2px 0 var(--accent), inset 0 -2px 0 var(--accent); }
.exp-kbd { display: inline-flex; align-items: center; justify-content: center; min-width: 20px; height: 20px; padding: 0 5px; border: 1px solid var(--border-default); border-radius: var(--radius-xs); background: var(--bg-surface-2); font: 500 11px/16px var(--font-mono); color: var(--text-secondary); }
.exp-label { display: inline-flex; align-items: center; gap: 6px; height: 22px; padding: 0 8px 0 7px; border: 1px solid var(--label-border); border-radius: var(--radius-full); background: var(--label-bg); color: var(--label-fg); font: 500 12px/16px var(--font-sans); }
.exp-label::before { content: ""; width: 6px; height: 6px; border-radius: 50%; background: var(--label-dot); flex: none; }
.exp-truncate { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.exp-skeleton { position: relative; overflow: hidden; background: var(--skeleton-base); border-radius: var(--radius-xs); }
.exp-skeleton::after { content: ""; position: absolute; inset: 0; width: 60%; background: radial-gradient(ellipse at center, var(--skeleton-highlight) 0%, transparent 70%); animation: exp-sweep 1800ms ease-in-out infinite; }
@keyframes exp-sweep { from { transform: translateX(-120%); } to { transform: translateX(160%); } }
```

## 10. Verification and screenshot acceptance

Capture deterministic fixtures with fixed dates and viewports; review all
screenshots at 1× and 2× DPR. Automated DOM/accessibility checks run in CI where
a browser harness exists; contrast and geometry checks below are release gates.

Fixture set: 48 tasks across `INBOX TODO NEXT ACTIVE WAITING SOMEDAY DONE
CANCELLED`, one empty group, one long 140-character title, one unbroken 80-char
ID, nested sub-tasks (depth 3) with 2/4 done + 1 cancelled, labels across all
eight colors, inherited tag, due today / overdue / +3 days / +30 days, one
blocked task, one long 24-line description with checklist and unsupported Org
block, LOGBOOK events, three comments with one resolved/hidden case if comment
schema is enabled, and stale/conflict fixture.

Required screenshots (filename → assertions):

1. `01-shell-list-dark-1440x900.png` → topbar exactly 48 px; sidebar 232 px and
   starts below topbar; view header 48; rows 40; group header 38; text aligns
   on 8 px grid; no horizontal page scroll; focus ring visible on one sidebar
   item and one row in separate state shot.
2. `02-list-dense-dark-1440x900.png` → rows 32, group 32, columns 252, card
   clamp 2, typography unchanged except 13/18 titles; comfortable/dense toggle
   changes no state semantics.
3. `03-shell-light-1440x900.png` → light tokens applied; no dark status colors
   on light; text/borders/shadows match tables; contrast pairs remain passing.
4. `04-list-groups-actions-1440x900.png` → status glyphs match the eight shapes;
   group count/`done/eligible` text; checked + peek-current + visual rows
   distinguishable by rail/checkbox/edges, not fill alone; metadata hidden in
   container-query order at 1100/920/820/700/600 px container widths.
5. `05-board-dark-1440x900.png` → four columns of 276 px fit; gap 12; card
   padding 12; empty column placeholder; drop indicator; drag card shadow;
   column header sticky when scrolled; no inner vertical scrollbar.
6. `06-detail-full-1440x900.png` → content max 1120; left 756 / gap 32 / rail
   300; sticky header 44; field order fixed; hidden fields absent; timestamps
   formatted `YYYY-MM-DD HH:MM`; no reactions/assignee/avatar in rows or rail.
7. `07-detail-1100.png` → single column below 1100; properties become
   two-column grid under title; no overlap; save/edit controls reachable.
8. `08-peek-open-1440x900.png` → sheet starts below topbar, width 560, left
   border, top-left radius 12, shadow-4, list unchanged behind; peek row accent
   rail + selected bg; header key/Open/Close; properties 2-column grid;
   description clamps at 16 lines with Show more; Section order Title →
   Properties → Relations → Description → Sub-tasks → Activity → composer.
9. `09-peek-narrow-900.png` and `10-peek-mobile-390x844.png` → at 900 sheet is
   full-screen below topbar with scrim and focus trap; at 390 it replaces
   content with back button, no scrim, 16 px padding.
10. `11-command-palette-1440x900.png` → 640 wide at top 12vh, input 52, items
    40, active row selected bg + 2 px rail, shortcut keycaps right, footer
    hints, scrim; Tab/arrow/Enter/Escape behavior verified by keyboard test.
11. `12-composer-modal-1440x900.png` and `13-confirm-dirty-guard.png` →
    composer 640 at 12vh, two-column fields, destination line, primary/next
    buttons, focus on title; dirty guard 400 with three actions and primary
    Save draft; focus trap and restoration verified.
12. `14-pickers-filterbar.png` → state, priority, project, labels, date,
    relation pickers at 280/320 widths; selected option check; disabled Cycle
    reason; filter chips with segmented anatomy; keyboard active option;
    `+N filters` overflow.
13. `15-activity-thread.png` → system event line, comment card 14/22, replies
    indented 28 with vertical rule, resolved thread collapsed, composer sticky
    bottom with dirty/stale states; when comments disabled, diagnostic text and
    no composer.
14. `16-toasts-banners.png` → toast stack max 3, undo toast with timer paused on
    focus, persistent stale banner role=alert, read-only banner, offline chip,
    inline field errors, no focus theft.
15. `17-empty-error-loading.png` → three empty states, error with Details,
    first-load skeletons matching final row/card/detail geometry, no layout
    shift; 300 ms spinner delay.
16. `18-sidebar-rail-drawer.png` → 48 px rail with 32 px items, active rail +
    tooltip right; <1024 drawer with scrim, focus trap, Escape restore.
17. `19-zoom-200.png` and `20-text-200.png` → effective 720×450 and root font
    32 px; no clipped text/controls; toolbar wraps/scrolls; modals fit 100dvh;
    board scrolls only inside scroller.
18. `21-reduced-motion.png` → skeleton static, no transforms on sheet/modal/
    toast, no smooth scrolling/snap, transitions ≤0.01 ms.
19. `22-forced-colors.png` → in Windows High Contrast/forced-colors, component
    boundaries, focus rings and status shapes still visible.

Automated assertions: run axe-core or equivalent for zero serious/critical
violations on shell, list, board, detail, peek, palette and modal; validate
computed contrast of all token pairs in §4.3 against rendered backgrounds;
assert CSS variables match §9; keyboard tests cover Tab order, roving tabindex
in tabs/listbox, focus trap + restoration, Escape precedence, Space peek,
`Mod-K`, `?`, and IME composition does not trigger shortcuts. Verify at
1280×800, 1440×900, 1024×768, 768×1024 and 390×844, plus 320 px CSS width
reflow. Record any unavailable target (native screen reader, browser-engine
quirks, real touch input) as unverified rather than passed; browser/offscreen
checks are not proof of native screen-reader or IME behavior.
