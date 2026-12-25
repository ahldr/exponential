# 03b. Keyboard shortcuts and command palette supplement

Research appendix; `docs/frontend-design.md` is normative.

Companion to 03 (modes, dispatch, Escape, focus restoration) and 04 §4.2. `Mod` is Cmd on macOS and Ctrl on Windows/Linux. Where this supplement conflicts with 04 §4.2, this supplement wins; 03 §1.3 precedence, §1.5 Escape and §1.6 focus restoration remain authoritative. Every key invokes a named command from the shared registry (same ID as CLI, palette, menus, buttons); no shortcut bypasses validation, preview, confirmation or revision checks.

## 1. Modes, scope stack, counts and sequences

- Modes are those in 03 §1.2: Normal, Visual, Edit, Command-line, Palette/picker, Detail dialog, Peek, Drag, Help. Only Normal, Visual, Peek and a detail Normal surface resolve single-key shortcuts; Edit, Command-line and Palette inputs own all printable keys.
- Scope stack, innermost first: (1) text/IME gate; (2) top overlay layer, LIFO; (3) pending sequence/count chord; (4) mode map on the focused target: `target` (task/peek/detail/Triage/Inbox) > `bulk selection` > `view` (list, board, outline, calendar, table) > `global`; (5) native control behavior; (6) no match, no `preventDefault()`. One event executes at most one command. Triage scope outranks task scope, so `s` there means Schedule, not Status.
- Counts: `1`–`9` begin a count only on a Normal/Visual view composite where motion grammar is valid; further digits append; max 99; `0` never starts or extends a count. A count multiplies the next motion or idempotent repeatable action (`5j`, `3gg`, `3x` toggles the next three rows); it never bypasses a confirmation and clamps to the visible result. Cleared by any modifier chord, mode change, focus change, invalid key or `Esc`. Digits are plain commands (not counts) in Triage, pickers and edit fields.
- Sequences are exactly two keys: bare lowercase prefix `g` (go), `o` (quick-open), `m` (modify/move), `z` (structure), then one bare key. No timeout-driven execution; pending prefix shows in the mode indicator (`g…`, `3`) and stays until resolved, cancelled by `Esc`, or invalidated by any modifier, input event, focus/layer/view change. An unmapped second key cancels both keys without running the first. A mapped prefix never also fires a command.
- Modifier chords: `Mod+key` for application commands, `Shift+letter` only where the map names an uppercase key, `Alt/Option` only as an alias, never as the sole route to a command. Match US English key positions (`event.code`) with the layout tag recorded in preferences; dispatch only when `!isComposing`, no dead key, no AltGraph and `key` is not a composed character. Never bind bare `Ctrl+letter` on macOS or bare `Alt+letter` anywhere as primary.
- Conflict resolutions against 04 §4.2: `o` is exclusively the quick-open prefix (sibling creation moves to `m o` below / `m O` above); `l` stays horizontal navigation on every view (tags use `t` only); `h` is reminder only on task-focused Peek/detail/board-card surfaces and left/parent motion elsewhere; `Ctrl+R` reload is never hijacked, so redo is `Mod+Shift+Z` (plus `Ctrl+Y` on Windows/Linux only, and `:redo`); `Mod+L` is browser-owned, so link/attachment moves to `m l`; half-page is `PageDown/PageUp` everywhere, with `Ctrl+D/U` an alias on macOS Normal surfaces only (browser bookmark/source conflicts elsewhere).

## 2. Recommended shortcut map

| Context | Keys | Command |
| --- | --- | --- |
| Global | `Mod+K` | Open command palette |
| Global | `:` | Open command line (`:view board`, `:query …`, `:reload`, `:undo`, `:redo`) |
| Global | `/` | Open global search |
| Global | `Mod+F` | Focus in-view filter field (`f` opens the full filter builder) |
| Global | `Mod+B` | Toggle list/board layout where supported; browser default outside such views |
| Global | `c` | New task composer |
| Global | `Alt+C` | New from template (alias; palette row is primary route) |
| Global | `Mod+,` | Device-local settings |
| Global | `Mod+Z` | Undo last applied vault-session mutation |
| Global | `Mod+Shift+Z`; `Ctrl+Y` (Win/Linux) | Redo |
| Global | `Mod+Enter` | Commit active title, body, comment or composer |
| Global | `?` | Keyboard help overlay |
| Global | `Esc` | One step of 03 §1.5 resolution only |
| Navigation | `g i` `g m` `g t` `g a` `g b` `g p` `g v` `g c` `g r` `g s` | Go to Inbox, My work, Triage, All tasks, Backlog, Projects, Views, Cycles, Roadmap, Settings |
| Navigation | `o i` `o p` `o g` `o f` `o v` `o t` `o n` | Quick-open recent/search: tasks, projects, goals, favorites, views, tags, notes |
| Navigation | `j` / `k`, `↓` / `↑` | Next / previous visible row or card |
| Navigation | `h` / `l` | Left / right: board column, outline parent/first child, list group collapse/expand (or previous/next where sequential) |
| Navigation | `gg` / `G` | First / last item in view |
| Navigation | `PageDown` / `PageUp`, `Ctrl+D` / `Ctrl+U` (macOS) | Half-page down/up, moving active cursor and minimal scroll |
| Navigation | `H` / `M` / `L` | Top / middle / bottom of visible window |
| Navigation | `Enter` | Open active row/card in detail dialog or page; on a picker row, push its page |
| Navigation | `Space` | Toggle read-only Peek for active task |
| Views | `f` | Open filter builder popover; `Mod+F` edits the quick title/key field instead |
| Views | `Shift+V`, `Alt+V` | Display options popover; save current view when query/display is modified |
| Views | `z a` | Collapse/expand focused group or sub-task branch |
| Views | `1`–`9`, `v`, `x`, `Shift+X`, `Shift+J/K`, `Mod+A` | Count prefix; Visual range; toggle select; range from anchor; extend Visual range (Normal manual order: reorder active row); select all visible (confirm over 200); anchor flip unbound (`o` is quick-open only) |
| Create | `c`, `Alt+C` | Composer: new task; new from template |
| Create | `m o` / `m O` | New managed sibling below / above focused task (replaces conflicting `o`/`O`) |
| Create | `Shift+O`, `Mod+Shift+O` | New sub-task under active task / from detail |
| Create | `m p`, `Shift+P` | Add to project picker |
| Edit | `e` | Edit title inline |
| Edit | `i` | Edit body; from a row opens Peek with body focused |
| Edit | `Enter` (title), `Mod+Enter` (body/composer), `Esc` | Commit title; commit multi-line or composer; cancel with dirty confirmation on multi-line |
| Edit | `m l` | Add link/attachment entry (replaces browser-conflicting `Mod+L`) |
| Edit | `Backspace`, `dd` | Request delete of active/selected with confirmation dialog; odd counts do not delete immediately |
| Status | `s` | State picker for active/selected tasks (Triage: `s` schedules) |
| Status | `x` | Complete/reopen only on detail page or Peek; on rows `x` remains selection toggle |
| Priority | `p` | Priority picker; inside, `0`–`4` commit that level, arrows/typing move, `Enter` commits, `Esc` cancels |
| Dates | `Shift+D` / `S` | Deadline picker / Scheduled-date picker |
| Dates | `m h` (`h` on task-focused surfaces) | Reminder picker (device-local); Triage/Inbox `h` stays snooze |
| Dates picker | text, `Enter`, `Esc`, Clear row | Accepts `YYYY-MM-DD`, `today`, `tomorrow`, `+Nd`, weekday; invalid text shows inline error and blocks commit; Clear row clears |
| Labels | `t` | Multi-select tag picker; type filters, `Space` toggles checked, `Enter` commits all, `Esc` cancels, `Backspace` edits query then removes last chip; single-select pickers commit on `Enter` |
| Move / relate | `m p` `m g` `m a` `m s` `m c` | Move to project, goal, area, milestone (alias `Shift+M`), cycle |
| Move / relate | `m r` `m b` `m x` `m m` | Relate, mark blocked by, mark blocking, mark duplicate (Triage `3` alias); all open pickers and never apply without a chosen target |
| Bulk | selection + any task key | `s p Shift+D S t m … Shift+S Backspace` apply to every selected item in visible order; toolbar buttons emit the same commands; target count in dialog title; `Esc` clears selection |
| Undo | `Mod+Z`, `Mod+Shift+Z`, `:undo`, `:redo` | Restore mutation, view, selection and focus per 03 §1.6; new mutation clears redo; unavailable when stale or nothing to restore and shown disabled with reason; text-field undo is never intercepted |
| Help | `?`, `/` (inside help), `Esc` | Open contextual help; focus search; close remap sub-dialog then help; help lists effective bindings, disabled reasons and remap entry |

## 3. Platform, browser and remapping policy

- Display shortcuts with the host labels (`⌘`, `Ctrl`, `Alt/Option`, `Shift`); store canonical `Mod`, `Shift`, `Alt` plus key. macOS reserves Cmd+Space, Cmd+Tab, Cmd+H/M/Q/W/` and Ctrl-only text bindings; Windows/Linux reserves Alt+Tab/F4, Super/Meta chords, Ctrl+Shift+Esc and menu mnemonics.
- Never intercept these browser/system chords: `Mod+W/T/N/Shift+N/L/J/H/D/P/S/O`, `Mod+R`, `F5/F6/F11/F12`, `Mod+1`–`9`, `Mod` with `+`/`-`/`0`, `Mod+C/V/X/A/Z` inside editable fields, browser full-screen `Esc`, and `Tab` outside app composites. `Mod+K`, `Mod+F` and `Mod+B` are captured only when focus is inside the app surface, no composition is active, and the current context actually maps the key; otherwise browser defaults run. If the app runs as an installed window that owns its chrome, the same list still applies except browser-owned chrome keys that no longer exist.
- Remapping: preferences are device-local, keyed by stable command ID, scope and chord plus layout tag (`en-US` target); never stored in the vault. Duplicate chords in the same scope are rejected; shadowing an outer scope requires confirmation and is flagged in Help; a chord matching an existing prefix or a prefix that collides with a single key is rejected; reserved chords may be saved only as non-functional with a warning; one command may hold up to two bindings. Provide per-command reset and reset-all. Disabled commands keep their binding; pressing it shows the disabled reason instead of executing.

## 4. IME composition gate and disabled commands

- App shortcut dispatch stops whenever focus is in `input`, `textarea`, `contenteditable`, `select` or any open text control, whenever `event.isComposing`, `keyCode === 229`, a dead key is pending, or composition depth > 0. While composing, arrows, `Enter`, `Esc`, `Backspace`, `Tab` and `Mod+...` belong to the IME; `Esc` cancels composition only, `Enter` accepts the candidate, arrows move the candidate list; the app must not prevent default, pop a layer, leave Edit, commit or change mode. Composer/palette inputs accept `Mod+K` only via explicit field handler after composition has ended, never as a shortcut while typing.
- Disabled commands: inapplicable commands (no target, wrong view, no selection) are omitted from palette and menus; commands that exist but cannot run (read-only vault, stale revision, conflicting edit, missing field command, offline capability, empty view, selection over limit) stay visible with `aria-disabled="true"` and a one-line reason. Activating a disabled row by key or click performs no mutation and announces the reason; pickers show a disabled "Clear" or same reasons instead of silently ignoring input.

## 5. Command palette, quick-open, context menus and dialogs

| Surface | Open | Scope and behavior | Close |
| --- | --- | --- | --- |
| Command palette | `Mod+K`, toolbar trigger | Actions (current target/selection), Create, Navigate, Favorites, Recent; empty query shows Recent (max 10 commands, device-local) plus applicable contextual actions, never executes on highlight | `Esc` or command; focus restored per 03 §1.6 |
| Quick-open | `o` + scope key | Recent items then title/key partial search for tasks, projects, goals, favorites, views, tags, notes; empty scope key lists recents; `o i` etc. share the picker page stack | `Esc` returns focus to prior surface |
| Global search | `/`, sidebar button | Whole-vault `/` scope with scope prefixes (`i `, `p `, `g `, `n `, `v `, `f `, `t `) and query filters; sections by entity type; parse errors are inline diagnostics and never widen results | `Esc` clears query then closes |
| In-view filter | `Mod+F` (field), `f` (builder) | Loaded view items only; never edits saved view or URL; `Esc` clears and restores active item, selection, scroll and focus | `Esc` or submit |
| Context menu | right-click, `Shift+F10`, `ContextMenu` key | On a selected item keeps full selection (bulk rows); on an unselected item replaces selection and makes it active; same command IDs, right-aligned bindings, disabled reasons, submenu parents | `Esc`, outside click, or item run |
| Dialogs | `Enter`/click on item, destructive commands | Focus heading on open; `Tab`/`Shift+Tab` cycle inside; native controls keep native keys; Normal task keys only on the dialog Normal surface; destructive confirm opens with focus on Cancel | `Esc` pops top dialog; focus returns to trigger or fallback |

- Palette query and ranking: query is treated as data (max 120 chars), case- and diacritic-folded subsequence match over title, key, path and synonyms; highlight matched characters with text only. Rank exact key/title, then prefix, then word-boundary, then contiguous subsequence, then shorter title, then recency; ties alphabetic; disabled matches appear after enabled ones with reason. Group by section with at most 8 rows each plus "+N more"; `>` prefix restricts to commands, entity scope prefixes narrow entities, and the input is never code or Org evaluation.
- Palette/quick-open keys: `↓`/`↑` move active row across sections (skipping non-selectable headers, landing on disabled rows so their reason is reachable); `PageUp/PageDown` scroll rows; `Enter` runs the active row or pushes its nested picker page; disabled rows do nothing except announce reason; `Tab` accepts a unique inline completion when present, otherwise moves focus to controlled footer controls, `Shift+Tab` reverses, both trapped inside the dialog; `Esc` pops one nested page and discards its staged changes, or closes the root; `Backspace` edits the query, and on an empty query pops one nested page (no-op at root, never closes); caret keys and IME editing stay native to the input.
- Nested pickers: stack depth max 3 pages (for example palette > project picker > create path); breadcrumb header names parent pages; pushing preserves parent query, active row and scroll; child commit pops back, updates parent preview/label and keeps focus in the input; `Esc` cancels only the top page; single-select commits and closes the stack, multi-select/dates commit on `Enter` then close the root; final commit is one validated mutation and restores focus to the originating surface.
- States: loading longer than 150 ms keeps previous rows visible with a busy indicator and disables `Enter` until settled, never blocking typing; empty query gives suggestions/hint, no-match says so and offers a permitted Create row instead of inventing data; error shows an inline banner with Retry, preserves query, keeps focus in the input and performs no automatic retry; stale-index warning names the rebuild command and marks affected results; disabled rows keep their reason inline and via description. Dialogs in busy state lock actions except Cancel, and errors stay inline with focus moved to the error summary and inputs preserved.
- Focus restoration: every surface stores a durable return target (opener control or view composite, `viewId`, `itemId`/`fieldId`, fallback order per 03 §1.6); closed palette/picker returns to opener or composite with the same active ID; commands that navigate move focus to the destination view; context-menu close returns to the invoking item; destructive confirm cancel returns to the opener; dialog success moves focus to the changed item or documented neighbor fallback. Restore after the DOM commit in the same frame, retry once on the next frame if the locator is not yet present, then use fallback; focus never falls to `body` and never lands in an inert background.
