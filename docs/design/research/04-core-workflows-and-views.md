# 04 — Core workflows and views

Research appendix; `docs/frontend-design.md` is normative.

**Status:** Research and implementation specification for `FRONT-2`. This file does not authorize implementation by itself; implement through the tickets named in [TODO.org](../../../TODO.org).

**Date:** 2026-12-24

**Scope:** Web-first, single-user, local-first frontend over Org files, served from the loopback service described by ADR 0001 and ADR 0007. Covers information architecture, end-to-end workflows, view behavior, search and filtering, bulk actions, undo and conflict handling, required commands and Org-file effects.

**Related decisions:** [ADR 0001](../../adr/0001-local-first-single-user.md), [ADR 0004](../../adr/0004-immediate-mode-gui.md) (proposed; this direction is a supersession candidate for `FRONT-1`), [ADR 0005](../../adr/0005-command-driven-interaction.md), [ADR 0007](../../adr/0007-agent-interfaces.md), and [Org schema v1](../../org-schema.md).

**Supplement:** [04b — F15–F17 search, bulk edits and templates](04b-search-bulk-templates.md) is the companion detail for F15–F17.

**Sources:** repository implementation at `b777fd0` (`crates/core`, `crates/org`, `crates/index`, `crates/daemon`, `crates/daemon/web`, `crates/cli`, `TODO.org`) and public documentation for a current benchmark issue tracker (views, board and list layout, display options, filters, custom views, search, triage, inbox, issue detail, parent and sub-issues, relations, comments, attachments, issue templates, recurring issues, project overview, milestones, initiatives, cycles, updates, documents, timeline, bulk selection, reminders, undo, keyboard shortcuts), consulted 2026-12-24. Benchmark observations are adapted below; hosted, team, billing, integration and hosted-AI features are excluded.

**Notation:** "MUST", "MUST NOT", "SHOULD" describe the target contract. "Implemented" means present in this repository today; "Partial" means a lower layer exists but the workflow is missing; "Proposed" means no code exists yet and the named ticket or decision is required. Dimensions are logical CSS pixels at 100% zoom.

---

## 1. Constraints that apply to every flow

1. **One user, one vault.** There are no workspaces, teams, members, assignees, subscribers,, mention targets, roles, permissions, guests, billing plans, chat/email delivery, or shared links. Every task belongs to the single user. Never render an assignee, member avatar, team switcher, subscriber control, or "assigned to me" filter.
2. **Org files are the source of truth.** Current task state, relationships, hierarchy, planning dates, tags, effort, energy and checklists live in `.org` files. Deleting the index and restarting MUST recover all project state. Non-Org content in the vault is never modified unless a flow explicitly edits it.
3. **Reading never writes.** Listing, opening, searching, peeking, expanding, filtering and switching views MUST NOT allocate IDs, add properties, normalize whitespace or rewrite files.
4. **The browser is a client of the local service.** The page runs from the same loopback origin with bundled assets and a strict no-store CSP. It has no separate database and no remote assets. Without the service it can hold drafts but cannot show vault data as current.
5. **Every mutation is revision-checked.** A write carries the exact revision(s) of affected file(s), a fresh retry key and a device-local coordination scope. A stale revision fails without writing. An uncertain outcome from a disconnect or timeout is never retried automatically.
6. **Preserve bytes.** Edits patch only the affected spans (keyword, title, planning line, one property, one checklist box, one relation line). Unrelated bytes, comments, blocks, drawers, whitespace, line endings and unsupported syntax remain untouched.
7. **Same commands for every input.** Mouse, trackpad, keyboard, palette and future automation invoke the same named commands with the same validation. Views only choose and order data; they never own workflow policy.
8. **Time is local wall time.** Dates and date-times come from the local vault snapshot (`today` supplied by the client) or explicit user input. No UTC conversion, no hidden time-zone storage. Relative filters evaluate against the snapshot's `today`.
9. **Nothing in the vault is executable.** Org text, links, blocks, templates and view definitions are data. No `eval`, no shell hooks, no embedded source execution, no plugin runtime.
10. **Device-local state stays out of the vault and out of sync.** Credentials, drafts, undo history, favorites, notification read state, reminders and per-device view overrides live in a device-local store keyed by a vault fingerprint (canonical vault path plus vault identity note or first-commit marker if present; never a secret). Losing the store degrades only those conveniences.
11. **Keyboard-first with pointer parity.** Every pointer action has a keyboard route. Selection and scroll are independent. Text inputs, composition and IME get first refusal. Focus is visible and restored after closing overlays or moving items.
12. **Honest gaps.** A missing capability is rendered as an explicit disabled state or omitted control with an explanation, not as a fake timestamp, placeholder member, or silent no-op.

---

## 2. Terminology and entity mapping

The product keeps Exponential's domain vocabulary. Where this document says "task" it means the benchmark product's issue.

| Benchmark concept | Exponential term | Org schema v1 construct | Current status |
| --- | --- | --- | --- |
| Workspace, team | Vault (single) | Directory of `.org` files discovered by `exp files`; optional `#+TODO` per file | Implemented |
| Issue | Task | Headline with workflow keyword, `EXP_TYPE: task`, stable `ID` | Parsed/indexed; read-only web rendering |
| Issue identifier | `EXP_KEY` (optional human handle) plus `ID` | `:EXP_KEY: EXP-42`, `:ID: <uuidv7>` | Parsed; display not designed |
| Status | Workflow state | Declared `#+TODO` keyword (`INBOX`, `TODO`, `NEXT`, `ACTIVE`, `WAITING`, `SOMEDAY`, `DONE`, `CANCELLED`, or file-defined) | Parsed; board columns derived |
| Priority | Priority | `[#A]` high, `[#B]` normal, `[#C]` low; absent = none | Parsed; no picker |
| Labels, label groups | Tags | `:tag:` plus `#+FILETAGS` and ancestor inheritance | Parsed; no management UI |
| Assignee, subscribers, members | None | Not stored | Out of scope |
| Project | Project | Node with `EXP_TYPE: project`; tasks are outline descendants or `Part of:` members | Entity exists; no project UI |
| Milestone | Milestone | Node with `EXP_TYPE: milestone` under or linked to a project; tasks link with `Part of:` | Entity exists; no UI |
| Initiative | Goal or Area | `EXP_TYPE: goal` or `area`; projects link with `Contributes to:` or outline containment | Entity exists; no UI |
| Cycle, sprint | Planning period | **No schema type.** See §7.13 for the storage decision | Gap |
| Parent, sub-issue | Parent task, sub-task | Outline child headline (nearest managed ancestor or `EXP_PARENT`) | Hierarchy parsed; no nested UI |
| Blocked by, blocking | Dependency | `Depends on: [[id:...][title]]` line in body; inverse derived | Parsed/modeled; add only, no remove UI |
| Duplicate | Duplicate | `Duplicate of: [[id:...][title]]`; inverse derived | Relationship model exists; no UI |
| Related | Related | `Related to: [[id:...][title]]`, symmetric | Relationship model exists; no UI |
| Description | Description / body | Headline body after planning line and drawer | Parsed; read-only |
| Checklist | Checklist | `- [ ]`, `- [-]`, `- [X]` list items in body; never cards | Parsed; toggle missing |
| Comment | Comment | **No schema construct.** Proposed child note, §7.3.7 | Gap |
| Estimate | Effort | `:EFFORT: 0:45` | Parsed; no picker |
| Energy | Energy | `:EXP_ENERGY: low\|medium\|high`, inherits | Parsed |
| Due date | Deadline | `DEADLINE: <YYYY-MM-DD ...>` planning line | Parsed, snapshot exposes string |
| Start date / schedule | Scheduled | `SCHEDULED: <YYYY-MM-DD ...>` planning line | Parsed; no picker |
| Recurring issue | Repeating task or habit | Repeater on `SCHEDULED`/`DEADLINE` (`+`, `++`, `.+`), `:STYLE: habit`, completion log in `:LOGBOOK:` | Core recurrence implemented; UI missing |
| Project update, health | Update, health | **No schema construct.** Proposed in §7.9 | Gap |
| Document | Note / document | Headline or file node with `EXP_TYPE: note`; ordinary Org text | Model exists; editor is `ROAM-7` |
| Saved view | Saved view definition | **No schema construct.** Proposed non-executable Org data note in §7.5 | Gap |
| Template | Template definition | **No schema construct.** Proposed non-executable Org data note in §7.17 | Gap |
| Triage | Intake queue | Tasks whose state is `INBOX` | View exists under the name "Inbox" |
| Inbox notifications | Notification inbox | Device-local notification records | Gap (`PLAN-10`) |
| Reminder | Reminder | Device-local dated record targeting a stable Org ID | Gap (`PLAN-6`, `PLAN-10`) |
| Created, updated timestamps | Created, updated | Not persisted; `CLOSED:` and `:LOGBOOK:` are persisted | Gap (`IDX-9`) |
| Undo | Undo/redo | Session or device-local revision-checked byte restoration | Core batch/undo exists (`CORE-5`); web gap |
| Bulk selection | Multi-select | Ephemeral selection of stable node references | Gap (`VIEW-4`; `RPC-3` batch/retry transport DONE) |

### 2.1 Status vocabulary

Only keywords declared by the file's `#+TODO` sequence (or Org's default `TODO`/`DONE` when absent) are valid states. The frontend classifies the standard sequence as follows; it never invents labels for custom files.

| Class | Standard keyword(s) | Meaning in views |
| --- | --- | --- |
| Intake | `INBOX` | Unprocessed; appears in Triage, excluded from ordinary planning views once `IDX-8` permits exclusion |
| Unstarted | `TODO`, `SOMEDAY` | Accepted, not ready or not started; Backlog |
| Ready | `NEXT` | Committed next action; Board "In progress" grouping equivalent |
| Started | `ACTIVE` | Currently being worked; readiness for Focus view |
| Waiting | `WAITING` | Blocked on an external event; excluded from Focus |
| Terminal | `DONE`, `CANCELLED` | `DONE` counts as delivered; `CANCELLED` closes without delivery; excluded from delivered denominator in progress rollups |
| Unknown custom | Any declared keyword | Shown verbatim; terminal flag from position after `|`; no guessed color-only meaning |

If a file declares a non-standard workflow, all state pickers, columns, counts and grouping use its declared order and labels. If a workflow declaration is unsupported or ambiguous, state-changing controls are disabled with the diagnostic and all read views render the keyword as plain metadata.

### 2.2 Priority vocabulary

Benchmark urgency levels do not all exist. Use exactly:

| UI label | Org | Sort rank | Notes |
| --- | --- | --- | --- |
| High | `[#A]` | 1 | Displayed as `A` glyph plus text label "High" |
| Normal | `[#B]` | 2 | |
| Low | `[#C]` | 3 | |
| None | no cookie | 4 (last) | Default |

"Urgent" is not a stored priority. Derived badges supply urgency: `Overdue`, `Due today`, `Due within 7 days`, `Blocked`, `Waiting`.

### 2.3 Dates and urgency

- `SCHEDULED` is the planned start/availability date, not a due date and not a reminder.
- `DEADLINE` is due date or date-time. A date-only deadline is due through its local calendar day and becomes overdue the next day. A date-time deadline becomes overdue after that local time.
- A future `SCHEDULED` marks work unavailable for Focus but visible in Upcoming/Calendar/Backlog.
- `WAITING` plus an unfinished `Depends on:` prerequisite marks work blocked. A cancelled, missing or ambiguous prerequisite is unresolved and still blocks; it is never silently satisfied.
- Snooze in Triage and in the notification inbox is device-local suppression until a local date-time. It does not change Org dates, does not satisfy dependencies and is not synced.

---

## 3. Application shell, routes and focus ownership

### 3.1 Desktop shell (≥ 1200 px)

```text
┌──────────────────────────────────────────────────────────────────────────────────────────────┐
│ Vault: exponential ▾   [ Search tasks, projects, notes…   / ]          ● Connected  ↻  ?    │ 48
├────────────────┬─────────────────────────────────────────────────────────────────┬───────────┤
│ SIDEBAR  232   │ VIEW HEADER  48                                                 │  PEEK     │
│                │ Tasks / All tasks         [F Filter] [⇧V Display] [⌥V Save]      │  520–640  │
│ Inbox      3   ├─────────────────────────────────────────────────────────────────┤  optional │
│ My work        │ Group header (sticky, collapsible)                        3    │  sheet    │
│ Triage     4   ├─────────────────────────────────────────────────────────────────┤           │
│                │  ▸ row / card                                                   │           │
│ VIEWS          │  ▸ row / card                                                   │           │
│  All tasks     │  ▸ row / card                                                   │           │
│  Backlog       │                                                                 │           │
│  Board         │                                                                 │           │
│  + New view    │                                                                 │           │
│                │                                                                 │           │
│ PLANNING       │                                                                 │           │
│  Projects   5  │                                                                 │           │
│  Cycles        │                                                                 │           │
│  Roadmap       │                                                                 │           │
│  Calendar      │                                                                 │           │
│ DOCS           │                                                                 │           │
│  Notes         │                                                                 │           │
│                │                                                                 │           │
│ FAVORITES      │                                                                 │           │
│  ★ EXP-42      │                                                                 │           │
│ RECENT         │                                                                 │           │
└────────────────┴─────────────────────────────────────────────────────────────────┴───────────┘
```

- Sidebar width 232 px, collapsible to 48 px icon rail with `Ctrl/Cmd-\`; state is device-local.
- Topbar search entry opens global search (`/` or `Ctrl/Cmd-K` opens the command palette; `Ctrl/Cmd-F` opens in-view search/filter).
- Sidebar order is fixed: Inbox (notifications, unread badge), My work, Triage (INBOX count), Views (built-in then custom, alphabetical or manual device-local order), Planning (Projects, Cycles, Roadmap, Calendar), Docs (Notes), Favorites, Recents. Favorites and Recents are device-local by stable Org ID.
- Custom views appear under Views; built-ins are not editable but can be duplicated.
- Narrow (< 1024 px): sidebar becomes an overlay drawer; peek becomes a full-height sheet. Below 720 px: peek replaces content; properties move below content. The primary target is a desktop browser window of 1280×800 or larger.

### 3.2 Routes

Every view is addressable and restores on reload through the browser History API. The service remains the authority; a route without a verified snapshot shows the disconnected shell, never cached vault data as current.

| Route | Screen | Data requirement |
| --- | --- | --- |
| `/` | Redirect to last view (device-local) or `/my-work` | Snapshot |
| `/inbox` | Notification inbox | Local notifications + snapshot targets |
| `/my-work` | My work tabs | Snapshot |
| `/triage` | Intake queue (tasks in `INBOX`) | Snapshot |
| `/tasks` | All tasks / List | Snapshot + view spec |
| `/backlog` | Backlog | Snapshot + view spec |
| `/board` | Board layout of All tasks | Snapshot + view spec |
| `/views/:viewId` | Custom or saved view, layout from spec | Snapshot + persisted view spec |
| `/projects` | Project list | Snapshot |
| `/projects/:id` | Project overview (`overview` tab default; `issues`, `timeline`, `updates`, `docs` sub-tabs) | Snapshot |
| `/goals` and `/areas` | Goal/area rollup lists and details | Snapshot |
| `/cycles` and `/cycles/:id` | Cycle list and cycle review | Snapshot + cycle storage decision |
| `/roadmap` | Timeline of projects | Snapshot |
| `/calendar` | Calendar | Snapshot + local time zone |
| `/notes/:id` | Document/note page | Snapshot |
| `/search?q=…` | Search results (mode from query parameter) | Snapshot + index |
| `/task/:id` | Full task detail; optional `?peek=1` opens as sheet over the previous route stored in history state | Snapshot |

Transient filters, grouping overrides and search terms that affect membership live in the query string so a copied URL reproduces the filtered result on the same vault. Layout preference, hidden columns, density and collapsed state are not URL parameters.

### 3.3 Overlay stack and focus

| Layer | Trigger | Dismiss | Focus on open | Focus on close |
| --- | --- | --- | --- | --- |
| Command palette | `Ctrl/Cmd-K` or `:` | `Esc` | Palette input | Prior element |
| Search overlay | `/` | `Esc` | Search input | Prior element |
| Composer modal | `c`, template | `Esc` with dirty check | Title input | Trigger or created row |
| Picker popover (state, priority, date, project, relation) | Action key or click | `Esc` | Picker search/first option | Control that opened it |
| Peek sheet | `Space` on selected row/card | `Space`/`Esc` | Sheet container with labelled region | Same row/card, same scroll offset |
| Full task page | `Enter` on row or click title | Browser back | Page heading | Prior row on back |
| Confirm dialog | Destructive or high-impact action | `Esc` cancels | Cancel button (safe default) | Trigger |
| Toast with Undo | Successful revertible mutation | 8 s timeout or `Esc` | Non-modal; live region | — |

- Only the top layer receives shortcuts. Esc peels one layer at a time.
- A modal traps Tab focus inside until dismissed. Non-modal toast never steals focus.
- Stale/disconnected banner is focusable, announced with `role="alert"`, and disables mutation controls through `aria-disabled="true"` plus explanatory text (not removal, so layout stays stable).
- Selection is keyed by stable node reference (ID when present, otherwise path + byte span + revision). It survives re-render, reload of the same snapshot, and peek open/close; it is cleared when the node disappears, the view changes or filters change membership.

### 3.4 Application states

| State | Trigger | Rendering | Allowed actions |
| --- | --- | --- | --- |
| Connecting | Initial load or reload after token entry | Skeleton rows in content; status "Connecting…" | Enter token, cancel |
| Connected | Valid snapshot | Views, current data timestamp/vault name | All supported actions |
| Stale | Snapshot revision differs from a later poll, or external file change detected | Keep last data with explicit stale banner and `role="alert"`; disable mutations | Read, search within last data labelled stale, Reload |
| Disconnected | Ping or request fails after a snapshot existed | Keep last data with disconnected/stale banner; keep drafts; pending inputs are not silently discarded | Read last data, Reconnect, Reload; no writes |
| Read-only | Service has no coordination directory or vault file is read-only | Views render; mutation controls disabled with "Read-only: start the service with a private coordination directory" | Read, copy, open in source path |
| No service | Initial request fails | Full-page error with retry, token field and local draft access | Retry, edit drafts |
| Empty view | Query valid, zero matches | Empty state naming the view, active filters and one primary action (clear filter, capture, new view) | Capture, clear filters |
| Error | Malformed query, duplicate ID in target, unsupported syntax, missing file | Inline error panel with path:line and action | Fix, reload, diagnose |

Loading a snapshot after a mutation MUST complete before the success toast claims "Saved"; if the mutation succeeded but reload failed, show "Saved, but reloading failed" with Retry reload and keep old data marked stale.

---

## 4. Interaction and keyboard contract

### 4.1 Modes

- **Normal** is the default when focus is on the view surface, sidebar or a row. Character keys are commands.
- **Insert** applies to any text control (`input`, `textarea`, contenteditable, or the composer). Normal-mode commands are suppressed except explicit `Esc` (cancel/exit), `Ctrl/Cmd-Enter` (commit) and modifier combos that do not type text.
- **Visual** is the range-selection mode (`v`) from ADR 0005: anchor plus moving cursor selects consecutive visible rows in display order; `Shift+J/K` extends the range in Visual and reorders the active row in Normal manual order. Anchor flip is unbound; `o` is quick-open only. `Esc` or `v` clears.
- **Picker/Palette** traps keys as defined by the top layer.
- **Composition:** no shortcut fires while `event.isComposing`, keyCode 229, or an IME composition is active. Native text inputs are never replaced by custom key capture.

### 4.2 Canonical key map for the web shell

> **Superseded bindings:** [03b](03b-keyboard-shortcuts-and-command-palette.md) is
> authoritative where it differs from this table: `o` is the quick-open prefix
> and sibling creation is `m o`/`m O`; tags use `t`; link entry is `m l`;
> `l` is horizontal navigation; redo is `Mod-Shift-Z` (plus `Ctrl-Y` on
> Windows/Linux); half-page is `PageDown`/`PageUp`; counts and sequence rules
> follow 03b §1. The rows below remain the flow-level command inventory.

Keys use a US English layout as the initial acceptance target (AGENTS.md). `Mod` means Cmd on macOS and Ctrl elsewhere. Where ADR 0005 and benchmark habits conflict, the 03b supplement is the contract for the web frontend; ADR amendments are listed in §16.

| Context | Key | Action / command |
| --- | --- | --- |
| Global | `Mod-K` | Open command palette |
| Global | `/` | Open search overlay (when not in Insert) |
| Global | `Mod-F` | In-view search/filter |
| Global | `c` | Quick capture / new task composer |
| Global | `Alt/Option-C` | New task from template |
| Global | `g i` | Go to Inbox (notifications) |
| Global | `g m` | Go to My work |
| Global | `g t` | Go to Triage |
| Global | `g a` | Go to All tasks |
| Global | `g b` | Go to Backlog |
| Global | `g p` | Go to Projects |
| Global | `g v` | Go to Views / custom views |
| Global | `g c` | Go to Cycles |
| Global | `g r` | Go to Roadmap |
| Global | `g s` / `Ctrl/Cmd-,` | Open settings (device-local preferences) |
| Global | `o i` / `o p` / `o v` | Open recent tasks / project by name / view by name (picker) |
| Global | `Mod-Z` | Undo last applied mutation in this vault session (see §7.16) |
| Global | `Mod-Shift-Z` (`Ctrl-Y` Windows/Linux; `:redo`) | Redo (never hijack `Ctrl-R` reload) |
| Global | `?` | Keyboard help overlay (contextual, lists active bindings) |
| Global | `Mod-B` | Toggle list/board layout for views that support both |
| View | `j` / `Down` | Next visible row or card |
| View | `k` / `Up` | Previous visible row or card |
| View | `h` / `l` | Previous/next board column; in lists collapse/expand focused group; in outline move to parent/first child |
| View | `gg` / `G` | First / last item |
| View | counts `1`–`9` | Repeat motion (`5j`) where the first digit is not a picker shortcut |
| View | `Ctrl-d` / `Ctrl-u` | Half-page down/up selection and minimal scroll |
| View | `H` / `M` / `L` | Top / middle / bottom of visible window |
| View | `Enter` | Open selected task full page (or project/note) |
| View | `Space` | Toggle peek at selected task; hold to peek is not required in v1 |
| View | `v` | Enter Visual selection range; anchor flip is unbound (`o` is quick-open only); `Esc` cancels |
| View | `x` | Toggle selection of current row/card |
| View | `Shift-X` or `Shift`+click | Select range from last toggled item to current |
| View | `Mod-A` | Select all items in the current filtered visible result (confirmation if over 200) |
| View | `Esc` | Clear selection; then clear transient filter; never closes browser full-screen accidentally because Esc is handled only when a layer exists |
| View | `f` or `Mod-F` | Open filter builder popover |
| View | `Shift-V` | Open Display options popover |
| View | `Alt/Option-V` | Save current view (when query/display differs from built-in or a filter is active) |
| View | `z a` | Toggle collapse of focused group / sub-task branch |
| View | `m o` / `m O` | Create managed sibling below / above selected task (VIM-10); `o` is quick-open prefix |
| View | `Shift-O` (detail `Mod-Shift-O`) | Create sub-task under selected task |
| Task (row, peek or page) | `s` | Open state picker |
| Task | `p` | Open priority picker |
| Task | `t` | Open tag/label picker |
| Task | `e` | Edit title inline (Insert mode) |
| Task | `i` | Edit description/body (Insert mode); on a row opens peek and focuses description |
| Task | `Shift-D` | Open deadline picker |
| Task | `S` | Open scheduled-date picker |
| Task | `Shift-E` | Open effort picker |
| Task | `Shift-M` | Open milestone picker |
| Task | `Shift-P` or `m p` | Add to project |
| Task | `x` | Toggle complete/reopen when focus is on a task detail or as task action (row `x` keeps selection semantics; completion from rows uses `s` or command palette `Complete task`) |
| Task | `Mod-Shift-O` | New sub-task from detail |
| Task | `m r` / `m b` / `m x` / `m m` | Relate / mark blocked by / mark blocking / mark duplicate (picker) |
| Task | `m l` | Add link/attachment entry (`Mod-L` stays browser-owned) |
| Task | `h` | Set or edit reminder (device-local) |
| Task | `Backspace` | Delete selected task(s) after confirmation dialog; `dd` in Normal mode also opens the same confirmation (never immediate) |
| Task | `Shift-S` | Toggle favorite for selected task/note/view (device-local) |
| Triage | `1` | Accept |
| Triage | `2` | Cancel with optional explanation |
| Triage | `3` or `m m` | Mark as duplicate |
| Triage | `s` | Schedule |
| Triage | `h` | Snooze queue item |
| Triage | `a` | Archive |
| Notification inbox | `u` | Toggle read/unread |
| Notification inbox | `Alt/Option-U` | Mark all read |
| Notification inbox | `h` | Snooze notification |
| Notification inbox | `Backspace` | Dismiss notification; `Shift-Backspace` dismiss all read (confirm) |
| Editing | `Esc` | Cancel edit (dirty confirmation for multi-line edit); return to Normal |
| Editing | `Mod-Enter` | Commit title, description, comment or composer |
| Anywhere | `:` | Command line with completion (`:view board`, `:query …`, `:reload`, `:undo`) |

**Conflict resolutions to record:**

- ADR 0005 defined `o`/`O` as insert actions (implemented by `VIM-10`). The web map reserves `o` for quick-open and moves sibling creation to `m o`/`m O`; use `Enter` to open and do not bind `O` to open.
- ADR 0005 binds `v` to Visual selection. Benchmark uses `V` for display options. Use `Shift-V` for Display options.
- `x` on a list row means multi-select (benchmark habit) while on a task page it means complete/reopen. A picker or command palette item is the unambiguous completion route from list rows; the detail page and peek expose `x` as Complete/Reopen. Document this in the help overlay so one key never means two things in the same focus context.

### 4.3 Command palette

- `Mod-K` or `:` opens a fuzzy-filtered command list grouped as Navigate, Create, Task actions, View, Device settings.
- Available entries reflect current context and permissions: e.g. "Complete task" only with a selected active task; "Undo <last action>" names the action; "Save view" only when modifiable.
- Shows the active binding on each row; `Enter` runs; `Tab` completes path/name; `Esc` closes.
- Commands requiring arguments open the same picker component as the direct key. Executing a command from the palette never bypasses preview/confirmation rules.
- Recent commands are device-local, max 10.

---

## 5. State planes, persistence and recovery

| Plane | Location | Contents | Synced by Git/file sync | Survives index deletion | Full restart |
| --- | --- | --- | --- | --- | --- |
| Authoritative vault | `.org` files inside vault | Tasks, states, hierarchy, relations, planning, tags, effort, energy, descriptions, checklists, completion logs, comments/updates/views/templates once their schema is approved | Yes, through the user's chosen Git/file sync workflow | Yes | Yes |
| Derived index | Outside vault (disposable SQLite or in-memory rebuild) | FTS rows, parsed metadata, evaluation cache | No | Rebuilt from vault | Rebuilt |
| Coordination | Device-local lock/journal directory outside vault | Writer locks, move journal, retry ledger | No (each writing device needs its own directory; cross-device conflicts surface as file conflicts) | N/A | Required for pending recovery |
| Device store | Outside vault, e.g. browser IndexedDB or local service state file | Token never persisted by the page unless the embedding explicitly supplies one; settings, drafts, undo/redo history, favorites, recents, view overrides, hidden columns, density, collapsed groups, column limits, saved-view fallback when read-only, notification records, read/snooze state, reminder times, quiet hours, per-source notification prefs | No | N/A | Yes, device-local only |
| Ephemeral memory | Page | Selection, peek stack, open pickers, pending edits, pending "saving" flags | No | N/A | No |
| URL | Address bar | Route, global query string, temporary filter expression, search text, opened task | Shareable by copying text on the same vault | N/A | Reload restores |

### 5.1 Vault identity

The device store is keyed by a vault key composed of the canonical vault root path served by the service (the service reports its vault label and path hash in the snapshot; the browser never reads arbitrary paths). If the service exposes a vault identity note in the future, use its stable ID. After moving a vault directory, device-local preferences MAY reset; authoritative state never depends on them.

### 5.2 Drafts

- Drafts are stored device-locally per vault on first non-empty input, debounced 300 ms.
- A draft records: kind (new task, edit title, edit description, comment, project update), target ID or "new", base file revision(s), body snapshot, timestamps. Drafts never store credentials.
- Restoring a draft requires its base revision to match the current file revision for edits to existing nodes. If the file changed, show "Draft based on an older revision" with actions Compare (read-only diff view), Discard, or Copy text; never auto-apply.
- Drafts are listed under a "Drafts" sidebar section when non-empty and in the command palette. Creating from a new-task draft needs no base revision; submitting still checks the target file revision at write time.
- Drafts are deleted after a successful save, explicit discard, or user clearing device data.

### 5.3 Undo and history model

- Every applied mutation produces a history entry: command name, target(s), affected file path(s), exact before bytes or before content hash plus reversible inverse, after revision(s), timestamp (device clock, local only), and a label.
- History is device-local, capped (default 200 entries, 20 MB, oldest evicted first), cleared per vault on request.
- Undo restores before bytes only when each affected file's current revision equals the recorded after revision. Otherwise refuse with "Cannot undo: <path> changed after this action" and show which action; never overwrite external changes.
- Redo applies the inverse under the same rule.
- External edits, sync arrivals and edits by external editor/CLI invalidate affected entries. Unrelated entries remain undoable.
- Undo for deleted tasks requires the retained before bytes; if history was evicted, deletion is not undoable and the confirmation must warn when no snapshot is available (no vault trash note: default delete removes the subtree; rely on device history and user backups; confirm strongly).

### 5.4 Saved views, templates, comments and updates: storage decision required

Org schema v1 explicitly says shared views and templates belong in version-controlled Org notes and that v1 reserves no executable syntax. It does not yet define their data shapes, nor comments, updates/health, or cycles. This document specifies UI/command contracts; §16 lists the exact schema decisions required. Until approved:

- Comments, project updates/health, saved views and templates MUST NOT be faked in device-local storage for authoritative content unless the UI labels them "Saved on this device only" and the feature ticket chooses that interim scope.
- Recommended encodings (data-only, parseable, byte-preserving):
  - **Saved views and templates:** a managed note file such as `views.org` / `templates.org` with one headline per definition and `:EXP_` properties or a fixed Org table. Exact proposal in §7.5.6 and §7.17.
  - **Comments:** child note headline linked by outline parenting or `Related to:` with `EXP_TYPE: note` and a reserved tag (`:comment:`) plus a timestamp in the text. Alternative: extend `:LOGBOOK:`-style drawer. Decision needed to avoid ambiguity with ordinary child notes.
  - **Project updates / health:** child note headlines under the project with `:EXP_TYPE: note`, a reserved section or tag `update`, timestamped headline, and a health keyword. Latest by timestamp wins; health rollups read the latest update only.
  - **Cycles:** see §7.13.2; either a schema extension (`EXP_CYCLE` or a managed period node) or explicitly device-local derived planning periods, with visible labeling in the latter case.

---

## 6. Command and API contract

### 6.1 Existing surface

| Layer | Name | Notes |
| --- | --- | --- |
| JSON-RPC | `system.ping` | Reachability probe; automatic reconnect probes only this |
| JSON-RPC | `system.commands` | Lists approved domain command names |
| JSON-RPC | `vault.snapshot` | Params: `today` (`YYYY-MM-DD`, optional; service defaults to UTC date only when omitted), `known_revision`. Returns `unchanged` or flat snapshot with `files[path,revision]`, `nodes[]`, and built-in `views[]`; `editing` flag |
| JSON-RPC | `mutations.retry_scope` | Device coordination scope identifier; required before any mutation |
| JSON-RPC | `node.edit_title` | Params include `retry_scope`, `retry_key`, `id`, `expected_revision`, `title`, `actor_label`; refuses stale revisions |
| Core commands | `node.create`, `node.set_workflow_state`, `node.set_parent`, `node.set_rank`, `relationship.add`, `node.edit_title`, `node.archive`, `node.delete` | Domain layer is transport-free and time-free |
| CLI | `files`, `diagnose`, `conflict-sources`, `conflict-resolve`, `capture`, `edit-title`, `create-task`, `set-rank`, `complete`, `reopen`, `refile`, `move`, move recovery commands, `list`, `show`, `search`, `query`, `summary`, `context`, `schema`, `version` | Standalone; no daemon required |

Browser error codes already mapped by the preview: `-32003` stale revision or non-unique target, `-32004` retry-key conflict, `-32006` service unavailable, `-32007` uncertain outcome, `-32008` response too large to encode (request may have executed). Invalid params return `-32602`; unknown method returns `-32601`.

### 6.2 Conventions for every new method

1. **Name:** `node.*` for single-node fields; `relationship.add` / `relationship.remove`; `batch.preview` / `batch.apply`; `history.undo` / `history.redo`; `local.*` for device-local records that never touch Org; `view.*` only for evaluating/persisting data views.
2. **Targets:** stable `id` (Org ID) when present. Unmanaged captures use an explicit promotion step or a location-plus-revision target; line numbers are never persisted. Ambiguous keys or duplicate IDs fail with a diagnostic listing all matches.
3. **Revisions:** every write includes `expected_revision` for each affected file. Batch writes include a map of file → revision. The service re-reads files, applies targeted span edits, verifies only intended bytes changed, and atomically replaces each file.
4. **Retry:** every mutation includes `retry_scope` and a fresh client-generated `retry_key` (UUID). Reusing a retry key with a different request returns `-32004`. A retry key with the identical request returns the recorded result when the ledger proves it executed; an uncertain outcome (`-32007` or transport loss) is never replayed automatically by the client. On uncertain outcome the UI reloads, compares revision/content, and asks the user before retrying with a new key.
5. **Response:** `{ changed: bool, revision?: string, revisions?: {path: revision}, undo_token?: string, notices?: [] }`. Notices include nonfatal observations such as "sibling moved to vault root" or "tag inherited from ancestor".
6. **Preview:** any operation affecting more than one file or more than one node MUST support `batch.preview` returning per-file unified diff (byte-exact hunks), warnings, and predicted conflicts before `batch.apply` with a preview token bound to the inspected revisions.
7. **Atomicity:** a batch is atomic per file, not across files. Before writing, all files are checked; if any revision is stale, nothing is written. If an I/O failure occurs after some files were replaced, the result reports per-file outcomes and the applied prefix is undoable; never report blanket success.
8. **Time:** commands that stamp completion, cleanup or logs receive explicit local date-time from the caller; the core never reads the wall clock.
9. **Outcome verification:** after success the client reloads the snapshot (or receives an authoritative new snapshot) before updating derived counts and clearing drafts.

### 6.3 Proposed command additions (gap inventory)

| Capability | Proposed command/method | Requires |
| --- | --- | --- |
| Lightweight inbox capture atomically | `inbox.capture` (`file`, `expected_revision`, `title`, `body?`, `retry_*`) | Daemon mutation adapter over existing capture logic; RPC exposure |
| Promote unmanaged capture to managed task | `node.promote` (assigns UUIDv7, `EXP_TYPE: task`, keeps keyword/title/body, returns new ID) | Org edit for drawer insertion; batch atomic with state change |
| Create managed task with properties | extended `node.create` (`file`, `parent_id?`, `placement: last-child\|after\|before\|end-of-file`, `state`, `title`, `priority?`, `tags?`, `scheduled?`, `deadline?`, `effort?`, `energy?`, `body?`) | Core command extension |
| Set/clear scalar fields | `node.set_priority`, `node.set_scheduled`, `node.set_deadline`, `node.set_effort`, `node.set_energy`, `node.set_tags`, `node.set_state` alias or reuse `node.set_workflow_state` | Core + Org patchers |
| Link membership | `node.set_project`, `node.set_milestone`, `node.set_cycle` (uses `Part of:` / `Contributes to:` / cycle encoding) | Relationship removal + cycle decision |
| Edit body / toggle checklist | `node.edit_body`, `node.toggle_checklist` (`item_index` or byte offset + revision), `node.add_comment` (proposal) | Span edits (`ROAM-7`, comment decision) |
| Relation removal | `relationship.remove` (origin node, relationship span/label, target) | Core command; inverse derivation |
| Complete/reopen with repeaters | `node.complete`, `node.reopen` (explicit `completed_at` local time) | Lifecycle extension; VIM-9 currently refuses repeats |
| Archive/unarchive | `node.archive`, `node.unarchive` (`:ARCHIVE:` tag edit) | Org tag patcher |
| Batch preview/apply | `batch.preview`, `batch.apply`, `batch.validate` | `CORE-5`, `CLI-5`; `RPC-3` transport exposure DONE |
| Undo/redo | `history.undo`, `history.redo`, `history.list` or client-side byte restore via batch apply with expected revisions | Device-local journal + batch API |
| Saved views/templates data | Read/write only through generic body/node edits on the note file; no executable view interpreter | Schema decision (§16) |
| Query with OR/NOT and closed dates | existing `vault.snapshot` / `query.run` evaluating extended syntax | `IDX-8` |
| Created-date filters | extended `created:` clause | `IDX-9` |
| Change subscription/poll | `changes.poll` (cursor → changed paths/revisions) replacing 3 s ping/revision polling | `RPC-3` DONE; watcher integration |
| Device-local records | `local.prefs.get/set`, `local.reminders.list/set/snooze/cancel`, `local.notifications.list/ack/snooze/dismiss`, `local.drafts.*`, `local.undo.*` | Daemon or browser storage; never writes Org |

All proposed methods above are implementation gaps; a frontend ticket must not call them until registered, and the UI must degrade explicitly when `system.commands` does not list a capability.

---

## 7. Flow index

| ID | Flow | Primary tickets | Main Org effect |
| --- | --- | --- | --- |
| F1 | Quick capture, task creation and drafts | `CLI-2`, `CLI-3`, `VIEW-4`, `CORE-2`, `GUI-7` | Append unmanaged `INBOX` headline or insert managed task |
| F2 | Intake queue (Triage) | `VIEW-12`, `VIEW-3`, `PLAN-2`, `PLAN-3` | Promote, state change, schedule, relation, archive, comment |
| F3 | Task detail, peek, editing, complete/reopen | `VIEW-3`, `VIEW-11`, `VIEW-13`, `ROAM-1`, `ROAM-7`, `VIM-3`, `VIM-9`, `VIM-10` | Field patches, description, checklist, relations, LOGBOOK |
| F4 | Notification inbox, reminders and updates | `PLAN-6`, `PLAN-10`, `MAC-1`, `RULE-2`, `VIEW-5` | Updates only if stored in Org; notifications/reminders device-local |
| F5 | View framework, saved views, display options | `VIEW-1`, `VIEW-2`, `VIEW-8`, `VIEW-9`, `IDX-8` | Optional data note for saved views |
| F6 | My work | `PLAN-9`, `IDX-8`, `IDX-9` | None (derived) |
| F7 | Backlog | `VIEW-1`, `VIEW-4`, `VIEW-12`, `PLAN-1`, `IDX-8` | Manual rank, state/project/cycle assignment |
| F8 | All tasks / List and Outline | `VIEW-1`, `VIEW-6`, `VIEW-8`, `VIEW-13`, `VIM-4` | Manual reorder, group move, folds device-local |
| F9 | Board | `VIEW-2`, `VIEW-7`, `VIEW-8`, `VIM-4` | State, rank, grouping field |
| F10 | Timeline / Roadmap | `VIEW-6`, `VIEW-5`, `PLAN-1` | Project/milestone planning dates |
| F11 | Calendar | `VIEW-6`, `PLAN-1`, `PLAN-3`, `PLAN-6`, `PLAN-11` | Planning dates and repeaters |
| F12 | Project overview, goals/areas, milestones | `VIEW-5`, `VIEW-6`, `VIEW-13`, `PLAN-5`, `PLAN-8`, `ROAM-7` | Project/milestone fields, updates, links |
| F13 | Cycle and review view | `VIEW-5`, `PLAN-1`, `PLAN-4`, `PLAN-8`, `PLAN-9` | Cycle membership and review outcomes (decision required) |
| F14 | Documents, notes and checklists | `ROAM-2`, `ROAM-7`, `ROAM-3`, `VIEW-3` | Note nodes and body edits |
| F15 | Search and filtering | `IDX-7`, `IDX-8`, `IDX-9`, `VIEW-8` | Saved-view queries only |
| F16 | Bulk actions, multi-select, undo, conflict handling | `VIEW-4`, `CORE-5`, `CLI-5`, `RPC-3` (DONE), `RPC-4`, `WEB-4`, `GUI-7` | Multi-node patches via batch; undo restores bytes |
| F17 | Templates and recurring work | `VIEW-4`, `CORE-5`, `PLAN-3`, `PLAN-6`, `RULE-2`, `RULE-3` | Template data note; repeaters, habits, LOGBOOK |

---
---

## 7.1 F1 — Quick capture, task creation and drafts

### Purpose

A single keystroke turns a thought into an Org headline without leaving the current view, while structured creation can set any managed property. Capture stays lightweight (no IDs, no metadata) until the item needs identity; structured create writes a managed task atomically.

### Entry points

| Entry | Prefill / behavior |
| --- | --- |
| `c` in Normal mode anywhere | Composer overlay. State `INBOX`; no project; quick-capture mode unless a structured field is set |
| Sidebar "+ New task" or view header `+` | Same composer; when invoked from a project, milestone, cycle or label view, prefill that property and select managed create |
| `o` / `O` on a row or card | Managed sibling below/above selected task at the same depth and in the same file (VIM-10); state inherits selected task's active state; if selection is a file node, append top-level task |
| `Shift-O` or detail "Add sub-task" | Managed child of selected task; state defaults to parent workflow's first active non-INBOX state (`TODO` or first active keyword) |
| `Alt/Option-C` or composer "Template" | Template picker first, then composer prefilled from template (F17) |
| Triage "Accept" on unmanaged item | Promotion batch, not composer (F2) |
| CLI `exp capture VAULT LOCK_DIR FILE REVISION TITLE` | Unmanaged capture; no structured fields |
| CLI `exp create-task VAULT LOCK_DIR FILE REVISION STATE TITLE` | Managed task with mandatory state; expanded flags are a gap |
| Future MCP / macOS global capture (`MAC-1`) | Same `inbox.capture` command path |

### Step-by-step interaction

**Quick path (three actions or fewer):**

1. Press `c`. Focus lands in the title field in Insert mode; the rest of the screen is dimmed but the previous selection is retained. Normal-mode shortcuts are suspended except `Esc` and `Mod-Enter`.
2. Type the title. A 300 ms debounced draft exists once the field is non-empty.
3. Press `Mod-Enter`. The client sends one `inbox.capture` request with a fresh retry key, the inbox file path, its revision from the current snapshot (or `null` for a new file), and the title. The button and shortcut disable while pending; repeated `Mod-Enter` is a no-op.
4. On success the service snapshot reloads, the composer closes, the new row is selected and, when the current view contains it, revealed. A toast reads "Captured to Inbox · Undo" for 8 s. `u` inside the toast or command-palette "Undo" restores exact bytes and deletes the line.
5. Triage count increments; the notification-badge/dot on Triage appears.

**Structured path:**

1. Press `c`, then `Tab` (or click) through properties; focus moves only with `Tab`/click and `Mod-Enter` always submits. Property row controls: State, Priority, Project, Milestone, Labels, Scheduled, Deadline, Effort, Energy, Template. Each opens a picker (type to filter; `Enter` chooses; `Esc` returns to composer without closing it).
2. Setting any managed property, opening a template, or starting from a project/milestone/label context switches the submit mode to managed `node.create`. The footer label shows the resulting destination ("New managed task in projects/exponential.org under Exponential").
3. Choosing a Project enables Milestone and lists only milestones linked to or contained in that project. Changing Project clears an incompatible Milestone with an inline notice.
4. Setting a recurrence is done from the composer overflow "Make recurring…" (F17) and also forces managed mode because recurrence needs a stable ID and LOGBOOK.
5. `Mod-Enter` submits `node.create`. `Mod-Shift-Enter` (Create and next) keeps all property selections except title, description and recurrence, clears the title/description, and keeps the composer open with focus in title for another task.
6. Cancelling with `Esc` when dirty opens a three-action prompt: **Save draft**, **Discard**, **Keep editing**. `Esc` again on the prompt keeps editing.

**Paste-multiple:** Pasting text containing two or more non-empty lines while the title field is focused offers a preview sheet "Create N tasks from lines". Confirm creates N tasks in source order in one batch with the current composer properties; each line is trimmed and empty lines skipped; failure of any line's validation aborts the preview (no partial batch). This is optional for the first implementation and MUST use the same batch contract as F16 if built.

### Wireframe — composer overlay (width 640, top-offset 12% viewport)

```text
┌─ New task ─────────────────────────────────────────────────── Esc ┐
│ Title *                                                           │
│ ┌───────────────────────────────────────────────────────────────┐ │
│ │ Draft a short imperative title                                │ │
│ └───────────────────────────────────────────────────────────────┘ │
│ [ + Add description ]                       [ Template: None ▾ ]  │
│                                                                   │
│ State     [ INBOX ▾ ]      Priority  [ None ▾ ]                   │
│ Project   [ — ▾ ]          Milestone [ disabled: choose project ] │
│ Labels    [ + Add tag ]    Cycle     [ — ▾ ]  (decision pending)  │
│ Scheduled [ Not set ]      Deadline  [ Not set ]                  │
│ Effort    [ — ]            Energy    [ inherit ▾ ]                │
│                                                                   │
│ Destination: Inbox preview (inbox.org, appended) · quick capture  │
│ ───────────────────────────────────────────────────────────────── │
│ Draft saved on this device        [ Cancel ] [ Create  ⌘⏎ ]       │
│                                   [ Create & next  ⇧⌘⏎ ]         │
└───────────────────────────────────────────────────────────────────┘
```

### Field defaults and validation

| Field | Control | Default | Org effect | Validation / rules |
| --- | --- | --- | --- | --- |
| Title | Single-line text, autofocus | empty | Headline text after keyword/priority/tags | Required; trim leading/trailing whitespace; reject CR/LF and NUL; reject empty after trim; allow any other Unicode; never start with `*` because the server owns the headline prefix |
| Description | Expandable multi-line | empty | Body lines under headline, indented two spaces | Optional in both modes; preserves internal blank lines; preserves internal blank lines and typed text including trailing spaces; rejects NUL |
| State | Declared-keyword picker | `INBOX` for capture; first active non-INBOX keyword when invoked as sibling/sub-task or in an active view | Workflow keyword | Only keywords declared by target file's workflow; file without declaration uses `TODO`/`DONE`; changing file via context reloads allowed states |
| Priority | Picker: None, High (A), Normal (B), Low (C) | None | `[#A]` etc. after keyword on headline | Single value |
| Labels | Tag multi-picker with create | none | `:tag:` suffix on headline; existing valid Org tags only; new tag text validated and trimmed of `:` | Never edits inherited file/ancestor tags from here; inherited tags render with lock glyph and source |
| Project | Single picker of `EXP_TYPE: project` nodes | context project or none | Places task inside chosen project's file subtree; or context | Only projects; changing target file triggers destination preview and revision requirement for that file |
| Milestone | Single picker of milestones of the chosen project | none | `Part of: [[id:<milestone>][<title>]]` line in task body | Disabled until a project with milestones is selected |
| Cycle | Single picker (F13) | context cycle | Blocked until cycle storage decision | Hidden/disabled with "Cycle storage not configured" until schema decision |
| Scheduled | Date picker (date or date-time toggle) | none | `SCHEDULED: <YYYY-MM-DD Day[ HH:MM]>` planning line before drawer | Valid proleptic Gregorian date; local wall time; warn on past date, allow |
| Deadline | Date-time picker | none | `DEADLINE: <YYYY-MM-DD Day[ HH:MM]>` on planning line after SCHEDULED | Same; date-only deadline due through day |
| Effort | Duration input `H:MM` or `Hh Mm` | none | `:EFFORT:` drawer property | Non-negative duration, hours allowed, minutes 00–59, canonical `H:MM` |
| Energy | inherit, low, medium, high | inherit | Omit `:EXP_ENERGY:` for inherit; otherwise property | Inherit resolves to ancestor/file value for display |
| Template | Picker or None | None | Data-note lookup only; template itself not copied | Missing referenced project/milestone/tag blocks creation with field list; template can set title/body/checklist/state/priority/tags/effort/energy/project/milestone/sub-tasks |
| Recurrence | Composer overflow | none | Repeater suffix and optional `:STYLE: habit` | Requires managed mode; F17 |

### Destination resolution (no silent file creation)

1. **Quick capture** targets device-local `capture.inbox_file`, default `inbox.org` at vault root.
   - If missing, show "Create `inbox.org` with a standard workspace workflow?" with preview. Confirm creates exactly:
     ```org
     #+TODO: INBOX TODO NEXT ACTIVE WAITING SOMEDAY | DONE CANCELLED

     * INBOX <Title>
     ```
     preserving the vault's dominant line-ending style.
   - If the file exists and declares a workflow containing an active `INBOX` keyword, append there.
   - If it exists without a declaration or without `INBOX`, show a blocking chooser: **Insert standard `#+TODO` header** (preview of inserted header before first content, revision-checked), **Choose another file**, or **Cancel**. Never write `INBOX` as a plain word into a file that would parse it as part of the title.
   - User can change the configured inbox file in device-local settings at any time; nothing about this setting is written to the vault.
2. **Managed create** targets the context project's owning file when a project is chosen; otherwise the sibling's file; otherwise `capture.inbox_file` (creating it as above); if that file is itself invalid or unsupported, show a file picker listing discovered writable `.org` files and "Create `tasks.org`". The chosen target file and revision are shown in the footer before submit.
3. **Placement:** file node project → append at end of file, level 1. Headline project/epic → append after the project subtree's last descendant at the direct-child level. Sibling `o`/`O` → directly after/before selected subtree at the same level with same parent. Sub-task → last child of parent. Preserve surrounding bytes and EOL convention.

### Empty, loading, error and stale states

- While connecting or with no snapshot, `c` opens the composer in draft-only mode: "Not connected — draft saved on this device; creation disabled." Submit disabled.
- Read-only vault/service: composer opens read-only-explain banner; submit disabled, Copy text available, draft saved.
- Validation errors stay inline under the field; submit remains disabled until fixed. Server-side validation errors map to the originating field when a field path is present, else a top alert with server message and code.
- Stale revision on submit: keep all entered content and draft; disable submit; alert "`<file>` changed since this view loaded. Reload to continue." with **Reload** and **Copy text**. Do not retry automatically.
- Duplicate ID diagnostic in target file: refuse creation with path:line list; creation must not renumber or overwrite.
- Malformed/non-UTF-8/unsupported target file: refuse and point to `exp diagnose`; no byte changes.

### Edge cases

- **Uncertain outcome:** disconnect or `-32007` while submitting. The composer remains open with content, banner "Outcome uncertain — the task may already exist. Reload and check before retrying." No automatic retry, no new retry key until the user reloads and chooses. After reload, compare new snapshot for the same title near the expected location and surface "Possible match found at path:line".
- **Retry-key conflict `-32004`:** show "This save key was already used for a different submission", keep draft, allow only Reload then a new submission.
- **Two rapid submits:** one request only; UI button disabled during pending.
- **Titles that look like Org syntax:** `TODO Buy milk`, `* star`, `[[link]]`, `:tag:` are stored literally as title text; `* ` is rejected at column start only because it would break outline structure, not sanitized silently.
- **Unicode, emoji, very long title:** accepted; headline wraps in UI; no truncation in file. No arbitrary character cap in the client; server enforces request-size bounds.
- **IME:** composition events never submit or trigger shortcuts; `Mod-Enter` during composition is ignored until composition ends.
- **Existing trailing newline variants:** appending at EOF inserts one matching line ending if the file lacks a final line ending; never rewrites earlier lines. Existing CRLF files get CRLF insertion.
- **Template with sub-tasks:** creates parent then children in one batch; child IDs freshly generated UUIDv7; abort all if any child invalid.
- **Duplicate title:** allowed; two tasks with different IDs are distinct. Duplicate IDs are a diagnostic, never automatically fixed.
- **Sibling creation under terminal task:** new task uses active state, not terminal; warning if it lands under a DONE parent (schema does not auto-complete children, parent remains DONE).
- **Inbox file archived tag or read-only permission:** capture fails with explicit reason; no fallback file without confirmation.

### Required API / commands and Org-file effects

**Quick capture — `inbox.capture` (proposed RPC; existing CLI `exp capture` covers the append):**

Params: `retry_scope`, `retry_key`, `file` (vault-relative), `expected_revision` (string or null if creating), `title`, `description` (optional), `actor_label`.
Response: `{ changed, revision, created_file, path, line }`.

Exact effect on an existing file (before → after; `⟨EOL⟩` is the file's convention):

```org
Before:
#+TODO: INBOX TODO NEXT ACTIVE WAITING SOMEDAY | DONE CANCELLED
* INBOX Existing item

After:
#+TODO: INBOX TODO NEXT ACTIVE WAITING SOMEDAY | DONE CANCELLED
* INBOX Existing item
* INBOX Buy milk

With description:
* INBOX Buy milk
  two litres
  - [ ] cold
```

No `:PROPERTIES:` drawer, no ID, no timestamps.

**Managed create — extended `node.create` (existing core command, extended parameters; RPC exposure proposed):**

Params: `retry_scope`, `retry_key`, `file`, `expected_revision`, `placement` (`end_of_file` | `last_child` | `after` | `before`), `anchor_id` (for after/before/last_child parent), `title`, `state`, `priority?`, `tags?`, `scheduled?`, `deadline?`, `effort?`, `energy?`, `body?`, `milestone_id?` (writes `Part of:`), `actor_label`. Server generates or accepts a client-proposed UUIDv7 for the new node ID and returns it.

Exact effect:

```org
* NEXT [#A] Draft the launch note :writing:
SCHEDULED: <2026-12-27 Sun 09:00>
DEADLINE: <2026-12-31 Thu>
:PROPERTIES:
:ID: 019b3f6e-8c1a-7a11-9d40-2b5f7c1e9a10
:EXP_TYPE: task
:EFFORT: 1:30
:EXP_ENERGY: high
:END:
  Outline the announcement
  - [ ] Collect screenshots
  - [ ] Review with self
Part of: [[id:019b3f00-0000-7000-8000-000000000042][Private beta]]
```

Rules: properties use the fixed generated order `ID`, `EXP_TYPE`, `EXP_KEY` (if ever supplied), `EFFORT`, `EXP_ENERGY`; `EXP_RANK` only via reorder. Planning line uses local date names supplied by the command. `Part of:` lines start at column one in the body, outside drawers and blocks, one per line after ordinary body content unless existing relation lines sit there (append after them, preserving all other bytes).

**Promotion — `node.promote` (proposed):** params target unmanaged location `{file, expected_revision, byte_start, byte_end}` or resolved unique location plus `retry_*`; inserts `:PROPERTIES:` drawer directly after planning line (or after headline when no planning) with fresh UUIDv7 `ID` and `EXP_TYPE: task`, leaving keyword, title, tags, body untouched. Refuses if the location moved (byte span mismatch) or an ID is present. Used by F2 and by any first edit that needs identity.

**Draft API (device-local, proposed `local.drafts.*` or browser storage):** `{ id, vault_key, kind, target?, base_revisions, title, fields, body, updated_at }`. Never sent to Org.

### Single-user, local-first adaptation

- No workspace/team selection, no assignee, no creator field, no subscriber controls, no shared link visibility.
- Task key: if the user sets `EXP_KEY` it displays; the composer does not auto-generate one in v1. Rows fall back to a muted short ID (first 8 characters of the UUIDv7, unique in practice, copy gives full ID).
- Capture requires no index for correctness: the Org files remain the record; the index is refreshed from the new snapshot.
- Missing coordination directory = read-only preview: drafts still work device-locally; no writes are faked.

### Tickets, entities and gaps

- Implemented: `org` capture/create spans and `cli` `capture`/`create-task`; heavy CLI verification `CLI-2`, `CLI-3`; core `node.create`; snapshot/edit plumbing in `crates/daemon/src/mutation.rs` for title only.
- Gaps: no RPC/daemon create/capture mutation; core `node.create` lacks state/property/planning/body/placement parameters; no `inbox.capture` or `node.promote`; no draft store (`GUI-7`); template storage decision (§7.17); `capture.inbox_file` setting; `EXP_KEY` assignment policy; composer UI nonexistent (`GUI-7`, `WEB-4`, `FRONT-2`).

### Acceptance criteria

- **AC-F1-1** Given a connected writable vault with `inbox.org` declaring `INBOX`, when the user presses `c`, types `Buy milk`, and presses `Mod-Enter`, then exactly one `inbox.capture` request is sent with the current revision and a fresh retry key; the resulting file diff is insertion of `* INBOX Buy milk` (plus one matched EOL if needed) at EOF; no ID or drawer appears.
- **AC-F1-2** Given the same vault, when the user presses `c`, sets Priority High, types `Call bank`, and submits, then the task is managed with a fresh UUIDv7 ID, `:EXP_TYPE: task`, `[#A]`, and state `INBOX`; the diff contains only inserted lines.
- **AC-F1-3** Pressing `Esc` in a dirty composer shows Save draft / Discard / Keep editing; choosing Save draft then reloading the page restores the draft; Discard deletes it; the vault file remains byte-identical until a successful create.
- **AC-F1-4** Submitting against a file whose revision changed since snapshot returns the stale-conflict state, writes nothing, preserves entered fields and draft, and offers Reload.
- **AC-F1-5** Disconnecting during submit shows an uncertain-outcome banner; the client sends no automatic retry and no new retry key until the user reloads.
- **AC-F1-6** `o` and `O` create one managed sibling below/above the selected task at the same depth and parent with fresh UUIDv7; `Shift-O` creates a child under the selected task; existing surrounding bytes (including CRLF and unsupported blocks) are unchanged.
- **AC-F1-7** A project-view create inserts the new task as the last direct child of the project subtree in the project's file; a milestone selected on the composer adds exactly one `Part of: [[id:<milestone>][<title>]]` line.
- **AC-F1-8** Capture into an existing file lacking an `INBOX` declaration writes nothing until the user confirms the header insertion preview; choosing Cancel leaves files byte-identical.
- **AC-F1-9** Validation refuses empty/whitespace titles, newline titles, undeclared states, invalid priorities and negative or malformed effort before any request is sent; server rejects with field-mapped errors.
- **AC-F1-10** Template apply fills only documented fields, and a template referencing a missing project or tag blocks creation with a list of missing references and zero file changes.
- **AC-F1-11** Quick capture never writes an ID; the first triage action on that item promotes it atomically, preserving title, state keyword and body bytes.
- **AC-F1-12** All headless interaction tests send key events without a display; screenshot or native checks remain separate.

---

## 7.2 F2 — Intake queue (Triage)

### Purpose

Every capture enters an explicit review step rather than the planning backlog. Triage is the queue of tasks whose workflow keyword is `INBOX`. One decision removes an item from the queue: accept, schedule, cancel, mark duplicate, snooze, or archive.

**Naming decision:** the existing built-in view in `crates/index/src/views.rs` is labelled "Inbox" with query `kind:task state:INBOX` and `ViewLayout::List`. That content is this Triage queue. The benchmark product separates **Inbox** (notifications, F4) from **Triage** (intake). The web frontend MUST expose this queue as **Triage** (`/triage`, `g t`) and use **Inbox** exclusively for notifications (`/inbox`, `g i`). The built-in view's internal id and label change, and its query gains `archived:false` and an ordering rule; compatibility for the old read-only browser tab is not required beyond updating tests and the README.

### Entry points

- Sidebar **Triage** with the count of unarchived `INBOX` tasks; count excludes device-locally snoozed items and shows a separate muted "+N snoozed" when any exist.
- `g t` jumps from anywhere. `g i` goes to the notification inbox, not here.
- After `inbox.capture`, a toast action "Review in Triage".
- `query` / CLI: `exp query "kind:task state:INBOX archived:false" --vault PATH --today YYYY-MM-DD`.
- Empty-state primary action "Capture a task (`c`)".

### Default queue query and ordering

```text
kind:task archived:false state:INBOX sort:title
```

The query language cannot yet express ordering by source position; Triage overrides ordering client-side or via the extended sort rules: **source order ascending** = vault-relative path in bytewise path order, then `byte_start` ascending (oldest appended first within a file). Rationale: captures have no creation timestamp (`IDX-9`) and no rank until triaged. Once `IDX-9` provides `created:`, default ordering becomes oldest created first. A device-local "Newest first" toggle reverses it. Grouping is off. Filters open the same builder as F15.

An item is hidden from the queue when:
1. Its state is not exactly the file's `INBOX` keyword (case-sensitive).
2. It has effective `:ARCHIVE:` tag.
3. It has a device-local snooze record whose `until` is after the snapshot's current local time. Snoozed items remain in the vault and are visible under Display options → "Show snoozed" with a snooze badge; they re-enter automatically once local time reaches `until` or the queue is reloaded on/after that time.

When `IDX-8` lands, ordinary views (Backlog, All tasks, Board default, My work) exclude `state:INBOX` by default; until then the built-in Backlog/Board/List queries continue to include intake items, and the Triage view must not claim they are excluded elsewhere. The target default for All tasks is `kind:task archived:false not state:INBOX`; Backlog is `kind:task archived:false (state:TODO or state:SOMEDAY)`; explicit filters can include `INBOX`.

### Step-by-step interaction

The queue is a split view: list on the left, the selected item's compact detail on the right (same component as F3's peek). `j`/`k` move the queue cursor; the detail pane follows selection after a 120 ms settle or immediately on keyboard movement. The right pane presents the action bar at its top so the decision does not require scrolling.

1. **Review:** reading title, body, description and source path is free and never mutates. `Enter` opens the full task page in place of the split view; browser Back returns to the same queue position.
2. **Accept (`1`):** Immediately sends a promote-if-needed + state change to the default accepted state. Default accepted state = `TODO` if declared active, else the first non-terminal keyword after `INBOX`, else the first non-terminal keyword. No dialog when the task is managed; for an unmanaged capture the same key performs the promotion batch without a separate confirmation because undo is available. Toast "Accepted into <STATE> · Undo". Cursor stays at the same queue index, which now shows the next item.
   - Command-palette variant "Accept and set priority…" opens the priority picker first, then executes accept with the chosen priority in one previewable batch.
3. **Schedule (`s`):** Opens a date picker with quick choices Today, Tomorrow, Next Monday, In 1 week, and a calendar for a custom date, plus optional time and a "Ready (`NEXT`)" checkbox. Default date: no clock-dependent default; default to Tomorrow for date-only (Tomorrow is the quick default; Today is the first quick choice). Confirm sets `SCHEDULED` to the chosen date and changes state:
   - default: `INBOX` → `TODO` (accepted and scheduled),
   - when "Ready" is checked: `INBOX` → `NEXT` (or the file's ready state chosen in the picker);
   - "Ready" defaults to checked when the chosen date is today or earlier, unchecked for future dates.
   An existing `SCHEDULED` is replaced, preserving the rest of the planning line; if no planning line exists, insert `SCHEDULED: <…>` directly after the headline and before any drawer. A task with both SCHEDULED and DEADLINE keeps DEADLINE on its own line after SCHEDULED. Toast "Scheduled for <date> in <STATE> · Undo".
4. **Cancel (`2`):** Opens a compact inline form in the detail pane: terminal state label (uses `CANCELLED` when declared, else the workflow's terminal keyword), optional explanation textarea, buttons **[Cancel task]** (focus goes to the explanation field; buttons are reachable by Tab; `Mod-Enter` confirms) and **[Back]**. Confirming sets the terminal keyword and appends the explanation as a comment if comment storage is available (§7.3.7); until then the explanation field is hidden and only the confirmation button shows. The task leaves the queue. Undo restores state, removes the logged closure if it was added in the same batch, and removes the comment.
5. **Mark as duplicate (`3` or `m m`):** Opens a duplicate-target picker overlay (search by title/key/tag, exclude the current task and its descendants). Selecting a target shows a preview: "Add `Duplicate of: [[id:<target>][<title>]]` to <task> and set state to CANCELLED". Confirm performs one cross-file batch (same file if both live together). The target is unchanged; its detail derives a "Duplicated by" row. Duplicate lookup rejects: self, a task that already has a `Duplicate of:` line (show existing canonical and offer to pick that instead), a missing/ambiguous target, or a target that would create a cycle of duplicate references. The duplicate keeps its own body, links and comments; nothing is merged or copied in v1. Toast "Marked duplicate of <KEY/ID> · Undo".
6. **Snooze (`h`):** Opens device-local snooze picker: 1 hour, 4 hours, Tomorrow 09:00, Next week (7 days 09:00), custom local date-time. Confirm stores `{ target, until, created_at }` device-locally, hides the item from the default queue immediately, and shows toast "Snoozed until <local datetime> · Undo". If the item is unmanaged, the record stores `{path, byte_start, content_fingerprint}`; when the file changes such that the span no longer matches the fingerprint, the snooze is dropped and the item reappears (no silent hiding of a different item). Snooze never changes Org state or date and is per-device.
7. **Archive (`a`):** Confirmation "Archive <title>? It will leave Triage and ordinary views until unarchived." On confirm, promote if unmanaged, then apply archive by adding `:ARCHIVE:` to the headline's local tags (creating a tags suffix if none, preserving existing tags) in the same atomic batch as promotion. Nothing is deleted. Item leaves the queue; visible in All tasks when filter includes `archived:true` or in an Archive screen; Undo removes the local tag. Note that if the item is nested under a parent, the `:ARCHIVE:` tag applies to that node only unless inherited from ancestors (tags combine ancestors, so tagging a parent archives descendants too; archiving a leaf only affects the leaf).
8. **Move to project (`m p` optional):** Sets project membership through the same project picker as F1; may require a cross-file move with retained move journal (`ADR 0011`). Not required for first triage implementation; if omitted, do not show the shortcut.
9. Every successful action removes the item from the default queue, advances selection to the next item, and shows an undo toast. `Mod-Z` / `u` undoes the most recent triage action directly, restores the item to its prior position and selects it. Undo after an external edit to an affected file refuses with the stale-history explanation.

### Wireframe

```text
┌ Triage   4 remaining · 2 snoozed          [Filter f] [Display ⇧V] [Help ?] ┐
├───────────────────────────────┬────────────────────────────────────────────┤
│ 1  INBOX  Draft launch note   │ INBOX · inbox.org:42        [Copy ID] [⋯]  │
│    inbox.org:42               │ Draft launch note                          │
│ 2  INBOX  Buy milk            │                                            │
│    inbox.org:57               │ Description                                │
│ 3  INBOX  Call the bank       │   Mention the renewal reference.           │
│    inbox.org:61               │                                            │
│ 4  INBOX  Fix tap target      │ [1 Accept] [s Schedule] [2 Cancel]          │
│    tasks.org:108              │ [3 Duplicate] [h Snooze] [a Archive]        │
│                               │                                            │
│                               │ Activity / source preview (read-only)      │
├───────────────────────────────┴────────────────────────────────────────────┤
│ Queue order: source order · j/k move · 1 accept · s schedule · 2 cancel ·   │
│ 3 duplicate · h snooze · a archive · Enter open full page · u undo          │
└─────────────────────────────────────────────────────────────────────────────┘
```

Below 1000 px the list occupies the full width and the detail opens as the standard peek sheet.

### Field defaults and validation

| Decision | Default | Stored in | Undo |
| --- | --- | --- | --- |
| Accept state | `TODO` else first active non-INBOX keyword | Org keyword | Batch-inverse bytes |
| Accept and priority | no extra field | Org priority cookie | Batch inverse |
| Schedule date | user-chosen; quick choices Today/Tomorrow/Next Monday/In 1 week | Org planning line | Restore prior planning line/keyword |
| Schedule state | `TODO`, or `NEXT` when Ready | Org keyword | Same |
| Cancel state | `CANCELLED` when declared, else last terminal keyword | Org keyword | Same |
| Cancel explanation | empty, optional | Proposed comment | Same batch |
| Duplicate target | none (required selection) | `Duplicate of:` line on duplicate + `CANCELLED` | Both files' before bytes |
| Snooze until | none; picker required | Device store | Remove device record |
| Archive | confirmation required | `:ARCHIVE:` local tag (plus promotion if needed) | Remove tag / restore bytes |

### Empty, loading, error and stale states

- **Empty:** illustration-free heading "Triage is empty" with body "Every captured task has been reviewed." Secondary "0 unprocessed items"; primary action "Capture a task (`c`)".
- **Snoozed only:** empty default view plus notice "2 items snoozed until later" with "Show snoozed".
- **Loading:** skeleton of three rows + detail placeholder; no action keys active until snapshot verified.
- **Disconnected:** last data shown stale; all triage keys disabled and the footer explains "Reconnect and reload before deciding items." Snooze visibility may still be changed locally but not applied as decision.
- **Stale conflict on action:** keep queue selection and scroll; show inline alert over detail: "<file> changed on disk. Reload to decide this item." Reload button; no write. If reload shows the item's state is no longer `INBOX`, remove it from the queue with a notice "Item changed externally" rather than acting.
- **Promotion failure mid-action:** batch is atomic per file; nothing changed; error names the file and reason; item stays selected.
- **Cross-file duplicate action partial failure:** preview binds both revisions; if one file's revision becomes stale before write, neither file is written. If I/O fails after first replacement, both files are listed with outcomes and the applied part has Undo.
- **Malformed workflow declaration:** state changes and schedule/cancel/duplicate are disabled for items in that file with "Workflow declaration unsupported; inspect <path>:<line>." Reading, snooze and archiving may still be offered only if archive tag edit is unambiguous; otherwise disabled.

### Edge cases

- **Unmanaged capture:** accept, schedule, cancel, duplicate and archive each promote atomically first; the promotion adds a new drawer and must not shift byte spans used by the second patch (apply patch plan to before-bytes as one operation, verify with exact target spans).
- **Task already in terminal state but still keyword INBOX:** impossible; terminal flag comes from declaration. If `INBOX` appears after `|` as terminal in a custom file, Triage excludes it and displays a diagnostic in Display options that the file's `INBOX` keyword is terminal.
- **Custom workflow without INBOX:** Triage empty state explains "No file declares an INBOX keyword" with link to file diagnostics; capture requires choosing a compatible file.
- **Two items share the same title:** both appear as distinct rows by path:line; actions target the selected stable ID (or location for unmanaged) only.
- **Duplicate chain A→B→C:** allowed only as direct links; if C is marked duplicate of B which is duplicate of A, show the chain; marking A duplicate of C is refused as a cycle with path A → C → B → A; detect duplicate graph cycles and show the full cycle.
- **Target is already CANCELLED or DONE:** picker shows state badge and allows with a warning "Target is already <state>".
- **Snooze expiry while viewing:** next local-time tick or snapshot reload re-evaluates; no timer writes to Org. If app was closed past expiry, items are visible on next open.
- **Clock jumps backward/forward:** snooze is wall-clock local comparison; document that changing device clock affects device-local snooze only.
- **Archiving a task that has children:** archiving a parent tags the parent; effective tags make descendants archived too in the index. Confirmation states "N descendant tasks will also appear archived."
- **Undo after another writer edits the same file:** refused with stale-history error; item stays in whatever state the file now has.
- **Rapid repeated key (`1` held down):** key repeat events are ignored for queue decisions (only keydown with repeat=false triggers), preventing accidental draining of multiple items; the next keypress acts on the next item; a second deliberate press acts immediately and key repeat is suppressed.

### Required API / commands and Org-file effects

| Action | Command | Org effect |
| --- | --- | --- |
| Accept (managed) | `node.set_workflow_state` | Replace keyword `INBOX` → `TODO` only |
| Accept (unmanaged) | `batch.preview` + `batch.apply` containing `node.promote` + `node.set_workflow_state` | Insert drawer with UUIDv7 `ID`, `EXP_TYPE: task`; replace keyword |
| Schedule | `node.set_scheduled` + `node.set_workflow_state` in batch | Insert/replace `SCHEDULED` planning line; replace keyword; preserve `DEADLINE`, `CLOSED` and drawer |
| Cancel | `node.set_workflow_state` (terminal) (+ proposed `node.add_comment`) | Replace keyword; for `CANCELLED`, lifecycle sets `CLOSED` and LOGBOOK as core defines terminal closure; follow `node.set_workflow_state` core behavior exactly |
| Duplicate | `relationship.add` (`Duplicate of`) + `node.set_workflow_state` (terminal) in batch across files | Append relation line at column one in duplicate body; replace duplicate keyword; target untouched |
| Snooze | `local.triage.snooze` (device-local) | None |
| Archive | `node.promote` (if unmanaged) + `node.archive` | Add `:ARCHIVE:` to local tags, preserving existing tags/whitespace |
| Undo | `history.undo` | Restore exact before bytes when revision matches |

Example transitions:

```org
Before:
* INBOX Buy milk
  two litres

After Accept:
* TODO Buy milk
  two litres

After Schedule (Ready):
* NEXT Buy milk
SCHEDULED: <2026-12-26 Sat>
  two litres

After Cancel:
* CANCELLED Buy milk
CLOSED: [2026-12-24 Thu 10:15]
:PROPERTIES:
:ID: 019b...
:EXP_TYPE: task
:END:
:LOGBOOK:
- State "CANCELLED" from "INBOX" [2026-12-24 Thu 10:15]
:END:
  two litres
```

(Exact completion/closure logging is produced by the shared lifecycle command, not the view; the view supplies `completed_at` local time.)

### Single-user, local-first adaptation

- No reporter, assignee, team routing or "move to team triage" actions; an item is simply accepted into the one workflow.
- "Requires new activity" snooze return from the benchmark flow becomes time-only because there are no external reporters; new activity is defined as the item changing bytes on disk and is handled by fingerprint invalidation for unmanaged items.
- Triage requires a writable vault and a coordination directory; in the read-only preview, actions are disabled with the service explanation, but reading the queue and device-local snooze waiting-state remain available.
- Nothing about queue position, snooze state or last action is stored in Org; all decisions that matter are Org keyword/relation/planning/tag changes and are recoverable from files alone.

### Tickets, entities and gaps

- Implemented: `INBOX` keyword semantics, query filter `state:INBOX`, built-in list view existence, `node.set_workflow_state`, `node.archive`, `relationship.add`, capture/create CLI.
- Gaps: view rename and query change; `archived:false` in built-in Triage; `batch.preview/apply` and promotion; schedule mutation; terminal lifecycle for cancellation; comment storage for explanations; duplicate picker and inverse relation display; device-local snooze store; undo history; stale/queue action flow.
- Tickets: `VIEW-12` (triage workflow), `VIEW-3` (details), `VIEW-4` (bulk/quick filters), `PLAN-2` (planning semantics done in core), `PLAN-3` (completion logs done in core), `IDX-8` (excluded-by-default queries and OR/NOT), `CORE-5`, `RPC-3` (DONE), `GUI-7`.

### Acceptance criteria

- **AC-F2-1** Built-in Triage lists exactly tasks whose file-declared state equals `INBOX`, excluding archived and device-snoozed items, ordered by path then byte offset ascending (or reversed by device toggle). `Triage` is the label; `/inbox` routes to notifications instead.
- **AC-F2-2** Pressing `1` on a managed `INBOX` task changes only its workflow keyword to `TODO` (or the file's next active state), advances the cursor to the next item, and shows Undo; `Mod-Z` restores the exact previous bytes and re-selects the item.
- **AC-F2-3** Pressing `1` on an unmanaged capture inserts its ID drawer and changes the keyword `INBOX` → `TODO` in one atomic write; surrounding bytes are unchanged; undo restores the original single headline exactly.
- **AC-F2-4** `s` with Tomorrow + Ready sets `SCHEDULED` to the correct local date and state to `NEXT`; without Ready sets `TODO`; existing `DEADLINE` and drawer remain byte-identical.
- **AC-F2-5** `2` sets the terminal keyword with confirmation; when comments are available an explanation is stored and displayed; cancel without explanation works; no write occurs on Back/Esc.
- **AC-F2-6** `3` opens a searchable target picker excluding self and descendants; confirming writes one `Duplicate of: [[id:…][…]]` line plus terminal state atomically, updates the inverse indicator on the target, and undo reverts both files; selecting self or a cycle-creating target is refused with the cycle path.
- **AC-F2-7** `h` hides the item without changing any Org file; the snooze survives reload; the item returns when local time passes `until`; changing the underlying file for an unmanaged item invalidates its snooze instead of hiding a different item.
- **AC-F2-8** `a` archives only after confirmation, tags the node with `:ARCHIVE:` (promoting first when needed), removes it from the queue and ordinary views, and reports descendant archive inheritance in the confirmation when applicable.
- **AC-F2-9** Holding a triage decision key triggers exactly one action; key auto-repeat is ignored.
- **AC-F2-10** Stale revision on any decision writes nothing, shows Reload, and preserves queue position; if reload reveals the item already left `INBOX`, it is removed with an external-change notice.
- **AC-F2-11** Empty queue shows the empty state and count `0`; malformed workflow files disable state actions with a path:line diagnostic.
- **AC-F2-12** Cross-file duplicate action whose second file is stale writes neither file.

---
## 7.3 F3 — Task detail and peek panel

### Purpose

Read and change everything about one task without losing place in the current view. The peek sheet is the working surface inside lists and boards; the full page is the deep-editing surface. Both render the same fields, relations, sub-tasks, activity and commands.

### Entry points

| Entry | Surface |
| --- | --- |
| `Enter` on selected task row/card | Full task page `/task/:id`; browser Back returns to prior view, scroll and selection |
| `Space` on selected task row/card (Normal mode) | Peek sheet on the right; `Space` or `Esc` closes |
| Click row title | Full page; the row's peek icon opens peek; middle-click opens full page in a new tab and is not intercepted |
| Triage detail pane | Compact detail using the same component as peek (read + triage actions) |
| Relation, sub-task, dependency, or notification target | Navigates within peek (stack) or full page |
| Deep link `/task/:id` or `/task/:key` | Full page; ambiguous or duplicate keys show disambiguation list, never auto-pick |

### Layout

**Peek sheet** — right-side sheet, default width 560 px, resizable 440–760 px (device-local persisted), full height below the 48 px topbar, overlaying the view without reflowing the list. On viewports below 1024 px it becomes a full-screen sheet; on Android/narrow widths below 720 px it replaces content with a back button.

```text
┌ Peek ────────────────────────────────────────────── [Space ×] ┐
│ ← (stack depth > 1)   019b3f6e-8c1a…  [Copy ID]        [⋯]    │
│ Draft the launch note                         (click / e edits)│
│ ── Properties ──────────────────────────────────────────────── │
│ State      [ NEXT ▾ ]      Priority   [ A High ▾ ]             │
│ Project    [ Exponential ▾ ] Milestone [ Private beta ▾ ]      │
│ Cycle      [ not configured ]                                  │
│ Labels     [ #writing × ] [ + ]   (inherited: :work: locked)   │
│ Scheduled  [ Dec 27 09:00 ]   Deadline [ Dec 31 ]              │
│ Effort     [ 1:30 ]        Energy     [ high ▾ ]               │
│ Parent     [ — ▾ ]                                             │
│ ── Relations ──────── Blocked by 2 · Blocking 0 · Related 1 ── │
│ Blocked by  TASK-7  Ship checklist                          ×  │
│ Related to  TASK-9  Launch copy                             ×  │
│ ── Description ─────────────────────────────────────────────── │
│ Apply the draft checklist in reverse (read mode / i to edit).  │
│  [x] Outline the announcement                                  │
│  [ ] Collect screenshots                                       │
│  Plain text and links render as data; blocks stay verbatim.    │
│ ── Sub-tasks  2/4 done · 1 cancelled ─────────────── [ + Add ] │
│  [x] TASK-4  Draft paragraph          NEXT       High          │
│  [ ] TASK-5  Review with self         NEXT                    │
│ ── Activity ────────────────────────────────────────────────── │
│  2026-12-24 09:10  State "NEXT" from "TODO" (logbook)          │
│  2026-12-24 09:12  Comment · me: "Start with the summary."     │
│  ┌─────────────────────────────────────────────────────────┐   │
│  │ Write a comment…                              ⌘⏎ Post   │   │
│  └─────────────────────────────────────────────────────────┘   │
└────────────────────────────────────────────────────────────────┘
```

**Full task page** — content max width 1120 px centered; left column fluid (min 0, target 680–760 px), right sidebar fixed 300 px with 32 px gutter; below 1100 px sidebar moves below the left column as a two-column property grid.

```text
┌ Back / breadcrumb  All tasks / TASK-012          [Copy link] [Copy ID] [⋯] ┐
├──────────────────────────────────────────────────┬─────────────────────────┤
│ Draft the launch note                            │ State     [ NEXT ▾ ]    │
│                                                  │ Priority  [ A High ▾ ]  │
│ Description                    [Edit  i]         │ Project   [ Exponential]│
│ Apply the draft checklist in reverse.            │ Milestone [ Private beta]│
│ [] Outline the announcement                      │ Cycle     [ — ]         │
│ [] Collect screenshots                           │ Labels    [#writing +]  │
│                                                  │ Scheduled [ Dec 27 ]    │
│ Sub-tasks  2/4 done · 1 cancelled      [+ Add]   │ Deadline  [ Dec 31 ]    │
│ ┌────────────────────────────────────────────┐   │ Effort    [ 1:30 ]      │
│ │ [x] TASK-4 Draft paragraph      NEXT  A    │   │ Energy    [ high ▾ ]    │
│ │ [ ] TASK-5 Review with self     NEXT       │   │ Parent    [ — ▾ ]       │
│ │ [ ] TASK-6 Export copy          DONE       │   │ ─────────────────────── │
│ │ [ ] TASK-7 Archive assets       CANCELLED  │   │ Blocked by        [+ Add]│
│ └────────────────────────────────────────────┘   │  TASK-9  Ship checklist ×│
│                                                  │ Blocking                 │
│ Activity                                         │ Duplicate of             │
│  [LOGBOOK event]  2026-12-24 09:10 …             │ Duplicated by            │
│  [Comment card]   2026-12-24 09:12 …             │ Related to        [+ Add]│
│ ┌────────────────────────────────────────────┐   │  TASK-11 Launch copy    ×│
│ │ Write a comment…              ⌘⏎ Post     │   │ Links & attachments      │
│ └────────────────────────────────────────────┘   │  https://example.test/… │
│                                                  │ Source & timestamps      │
│                                                  │  parser/tasks.org:142   │
│                                                  │  ID 019b3f6e-…          │
│                                                  │  Closed —  not recorded │
└──────────────────────────────────────────────────┴─────────────────────────┘
```

### Field order, controls and defaults

Right sidebar (full page) / compact grid (peek) order is fixed:

| # | Field | Control | Display / edit result | Missing value |
| --- | --- | --- | --- | --- |
| 1 | State | Picker listing declared keywords in order; terminal group after a divider | `node.set_workflow_state` or complete/reopen command | Never missing for a task; if unrecognized workflow, static badge |
| 2 | Priority | Picker None / High (A) / Normal (B) / Low (C) | Sets/removes `[#X]` cookie | "No priority" muted |
| 3 | Project | Project picker with search and "No project" | Moves task into chosen project's file/subtree (F16 move flow); clear removes membership only when task is not structurally inside a project | "No project" |
| 4 | Milestone | Picker of milestones in current project plus "No milestone" | Add/remove `Part of: [[id:<milestone>][title]]` | Disabled until Project set; "No milestone" |
| 5 | Cycle | Picker (F13) | Blocked on cycle storage decision | "Cycle not configured" explanation, not an enabled fake picker |
| 6 | Labels | Tag picker; removable local tags; inherited tags shown with lock glyph and source path | Edits local headline `:tags:` suffix only | "Add labels" |
| 7 | Scheduled | Date picker with date-time toggle and clear | Insert/replace/remove `SCHEDULED:` | "Not scheduled" |
| 8 | Deadline | Date picker with time toggle and clear | Insert/replace/remove `DEADLINE:` | "No deadline" |
| 9 | Effort | Duration editor | `:EFFORT:` property | "No estimate" |
| 10 | Energy | inherit / low / medium / high | `:EXP_ENERGY:` property or remove for inherit; shows effective inherited value when inherit | "Inherit (`<value>`)" or "Inherit" |
| 11 | Parent | Read-only breadcrumb plus "Move…" action | Refile via `node.set_parent` / cross-file move; never cycles | "No parent" |
| 12 | Blocked by | Relation list + Add (`m b`) | "Blocked by" lists tasks this task depends on = prerequisites referenced by this task's own `Depends on:` lines; removing deletes this task's line | "None" |
| 13 | Blocking | Derived list + Add (`m x`) | Tasks whose body has `Depends on:` pointing here; adding writes `Depends on:` on the other task in a cross-file batch | Hidden when empty unless Add chosen from menu |
| 14 | Duplicate of | Relation list + Add (`m m`) | This task's `Duplicate of:` line; optional linked cancel toggle | Hidden when empty |
| 15 | Duplicated by | Derived list | Tasks pointing at this via `Duplicate of:`; removing edits the other task's line | Hidden when empty |
| 16 | Related to | Symmetric list + Add (`m r`) | `Related to:` line on this task; removal deletes the origin line wherever authored | Hidden when empty |
| 17 | Links & attachments | List of Org links found in body + "Add link" (`m l`) | Inserts ordinary Org link in body; remove deletes that link token span | "No links" |
| 18 | Source & timestamps | File path:line link, full ID, optional `EXP_KEY`, state change/closed timestamps | Read-only | "Created: not recorded" only after `IDX-9`; see §F3 timestamps |

Hidden/absent because single-user: assignee, subscribers, creator, team, SLA, customer requests, members, shared visibility, reactions.

### Step-by-step interaction

1. **Open:** `Space` on a row opens peek at the task; focus moves to the peek container (`role="dialog"` with `aria-modal="false"` for the non-modal desktop sheet; focus is trapped only below 1024 px where it dims the background). The selected row gets a visual running indicator so the list position remains obvious. Scroll inside the sheet is independent of the list; closing returns focus to the row without scrolling movement.
2. **Read:** sections render in order Title → Properties → Relations → Description → Sub-tasks → Activity. In the full page, Description, Sub-tasks and Activity occupy the wide left column in that order; properties are in the right rail. Long descriptions collapse at 16 lines with "Show more" in peek; never in full page.
3. **Change a single field:** pressing the field's shortcut or clicking opens its picker. Selecting a value sends one mutation with the task's ID and the file revision from the snapshot. While pending, the control shows a subtle progress mark and ignores duplicate commits. On success the page applies the authoritative snapshot result; on failure the previous value returns with an inline alert and named reason; no automatic retry; show Reload when stale.
4. **Navigate inside peek:** clicking a sub-task, relation, parent or source link pushes the target onto the peek stack; a back button (`[`) returns to the previous task; closing the sheet (`Space`/`Esc`) returns to the original list position regardless of stack depth. If the target lives in another file, the sheet shows path:line in its header.
5. **Open full page:** `Enter` from peek closes the sheet and pushes `/task/<id>`. Back restores the prior route and selection; peek state is not required to reopen automatically. Back from full page returns to prior view route and selection.
6. **Close:** `Esc` cancels an active inline editor first; otherwise closes the sheet; `Space` closes immediately unless a text editor is dirty, in which case the dirty guard applies.

### Editing model

| Element | Start edit | Commit | Cancel | Conflict behavior |
| --- | --- | --- | --- | --- |
| Title | `e`, click title, or Enter when title row focused | `Enter` or `Mod-Enter`; blank title rejected inline | `Esc` restores prior title | Send `node.edit_title` with expected file revision; stale → keep edit text, offer Reload, disable Save until reloaded |
| Description/body | `i`, click Edit | Explicit `Mod-Enter` or Save button; never autosaves bytes | `Esc`/Discard prompts if dirty; draft stored device-locally | Stale → dirty text preserved as draft, alert, Reload; compare draft against new revision before applying |
| Checklist box | Click box or `x` with checklist item focused | Immediate `node.toggle_checklist` on exact item span | Not applicable; failure reverts | Stale → revert visual, show alert, reload required |
| Single-value property | Picker select | Immediate | `Esc` in picker | Stale reverts and alerts |
| Comment (schema pending) | No comment composer in v1; when approved, focus composer or click Edit in sheet | `Mod-Enter` or Post when approved; empty/whitespace rejected | `Esc` if empty; dirty prompts save draft/discard | Stale keeps text as draft; never posts twice |
| Relation add/remove | Picker/row × | Immediate after preview where cross-file | `Esc` closes picker | Cross-file batch checks all revisions; stale writes none |

- Inline title/description editing holds Insert mode; `Esc` from Insert returns to Normal on the field (draft preserved in the control) and a second `Esc` cancels or closes according to the dirty guard, matching ADR 0005's two-step Esc.
- Property pickers are searchable by label and alias (`high`, `A`, `normal`, `B`, `low`, `C`, `none`, state keywords case-insensitive). State picker shows position digits for quick selection when the picker is open.
- Checklist toggling changes only the character inside `[ ]`: ` ` → `X` → ` `; `-` (indeterminate) → `X` → ` `. It never converts list markers, never re-indents, never reflows lines, never creates tasks.
- No field is editable when the snapshot is read-only or stale; controls render disabled with one top-of-panel explanation, and the command palette hides those actions.

### Description and local checklists

- The description is the node's Org body minus recognised relation lines (`Depends on:`, `Related to:`, `Duplicate of:`, `Contributes to:`, `Part of:`) and minus reserved comment/update child notes. Relation lines are rendered in Relations, not repeated verbatim in the description. All other text, blocks, drawers, tables, comments and unsupported syntax render as plain preformatted text; HTML is never interpreted.
- Checklist lines `- [ ]`, `- [-]`, `- [X]` render as interactive checkboxes with text; counts show "2/5" in the section header when any exist. They are never separate rows in Task views, never counted as sub-tasks, and never block completion.
- Links inside description render as links with the target shown in a status strip on focus/hover. Clicking opens a confirmation for non-vault URLs ("Open external link? <url>"; `Enter` opens in a new tab with `rel="noopener noreferrer"`, `Esc` cancels). `id:` links navigate within the app. `file:` links inside the vault open the referenced vault file read-only at the target; paths escaping the vault require explicit confirmation and are otherwise shown as inert text.
- Code blocks, tables, LaTeX fragments and HTML are shown verbatim in monospace containers; no syntax is executed, no remote images or fonts are fetched, no iframe or `innerHTML` is used.
- Inserting a checklist item from the editor toolbar inserts `- [ ] ` at cursor on a new line; editing description preserves exact line endings and trailing whitespace not touched by the user.

### Activity, comments and timestamps

**Derived events (no extra storage):**

- Workflow changes from `:LOGBOOK:` entries (`- State "<new>" from "<old>" [<timestamp>]`), including completion logging and notes.
- Planning/relation/rank changes are not automatically logged to Org; the UI MUST NOT fabricate activity entries for them. Device-local undo history is not activity.
- Closure from `CLOSED:` shown in the sidebar and as a completion marker.

**Comments (schema decision required):**

Proposed canonical Org representation — comment as a child note headline under the task:

```org
* NEXT Draft the launch note
:PROPERTIES:
:ID: 019b3f6e-8c1a-7a11-9d40-2b5f7c1e9a10
:EXP_TYPE: task
:END:
** Comment [2026-12-24 Thu 09:12]
:PROPERTIES:
:ID: 019b3f6e-9d20-7b22-8e51-3c6a8d2f0b21
:EXP_TYPE: note
:END:
Start with the summary, then the checklist.
```

- The heading is not a workflow keyword, so it is a note, never a task. `:EXP_TYPE: note` keeps it out of `kind:task` queries. The heading carries the local wall-clock timestamp; the body is the comment text; the drawer carries a UUIDv7 for edit/delete addressing. Reserved heading convention (`Comment [YYYY-MM-DD Day HH:MM]`) and treatment as activity require a schema note update and ADR; until approved the comment composer is hidden and a diagnostic placeholder explains why.
- Multiple comments are appended after existing children in chronological order (new comment as the task's last child). Existing child notes/tasks are untouched.
- Edit comment rewrites only its body spans; delete removes only the comment subtree after confirmation and records undo bytes. Comments never cross files.
- Activity feed merges LOGBOOK events and comment notes ordered by local timestamp ascending; equal timestamps keep file order. Events show local timestamp formatted `YYYY-MM-DD HH:MM` with weekday tooltip. No relative-only timestamps that depend on a clock not in the snapshot.
- **Timestamps summary:** persisted — `SCHEDULED`, `DEADLINE`, `CLOSED`, `:LOGBOOK:` entries, comment/update headings (proposed). Not persisted — creation time, last-modified time. The sidebar omits created/updated until `IDX-9`; it never derives creation from UUIDv7 or file mtime (explicitly forbidden by `IDX-9`). Last recorded activity may show the latest LOGBOOK/comment timestamp with that label.

### Sub-tasks and progress

- **Children resolution:** (a) outline descendants of this node whose kind is `task` (direct task children; non-task headings between them are traversed), and (b) tasks in any file with `EXP_PARENT` equal to this task's ID. Deduplicate by node identity; a cycle in `EXP_PARENT` is reported and excluded.
- **Ordering:** ranked tasks first by ascending bytewise `EXP_RANK`, then unranked by vault path then `byte_start`; nested children appear indented under their own parent task row if they are descendants of a listed child.
- **Row anatomy:** completion indicator (matching state terminal class; CANCELLED shows cancelled glyph), human key or short ID, title, state chip, priority, deadline if any, blocked flag if unfinished prerequisite or unresolved prerequisite. Clicking a row opens that task in peek stack/full page.
- **Progress:** eligible = all descendant/`EXP_PARENT` tasks minus cancelled descendants (including cancelled nested descendants, counted once). Done = eligible tasks in terminal `DONE` (not CANCELLED). Display `done/eligible done`; when eligible = 0 show `—` with tooltip "No countable sub-tasks (cancelled work excluded)". Show cancelled count separately when > 0: `2/4 done · 1 cancelled`. Never include checklist boxes.
- **Parent completion independence:** pressing `x`/complete on a parent with open eligible sub-tasks shows a confirmation: "N sub-tasks are still open. Complete <parent> anyway? Sub-tasks stay open." Confirm completes only the parent. Reopening a parent does not change children. There is no automatic cascade in either direction.
- **Add sub-task:** header button or `Shift-O` opens composer with parent set, state default first active keyword, and inserts as last child of the parent subtree at child level (file node parents place child under file's existing structure rules). Creates managed task only.
- **Remove parent relationship:** changing Parent moves the task; dropping a parent does not delete children. Deleting a parent subtree confirms the count of all descendant tasks and subtasks and requires undo availability warning when history was evicted.

### Relations, dependencies and duplicates

| Row shown | Origin of truth | Add writes | Remove writes |
| --- | --- | --- | --- |
| Blocked by | This task's `Depends on:` lines | Append `Depends on: [[id:<target>][<label>]]` to this task's body | Delete that line from this task |
| Blocking | Other tasks' `Depends on:` lines pointing here | Cross-file batch: append `Depends on:` line mentioning this task on the other task | Delete the line from the other task's file |
| Duplicate of | This task's `Duplicate of:` line | Append `Duplicate of:` line; picker offers `Also cancel this task` toggle (default on) which sets terminal `CANCELLED`/declared terminal in same batch | Delete line; if the cancel toggle had cancelled it, offer Reopen as separate action (do not auto-reopen) |
| Duplicated by | Other tasks' `Duplicate of:` lines | Cross-file batch on the other task | Delete line on the other task |
| Related to | This task's `Related to:` lines; inverse symmetric display | Append `Related to:` line | Delete the origin line from whichever task authored it |
| Part of (membership) | This task's `Part of:` lines (milestone/project context) | Add membership picker | Delete line via Milestone/Project clearing |

- Picker search covers open tasks (non-archived by default, toggle include archived/terminal/INBOX), by title, `EXP_KEY` or ID prefix; excludes self and descendants for dependency/duplicate; shows state, project, path:line.
- **Dependency validity:** adding `Depends on:` that creates a cycle is refused by core graph validation with the cycle path `A → B → … → A`; nothing is written. Duplicate cycles likewise.
- **Unresolved prerequisites:** a target ID that is missing, ambiguous or in a cancelled terminal state remains listed with a warning badge and still marks the dependent blocked (core semantics). The relation row shows target ID text when unresolvable. Removing the line or reopening/resolving the target clears it.
- **Archived/terminal targets:** allowed relation targets; display their state badge. A DONE prerequisite no longer blocks; CANCELLED does not satisfy.
- **Visual encoding:** blocked/unresolved rows use warning icon + text ("Blocked", "Unresolved prerequisite"), never color alone. Derived inverse rows edit a file belonging to another task; confirmation names the origin task and file; all affected revisions must be current.

### Links and attachments

- Links are ordinary Org links in the task body (`[[https://…][label]]`, `[[file:relative/path][label]]`, `[[id:…][label]]`, raw URLs preserved as typed). There is no separate attachment database in schema v1; the Links & attachments section is a parsed index of those link tokens with their label, target and line.
- **Add link (`m l`):** dialog fields Target (required), Label (optional; defaults to target), optional Description (one line). Inserts `[[<target>][<label>]]` (or `[[<target>]]` when label empty) on its own line at the end of the description body (after existing content, before recognised relation lines) as a standalone paragraph line with no prefix, preserving adjacent bytes. Local file targets must be relative inside the vault; validation refuses absolute external paths without explicit confirmation and never uploads or copies files.
- **Display:** each row shows label or target, type glyph (`id`, `file`, `http(s)`, other), and origin line. `id:` links navigate; `file:` links resolve under the vault and open read-only if allowed; external links require the confirmation described above. Nothing is fetched during render; no favicons or previews are requested.
- **Remove:** deletes only the link token; if it was the only content on the inserted line, remove that line and its line ending; surrounding text remains byte-identical.
- **Copy link:** "Copy link" in the header copies the app URL (`<origin>/task/<id>`); "Copy ID" copies the full Org ID. Clipboard writes are user-initiated only and report failure if permission is denied.

### Complete and reopen

- `x` on the full page or peek header toggles completion: active/inactive non-terminal → completed terminal `DONE`; terminal (`DONE` or `CANCELLED`) → reopen state.
- Completion uses the lifecycle command with explicit `completed_at` local date-time derived from the snapshot/service local time at click (provided by the caller; never read inside core):
  - non-repeating task: replace keyword with `DONE`; add `CLOSED: [YYYY-MM-DD Day HH:MM]` planning line if absent; append LOGBOOK state entry (`State "DONE" from "<old>" [<timestamp>]`) to `:LOGBOOK:` drawer (creating drawer if absent) in standard order; preserve all other bytes.
  - repeating task: advance each `SCHEDULED`/`DEADLINE` carrying a repeater per `+`, `++`, `.+` semantics, keep ID, set keyword to the declared reopen state or first active state, reset `CLOSED` if any, append LOGBOOK completion entry; notes may be appended after `\\` as core defines. Repeating completion is supported here even though `VIM-9` initially specified refusal; this frontend requires the repeat-aware lifecycle path (F17).
  - habit (`STYLE: habit`): same repeat-aware completion; log and preserve properties.
- Reopening selects: the most recent `from` state in the LOGBOOK if it is still a declared non-terminal keyword; otherwise the first declared non-terminal keyword after `INBOX` (typically `TODO`). Removes `CLOSED`; appends a LOGBOOK state entry `State "<new>" from "<terminal>" [<timestamp>]`; does not touch repeaters or children.
- After completion, the row state updates and the peek stays open showing the new state, CLOSED and LOGBOOK event; a toast offers Undo for 8 s. If a view filters out terminal states, closing the peek after completion removes the row and selects the next row in the same position without moving scroll beyond revealing the selection.

### Empty, loading, error and stale states

- Missing target ID → full-page error "Task not found in this vault" with search action and path diagnostics for duplicate IDs if any. Missing target from a stale route after deletion → same page with Back.
- Loading peek while snapshot again in flight not needed (snapshot already local); opening a deep link before snapshot shows full-page skeleton.
- Stale conflict on field edit: inline alert above properties: "`<path>` changed since this snapshot. Nothing was saved." Keep unsaved text in the field/draft. Reload reloads snapshot and keeps focus on the same field if the node still exists. If the node vanished, show "Task no longer exists" with Back.
- Duplicate ID error: all mutation controls disabled; banner lists every location; instruction to resolve in Org/`exp diagnose`.
- Unsupported workflow: state picker disabled with declaration problem; other non-state fields remain editable when spans are unambiguous.
- Read-only: view fully usable for reading/copying; all mutable controls disabled with one banner.
- Uncertain outcome during mutation: show an uncertain banner, disable that field until Reload, never resend automatically.
- Long body: descriptions > 100 KB are virtualized by paragraph; editing shows plain textarea with monospace fallback, still byte-preserving.

### Edge cases

- Task without ID (unmanaged capture opened): detail is read-only with primary action "Promote to managed task" (assigns UUIDv7 and enables editing); comments/relations/sub-tasks require promotion. Completion of an unmanaged task could be a pure keyword edit, but to keep undo/identity consistent the button offers "Promote & complete" in one batch.
- Task in a file without `#+TODO`: no workflow state exists → it is a note, not a task; never appears in task views; detail renders as note page (F14).
- `EXP_TYPE: epic` with a workflow keyword: it is a state-bearing epic; shown in project/timeline with state; completion rules same.
- Task whose `EXP_PARENT` points to a missing node: show parent as unresolved raw ID with warning and action "Clear parent"; do not hide the task.
- Relation line appears inside a block/comment or indented: schema says relationships start at column one outside blocks/lists/drawers; parser ignores those; UI does not show or edit them as relations, description shows them verbatim.
- More than 100 sub-tasks or relations: render first 100 with "Show all N" local expand; counts always reflect all.
- Priority cookie appears with other cookies: edits only the priority cookie, preserves priority letter case as standard `[#A]`.
- Deleting checklist markers via description edit is allowed; toggling never alters a `- [X]` inside a code block (parser ignores).
- Multiple properties drawers / malformed drawers: refuse property edits with path:line diagnostic; reading best-effort per schema.
- IME composing in title: `Esc` commits composition to the field without cancelling the editor; second `Esc` cancels edit.
- Reopening a task whose terminal state was set by a custom workflow: reopen target resolved from LOGGBOOK or declared active order; never writes an undeclared keyword.

### Required API / commands and Org-file effects

| Action | Command | Exact Org effect |
| --- | --- | --- |
| Title | `node.edit_title` | Replace title characters only; preserve keyword, priority, tags, planning, drawer, body |
| State | `node.set_workflow_state` | Replace keyword token; update CLOSED/LOGBOOK per lifecycle rules |
| Complete | `node.complete` (alias of lifecycle with explicit time) | Keyword → `DONE`; `CLOSED:`; LOGBOOK; repeat advance |
| Reopen | `node.reopen` | Keyword → active; remove `CLOSED`; LOGBOOK entry |
| Priority | `node.set_priority` | Insert/replace/remove `[#A\|B\|C]` immediately after keyword |
| Tags | `node.set_tags` | Rewrite only headline tag suffix; refuse edits to inherited tags; `:ARCHIVE:` excluded here |
| Scheduled / Deadline | `node.set_scheduled`, `node.set_deadline` | Insert/replace/remove planning tokens; preserve sibling planning data (`CLOSED`) |
| Effort / Energy | `node.set_effort`, `node.set_energy` | Insert/replace/remove property line in node drawer; create drawer after planning line if absent |
| Description | `node.edit_body` | Replace only body span between drawer/planning and next headline while re-emitting recognised relation/comment child content unchanged; refuse if structure unexpected |
| Checklist toggle | `node.toggle_checklist` | Replace one character inside `[ ]`/`[X]`/`[-]` |
| Comment | `node.add_comment`, `node.edit_comment`, `node.delete_comment` (proposed) | Append/edit/remove child note subtree |
| Relation add/remove | `relationship.add`, `relationship.remove` | Add/delete one labelled line in origin node body |
| Parent / Project / Milestone | `node.set_parent` / `node.set_project` / `node.set_milestone` | Outline move (with journal for cross-file) or `Part of:` line |
| Links | `node.edit_body` (or targeted `node.add_link` proposal) | Insert/delete link token lines |
| Undo | history undo | Restore before bytes if revisions match |

Body edit rule: description edits MUST NOT rewrite relation lines or child comment notes. The editor renders the editable description region only; on save the service patches just that span and re-verifies relation lines/children are byte-identical, refusing with a conflict if an external edit interleaved.

### Single-user, local-first adaptation

- No assignee, subscription, team move, reactions, shared mentions, integrations, SLA or code-host PR attachments. External links are inert data.
- Progress rollups count only local tasks; no hidden owners.
- All edits stay on the device serving the browser; no network fetch beyond loopback. Local file links never upload content.
- Full offline capability of the browser depends on the local service (ADR 0001); when the device itself is offline from the internet, everything above still works.

### Tickets, entities and gaps

- Implemented: parse/extract of title, state, priority, tags, planning, effort/energy, body, hierarchy, relation lines, backlinks; core lifecycle with repeaters and habits; completion LOGBOOK format; `node.edit_title` daemon mutation; web preview renders node metadata read-only and edits title only.
- Gaps: all non-title mutations through daemon/web; description editor; checklist toggle; comments schema; sub-task and progress UI; relation removal; link management; complete/reopen UI; undo; peek sheet; keyboard layer; timestamps (`IDX-9`); schema decisions comments/cycles.
- Tickets: `VIEW-3` (details with checklists, notes, labels, priority, relations, activity), `VIEW-11` (keyboard-owned peek), `VIEW-13` (nested children and progress), `VIM-3`, `VIM-9`, `VIM-10`, `ROAM-1` (link resolution done), `ROAM-7` (author notes/checklists), `CORE-2`, `ORG-4`, `SYNC-2`, `GUI-7`, `WEB-4`.

### Acceptance criteria

- **AC-F3-1** `Space` opens peek over the selected row; the list does not scroll; `Space` and `Esc` close it and focus returns to the same row at the same scroll offset (VIEW-11).
- **AC-F3-2** Sidebar order matches the 18-field table exactly; fields absent because single-user (assignee, subscribers, team) never render.
- **AC-F3-3** Editing the title sends `node.edit_title` with the selected task's ID and current file revision, updates the row title in all visible views after snapshot reload, and rejects blank titles client-side without a request.
- **AC-F3-4** Changing state from `TODO` to `ACTIVE` modifies only the keyword bytes; completing from `ACTIVE` writes keyword `DONE`, one `CLOSED` planning entry, and one LOGBOOK entry with the supplied local time; undo restores exact bytes (VIM-9).
- **AC-F3-5** Completing a parent with two open sub-tasks asks for confirmation and leaves both sub-tasks open; reopening does not alter them; progress header shows `done/eligible` excluding CANCELLED and never counts checklists.
- **AC-F3-6** Toggling the second checklist box sends one toggle for that item and changes only its bracket character; checklist items never appear as rows/cards/sub-tasks.
- **AC-F3-7** Adding a `Depends on:` relation that would create a cycle is refused with the cycle path and zero file change; removing a derived Blocking row edits the origin task's file atomically and names that file in the confirmation.
- **AC-F3-8** A cancelled or missing prerequisite marks the dependent blocked and displays "Unresolved prerequisite" rather than treating it as satisfied.
- **AC-F3-9** Adding `Duplicate of:` with "Also cancel" sets the line and terminal state in one batch; the target shows a derived Duplicated by row without changing target bytes beyond none (zero target change).
- **AC-F3-10** Every field mutation on a stale snapshot writes nothing, keeps unsaved text, and offers Reload; a stale/duplicate-ID task disables all writes with a diagnostic listing all duplicate locations.
- **AC-F3-11** Description edits preserve all other bytes including CRLF, blocks, unknown drawers and relation lines; external interleaved edits cause refusal, not silent merge. Draft is stored device-locally and never auto-applied after revision mismatch.
- **AC-F3-12** Adding a link inserts a single Org link token and removing it removes only that token/line; external URLs are never fetched at render time and require confirmation to open.
- **AC-F3-13** Activity shows LOGBOOK events and comments in timestamp order with stored local timestamps; created/updated fields are absent rather than fabricated until `IDX-9`; comments stay hidden behind the schema decision.
- **AC-F3-14** Uncertain mutation outcome shows the uncertain banner and disables that control until Reload; no automatic resend occurs.
- **AC-F3-15** Peek stack back returns to the parent task; closing from any depth restores list selection and scroll.
- **AC-F3-16** Repeating task completion advances its `SCHEDULED`/`DEADLINE` repeater per the parsed kind while retaining ID and writing the completion log (covered together with F17).

---

## 7.4 F4 — Notification inbox, reminders and updates

### Purpose

One local place where time-, deadline-, conflict- and update-driven notices land so nothing depends on memory. Notifications, reminders, read state and snooze state are device-local and never written into Org files. Project/initiative updates are durable project records and therefore must live in Org when their storage decision is approved.

### Notification model (device-local records)

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | UUID | Device record ID |
| `vault_key` | string | Vault this record belongs to |
| `source` | enum | `conflict`, `reminder`, `deadline_soon`, `deadline_overdue`, `scheduled_today`, `repeating_due`, `update_due`, `review_weekly`, `automation` |
| `target` | stable ref | Org node ID (preferred) or file path + fingerprint for diagnostics; or project/initiative ID; or null for system notices |
| `dedupe_key` | string | Source + target + occurrence bucket (e.g., due date, local day, reminder ID) so polling never duplicates |
| `created_at` | local datetime | Generation time from snapshot/service local time |
| `due_at` | local datetime or null | When the notice became/ will become visible |
| `read_at` | local datetime or null | Null = unread |
| `snoozed_until` | local datetime or null | Hidden from active inbox until then; badge excludes snoozed |
| `dismissed_at` | local datetime or null | Removed from inbox; dedupe key prevents immediate regeneration unless target state changes |
| `title` / `detail` | text | Derived summary at generation; re-resolved against current snapshot on display; if target vanished show "Target no longer exists" with Dismiss |

### Sources and defaults

| Source | Default | Trigger | Dedupe / disappearance |
| --- | --- | --- | --- |
| Conflict / diagnostic | On, cannot be fully silenced (can dismiss individual, reappears on new evidence) | Service reports stale snapshot due to external change, pending move journal, duplicate ID, malformed file, failed write outcome | Per file revision/problem fingerprint |
| Explicit reminder | On | `remind_at` local datetime reached on this device | Once; record removed when dismissed/completed; reminder on a DONE/CANCELLED task shows completed badge |
| Deadline soon | On, lead default 1 day (config 0–14 days) | Task not terminal, has `DEADLINE`, local date within lead window and not past | Once per task per deadline value; clears when task terminal or deadline changes |
| Deadline overdue | On | Task not terminal, date-only deadline before today or date-time deadline past | Once per task per deadline; clears on state/deadline change; still listed until task terminal or dismissed |
| Scheduled today | Off | Task not terminal, `SCHEDULED` local date equals today (optionally timer) | Once per task per scheduled date |
| Repeating task/habit due | Off | Repeating task's occurrence date is today or habit status Due/Overdue | Once per task per occurrence date |
| Project/initiative update due | Off | Device-local cadence (default every Friday 09:00 local) and project with health tracking enabled has no update since previous interval | Once per project per interval |
| Weekly review | Off | Chosen weekday/time (default Friday 16:00) | Once per local week |
| Automation | Off | Future declarative rule `Notify` action (`RULE-2`) delivered via same record shape | Rule-supplied dedupe key |

- Generation runs on every snapshot reload/poll while the app is open and on next open after being closed (catch-up generates only currently applicable notices). No background OS delivery is required for browser v1; native notifications are `MAC-1` with the same record store.
- Notification preferences and quiet hours are device-local per vault; changing them never touches Org.
- Quiet hours default 22:00–08:00: notices still generate and appear in the inbox with unread counts, but OS-level toasts are suppressed; browser Notification API is used only after explicit permission and never as the sole channel.

### Entry points

- Sidebar **Inbox** with unread badge (unread, not snoozed, not dismissed); `g i`.
- `?`/keyboard help lists inbox keys; bell/status area shows connection only, not a second notification center.
- Settings → Notifications (device-local) for per-source toggles, deadline lead days, quiet hours, update cadence, weekly review schedule, browser notification permission.
- Reminder entry from task page/peek: `h` when focus is on task detail (in the notification inbox `h` snoozes the selected notification instead; context is unambiguous by surface).
- Project overview Updates tab (F12).

### Step-by-step interaction — notification inbox

1. Open `/inbox` via `g i` or sidebar. Layout: left list (360 px) and right preview of the selected notification's target task/project plus actions. `j`/`k` move selection; selection persists across reload when the notification still exists.
2. `Enter` or clicking the notification title opens the target: task → full task page; project update due → project Updates composer; conflict → opens diagnostic panel listing paths/lines; reminder → task.
3. `u` toggles read/unread on the selected notification; `Alt/Option-U` marks all read as one click-level action with Undo; mark-all-read is reversible by Undo restoring prior read timestamps, with no confirmation needed because it is device-local and undoable.
4. `h` opens snooze picker for the selected notification: 1 hour, 4 hours, Tomorrow 09:00, Next week, custom date-time. Confirm sets `snoozed_until`; the notice hides from the active list, badge recomputes; toast with Undo.
5. `Backspace` dismisses the selected notification after no confirmation (single item, undo toast); `Shift-Backspace` dismisses all read notifications after confirmation "Dismiss N read notifications?".
6. Filters on the inbox header: All, Unread, Reminders, Updates, Conflicts; display toggle "Show snoozed". Grouping by source or none is device-local.
7. Empty state: "No notifications" with "You're caught up." If all are snoozed: "N snoozed notifications" with Show snoozed.

### Wireframe — notification inbox

```text
┌ Inbox   4 unread                 [All ▾] [Unread] [Show snoozed ☐] [⚙] ┐
├──────────────────────────────────┬───────────────────────────────────────┤
│ ● Deadline overdue  TASK-18      │ TASK-18  Renew domain registration   │
│   Online banking renewal         │ Deadline Jan 02 (overdue 2 days)      │
│   task/domains.org:88            │ [Open task ⏎] [Remind me h] [View]     │
│                                  │                                       │
│ ● Reminder  TASK-21               │                                       │
│   Ask about invoice              │                                       │
│   09:00 today                    │                                       │
│                                  │                                       │
│ ○ Conflict  parser.org changed   │                                       │
│   External edit detected         │                                       │
│                                  │                                       │
│ ○ Update due  Project: Website   │                                       │
│                                  │                                       │
├──────────────────────────────────┴───────────────────────────────────────┤
│ u read · ⌥U all read · h snooze · ⌫ dismiss · ⇧⌫ dismiss read · ⏎ open     │
└───────────────────────────────────────────────────────────────────────────┘
```

### Reminders on tasks, projects and notes

- Trigger: press `h` while focus is on a task detail (peek/full page), project overview header, or note page; or command palette "Set reminder".
- Picker: free-text quick entry accepting `4pm`, `tomorrow`, `next monday`, `Dec 31 09:00`, or structured date/time controls; parsed in local wall time and echoed in a preview line before confirm ("Remind on Thu 2026-12-24 at 16:00"). Unparseable input keeps dialog open with example formats.
- Stored device-locally as `{ target_id, remind_at, created_at }`; shown as a chip at the top of the detail page and in the inbox when due. Editing/cancelling a reminder uses the chip menu or command palette "Edit reminder"/"Cancel reminder".
- A reminder is independent of `SCHEDULED`, `DEADLINE` and `WAITING`: setting it never edits Org dates. If the target is deleted, the record is dropped at next snapshot. If the target is unmanaged, the reminder chip requires promotion first (stable ID) or stores path+fingerprint with invalidation like triage snooze; simpler: promotion is required, UI shows "Promote to add a reminder".
- Reminders do not fire while the browser is closed in v1; on next open overdue reminders appear unread. Native delivery is `MAC-1`.

### Updates and health (durable project records; storage decision required)

- Purpose: record a short dated status note for a project or goal with a health signal and auto-derived progress context so personal reviews have memory.
- Health vocabulary adapted from the benchmark: **On track**, **At risk**, **Off track**; project status remains its Org workflow keyword (e.g., `ACTIVE`). Health is not a workflow state and does not filter work views except via the Health column/filter.
- Composer fields: Health (On track / At risk / Off track, required, default none so the user chooses), Summary text (required, plain Org prose), optional next step line. Read-only auto summary inserted at top of the stored body derived from snapshot at publish time: tasks done/total (cancelled excluded), open blockers, overdue count, target/deadline, milestones completed. Never stored as authority; regenerated for display.
- Proposed Org storage (must be approved before enabling):

```org
* ACTIVE Website refresh
:PROPERTIES:
:ID: 019b3f00-0000-7000-8000-000000000099
:EXP_TYPE: project
:END:
** Update [2026-12-20 Sun]
:PROPERTIES:
:ID: 019b3f70-0000-7000-8000-000000000001
:EXP_TYPE: note
:EXP_HEALTH: on-track
:END:
Auto summary: 6/10 tasks done, 1 overdue, 0 blockers.
Waiting on copy review; next step is staging deploy.
```

- `:EXP_HEALTH:` is a proposed new property with values `on-track`, `at-risk`, `off-track`; heading convention `Update [YYYY-MM-DD Day]` and child note under the project/goal. Latest by heading date (tie: last in source) is current health. Existing projects without updates show "Health: not reported" — never derived from completion percent alone, though derived warning chips may appear beside it.
- Editing/deleting updates: latest update can be edited; older updates editable via Updates tab; each edit is a span patch; deleting removes only that subtree after confirmation. Undo restores bytes.
- Updates history tab under the project/goal shows newest first with health chip, date, body; used by F12.

### Wireframe — reminder picker (popover, width 320)

```text
┌ Remind me about TASK-21 ─────────────┐
│ [ tomorrow 9am                   ]   │
│ → Thu 2026-12-25 at 09:00            │
│ Quick: Today 17:00 · Tomorrow 09:00  │
│        Next Monday 09:00 · +1 week   │
│ [Cancel]                  [Set ⏎]    │
└──────────────────────────────────────┘
```

### Empty, loading, error, stale states

- Before first snapshot, notifications are not evaluated; show skeleton and "Waiting for vault connection."
- If service disconnected: inbox remains readable from device store; targets preview from last snapshot marked stale; actions that open targets still work on stale data; reminders are device-local and may be created targeting an existing ID even while stale, with a notice that time is based on this device clock and the label "Saved on this device".
- Notification evaluation errors (bad date, missing target) are represented as a diagnostic notice listing path:line, not silently dropped.
- Clock changes on the device: stored `remind_at`/`snoozed_until` compare against current device local time; changing clocks can fire early/late; this is device-local behavior and is stated in settings help.

### Edge cases

- Task completed before deadline notice: pending notices for it disappear from active inbox at next snapshot evaluation (record retained read or removed by rule); no stale "overdue" on done work.
- Task deadline edited: old dedupe key notice is superseded; new deadline generates new notice at appropriate time.
- Reminder duplicate set on same target: setting a new reminder replaces the previous one after confirmation "Replace existing reminder for TASK-21?".
- Two vaults: device store partitions by `vault_key`; switching vault shows that vault's notifications only.
- Dismissed conflict reappears if the file revision changes again with unresolved problem; read/dismiss does not mark the underlying file healthy.
- Quiet hours crossing midnight handled as local-time interval (start > end wraps through midnight).
- OS/browser notification permission denied: inbox still works; settings shows "Browser notifications blocked by browser settings" with no retry loop.
- Vault read-only: notification inbox, reminders and snoozing all still work; conflict notices remain readable.

### Required API / commands and Org-file effects

| Operation | Interface | Storage / effect |
| --- | --- | --- |
| List/generate notifications | `local.notifications.sync` or client-side evaluator over snapshot + device store | Device store only |
| Read/unread, snooze, dismiss, mark all read | `local.notifications.update` | Device store; no Org |
| Reminder set/edit/cancel | `local.reminders.set/cancel` | Device store keyed by target node ID |
| Notification prefs, quiet hours, update cadence | `local.prefs.set` | Device store |
| Update publish/edit/delete | `node.create` / `node.edit_body` / `node.delete` on child update note, or dedicated `project.add_update` proposal | Org subtree under project/goal; requires schema decision for `EXP_HEALTH` and heading convention |
| Native OS delivery | Not v1; `PLAN-10`, `MAC-1` | Same device record feeds native toast |

### Single-user, local-first adaptation

- Replaces teammate mentions, chat/email delivery, reactions, daily digests and update feeds with one local inbox and device-local preferences. No outgoing messages, no email, no push service.
- "Subscribe/unsubscribe" disappears; all notices concern the single user's own tasks/projects. Per-source opt-in is the only subscription control.
- Notification truth is advisory; authoritative facts (dates, states, conflicts) stay in Org files and the index. Deleting the device store loses read markers and reminders only; it never loses task data.

### Tickets, entities and gaps

- Implemented: none of the notification UI; `PLAN-2` planning semantics and `PLAN-3` recurrence provide facts that drive notices.
- Gaps: notification record store, evaluator, inbox view, reminders UI, update/health schema and UI, quiet hours, OS delivery later.
- Tickets: `PLAN-6` (quick date entry, reminders, daily note links, weekly summaries), `PLAN-10` (local notification center with read history, snooze, quiet hours, per-source controls), `MAC-1` (native global capture and native notifications), `RULE-2` (notify action), `VIEW-5` (project health), `FRONT-2`.

### Acceptance criteria

- **AC-F4-1** On a connected vault, `g i` opens the notification inbox; unread badge counts unread, non-snoozed, non-dismissed records; badge and read state persist across reloads without changing any Org file.
- **AC-F4-2** A task with a deadline yesterday and active state produces one Deadline overdue notice; evaluating again with the same snapshot produces no duplicate; completing the task removes it from active notices.
- **AC-F4-3** Setting a reminder via `h` on a task stores a device-local record and shows a chip; when device local time reaches `remind_at` (test clock), one unread reminder appears; snoozing it hides until chosen time; no org bytes change.
- **AC-F4-4** `u` toggles read; `Alt/Option-U` marks all read and is undoable; `Backspace` dismisses one with undo; `Shift-Backspace` confirms and dismisses read notices.
- **AC-F4-5** Quiet hours suppress only OS-level toasts; inbox still receives records; changing quiet hours crosses midnight correctly.
- **AC-F4-6** Disabling a source stops new notices of that source; conflict notices for new evidence still appear; enabling again resumes without backfilling stale occurrences.
- **AC-F4-7** Reminder quick-entry accepts `tomorrow 9am` and rejects gibberish with examples and no save; replacing an existing reminder asks confirmation.
- **AC-F4-8** Update publishing is hidden/disabled with an explicit schema-pending explanation until the health/update storage decision is approved; once implemented, publishing appends one child update note with health property, latest update drives overview health, edit/delete patch only that subtree, and undo restores bytes.
- **AC-F4-9** Deleting the device store leaves all Org files unchanged and all task/planning data recoverable; only read markers, sleep state, preferences and reminders are lost.
- **AC-F4-10** Notification target that no longer exists renders "Target no longer exists" with Dismiss and never crashes the inbox.

---
## 7.5 F5 — View framework, saved views and display options

### Purpose

One view model powers built-in and custom views for tasks and projects. A view is a saved query plus layout and presentation choices. Workflow state is never stored in a view. View membership and ordering come from shared core/index semantics; the frontend only renders the evaluated structure and collects user intent as named commands.

### View header and anatomy

```text
┌ View header (height 48, sticky) ──────────────────────────────────────────────────────┐
│ Breadcrumb  Tasks / All tasks        [ F Filter ] [ ⇧V Display ] [ ⌥V Save view ] [⋯] │
│ Query chips: [ kind:task × ] [ archived:false × ] [ state:NEXT or state:ACTIVE × ]    │
│ Modified from saved view: [Reset] [Save as view]                                       │
├────────────────────────────────────────────────────────────────────────────────────────┤
│ Content region: list, board, timeline or calendar (F6–F13)                             │
├────────────────────────────────────────────────────────────────────────────────────────┤
│ Selection bar (only when selection non-empty, height 40, sticky bottom)                │
│ 3 selected   [State] [Priority] [Labels] [Project] [Schedule] [Archive] [Delete]  [×] │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

- Filter chips are always visible when any filter is active; free-text terms appear as one removable chip. The full builder opens from Filter or `f` (F15).
- "Modified" appears when the current query/display differs from the saved definition; URL holds transient filters, grouping/sort overrides and search terms so copied links reproduce membership.
- View-level shortcuts from §4.2 apply in every layout: `j/k`, `Enter`, `Space`, `x`, `Shift-X`, `Mod-A`, `f`, `Shift-V`, `Alt-V`, `Mod-B` (where board exists), `Esc`.

### View specification

```text
ViewSpec {
  id            slug (built-in id or generated stable id)
  label         display name, 1–80 chars, unique per vault
  scope         tasks | projects
  query         round-trippable query string in the shared query language
  layout        tasks: list | board; projects: list | timeline
  grouping      none | state | priority | kind | project | label | milestone | cycle | goal
  subgrouping   none | priority        (list and board swimlanes; deferred until core supports it)
  ordering      manual | priority | deadline | scheduled | state | title | created | updated
  direction     asc | desc             (not applicable to manual)
  display_props subset of [id, priority, labels, project, milestone, cycle, scheduled,
                           deadline, effort, energy, created, updated]
  nested        bool                   (show sub-tasks under parent rows)
  show_empty    bool                   (show groups with zero items)
  timeline_zoom days | weeks | months | quarters   (timeline only)
  calendar_mode month | week | agenda              (calendar only; built-in route)
  storage       vault | device         (vault definitions live in the views note; device are local-only)
}
```

### Built-in views and default definitions

Built-ins are read-only by `id`; users duplicate them to customize. Their queries are fixed strings passed to the shared query engine. Where a target query needs OR/NOT (`IDX-8`) or other unsupported clauses, the table names the interim definition actually evaluated and the target.

| View / route | Target query | Layout | Grouping | Ordering | Display props | Interim behavior |
| --- | --- | --- | --- | --- | --- | --- |
| Triage `/triage` | `kind:task archived:false state:INBOX` | list split | none | source order asc | priority, deadline, project | Evaluated today; ordering override in client |
| My work `/my-work` | tabs (F6) | list | state tab or none | focus rank / priority | priority, deadline, project, milestone | Focus ranking client-side; Active tab uses two state sections until OR exists |
| Backlog `/backlog` | `kind:task archived:false (state:TODO or state:SOMEDAY)` | list | project (fallback top-level epic) | manual | priority, deadline, effort | Until `IDX-8`: existing `kind:task archived:false` grouped by top-level epic |
| All tasks `/tasks` | `kind:task archived:false not state:INBOX` | list | none | priority | id, priority, labels, project, deadline | Until `IDX-8`: `kind:task archived:false` (includes INBOX with a visible review hint chip) |
| Board `/board` | same as All tasks | board | state | manual | priority, labels, deadline, effort | Until `IDX-8`: `kind:task archived:false`; columns map to exact keywords per F9 |
| Outline `/outline` | `archived:false` | outline | file when multiple files | source order | state, kind | Implemented in core view evaluation; web surface required for source navigation |
| Projects `/projects` | `kind:project archived:false` | list | none | priority then target date | health, target, progress | Requires project grouping/rollups |
| Roadmap `/roadmap` | `kind:project archived:false` | timeline | area/goal | target date | milestones, progress | F10 |

Default ordering semantics: `priority` ascending means High (A), Normal (B), Low (C), then no priority last; ties break by stable node reference (existing core). `deadline` ascending places nearest deadline first, missing last in both directions (existing core). `manual` orders ranked nodes first by ascending bytewise `EXP_RANK`, then unranked by vault path and `byte_start` (existing board ranking rule). New unsaved custom view defaults: scope tasks, query `kind:task archived:false`, layout list, grouping none, ordering priority, direction asc, display props priority + deadline, nested false, show_empty false, density from device preference.

### Capability matrix and disabled states

The display options popover lists every option with a support check from the evaluated snapshot. Unsupported options are hidden or shown disabled with a short reason ("Requires grouped OR filters (`IDX-8`)"); never silently ignored.

| Option | Layer support today | Frontend behavior |
| --- | --- | --- |
| Group by state, priority, kind | Core query + index group keys; label formatting fixed (`PRIORITY A`, `UNSPECIFIED`, state verbatim) | Enabled; labels may be prettified for display only (High / Normal / Low / None) |
| Group by project, label, milestone, cycle, goal | Missing in core grouping | Disabled with reason until core/index extension |
| Order by title, state, priority, deadline | Core sort keys | Enabled |
| Order by scheduled, created, updated | Missing | Disabled; `created` blocked on `IDX-9`; no substitute from mtime/ID |
| Order manual in lists | Rank storage exists; list ordering rule not in core sort | Enabled for board; lists enabled with client-side manual comparator once `VIEW-2` lands manual list ordering |
| Filter OR / NOT / nested groups | Missing (`IDX-8`) | AND-only builder; advanced group controls disabled with reason and link to ticket note |
| Filter closed dates | Missing (`IDX-8`) | Disabled |
| Filter created dates | Missing (`IDX-9`) | Disabled |
| Sub-grouping (swimlanes) | Missing | Hidden in v1; no half-rendered swimlanes |
| Nested sub-tasks toggle | Hierarchy parsed | Enabled client-side |
| Density compact / comfortable | Presentation only | Enabled; device-local |
| Hidden columns / WIP limits | Presentation only | Enabled; device-local (F9) |

### Display options popover (width 320–360, anchored top-right)

```text
┌ Display options ────────────────────────────┐
│ Layout      [ List | Board ]   (Mod-B)      │
│ Grouping    [ State ▾ ]                     │
│ Ordering    [ Priority ▾ ]  [ ↑ Asc ]       │
│ Sub-group   [ None ▾ ]  (unavailable)       │
│                                             │
│ Display properties                          │
│  [x] ID  [x] Priority  [ ] Labels           │
│  [x] Project  [ ] Milestone  [ ] Cycle      │
│  [x] Deadline  [ ] Scheduled  [ ] Effort    │
│  [ ] Energy  [ ] Created  [ ] Updated       │
│                                             │
│ [x] Show nested sub-tasks                   │
│ [ ] Show empty groups                       │
│ Density     (•) Compact  ( ) Comfortable    │
│ Board: [Hidden columns…] [Column limits…]   │
│                                             │
│ This view: built-in (duplicate to customize)│
│ [Duplicate as view]               [Done]    │
└─────────────────────────────────────────────┘
```

- Every control is reachable with Tab/arrow keys/Enter; `Esc` closes and returns focus to the Display button. Changing an option updates the URL query parameters and re-evaluates from the current snapshot without a network call for client-side presentation options; query/grouping/sort changes re-evaluate through the service or the shared core evaluator to preserve one semantic.
- Display options changes on built-ins apply as temporary overrides in the URL/device session and show "Modified from built-in"; they are not persisted into the vault. Custom device views update their device record; vault views require an explicit Save (and file revision) or save a new copy.
- Group header count click toggles between item count and sum of `EFFORT` (show `—` for items without effort and a hint "N tasks without estimate"); choice is device-local per view.

### Saved-view lifecycle

**Create from scratch:** `g v` → Views page lists built-in and saved views with storage badge (Vault / This device) → "New view" → name, scope (Tasks or Projects), and initial spec → opens view at `/views/<id>`.

**Save current:**

1. In any view, apply filters, change display options, or open a custom view with modifications. Press `Alt/Option-V` or click "Save view".
2. Save dialog: Name (required, trimmed, 1–80 chars, duplicate name refused for vault views and local views), note "Stored in `views.org` (version-controlled)" when vault is writable; if vault is read-only or the notes file is unwritable, only "Save on this device" is offered with label "Not synced".
3. Saving to the vault previews the exact diff to `views.org` (one appended headline block, F5.6) and applies through `node.create`/`node.edit_body` with expected revision. On stale revision, keep the dialog, offer Reload and do not write. If `views.org` does not exist, confirm creation of the minimal note file first.
4. Saving on device stores `ViewSpec` in device store keyed by vault and view id; no Org write.
5. Success selects the saved view; ephemeral URL modifications are cleared into the stored definition.

**Modify:** changing a saved view's spec marks it "Modified". Actions: **Save** (vault views: patch the view definition headline body/properties only; device views: update record), **Save as new**, **Reset**. Saving vault views checks the file revision and previews only the changed definition block.

**Duplicate:** creates a copy with a new id and label `<label> copy` (editable), storage chosen at save; copies of built-ins use the same dialog.

**Rename / delete:** from view overflow or Views page. Rename edits only label (vault: properties/heading of that definition; device: record). Delete asks confirmation; vault view deletion removes only that definition block from `views.org`; built-ins cannot be deleted. If a deleted view is open, navigate to All tasks. Undo is offered.

**Ordering / favorites:** Views page and sidebar list built-ins first in fixed order, then vault views sorted by label, then device views sorted by label (device-local manual reorder allowed within groups and stored on device). `Shift-S` favorites a view into Favorites (device-local).

**Share:** copying the browser URL is the only sharing mechanism (single user, same loopback vault). URLs containing a transient filter open with that filter applied over the saved view and show Modified.

### 7.5.6 Proposed vault view-definition format (data only; schema decision required)

Recommended: a dedicated note file `views.org` at vault root, managed and readable in external editor, with one child note headline per view and reserved `EXP_VIEW_*` properties. No expressions, code or references are evaluated.

```org
:PROPERTIES:
:ID: 019b3f90-0000-7000-8000-000000000010
:EXP_SCHEMA: 1
:EXP_TYPE: note
:END:
#+TITLE: Saved views
#+TODO: INBOX TODO NEXT ACTIVE WAITING SOMEDAY | DONE CANCELLED

* Views :exp-views:
:PROPERTIES:
:ID: 019b3f90-0000-7000-8000-000000000011
:EXP_TYPE: note
:END:
** This week
:PROPERTIES:
:ID: 019b3f90-0000-7000-8000-000000000012
:EXP_TYPE: note
:EXP_VIEW_SCOPE: tasks
:EXP_VIEW_QUERY: kind:task (state:NEXT or state:ACTIVE) deadline:+7d
:EXP_VIEW_LAYOUT: list
:EXP_VIEW_GROUPING: state
:EXP_VIEW_ORDERING: priority
:EXP_VIEW_DIRECTION: asc
:EXP_VIEW_DISPLAY: priority,deadline,project
:EXP_VIEW_NESTED: false
:EXP_VIEW_EMPTY: false
:END:
```

- Parser rules: only headlines under a note tagged `:exp-views:` are definitions; `EXP_VIEW_SCOPE` ∈ {tasks, projects}; layout ∈ allowed set for scope; grouping, ordering, direction, display, booleans parsed as enumerated values; unknown or malformed value skips that definition with a diagnostic (path:line) and keeps others; duplicate ids or labels are diagnosed and neither duplicate is used; missing/invalid query skips definition with query parse diagnostic; queries containing newlines are invalid. No executable syntax.
- Writes patch only the selected definition subtree; never reorder or reformat other definitions. Device-local overrides never write to this file.
- Alternative (table-per-view) is rejected because Org table cells cannot contain `|` or multi-line values without escaping that harms external editor readability.
- Until the schema decision is approved, views save device-locally with a visible "This device only" badge; `Alt-V` still works, and the UI shows one notice in the Save dialog.

### Empty, loading, error and stale states

- **Empty view:** heading names the view, text "No tasks match this view." Shows active filter chips; primary "Clear filters" (or "Edit filters"); secondary "Capture a task (c)". Empty groups appear only when `show_empty` is on: group header + muted "No tasks" line, never zero-height gaps.
- **View not found:** `/views/<id>` unknown → error panel "View not found" with Views page action; if a vault view was deleted externally, offer to reload.
- **Invalid saved query:** view page shows "This view's query is invalid" with parser diagnostic (byte offset, message), the raw query in monospace and actions "Edit query" / "Delete view"; roster stays usable.
- **Loading:** skeleton header plus 6 skeleton rows; shortcut keys for mutations disabled.
- **Stale/disconnected:** view remains readable labelled stale; Layout/Grouping/Sort display changes may still be applied to the stale snapshot for display only, labelled current-snapshot-only; mutations are disabled. On reload, re-evaluate and restore selection by ID.
- **Malformed `views.org`:** all built-ins remain; a banner in Views page lists diagnostics; saving new vault views is blocked until the file is fixed or a different valid vault views note is chosen.

### Edge cases

- Renaming a view while another tab has it open: other tab detects snapshot revision change on next poll and reloads with stale banner; no concurrent write.
- A saved query references an option unsupported after an app update: unsupported grouping/sort falls back to none/title with an inline warning, and saving preserves the original query text until user edits.
- Query with zero clauses (`archived:false` only) valid; empty query matches all non-archived nodes per core sorted by title; still gated by `archived:false` explicitly in saved task views.
- Moving `views.org` or changing its file name loses vault views; documented in settings with a "Views file" preference (device-local path, default `views.org`).
- Two definitions with same label: save dialog refuses new duplicates; existing duplicates show label with `id` suffix in lists.
- Device view record referencing a note ID that no longer exists appears in Views page as "Missing target" and can be removed.
- Very long query (over frame limit) rejected before send with byte count; no partial update.

### Required API / commands and Org-file effects

- Evaluation: reuse shared evaluator. `vault.snapshot` already returns evaluated built-ins; for custom views add proposed `view.evaluate` (`view_id` or inline spec, `today`) returning the same section/item shape, or extend snapshot to include saved view definitions and evaluations. Never reimplement query matching in JavaScript.
- Persistence (vault): `node.create` (new definition note) / `node.edit_body` or property commands on `views.org` with expected revision; deletion via `node.delete` scoped to the definition node after confirmation. Preview diff before apply.
- Persistence (device): `local.views.list/save/delete/order` in device store; includes collapsed groups, density, hidden columns, column limits, favorites.
- No Org effect for display options, density, collapse state, favorites, recents, sidebar width or temporary filters.

### Single-user, local-first adaptation

- No sharing, permissions, workspace vs team view scoping, subscriber notifications for views, or public link. "Vault views" are simply the definitions versioned with the vault; "device views" cover read-only or personal scratch perspectives.
- Everything evaluates offline against the local snapshot; no server query planning beyond the loopback service.
- Built-in views cannot drift with synced preference data; only `views.org` travels between devices, and device overrides stay behind.

### Tickets, entities and gaps

- Implemented: five built-in views in `crates/index/src/views.rs` (`Inbox`, `Backlog`, `Outline`, `List`, `Board`), layout evaluation, board rank ordering, grouped labels; browser tabs render built-in snapshot views read-only; URL-less prototype.
- Gaps: custom/saved views and storage note; display options; grouping extension (project/label/milestone/cycle/goal); sort extension (scheduled/created/updated); manual list order; OR/NOT (`IDX-8`); created dates (`IDX-9`); per-view device overrides; view CRUD UI; server-side custom view evaluation; view rename of built-in Inbox → Triage.
- Tickets: `VIEW-1` (done built-ins), `VIEW-2`, `VIEW-8` (per-view display options and device-local overrides), `VIEW-9` (favorites/recents), `IDX-8`, `IDX-9`, `VIEW-4`, `FRONT-2`.

### Acceptance criteria

- **AC-F5-1** Opening any built-in or saved view evaluates through shared core semantics; a saved view's evaluated item IDs and order match `exp query` output for the same query and `today`.
- **AC-F5-2** `Shift-V` opens Display options; changing grouping to State re-evaluates and updates the URL; `Esc` returns focus to the Display button; all controls are keyboard operable.
- **AC-F5-3** Unsupported options (group by project, order by created, OR filter) are disabled with the named reason and never silently ignored.
- **AC-F5-4** `Alt-V` on a modified view opens Save dialog with name validation; saving to a writable vault previews an exact insertion into `views.org`, creates exactly one definition, reloads, and marks the view unmodified; saved device views write nothing to Org and carry the "This device only" badge.
- **AC-F5-5** Saving a vault view with a stale `views.org` revision writes nothing, preserves the dialog, and offers Reload.
- **AC-F5-6** Editing a vault view definition patches only that definition block; other definitions' bytes are unchanged; deleting removes only that block and undo restores bytes.
- **AC-F5-7** A malformed view definition is skipped with a path:line diagnostic while all other views and built-ins still render.
- **AC-F5-8** A copied URL with a temporary filter reopens with the same membership and shows "Modified from saved view"; Reset restores the saved query; Save as view persists it.
- **AC-F5-9** Empty view shows active filter chips and Clear filters; `show_empty` renders zero-item groups with headers; empty view never shows stale rows from a previous view.
- **AC-F5-10** Device overrides (density, collapse, hidden columns, WIP limits) never modify Org files and survive reload on the same device.
- **AC-F5-11** `/views/unknown` shows the View not found state; a view with an invalid query shows the parser diagnostic and does not crash the shell.
- **AC-F5-12** Built-in Inbox no longer appears as a task queue label; Triage serves the intake query and notification Inbox serves `/inbox`.

---

## 7.6 F6 — My work

### Purpose

The single-user adaptation of the benchmark's curated personal view. There is no assignment, so "my work" is all work the user owns, organized by what deserves attention now. It replaces the benchmark tabs Assigned / Created / Subscribed / Recent activity with **Focus**, **Active**, **Waiting**, and **Recently closed**, and never renders assignment, creator or subscription controls.

### Entry points and tabs

- Sidebar **My work**, `g m`, command palette "Go to My work".
- Tabs across the header, remembered device-locally:
  - **Focus** (default): ranked ready work.
  - **Active**: tasks in started/ready states (`NEXT`, `ACTIVE`).
  - **Waiting**: tasks in `WAITING` or blocked by unfinished/unresolved dependencies.
  - **Recently closed**: tasks with `CLOSED` in the last 14 local days (requires closed-date query windows, `IDX-8`; hidden/disabled with reason until then).

```text
┌ My work                                                           [⇧V Display] ┐
│ [ Focus ] [ Active ] [ Waiting ] [ Recently closed ]                         │
├───────────────────────────────────────────────────────────────────────────────┤
│ Ready now · 4                                                                 │
│ 1  TASK-18  Renew domain registration        High   Overdue 2d   AX  [2/3]   │
│    Reason: overdue deadline · unblocked · next action                       │
│ 2  TASK-21  Draft launch note                Normal Due Thu     MX           │
│    Reason: due within 7 days · priority Normal                               │
│ 3  TASK-24  Review checklist                  Low    Scheduled today         │
│    Reason: scheduled today · priority Low                                   │
│                                                                               │
│ Blocked · 2  (excluded from Focus; open Waiting tab)                        │
│  TASK-29  Deploy staging   Waiting on TASK-18                                │
└───────────────────────────────────────────────────────────────────────────────┘
```

### Focus ranking (deterministic, no hidden heuristics)

`PLAN-9` defines the eventual ranked Focus view with capacity and energy (`PLAN-4`). Until capacity exists, Focus MUST use this deterministic ordering over tasks that are:

- kind `task`, not archived, state in `{NEXT, ACTIVE}` (configured as the file's ready/started classes),
- not blocked: every `Depends on:` prerequisite is DONE (cancelled/missing/ambiguous prerequisites are unresolved and excluded),
- `SCHEDULED` absent or local date ≤ today (future scheduled work is unavailable),
- not `WAITING` or `SOMEDAY`.

Rank key, ascending, in this exact order:

1. Deadline urgency bucket: overdue (0), due today (1), due within 7 days (2), future beyond 7 days or none (3).
2. Priority: High (A), Normal (B), Low (C), None.
3. Scheduled date: scheduled on/before today in ascending date order (longest-waiting first), then unscheduled.
4. State: `ACTIVE` before `NEXT`.
5. Title bytewise ascending, then stable node reference (deterministic final tiebreak).

Each row shows up to two reason chips derived from the buckets (`Overdue 2d`, `Due today`, `Due within 7d`, `Scheduled today`, `Priority High`, `In progress`) and a "Why this order" affordance listing the full key. The ranking is computed from snapshot facts and `today` only; it never writes Org fields and never uses file mtimes or hidden scores. Energy and capacity are not considered until `PLAN-4`/`PLAN-9`; the tab shows "Capacity planning not configured" in a muted footnote rather than inventing a capacity number.

### Step-by-step interaction

1. `g m` opens Focus. Selection starts on the first row; if none, the empty state's capture action is focused.
2. `j/k`, `Enter`, `Space`, `x`, `Shift-X`, `Mod-A`, `f`, `Shift-V` behave as in §4.2. Group headers are not selectable rows; `gg`/`G` jump to first/last item across groups.
3. Changing a row's state to terminal removes it from Focus/Active at the next snapshot; the cursor stays at the same index, now pointing at the next task. Toast with Undo.
4. "Blocked" tasks in Focus are summarized by a collapsed section at the bottom (count only; expand shows them read-only with a "Open Waiting" link). They cannot be selected as Focus items until unblocked; selecting the link switches tab and focuses that task.
5. `s`, `p`, `Shift-D`, `Shift-E` open the same pickers as F3 and mutate through the same commands. After changing a blocking prerequisite such that a task is unblocked, it moves into Focus on reload and the previously selected task is re-found by ID.
6. Switching tabs preserves task selection when the selected task exists in the new tab; otherwise selection resets to the first row and scroll to top.
7. The Active tab shows two collapsible sections (Next, Active) until `IDX-8` OR support exists; after `IDX-8` it may render flat or grouped by State by default with the same row anatomy. Waiting tab groups by "Waiting state" and "Blocked by dependency", a task appearing once with both chips if both apply.

### Row anatomy

Row height 40 px comfortable / 32 px dense (44 px effective touch target on coarse pointers): state glyph + state short label, key/short ID (monospace, muted), title (flex, truncates with ellipsis, tooltip full), labels (max 2 chips then +N), priority glyph + text, deadline chip with urgency icon and color + text (`Overdue 2d`, `Today`, `Thu`, `Jan 02`), blocked icon + count if blocked, sub-task progress `1/3`, project name muted. Every status is conveyed by icon/shape/text as well as color. No assignee column.

### Empty, loading, error and stale states

- Focus empty: "Nothing ready right now." If items exist only in Waiting/Backlog, show counts with buttons "Open Waiting" and "Open Backlog"; primary "Capture a task (c)".
- Active empty: "No tasks in NEXT or ACTIVE." with all clear.
- Waiting empty: "Nothing waiting on anyone or anything."
- Recently closed disabled until `IDX-8`: tab disabled with tooltip "Closed-date filters require IDX-8"; not rendered as an empty fake tab.
- Loading skeleton rows; stale data banner disables mutations; when a task is completed externally while selected, next poll marks stale and reload drops it with notice.

### Edge cases

- Task with a deadline date-time earlier today but date bucket today: bucket 1 (due today) until local time passes, then bucket 0 (overdue); decisions use snapshot `today` and `now` supplied in snapshot/response; if only `today` is available, date-time urgency within the day is computed against the client's explicit local now passed to evaluation, and tests pin it.
- Blocked task with a DONE prerequisite and a CANCELLED prerequisite: unresolved; excluded from Focus, shown under Waiting with "Unresolved prerequisite".
- A task with both `WAITING` state and no dependency: Waiting tab "Waiting state".
- Custom workflow lacking `NEXT`/`ACTIVE`: Focus uses the declared ready/started keywords by classification; if no active keywords exist, Focus is empty with a workflow diagnostic, not all tasks.
- More than 500 ready tasks: virtualized list; ordering still computed over all before virtualization; counts reflect all.
- Changing `today` at midnight: automatic revision poll includes `today`; snapshot changes and stale banner appears (existing preview behavior); reload re-ranks Focus. Midnight transition never writes Org.

### Required API / commands and Org-file effects

- No new persisted state. Evaluation uses extended `view.evaluate`/snapshot built-in definition (proposed) with compound sections for tabs; ranking performed in shared core/query helper (proposed `focus.rank` pure function in core to keep index/frontend independent, or client uses documented comparator over snapshot fields; preferred core helper so CLI and UI agree).
- Reads existing fields: state, priority, deadline, scheduled, tags, relations, hierarchy, `EFFORT`.
- Mutations reuse F3 commands; Org effects identical. No Org effect for tab selection, ranking, ordering or collapse (device-local).

### Single-user, local-first adaptation

- All four benchmark tabs collapse into user-owned views: "Assigned to me" is all active work; "Created by me" is omitted (no creator recorded until `IDX-9`, and everything is created by the user); "Subscribed" is omitted; "Recent activity" is replaced by "Recently closed" using persisted `CLOSED` timestamps once closed-date queries exist.
- No smart/urgent/SLA groups; urgency is derived from deadlines and blockers with explicit reasons.

### Tickets, entities and gaps

- Implemented: `NEXT`/`ACTIVE`/`WAITING` semantics, planning/blocker evaluation (`PLAN-2`), dependency graph, core query sorting.
- Gaps: Focus ranking (`PLAN-9`), capacity/energy (`PLAN-4`), OR filters and closed-date windows (`IDX-8`), created dates (`IDX-9`), My work built-in definition and UI, core-shared rank helper.
- Tickets: `PLAN-9`, `PLAN-4`, `PLAN-1`, `PLAN-2`, `IDX-8`, `IDX-9`, `VIEW-1`, `FRONT-2`.

### Acceptance criteria

- **AC-F6-1** `g m` opens My work on Focus; no assignee/created/subscribed labels or controls appear anywhere.
- **AC-F6-2** Focus includes a task only when it is a task, not archived, in a ready/started state, not blocked, not future-scheduled and not waiting/someday.
- **AC-F6-3** Focus ordering matches the five-level key exactly; pinned fixture tasks with equal first four levels order by title bytewise then stable reference; ordering is identical after reload and on a second device with the same vault and `today`.
- **AC-F6-4** Each Focus row displays derived reason chips and "Why this order" lists the full key; no score, mtime or hidden factor affects order.
- **AC-F6-5** Completing the selected Focus task removes it, moves selection to the next row at the same index, and offers Undo; undo restores the task and its prior position.
- **AC-F6-6** A task with a CANCELLED or missing prerequisite appears in Waiting with "Unresolved prerequisite" and never in Focus.
- **AC-F6-7** Active tab lists NEXT and ACTIVE tasks (two sections until `IDX-8`, flat/grouped after); Waiting lists state-waiting and dependency-blocked once each with chips; tabs remember the last tab device-locally.
- **AC-F6-8** Recently closed is disabled with its reason until closed-date queries exist; once available it lists tasks whose CLOSED falls in the last 14 local days, newest first.
- **AC-F6-9** Empty tabs render the specified copy and actions; Loading shows skeletons; stale snapshot disables mutation shortcuts.
- **AC-F6-10** No My work interaction writes to any Org file except explicit task mutations.

---

## 7.7 F7 — Backlog

### Purpose

A grooming surface for accepted but not-yet-committed work: clarify, estimate, prioritize, order, group by project, schedule, and promote into active work. This is the holding area after Triage and before execution, distinct from Triage (intake) and from All tasks (complete inventory).

### Default membership and ordering

- Target query: `kind:task archived:false (state:TODO or state:SOMEDAY)`. Includes unstarted accepted tasks and someday items; excludes INBOX (intake), NEXT/ACTIVE/WAITING (committed or waiting), terminal states and archived tasks.
- Interim until `IDX-8` OR support: built-in Backlog evaluates `kind:task archived:false`, laid out by the existing `ViewLayout::Backlog` rule (flat items grouped by top-level epic/heading); the header shows a notice chip "Includes intake and active states until grouped OR filters ship (IDX-8)". It MUST NOT claim to be only uncommitted work.
- Default grouping: Project once core grouping supports it; interim top-level epic (existing behavior). Group order: project/epic source order (vault path, byte_start); items within a group follow manual order (rank ascending then path/byte_start). `No project` / `No heading` group appears last.
- Ordering default: manual. Grouping by priority/state/label overrides manual ordering (manual is disabled with explanation "Manual order requires no grouping or project grouping with rank scope"): specifically manual ordering is available when grouping is none or project (each task gets `EXP_RANK` within its project group: schema rank orders cards within a board column; for backlog, rank is interpreted within the displayed group; changing grouping changes scope non-destructively because ranks are just sort keys; ranks are compared only within the same group).
- Show empty groups off by default; when on, headers display "No tasks".
- Nested sub-tasks off by default; if enabled, children whose parent is outside the Backlog (e.g., parent ACTIVE) do not appear as roots; they are reachable via parent detail only.

### Entry points

- Sidebar **Backlog**, `g b`, command palette.
- "Send to Backlog" / state picker `s` choosing `TODO` or `SOMEDAY` from any task page (returns it to Backlog if not archived/intake).
- Triage accept (`1`) puts a task into `TODO` → visible in Backlog.
- Capture never lands directly in Backlog except when triage is bypassed by a view-context create choosing state `TODO`.

### Wireframe

```text
┌ Backlog                                                   [F Filter] [⇧V Display] ┐
│ kind:task archived:false (state:TODO or state:SOMEDAY)                              │
├─────────────────────────────────────────────────────────────────────────────────────┤
│ ▾ Exponential  ·  7 tasks  ·  9:30 estimate                              [＋]      │
│   ≡  TODO [#A] TASK-30  Fix stale snapshot banner      #browser   Due Jan 05  2:00  │
│   ≡  TODO        TASK-31  Add saved-view deletion       #browser             0:30  │
│   ≡  SOMEDAY     TASK-33  Evaluate semantic search      #search     ⚑ blocked  —     │
│ ▾ Website refresh  ·  3 tasks  ·  4:00 estimate                          [＋]      │
│   ≡  TODO        TASK-41  Rewrite landing copy                                       │
│   ≡  TODO        TASK-42  Collect screenshots                         Deadline Jan 10│
│ ▾ No project  ·  1 task                                                             │
│   ≡  TODO        TASK-50  Renew passport                                             │
├─────────────────────────────────────────────────────────────────────────────────────┤
│ 11 tasks · 13:30 estimated · j/k move · ⇧J/⇧K reorder · s state · p priority · x    │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

Rows show a drag handle `≡` at left; row anatomy matches compact list rows (§7.8) with effort visible by default.

### Step-by-step interaction

1. **Groom a row:** select and press `s`, `p`, `t`, `Shift-E`, `Shift-D`, `S`, `Shift-P`, `Shift-M` to edit fields in place; every commit is a single revision-checked mutation; row stays selected. If state changes to one outside the backlog query, the row leaves with an Undo toast; selection moves to the next row.
2. **Reorder:** select a row and press `Shift-J` (move down) / `Shift-K` (move up) with ordering Manual and grouping None or Project; or drag via handle `≡`. Reordering writes `EXP_RANK` for the moved task within its displayed group using the rank-between algorithm (F8.4). Reordering across groups is not allowed; moving between groups is a field change (Project) or drag onto a group header.
3. **Move between projects:** drag a row onto another project group header or use `Shift-P` project picker. If the target project lives in another file, show move preview (source dest, preserved IDs, journal retained) and require confirmation per cross-file move rules (`ADR 0011`, `CORE-3`); if same file, insert as last child of target project subtree in one batch with `Part of` cleanup not needed. Cancel writes nothing.
4. **Schedule from Backlog:** `S` sets `SCHEDULED`; task stays in Backlog (TODO) unless user also changes state to NEXT/ACTIVE. No automatic promotion on date entry; explicit state change only.
5. **Promote / start:** `s` → `NEXT` or `ACTIVE` (or `s` picker "Start" quick option mapping to `NEXT`); task leaves Backlog, toast "Moved to NEXT · Undo". Command palette "Start task" does the same.
6. **Add task in group:** `+` on group header or `c` with Backlog context opens composer prefilled with that project and state `TODO` (managed create inserts as last child of the project; for "No project" appends in default file). `o`/`O` create sibling with state inherited from selected row (`TODO` or `SOMEDAY`).
7. **Select and bulk act:** `x`, `Shift-X`, `Mod-A` select rows within current groups; selection toolbar (F16) offers State, Priority, Labels, Project, Schedule, Archive, Delete; manual reorder is disabled when multiple rows are selected.
8. **Collapse:** `h`/`l` or `z a` toggles the focused group; collapsed state is device-local per view and survives reload. `Enter` opens full page, `Space` opens peek.

### Empty, loading, error and stale states

- Empty Backlog: "Backlog is clear." Body: "Accept something from Triage or capture a task." Actions: "Open Triage" (if INBOX count > 0), "Capture a task (c)".
- Filter yields zero: empty text distinguishes "No tasks match this filter" with Clear filters.
- Loading skeleton group headers and rows; stale banner disables drag, reorder and mutations; reload re-finds selection by ID.
- Drag/drop failure returns the card/row to its original position with an alert (stale revision, unsupported workflow, move recovery required); no partial reorder.

### Edge cases

- Unmanaged INBOX capture never appears in target Backlog; interim appears in the existing all-task backlog layout without drag/sort affordances (interim rows can still be edited through promotion rules); bulk selection on unmanaged rows triggers promote-and-apply batch.
- Task whose group key is missing (no project/top-level heading) groups under "No project"; legacy top-level grouping uses the first managed ancestor/title or file name as existing `epic` field; UI labels it "No heading" when empty.
- `TODO` task with a deadline in the past: shown with overdue chip; Backlog does not auto-promote or auto-cancel (no auto-close/auto-archive automation in v1).
- Duplicate ranks among siblings: tie broken by path then byte_start; reorder between duplicate-ranked neighbors triggers normalization of that group's ranks (preview batch rewriting only `EXP_RANK` lines).
- Task in SOMEDAY with `SCHEDULED` date: still shown only in Backlog; no availability derived until promoted.
- Reordering a row when ordering is not manual is refused with hint "Set Ordering to Manual in Display options".
- Cross-file move interrupted (journal pending): row shows recovery banner with `exp move-inspect` guidance; drag/reorder disabled for that task until resolved.

### Required API / commands and Org-file effects

| Action | Command | Org effect |
| --- | --- | --- |
| Row field edit | F3 commands | Keyword/priority/tag/planning/effort/energy patches |
| Reorder within group | `node.set_rank` | Insert/replace `:EXP_RANK: <key>` in task drawer; create drawer if absent; byte-preserving |
| Normalize group ranks | `batch.preview/apply` of `node.set_rank` | Rewrite only `EXP_RANK` values for tasks in group |
| Project move same file | `node.set_parent` / project placement batch | Move subtree bytes; preserve adjacent bytes |
| Project move cross file | `node.move` (existing CLI move with journal) | Source subtree removed, destination inserted, IDs preserved; recovery journal |
| Start / state | `node.set_workflow_state` | Keyword replace |
| Schedule | `node.set_scheduled` | Planning line patch |
| Create in group | `node.create` | Insert managed task in project subtree/default file |

Evaluation: target query uses extended OR (`IDX-8`); group by project requires core grouping extension; interim uses documented existing `Backlog` layout. Project groups come from the project node's title and order by path/byte_start; no project group last.

### Single-user, local-first adaptation

- No sprint/cycle commitment, assignee load, team backlog, or triage routing. "Committed" means the user moved a task to `NEXT`/`ACTIVE`.
- No auto-archive/auto-close automation in v1; user-controlled archive only (declarative rules may add it later via `RULE-2`).
- Rank, grouping, and project moves are all plain Org edits and survive index deletion.

### Tickets, entities and gaps

- Implemented: `Backlog` view layout grouping flat query results by `epic`; `node.set_rank` core command and `exp set-rank` CLI; cross-file moves and move journals.
- Gaps: `IDX-8` OR filter; project grouping; rank insertion/normalization UX; project move preview; backlog grouping header counts/effort; drag-and-drop; built-in query update; void of `INBOX` inclusion.
- Tickets: `VIEW-1`, `VIEW-2` (ordering), `VIEW-4` (bulk/templates/quick filters), `VIEW-8`, `VIEW-12`, `PLAN-1`, `IDX-8`, `CORE-3`, `ORG-6`.

### Acceptance criteria

- **AC-F7-1** With `IDX-8` in place, Backlog lists exactly unarchived tasks in `TODO` or `SOMEDAY`; INBOX, NEXT, ACTIVE, WAITING, DONE and CANCELLED tasks are excluded unless a filter explicitly includes them.
- **AC-F7-2** Groups render by project with task count and total effort; header toggles between count and effort; groups with zero tasks are hidden unless Show empty groups is on; the footer total matches the evaluated set.
- **AC-F7-3** `Shift-J`/`Shift-K` moves the selected row one position within its group and writes a single `EXP_RANK` property that sorts strictly between its neighbors; surrounding bytes are unchanged; undo restores bytes and position.
- **AC-F7-4** Reorder is refused with guidance when ordering is not Manual or multiple rows are selected; drag shows a 2 px insertion indicator and writes the same result as the keyboard path.
- **AC-F7-5** Changing a row from SOMEDAY to NEXT removes it from Backlog, selects the next row, and undo restores it at its prior rank position.
- **AC-F7-6** Starting a task changes ONLY the workflow keyword to NEXT/NEXT mapped state and removes it from Backlog with undo.
- **AC-F7-7** Cross-file project move requires confirmation, runs the journaled move command, preserves IDs and bytes, and a stale source or target revision writes neither file.
- **AC-F7-8** A stale snapshot disables drag/reorder/mutations and shows the stale banner; reload restores selection by ID.
- **AC-F7-9** Creating from a project group inserts a managed TODO task at the end of that project in its file; creating in "No project" uses the default target file.
- **AC-F7-10** Interim (before `IDX-8`) Backlog visibly states it includes intake/active states and still passes its layout tests; no silent mismatch with its displayed query chip.

---

## 7.8 F8 — All tasks / List and Outline

### Purpose

The complete task inventory in a dense, grouped, sortable, nested list, plus the file/outline navigator retained from the existing app. List layout is also available for every custom view. It prioritizes scanning many tasks and editing a field in place without losing position.

### Entry points

- Sidebar **All tasks**, `g a`, `/tasks`; `Mod-B` switches between list and board where board is allowed; view header layout toggle.
- Any custom view with layout List.
- **Outline** route `/outline` (existing built-in) from sidebar "Outline" or `:outline`; displays files, file-level notes, headline hierarchy and tasks with indentation, read-only, folding device-local.

### Wireframe — All tasks list

```text
┌ All tasks                       [F Filter] [⇧V Display] [⌥V Save view] [List|Board] ┐
│ kind:task archived:false                                                             │
├──────────────────────────────────────────────────────────────────────────────────────┤
│ ▾ TO DO  ·  5 tasks · 6:30 estimate                                                  │
│   ☐  TODO   [#A]  TASK-30  Fix stale snapshot banner   #browser  Exp  Due Jan 05  2:00│
│   ☐  TODO         TASK-31  Add saved-view deletion     #browser  Exp           0:30 │
│   ▸  TODO        TASK-35  Refactor query evaluator  [1/4 · 1 cancelled]  Exp          │
│        ☐  NEXT    TASK-36  Extract sort keys                       Exp               │
│        ☐  NEXT    TASK-37  Add OR parser                           Exp               │
│ ▾ NEXT  ·  3 tasks · 2:00 estimate                                                   │
│   ☐  NEXT         TASK-21  Draft launch note         #writing  Exp  Scheduled today  │
├──────────────────────────────────────────────────────────────────────────────────────┤
│ 8 tasks · j/k move · Space peek · Enter open · e edit title · s state · p priority ·  │
│ t labels · Shift-D deadline · S scheduled · Shift-E effort · x select · z a fold       │
└──────────────────────────────────────────────────────────────────────────────────────┘
```

### List layout contract

**Grouping.** Options (state enabled now; kind/priority enabled; project/label/milestone/cycle/goal disabled until core supports): `None` produces one flat list with no sticky headers. Grouped list orders sections by core `QueryResults::Grouped` order (BTreeMap key order) with `UNSPECIFIED`/missing group last as core defines; the frontend preserves that order and does not re-sort groups Core semantics define group order (workflow declaration order where the shared evaluator returns it); the frontend displays groups in the order the shared evaluator returns them and never overrides it. Section headers are sticky at top of the scroll container (height 38 comfortable / 32 dense), include collapse arrow, label, count/effort button, add button contextual where allowed, and optional overflow (Hide group temporary exclusion filter chip is not in v1; only collapse).

**Collapsible sections.** `h` collapses focused group; `l` expands; `z a` toggles; Enter/Space on the header toggles. Collapsed state is stored device-locally per view id and group key; when a group's membership becomes empty its state is dropped. Selection skips collapsed rows (first visible row after collapsed header or next header becomes selected when collapsing the row's group). Visual `aria-expanded` set on the header button.

**Row anatomy.** Grid columns: selection checkbox/hover target (20), state glyph + short label (96), key/short ID (80 monospace), title (flex min 160), labels (up to 2 chips + `+N`), project (optional 120), priority (64, glyph+text), deadline/scheduled chip (112), effort (48 mono), sub-task progress (48), blocked indicator (24). Columns shown only when enabled in `display_props`; the layout collapses missing columns and hides secondary metadata below 900 px into a second line. Row height: comfortable 40 px, dense 32 px (44 px effective touch target on coarse pointers); horizontal padding 12/16; font 13 px/14 px UI text with 12 px metadata (visual tokens belong to the visual-system doc; only density heights are fixed here). Titles clamp to one line with ellipsis and full-title tooltip/aria-label; titles must never be truncated in the file. Row actions appear on hover/focus (peek, overflow) without shifting layout.

**Sorting within groups.** Ordering options supported today: Priority (High→None), Deadline (nearest first, missing last in both directions), State, Title; direction toggle reverses except where core defines fixed missing-last behavior (missing remains last in either direction per schema). Ordering manual in No grouping (or when core allows) uses rank comparator; manual reordering is enabled only when grouping None with ordering manual. Changing ordering disables manual row dragging and displays reason in Display options.

**Nested sub-tasks.** Toggle `Show nested sub-tasks` (default off for All/Active/Backlog, on for My Work and project Issues). When on, each top-level row that has descendant/`EXP_PARENT` tasks renders an expand arrow and indented children directly beneath it in display order; indentation 16 px per level, capped at 4 levels visually (deeper levels keep hierarchy through connector lines and remain reachable); collapse state per parent task device-local. Parent progress chip `done/eligible` appears when nested is on or the parent has children (even when off, show `1/3` count chip in row), excluding CANCELLED from the denominator; expand/collapse does not mutate Org. If a matching child's parent does not match the view's query (e.g., parent closed) and nested is on, the child still appears in its flat group position but without a parent row; it is not duplicated. Keyboard `h/l` on a parent with nested enabled collapses/expands the branch before moving columns; keep the key grammar simple.

**In-place editing.** With a row selected, field keys from §4.2 open pickers anchored to the row's field cell; committing replaces the field in place after snapshot reload. `e` edits title in a row-sized input (Insert mode), `Enter` saves, `Esc` cancels. `Space` peeks; `Enter` opens. Selection follows identity across re-renders.

**Selection.** `x` toggles current row; `Shift-X` or Shift-click selects contiguous display-order range including rows inside expanded nested branches and across group headers (headers excluded from count); `Mod-A` selects all matching tasks in the view (asks confirmation over 200: "Select all 1,240 tasks matching this view?"); `Esc` clears. Filters/query/view/layout changes clear selection; sorting and display property changes keep selection. The bottom selection bar reports count and truncates actions per F16.

**Group header counts.** Click count toggles between `N tasks` and `N tasks · H:MM estimate`; missing effort tasks counted in a tooltip ("N without estimate"); choice device-local per view. Group totals are computed from all evaluated members (not only visible/loaded rows).

**Density.** Comfortable (default) 40 px rows, 38 px group header; dense 32 px rows, 32 px group header; 0 row gap with 1 px divider; density switch in Display options; device-local per view; 44 px effective touch target on coarse pointers. Table header (if added) is not required in v1; column order fixed as listed.

### Step-by-step interaction

1. `g a` opens All tasks with selection on first row; `j/k` move visible order; `gg/G` first/last; `Ctrl-d/u` half-page; `H/M/L` viewport jumps. Selection scrolls minimally into view; manual wheel/trackpad scrolling never changes selection.
2. Type field shortcut to edit selected row; picker lists options with keyboard typeahead; commit sends command; cancel returns to row. Pending row shows a subtle busy mark; failure inline reverts.
3. `e` enters title edit; while composing IME input is protected; Enter commits through `node.edit_title`; Esc cancels; if stale on commit, edit stays open with alert and Reload action.
4. `h`/`l` on group headers collapses/expands; on nested parent rows collapses/expands branch; on ordinary rows moves to parent/child when nested is on, otherwise no-op.
5. `m o` creates a sibling below and `m O` above at the same depth; siblings share the same parent. If the parent is closed, the new task is still inserted under it and may not match the view query; show notice "Created under closed parent; not shown in this view" with link to open parent.
6. `Space` opens peek; `Esc` closes back to row; `Enter` opens full page; Back restores view and selection.
7. `Mod-A` selects all evaluated task IDs in view; bottom bar appears; `Esc` clears before clearing any filter.

### Wireframe — Outline (existing built-in adapted)

```text
┌ Outline  archived:false                          [Filter] [⇧V Display]       ┐
├──────────────────────────────────────────────────────────────────────────────┤
│ ▾ parser.org                                                                  │
│   ▾ Exponential                                                               │
│     ▾ Org parsing and editing                                                 │
│       ▾ ACTIVE Evaluate orgize [1/2] :rust:                         line 142  │
│           Check source spans (checklist in detail)                            │
│         TODO Implement targeted edits                              line 160  │
│     ▸ Notes                                                                    │
│ ▾ inbox.org                                                                    │
│     INBOX Buy milk                                                  line 3   │
└──────────────────────────────────────────────────────────────────────────────┘
```

- Outline is a source-faithful navigator, not a planning view: it shows all non-archived nodes (notes, headings, tasks) with their file outline, file-level notes when present, relative path titles when a file lacks `#+TITLE`. Indentation = heading level; file groups when more than one file. `h/l` move to parent/first child; `za` folds branch; Enter opens the node (task detail, note page, or plain heading popover with path:line and no structured fields). Notes are never promoted to tasks by opening them. Outline has no drag/drop, no manual ordering, no inline field pickers.

### Empty, loading, error, stale states

- Empty All tasks: "No tasks found." with "Capture a task (c)" and if filters active "Clear filters".
- Group with zero matches only when `show_empty`: header plus muted "No tasks".
- Query error (saved view): error panel with diagnostic, not empty state.
- Loading: 8 skeleton rows and header placeholders; no count shown until snapshot arrives (never show 0 during loading).
- Stale: layout read-only, edits disabled, banner; reload preserves selection by ID and restores scroll to selected row.
- Duplicate IDs: rows for ambiguous nodes show warning badge and mutation shortcuts disabled for those IDs; list still renders both with path:line.

### Edge cases

- A task whose own state would place it in another group appears in an expanded nested branch only when the child matches the view query; if only the child matches, it appears at top level in its own group. If both match, child appears beneath parent and is removed from its flat group position (no duplicate).
- Cycles in `EXP_PARENT`: child not nested under cyclic parent; cycle diagnostic shown in row overflow; both appear top-level.
- Over 5,000 rows: windowed virtual list; keyboard jumps compute target index from full evaluated list; selection kept by ID when virtualization unmounts rows.
- Group labels for missing values display `UNSPECIFIED` / "No priority" / "No project" per dimension; state grouping shows raw keyword; custom workflow states appear in declared order returned by evaluator.
- Row whose title is empty (malformed) displays muted `(untitled)` and path:line; edits allowed only if unambiguous.
- Column hidden via display props removes columns without reordering remaining ones; deadline urgency text still uses icon+text.
- Title with bidi or combining characters truncates with CSS ellipsis, not byte slicing.
- `h` on first column in board vs list semantic; list `h` never moves horizontal scroll.

### Required API / commands and Org-file effects

- Evaluation through shared evaluator (`view.evaluate` proposed or snapshot built-in); grouping/ordering extension gaps as in F5.
- Row mutations reuse F3/F7 commands with identical Org effects.
- Manual reorder (No grouping + Manual): `node.set_rank` per moved row; cross-group drag not supported in list.
- Nested display uses `parent_id`, `parent_is_external`, hierarchy, task kinds, relations already in snapshot; no new Org data for expansion/progress.
- Outline reads existing `LoadedSource`/nodes; no mutation commands.

### Single-user, local-first adaptation

- All rows are the user's tasks; no grouping by assignee/team/priority shortcuts that imply another person; no team views.
- Outline preserves Org structure as the escape hatch to source files; opening in external editor remains `ROAM-3`, path:line shown always.

### Tickets, entities and gaps

- Implemented: `ViewLayout::List`, `ViewLayout::Outline`, existing `evaluate_view` behavior, snapshot nodes with metadata, read-only list UI, query sort/group core for state/priority/kind; nested hierarchy parsed.
- Gaps: web list with keyboard/peek/edit; grouping by project/label etc.; manual list ordering; nested sub-task UI and progress rollup (`VIEW-13`); density/display props (`VIEW-8`); virtualized rendering; outline interaction; selection/bulk (F16).
- Tickets: `VIEW-1`, `VIEW-6` (navigation to source), `VIEW-8`, `VIEW-13`, `VIM-4`, `IDX-8`, `IDX-9`, `FRONT-2`.

### Acceptance criteria

- **AC-F8-1** All tasks renders rows at 40 px comfortable / 32 px dense (44 px effective touch target) with the fixed column order; hidden display properties remove only their columns; selection and scrolling are independent.
- **AC-F8-2** Grouping by State renders one collapsible sticky section per declared state in the evaluator's order; `h`/`l` and `z a` toggle collapse with `aria-expanded`; collapse state persists per view on device and clears when the group empties.
- **AC-F8-3** Group header shows count; clicking toggles to count + summed `EFFORT`; missing effort is excluded and reported in the tooltip; choice persists device-locally.
- **AC-F8-4** With nested sub-tasks on, matching child tasks appear once beneath their parent with 16 px indentation per level (cap 4), progress `done/eligible` excludes CANCELLED, and collapse state is per parent on device; children that do not match the view are hidden; children of non-matching parents appear flat once.
- **AC-F8-5** `e` edits a title in place with IME-safe input; Enter commits via `node.edit_title`; Esc cancels without a request; stale commit keeps text and requires Reload.
- **AC-F8-6** Field pickers `s`, `p`, `t`, `Shift-D`, `S`, `Shift-E` update the selected row through revision-checked commands and preserve all unrelated bytes.
- **AC-F8-7** `x`, `Shift-X`, Shift-click, `Mod-A` (confirmation above 200) and `Esc` implement selection exactly; changing a filter or view clears selection; sorting keeps it; the bottom bar shows the count.
- **AC-F8-8** Manual reorder in No-grouping ordering changes one row position and writes one rank; unavailable orderings show guidance instead of silently failing.
- **AC-F8-9** A 5,000-row fixture renders with virtualization without changing keyboard navigation results; `gg`/`G` reach first/last evaluated rows.
- **AC-F8-10** Outline lists file-level notes and headings in source structure, folds with `z a`, never mutates Org on navigation, and opens notes as notes without creating tasks.
- **AC-F8-11** Empty, loading, error and stale states follow §7.8 copy/actions; no `0` count appears before the snapshot loads.

---

## 7.9 F9 — Board

### Purpose

A drag- and keyboard-driven workflow board grouped by workflow state by default, and by other dimensions once core grouping supports them. Moving a card issues the same validated commands as menus and pickers. Card order within a column is durable in Org via `EXP_RANK`.

### Columns

- **Default grouping State.** Target: one column per declared workflow keyword in declared order for every file/workflow, including empty columns when Show empty groups is on. Standard sequence columns are `INBOX`, `TODO`, `NEXT`, `ACTIVE`, `WAITING`, `SOMEDAY`, `DONE`, `CANCELLED`. Default hidden columns for the built-in Board: `INBOX`, `CANCELLED` (tasks in hidden columns are excluded from the board and the header notes "2 columns hidden"); default visible: TODO, NEXT, ACTIVE, WAITING, SOMEDAY, DONE. Users can show/hide any column per view on device. Column header shows state name, count, effort-aware option, and WIP limit if set.
- **Interim until VIEW-2:** the existing built-in Board keeps its four read-only category columns (`TO DO`, `IN PROGRESS`, `WAITING`, `COMPLETE`) for preview parity, but dragging and keyboard state moves are disabled because category→keyword mapping is ambiguous. Once columns map 1:1 to keywords, drag/keyboard moves are enabled. Never ship a drop that guesses between `NEXT` and `ACTIVE`, or between `DONE` and `CANCELLED`.
- **Custom workflows:** columns are exactly the file-declared keywords, including custom names, empty states, and terminal after `|`. Across files with different workflows, union keywords in vault path order adding each keyword the first time (existing behavior); a card's keyword always belongs to its own file's workflow. Clicking a column header shows which files contributed it; dragging into a column whose keyword is not declared in the card's file is refused with an explanation naming the file's valid keywords (no silent workflow rewrite).
- **Other groupings:** when grouped by Priority, columns are None, Low, Medium, High (core group order); dropping a card in a Priority column writes the priority cookie. Grouped by Project/Label/Milestone/Cycle/Goal (after core support): dropping writes `Part of:`/tag/project-move semantics with confirmation when cross-file. Grouping None renders a single "All tasks" column; state moves then occur via picker/drag; with grouping None, the board is effectively a single column and reordering only; no state drop targets. State change remains available with `s`.
- **Sub-grouping (swimlanes):** omitted in v1; Display options hides the control with "Sub-grouping not available yet".
- **Column collapse:** click chevron or focus header and press `h`; collapsed column shows vertical label + count, width 44 px; device-local. Keyboard `h/l` cycles through visible expanded columns; collapsed columns remain drop targets via pointer only; keyboard can expand with `l` when header focused.

```text
┌ Board · grouped by State                                 [F Filter] [⇧V Display] [⌥V Save] ┐
│ Query: kind:task archived:false not state:INBOX (2 columns hidden)                       │
├──────────────┬──────────────┬──────────────┬──────────────┬──────────────┬───────────────┤
│ TODO   3/5   │ NEXT    2    │ ACTIVE  1/2  │ WAITING 1    │ SOMEDAY 1    │ DONE    12    │
│ [ ＋ ]       │ [ ＋ ]       │ [ ＋ ]       │ [ ＋ ]       │ [ ＋ ]       │               │
│ ┌──────────┐ │ ┌──────────┐ │ ┌──────────┐ │ ┌──────────┐ │ ┌──────────┐ │ ┌───────────┐ │
│ │TASK-30   │ │ │TASK-21   │ │ │TASK-18   │ │ │TASK-29   │ │ │TASK-33   │ │ │TASK-12    │ │
│ │Fix stale │ │ │Draft the │ │ │Renew     │ │ │Deploy    │ │ │Evaluate  │ │ │Ship schema│ │
│ │snapshot  │ │ │launch    │ │ │domain    │ │ │staging   │ │ │semantic  │ │ │           │ │
│ │#browser  │ │ │note      │ │ │          │ │ │          │ │ │search    │ │ │           │ │
│ │A  Due 2d │ │ │Scheduled │ │ │High ⚑Due │ │ │⚑ Blocked │ │ │          │ │ │           │ │
│ │     2:00 │ │ │today 1:30│ │ │today     │ │ │by TASK-18│ │ │          │ │ │           │ │
│ └──────────┘ │ └──────────┘ │ └──────────┘ │ └──────────┘ │ └──────────┘ │ └───────────┘ │
│ ┌──────────┐ │              │              │              │              │               │
│ │…         │ │              │              │              │              │               │
└──────────────┴──────────────┴──────────────┴──────────────┴──────────────┴───────────────┘
```

### Card anatomy (top to bottom)

1. Top line: short ID/key (monospace) and optional blocked icon with count; right-aligned effort if enabled.
2. Title: up to 3 lines with ellipsis and full tooltip; never middle-truncated; keep consistent clamp; peek/detail shows full.
3. Labels row: up to 2 chips + `+N`.
4. Metadata row(s): priority glyph+label if enabled, deadline chip (urgency color + calendar icon + short date/`Today`/`Overdue`), scheduled chip when enabled, project name when enabled, sub-task progress `1/3` (excluding cancelled in denominator when shown as progress). Energy when enabled.
5. Running/selected/pending indicators are borders/markers outside text flow.

Card width = column width − 16 padding; column width 272 px default, resizable 240–360 device-local; gap 12 px; column min height fills viewport; card vertical gap 8 px. Hidden fields follow `display_props`; ID and title always present. No assignee/avatar row.

### Drag and drop

- Pointer drag starts after 4 px movement from anywhere on card except interactive links/checkbox/overflow; card lifts with 2 px offset shadow and slight scale per the visual system; behavior: source shows placeholder gap, drop indicator is a 2 px accent line between cards or around an empty column; horizontal auto-scroll starts within 48 px of viewport edges at constant speed; auto-scroll does not move keyboard selection.
- **Drop within same column:** compute target index among cards excluding the dragged card; preview destination; on drop call `node.set_rank` with the generated rank between target neighbors (or before first/after last). Optimistic reorder shows placeholder until snapshot reload confirms; on failure card returns to original slot and an alert states the reason.
- **Drop across columns (state grouping):** preview label "Move TASK-21 to ACTIVE"; on drop if state differs, one batch sent containing `node.set_workflow_state` and `node.set_rank` for the destination slot. Dropping a repeating task into a terminal column uses repeat-aware completion for canonical DONE (after reload the task reappears on the board in its new active state with toast "Repeating task advanced to <date>"); dropping into CANCELLED uses terminal state without repeater advance.
- **Drop across columns (non-state grouping):** updates that group's field in a batch along with rank; for project across files, show move confirmation preview instead of immediate drop, and cancel returns card; for removable/clearable groups (Priority None, no label), clearing writes removal; for label group dropping adds tag (does not remove other tags); for milestone/project sets `Part of:`/moves.
- **WIP limits (soft default):** per-column limit number 1–99 stored device-locally per view; header shows `count/limit`; over limit header text and icon turn warning while card count still shown; drop is allowed with a transient warning toast; a soft limit never blocks; it shows "ACTIVE is over its WIP limit (3/2)" in header and status bar. "Strict limits" toggle per view: drop into a full column is refused with toast "WIP limit reached (2/2). Change the limit or disable strict limits in Display options." Moving a card out always allowed. Limits are planning aids only, never written to Org, never filter data.
- **Hidden/collapsed columns:** cannot drop into hidden columns; collapsed columns accept pointer drops (highlight vertical bar); pointer auto-scroll near edges; keyboard moves skip hidden columns and target visible columns in order.
- **Undo:** every drop creates one history entry; `Mod-Z` restores exact before bytes and returns the card to its previous column/index; selection returns to the card; toast shows Undo for 8 s.
- **Stale:** if snapshot becomes stale during drag, cancel drag, show banner, write nothing. If stale discovered on drop response, revert visual and require Reload.

### Keyboard move and navigation

| Context | Key | Behavior |
| --- | --- | --- |
| Card focused | `j`/`k` | Move selection down/up within column; at boundaries do not wrap |
| Card focused | `h`/`l` | Move selection to previous/next visible column, preserving as close an index as possible (clamped); scrolls minimally to reveal |
| Card focused | `Shift-H` / `Shift-L` | Move selected card to previous/next visible column: batch state change (or grouping field) + rank appended to bottom of destination column; focus follows card; toast with Undo |
| Card focused | `Shift-J` / `Shift-K` | Move card down/up one slot in current column via `node.set_rank`; focus follows card |
| Card focused | `Enter` / `Space` | Open full page / peek |
| Column header focused | `h`/`l` | Focus previous/next column header |
| Column header focused | `Enter` or `Space` | Toggle collapse of column |
| Column header focused | — | Not used; `a` adds card to this column (`c` composer prefilled state/group) |
| Anywhere in board | `Mod-B` | Toggle back to list layout preserving query and selection |

Moving to a hidden column via `Shift-H/L` skips it (never moves into a hidden state); use state picker `s` to set any declared state explicitly. If no previous/next visible column exists, key is a no-op with screen-reader announcement "No column to the left/right". Keyboard moves are blocked while stale/read-only with explanation. Reordering within a column is disabled when ordering is not Manual (Shift-J/K no-op with announcement "Ordering is Priority; set Manual in Display options"); moving across columns still allowed: in non-manual ordering, `Shift-H/L` writes only the state/group field and drop uses no rank; column sort follows ordering.

### Keyboard reachability of drag-only actions

All drag results have keyboard equivalents: reorder = `Shift-J/K`; cross-column move = `Shift-H/L`; cross-group drop = `Shift-H/L` or field picker; create in column = focus header `a`/click `+`; hide/show columns = Display options; limits = Display options. Pointer drag never exposes an action unavailable from keyboard.

### Empty, loading, error, stale states

- Empty board (no matching tasks): single empty panel across content: "No tasks match this board" with Clear filters/Capture; columns still render when `show_empty` on with zero counts, otherwise hide all columns and show the panel.
- Single empty column when show_empty on: header, count 0, muted drop hint "Drop tasks here"; `a` creates a task prefilled with that column's state/group value (disabled only when the grouping field is derived and not settable directly; Waiting is a settable state).
- Loading: skeleton columns and cards; keyboard disabled.
- Error moving card: revert + inline alert near column; server message shown; stale errors require Reload.
- Stale banner disables drag/keyboard moves and dims card affordances; existing scroll and peek still work.
- Read-only: board view and scroll work; drag handles hidden; keys announce read-only.

### Edge cases

- Dropping a card onto itself/no-op position: no request, no history entry.
- Dropping between two cards with identical ranks: tie broken by path/byte_start; generate rank strictly between the resolved neighbor keys; if no distinct rank can be generated within 64 chars, invoke the rank normalization batch (rewrite ranks in that column only) then apply the move; if normalization is refused by stale revision, revert.
- Multi-select drag: not supported in v1; if selection is non-empty and user drags an unselected card, keep selection and move only the dragged card; if the dragged card is part of a multi-card selection, show "Single-card move only" and cancel the drag. Keyboard move with multi-selection: `Shift-H/L` moves all selected cards to the adjacent column in one previewable batch; `Shift-J/K` reorder is disabled for multi-selection.
- Column keyword `NO STATE` for tasks lacking a state (should not exist for typed tasks) appears only when items without state are in the filtered set; dropping onto it is refused.
- **Terminal keyword order:** declaration order governs; completion via drop to any terminal keyword uses `node.complete` only for the canonical DONE keyword; dragging to another terminal custom keyword uses `node.set_workflow_state` directly.
- Repeating task dropped into DONE advances and leaves DONE, toast explains and offers Undo; dropping into CANCELLED sets terminal without advance.
- Card with description huge -> not rendered on card; only metadata.
- Below 900 px viewport: columns horizontally scroll as now; column width remains 272; no card collapse; keyboard navigation works; sidebar drawer overlay doesn't change board state.
- Undo after cross-column drop restores both keyword and rank in original order; if another card changed rank in between, stale-history refusal applies (file revision mismatch), never overwrites.

### Required API / commands and Org-file effects

| Action | Command(s) | Org effect |
| --- | --- | --- |
| Reorder within column | `node.set_rank` | `:EXP_RANK:` property insert/replace on moved task only |
| Move to state column | `node.set_workflow_state` + `node.set_rank` (manual ordering only) in batch | Keyword replacement; optional `EXP_RANK`; LOGBOOK/CLOSED if terminal via complete/cancel path |
| Complete via terminal drop | `node.complete` (or cancel state command) + rank | Keyword → DONE, CLOSED, LOGBOOK, repeater advance |
| Move to priority column | `node.set_priority` (+rank) | Priority cookie replace/remove |
| Move to label column | `node.set_tags` (+rank) | Add tag suffix |
| Move to project column | project move command (`node.set_parent`/`node.move`) + rank | Subtree move / journal; confirm before write |
| Normalize ranks | `batch.preview` + `batch.apply` (`node.set_rank` per task) | Rewrites only `EXP_RANK` values in the affected column |
| Column visibility/limits/collapse/width | `local.views.set_override` | None |
| Undo | history undo | Exact before bytes restore when revisions match |

Evaluation: board uses shared evaluator `Board` output (columns, item order). Column order from `#+TODO` declarations; appends `NO STATE` only when present (existing `evaluate_view` behavior). Device overrides keyed by vault + view id.

### Single-user, local-first adaptation

- WIP limits are personal focus aids, not team enforcement; soft by default.
- No assignee swimlanes, team workflow configuration UI, card cover images, or guest avatars. Workflow columns are read from Org `#+TODO`; there is no separate workflow setting to drift from the files.
- Everything works offline from the browser when the local service runs; no remote drag libraries or assets (implementation in bundled JS with pointer events; no third-party CDN).

### Tickets, entities and gaps

- Implemented: board layout evaluation with standard 4 categories and custom declared keyword columns; rank-based ordering; empty columns; no-state column; horizontal scroll is implemented in the existing preview (tabs only).
- Gaps: target exact-keyword columns with hidden defaults; drag/drop; keyboard moves; WIP limits; column collapse/resize; group-field drops; complete-on-drop; rank normalization; batch API; multi-select move; state wording migration from `INBOX`; `VIEW-2`, `VIEW-7`.
- Tickets: `VIEW-2`, `VIEW-7` (verify move updates outline + clean reindex), `VIEW-8`, `VIM-4`, `CORE-3`, `SYNC-2`, `IDX-8`, `FRONT-2`.

### Acceptance criteria

- **AC-F9-1** In the target Board, columns equal the card's file-declared workflow keywords in declared order; standard sequence yields INBOX, TODO, NEXT, ACTIVE, WAITING, SOMEDAY, DONE, CANCELLED; INBOX and CANCELLED are hidden by default with a hidden-count note and can be shown from Display options.
- **AC-F9-2** Custom `#+TODO` workflows render their declared columns including empty ones and terminal keywords in declared order; a drop into a keyword not declared in the card's file is refused with that file's valid keywords and zero writes.
- **AC-F9-3** Dragging a card within a column writes exactly one `EXP_RANK` property and the card lands at the drop index; other cards' bytes are unchanged.
- **AC-F9-4** Dragging a card from TODO to ACTIVE writes keyword `ACTIVE` and a destination rank in one batch; Undo restores exact bytes and previous index; a stale snapshot writes nothing and reverts the visual move.
- **AC-F9-5** `Shift-L`/`Shift-H` performs the same column move as drag with focus following the card; `Shift-J`/`Shift-K` performs the same reorder as drag; all are keyboard-only and announced by screen reader label updates.
- **AC-F9-6** Soft WIP limit shows `count/limit`, warns when exceeded, and allows drops; strict WIP limit blocks drops into a full column with the toast and writes nothing; limits live only in device storage.
- **AC-F9-7** Dropping a repeating task into DONE uses repeat-aware completion, advances its date, keeps its ID, logs the completion and leaves the card outside DONE with an explanatory toast; dropping into CANCELLED does not advance the repeater.
- **AC-F9-8** Dropping a card into a Priority column sets/clears only the priority cookie (+rank); into a Label column adds the tag; into a Project column in another file requires confirmation and uses the move command with journal.
- **AC-F9-9** Ranks between neighbors are generated in bytewise order; an exhausted gap triggers a previewable normalization limited to that column; a stale revision during normalization reverts.
- **AC-F9-10** Card anatomy renders only enabled display properties and always shows ID/key and title; blocked, deadline urgency, effort and sub-task progress each have icon/text beyond color.
- **AC-F9-11** Grouping None shows one column and disables state drops; `s` still changes state; sub-grouping control is hidden with its reason.
- **AC-F9-12** Empty, loading, error, stale and read-only states match §7.9; drag handles disappear and shortcuts announce read-only when the vault is read-only.

---
## 7.10 F10 — Timeline / Roadmap

### Purpose

A project-level time planner: projects as horizontal bars from planned start to target date, with milestones, dependencies, progress, health and grouping by goal or area. It answers "what is planned when, what depends on what, and what is at risk." Individual tasks are intentionally not placed on the timeline; they belong in lists, boards and calendars.

### Entry points

- Sidebar **Roadmap**, `g r`, `/roadmap`.
- Display options on the Projects list: Layout List | Timeline opens the same evaluator (`F5`).
- Project overview has no separate timeline engine; a "Show on roadmap" link navigates to the shared view centered on the project.
- Task-level "Open project timeline" from a milestone context.

### Data model (no new storage)

| Bar element | Source | Rules |
| --- | --- | --- |
| Project bar start | Project node `SCHEDULED` (date; date-time truncated to local date for layout with time shown in detail) | Absent start: open-ended left bar with a chevron marker; if neither date exists the project goes to the Unscheduled tray |
| Project bar end | Project node `DEADLINE` | Target date; overdue projects (target before snapshot today and not terminal) draw an overdue marker and "Xt overdue" text |
| Bar progress fill | Derived rollup of member tasks (same rule as F12: DONE / non-cancelled eligible, cancelled excluded) | Read-only; no percent stored in Org |
| Project state | Project workflow keyword if present, else "No status" | Terminal (`DONE`, `CANCELLED`) projects are muted and excluded from overdue warnings |
| Milestones | Child or linked `EXP_TYPE: milestone` nodes with `DEADLINE` (and optional `SCHEDULED`) | Drawn as diamonds on the project row at target date; in an expanded row as a sub-row |
| Dependencies | Project's `Depends on:` lines (and derived incoming `Blocks`) | Drawn as arrows from prerequisite bar end to dependent bar start; cycles diagnosed and shown as warning badges without arrows |
| Health | Latest project update health if updates schema approved; else "Not reported" | Never derived from completion percent alone |
| Grouping | Goal (`Contributes to:` links from projects) or Area (`Part of:`/containment), or None | Group headers sticky; unlinked group "No goal/area" last |

If a project has `DEADLINE` only, the bar is a single-day diamond-like bar at target with an open start marker. If `SCHEDULED` is after `DEADLINE`, render the bar truthfully from start to end in warning style and flag a diagnostic badge "Start after target"; never swap or hide.

### Wireframe (weeks zoom)

```text
┌ Roadmap · Projects                                [F Filter] [⇧V Display] [⌥V Save] ┐
│ Group: Goal ▾   Zoom: [ Day | Week | Month | Quarter ]   ◀ Today ▶                  │
├──────────────┬───────────────────────────────────────────────────────────────────────┤
│              │  Dec 22        Dec 29        Jan 5         Jan 12        Jan 19        │
│              │  Mon           Mon           Mon           Mon           Mon           │
│ ▾ Health     │                        ┆ today                                            │
│  ─────────── │                                                                           │
│  Half         │      ╭──────────────━●─────────╮  (60% done)                           │
│  marathon     │      │ Training plan                  ◆ 10k race  Jan 17                │
│  ACTIVE 60%  │      ╰───────────────────────────────╯  target Jan 19                   │
│  Website      │                ╭───────────────────────────╮  (35%, AT RISK)            │
│  ACTIVE 35%  │                │  ▲ depends on: none                                      │
│  AT RISK     │                │      ◆ Beta Jan 9                                  │
│              │                ╰───────────────────────────────╯ target Feb 01           │
│ ▾ Work       │                                                                           │
│  ─────────── │                                                                           │
│  Exponential │  ╭─────────────────────────────────╮   (42%)                           │
│  ACTIVE 42%  │  │   ◆ Schema  ◆ List view                                    │          │
│              │  ╰─────────────────────────────────╯ target Jan 31                     │
│              │                                                                           │
│ Unscheduled (1)                                                                      │
│  ▸ Learn ceramics                    [Schedule ▸]                                     │
├──────────────┴───────────────────────────────────────────────────────────────────────┤
│ j/k rows · h/l pan · [ / ] zoom · Shift-←/→ nudge by day · Enter open · Space peek    │
└───────────────────────────────────────────────────────────────────────────────────────┘
```

### Step-by-step interaction

1. Open Roadmap; initial viewport centers on today with the zoom last used on this device (default Week; 12-week window fit to width, minimum 12 px/day at Week zoom; Month/Quarter aggregate columns; Day shows individual days and time labels for timed items only as markers).
2. `j`/`k` move focus among project rows (and expanded milestone rows); focused row shows a left rail highlight; `Enter` opens the project overview; `Space` opens the project peek with summary, dates, health, progress, milestones, blockers and description (same sheet component as F3).
3. **Scroll/pan:** horizontal scroll with trackpad/mouse never changes selection. `h`/`l` pan one zoom step (day at Day, week at Week, month at Month/Quarter); `t` centers today. `[`/`]` zoom out/in preserving the focused date at viewport center. `gg`/`G` jump first/last row.
4. **Edit dates by drag:** dragging the middle of a bar moves both dates by the same whole-day delta preserving duration and wall-clock time components; dragging the right handle changes `DEADLINE`; dragging the left handle changes `SCHEDULED`. Clamp: start cannot pass target (dragging left handle past target clamps to target; resizing target before start clamps to start; moving the whole bar preserves duration). A ghost preview shows both dates while dragging. Drop sends one batch of `node.set_scheduled` / `node.set_deadline`; empty drops (no-op) send nothing. Undo restores bytes and position.
5. **Milestones:** if the project row is expanded (`l` on row or chevron), milestone sub-rows appear; draggable diamond changes the milestone's `DEADLINE` by whole days (preview + revision check). Collapsed project rows show diamonds directly on the bar.
6. **Dependencies:** arrows are read-only on the timeline; add/remove in project detail via relation picker (`Depends on:`). Dependency cycle diagnostics suppress arrows and show warning badges on involved projects.
7. **Unscheduled tray:** projects without `SCHEDULED` or `DEADLINE` list at the bottom; `Enter`/Space open them; "Schedule" opens the date picker (start/target) and places the bar after snapshot reload.
8. **Grouping and zoom:** Display options choose Grouping (None, Goal, Area) and Zoom (Day, Week, Month, Quarter); both are view options with URL persistence (transient) or saved in view. Group order: source order of goal/area nodes (vault path, byte_start), then "No goal/area".
9. **Keyboard date nudge:** with a project or milestone row focused, `Shift-Left`/`Shift-Right` moves the whole project window (or milestone target) one day earlier/later using the same batch and undo as drag; `Alt-Shift-Left/Right` changes target date only by one day (clamped). Announce new dates via live region.

### Empty, loading, error and stale states

- No projects: full-panel empty state "No projects yet" with actions "New project" and explanation that Timeline visualizes projects, not individual tasks.
- Projects exist but none dated: still render Unscheduled tray with hint "Add a start or target date to place a project on the timeline."
- Filter zero: "No projects match this filter" + Clear filters.
- Loading: skeleton axis and 3 bars; no dates rendered until snapshot.
- Error editing dates: ghost snaps back, alert states reason; stale → reload required.
- Malformed dependency/cycle: warning badges + expandable diagnostic listing the cycle; bar stays visible and editable for non-relation dates.
- Very long ranges (> 10 years across projects): virtualized date axis, viewport opens on today or nearest dated project; scrollbar thumb reflects full range.

### Edge cases

- Project terminal (DONE/CANCELLED): bar muted, progress full or as derived, overdue suppressed, still editable; no confirmation needed, but health shows terminal; changing dates on closed work is allowed and undoable.
- Project with `SCHEDULED` date-time: bar starts at date; time preserved if middle-dragged; date-only projects stay date-only after drag (never promote to date-time).
- Month/quarter boundaries and DST: day arithmetic uses local calendar dates (proleptic Gregorian), not UTC milliseconds; adding days across DST preserves local wall time; same rules as core recurrence.
- Milestone linked by `Part of:` but living in another file: still drawn on the project row; dragging edits its own file, revisions checked for that file.
- Goal/area group membership changes externally: snapshot reload moves the bar; selection follows project ID.
- Zoom extreme: dozens of projects overlap vertically only by row; bars never stack on the same row. Dependency arrows that would cross labels use curved routing; no text overlap required beyond truncation with tooltip.
- Empty/invalid `SCHEDULED`/`DEADLINE` text is unsupported syntax preserved in file; project listed as "Dates not understood" in Unscheduled tray with path:line, not silently plotted.

### Required API / commands and Org-file effects

| Action | Command | Org effect |
| --- | --- | --- |
| Move project window | Batch `node.set_scheduled` + `node.set_deadline` | Replace/insert both planning timestamps on project headline; date-only stays date-only; existing `CLOSED`/LOGBOOK untouched |
| Resize one edge | `node.set_scheduled` or `node.set_deadline` | One planning token replaced |
| Move milestone | `node.set_deadline` | Milestone planning line patched |
| Add/remove dependency | `relationship.add` / `relationship.remove` from project detail | `Depends on:` line on the dependent project |
| Grouping/zoom/expand | `local.views.set_override` | None |
| Undo | history undo | Restore before bytes |

Evaluation: projects from the shared evaluator; progress/milestone rollups computed by a shared core helper (same as F12) so Timeline, Projects list and Project overview agree. Timeline layout geometry is frontend-only.

### Single-user, local-first adaptation

- No team roadmaps, initiative-level enterprise views, shared timeline links, or stakeholders. Goals and Areas are the strategy layer.
- Dependencies are personal sequencing ("do this project before that one"), not cross-team blockers; same dependency semantics as tasks.
- Timeline needs only local dates from Org; works fully offline from the local service.

### Tickets, entities and gaps

- Implemented: project/milestone entity kinds, planning timestamps, `Depends on:` parsing, graph diagnostics, relation add, core planning dates.
- Gaps: project creation/editing UI; project progress rollup; timeline layout, zoom, drag/resize, dependency arrows; health updates; goal/area grouping; keyboard grid; batch date edits; `VIEW-6` explicitly requires calendar, timeline and dependency views; `VIEW-5` milestones/health.
- Tickets: `VIEW-6`, `VIEW-5`, `PLAN-1`, `PLAN-2`, `ROAM-1`, `PLAN-8` (future insights not required), `FRONT-2`.

### Acceptance criteria

- **AC-F10-1** Roadmap renders only project/milestone entities (plus goal/area group headers); no individual task rows appear; Undated projects appear in the Unscheduled tray and are absent from the axis.
- **AC-F10-2** Bar start equals project `SCHEDULED` date and bar end equals `DEADLINE` in the local calendar; a date-only project stays date-only after any drag; today is indicated by a line at the snapshot's local date.
- **AC-F10-3** Dragging the middle of a bar by N days shifts both dates by N days preserving duration and any time components; one batch update is sent; Undo restores exact bytes and the bar returns to its original position.
- **AC-F10-4** Dragging either edge updates only that date and clamps at the other date; Shift-Left/Right performs the same nudge as keyboard with live-region announcement and identical resulting bytes.
- **AC-F10-5** Dragging a milestone diamond changes only the milestone's `DEADLINE` in its own file; stale revision reverts and writes nothing.
- **AC-F10-6** Project dependency arrows connect prerequisite end to dependent start; a dependency cycle is diagnosed with warnings and no misleading arrow; adding a relation happens only through project detail with cycle validation.
- **AC-F10-7** Zoom Day/Week/Month/Quarter changes axis granularity without changing dates or selection; `[`/`]` zoom preserves the focused date; `t` centers today; trackpad horizontal scroll never changes selection.
- **AC-F10-8** Grouping by Goal or Area groups projects under source-ordered headers with unlinked projects last; toggling grouping preserves focused project if still visible.
- **AC-F10-9** Projects with start after target or unparseable dates show explicit warnings and are never silently reordered or rescheduled.
- **AC-F10-10** Loading, empty, filter-zero and stale states match §7.10; project progress and health on the timeline equal the values on the project overview for the same snapshot.

---

## 7.11 F11 — Calendar

### Purpose

A local calendar over Org planning data: scheduled work, deadlines, milestones and repeating tasks/habits. It is not a synced calendar service and stores no events; every entry is a projection of Org fields and every mutation edits those fields. Export to a local calendar file is `PLAN-11` and out of scope here.

### Entry points

- Sidebar **Calendar**, command palette "Go to calendar", `/calendar`.
- Date links from task detail (`Scheduled`, `Deadline` chips open picker; "Show in calendar" in picker).
- Calendar is a built-in view with `calendar_mode` month | week | agenda (default Month, device-local remember last used; changing mode is in URL as view option).

### Included entries and display options

| Entry | Source | Marker / placement | Default visible |
| --- | --- | --- | --- |
| Scheduled task | Active task node `SCHEDULED` | Calendar icon + `S` glyph, title; at time position in week view when date-time | Yes |
| Deadline task | Active task node `DEADLINE` | Flag icon + `D` glyph, title; urgency color for overdue/today/≤7d with text in day list | Yes |
| Habit / repeating task | `SCHEDULED`/`DEADLINE` with repeater (`+`, `++`, `.+`), `STYLE: habit` | Repeat glyph; shown at the base occurrence date only for `+`/`++`/`.+` until completed (future occurrences are not projected in v1); habit completion history shown as dots from LOGBOOK/scheduled completions | Yes |
| Milestone | `EXP_TYPE: milestone` `DEADLINE` (target) | Diamond + label; project name | Yes |
| Project window | Project `SCHEDULED`/`DEADLINE` | Optional multi-day bar; off by default | No |
| Cycle window | Cycle `SCHEDULED`/`DEADLINE` (after cycle schema) | Optional range bar; off by default | No |
| Closed/archived items | Terminal nodes with `CLOSED`, archived nodes | Never shown | Always hidden |

Display options toggles: Scheduled, Deadlines, Milestones, Habits/Repeaters, Project windows (default off), Cycle windows (pending), "Show completed tasks" default off. A task with both `SCHEDULED` and `DEADLINE` appears once on each date with distinct glyphs; if both fall on the same date, one item with both glyphs. Date-only deadlines occupy the whole day (all-day row); timed entries are ordered by local wall time; entries with equal time sort by title then stable ref.

### Wireframe — month view

```text
┌ Calendar · Month     December 2026     [ < ] [ Today ] [ > ]   [Month|Week|Agenda]  ⇧V ┐
│ Mon 23        Tue 24        Wed 25        Thu 26       Fri 27       Sat 28      Sun 29   │
├──────────────┬──────────────┬──────────────┬──────────────┬──────────────┬────────────┬──────────┤
│              │ ⚑ D TASK-18  │              │ ☑ S TASK-21  │ ◆ Milestone │            │          │
│              │   Renew domain│              │   Draft note │   Private   │            │          │
│              │ 09:00 S TASK-4│              │ 09:00 S Habit│   beta      │            │          │
│              │              │              │ ↻ Habit run  │             │            │          │
│              │              │              │ ⚑ Deadline   │             │            │          │
│              │              │              │   TASK-30    │             │            │          │
│  +2 more ▸   │              │              │              │             │            │          │
├──────────────┴──────────────┴──────────────┴──────────────┴──────────────┴────────────┴──────────┤
│ Mon 23: 2 entries (overdue TASK-9, TASK-12 deadline) ...                                           │
└────────────────────────────────────────────────────────────────────────────────────────────────────┘
```

Day cell layout: date number top-left (today highlighted with icon + text "Today" in accessibility label), up to 3 entry rows visible then "+N more" button/expand; cell is focusable as a day; entries are buttons with full title tooltip and state/priority badges.

### Step-by-step interaction

1. Open Calendar. Month view places focus on today's cell. Arrow keys `h/l` move day backward/forward; `j/k` move one week down/up; `[`/`]` previous/next month (month only) preserving day of month clamped to month length; `t` jumps to today. In Week view `j/k` move entry rows or hours; in Agenda view `j/k` move entries.
2. `Enter` on a day opens the day panel (right-side popover or expanded bottom list, width 320) listing all entries for that date with time, glyph, title, state, project, priority; `j/k` inside moves; `Enter` on entry opens task/milestone detail; `Space` peeks.
3. `c` while a day cell is focused opens the composer prefilled with `SCHEDULED: <that date>` (date-only) and, when invoked from a project/milestone context, that membership; `c` elsewhere opens normal composer (F1).
4. **Reschedule with pointer:** in Month and Week views, drag a single-date entry pill onto another day (or time slot in Week) to change its corresponding date: Scheduled pill writes `SCHEDULED`; Deadline pill writes `DEADLINE`; a combined pill drags both dates to the same target day. Ghost preview shows old → new date(s); confirmation is not required for single-date moves (undo toast); multi-day project window drag moves both project dates preserving duration (batch). Drop on same date is a no-op. Keyboard equivalent: `Shift-Left/Right` moves the focused entry's date by one day; for a task with both dates on the same pill, moves both; for separate pills, moves the focused pill's field only.
5. **Repeating tasks and habits:** dragging a recurring entry is disabled with tooltip "Repeating task — edit the series date in task detail" because moving one occurrence cannot be represented in Org without changing the repeater anchor. Keyboard nudge also disabled with the same announcement. Editing the date picker in task detail changes the base timestamp (and is previewed with the effect on the repeater); completion `x` from the day panel advances the repeater.
6. **Complete from day panel:** with a task entry focused, `x` toggles completion (same repeat-aware command as F3); a completed task disappears from the calendar (Show completed off) and selection moves to the next entry in the day panel; toast Undo.
7. **Pointer/scroll:** scrolling months (wheel/trackpad) does not change focused day or selection; explicit `[`/`]` or header arrows change month and move focus to the same day number clamped; day panel selection independent.
8. Week view: seven day columns, all-day row on top for date-only entries and multi-day project windows, hour grid 00:00–23:00 for timed entries (scroll to 08:00 initially or nearest timed entry; remember scroll per session); clicking/dragging timed entry changes date and preserves wall-clock time (a drop at an hour snaps to 30-minute increments only if the original had a time; date-only entries dropped in all-day row stay date-only). Agenda view: chronological flat list grouped by date from today forward 60 days plus an "Overdue" section pinned first; no drag in Agenda.

### Empty, loading, error and stale states

- No dated items in visible period: month grid still renders; inline message in content header "No scheduled items or deadlines this month." with "Capture a task (c)" (does not replace the grid).
- No tasks at all in vault: richer empty state "Nothing scheduled yet" with capture action and hint to set Scheduled or Deadline on tasks.
- Loading: grid skeleton without entries; no counts.
- Stale: grid readable labelled stale; drag/nudge/complete/composer submit disabled; banner.
- **Invalid date in snapshot:** core exposes only parsed planning values; unsupported timestamp text makes task absent from calendar and listed under a "Dates not understood" banner link (path:line), never guessed.
- Drop error: ghost reverts, alert; stale → reload.

### Edge cases

- Overdue deadline: appears on its due date (not moved to today) with overdue styling and text in day panel; an "Overdue" pinned section in Agenda lists all active overdue tasks regardless of visible month.
- Date-only deadline due through end of its day; at local midnight next day becomes overdue in day panel/agenda (snapshot `today` updates via revision poll).
- Task both scheduled and deadline on different days → two pills; moving Scheduled pill does not move Deadline; moving a combined pill when both were on the same day moves both by the same delta (preserves time components).
- Schedule date in the past: shown in its past cell, not auto-moved; Agenda excludes past scheduled except overdue deadlines.
- Week starts Monday (ISO) in v1; locale preference deferred; month name and weekday labels rendered from a fixed localizable list (no external library required).
- Month arithmetic clamps end-of-month (`Jan 31` + 1 month → `Feb 28/29`), matching core calendar math; DST does not shift all-day entries; timed entries keep wall-clock time.
- Habit with max bound `.+2d/4d`: base date shows on scheduled date; day panel shows habit status chip ("Due", "Overdue", "Done today") derived from core habit evaluation; not re-projected across all future days.
- Multiple entries exceed cell height: overflow "+N more" opens day panel scrolled to overflow start.
- Year boundary and leap day tested with 2028-02-29; `LocalDate` range clamped arithmetic per core (widened day arithmetic).
- Very large vault (thousands of dated tasks): month evaluation limited to visible period plus overdue agenda set; virtualized day panel.

### Required API / commands and Org-file effects

| Action | Command | Org effect |
| --- | --- | --- |
| Quick create from day | `node.create` (day prefill sets `SCHEDULED`, so the result is managed) | Insert task with `SCHEDULED` planning line for chosen date; state defaults to `TODO` accepted; document in composer footer |
| Reschedule pill | `node.set_scheduled` or `node.set_deadline` (batch for combined/project) | Replace timestamp date, preserving date-only/date-time kind and time unless drop into timed slot for timed entries |
| Complete/reopen | `node.complete` / `node.reopen` | Keyword, CLOSED, LOGBOOK, repeater advance |
| View mode, toggles, week start | `local.views.set_override` | None |

Evaluation helper: a proposed shared `calendar.range` evaluator in core/index (not frontend filtering) returns entries grouped by local date for a `[start, end]` range with type, task ref, time, status, urgency; keeps CLI and UI consistent. Uses planning/local-date semantics already in core.

### Single-user, local-first adaptation

- No calendar invitations, attendees, external calendar-service sync, or shared calendars. One device-local calendar over one vault.
- ICS export is `PLAN-11` (local file, deterministic IDs, explicit timezone); the view never uploads data.
- Calendar truth is entirely Org planning lines; deleting the device store loses only visible-mode preferences.

### Tickets, entities and gaps

- Implemented: planning date parsing/evaluation, recurrence/habit core, urgent derivations, `VIEW-6` dependency on `PLAN-2` and `ROAM-1`.
- Gaps: range evaluator, calendar grid, drag/nudge, day panel, quick create prefill, week/agenda layouts, habit markers, recurring drag explanation, ICS export (`PLAN-11`).
- Tickets: `VIEW-6`, `PLAN-1`, `PLAN-2`, `PLAN-3`, `PLAN-6` (quick date entry), `PLAN-11`, `IDX-8`, `FRONT-2`.

### Acceptance criteria

- **AC-F11-1** Month view places every active task `SCHEDULED` on its local calendar date, every `DEADLINE` on its due date, milestones on target dates, and hides terminal/archived items; a task with both dates on one day renders one combined pill.
- **AC-F11-2** Date-only deadlines are not shown overdue until the snapshot local date is after the deadline; date-time deadlines become overdue after the local time; overdue agenda section lists all active overdue tasks regardless of visible month.
- **AC-F11-3** Dragging a scheduled pill one day later sends one `node.set_scheduled` changing only the date, preserving date-only/date-time kind and time; dragging a combined pill moves both dates in one batch; Undo restores exact bytes.
- **AC-F11-4** `Shift-Left/Right` nudge produces identical bytes to drag and announces the new date; moving a pill to the same date sends no request.
- **AC-F11-5** Dragging or nudging a repeating task is disabled with the series explanation and writes nothing; completing it from the day panel uses repeat-aware completion and advances its date according to the repeater.
- **AC-F11-6** `c` on a focused day opens the composer with `SCHEDULED` prefilled to that day (date-only), state `TODO`, and creates a managed task with exactly that planning line.
- **AC-F11-7** Month navigation clamps day-of-month arithmetic (Jan 31 → Feb 28/29); `t` returns to today; scrolling never changes focused day or selection.
- **AC-F11-8** Week view places timed entries at local wall-clock positions, keeps all-day entries in the all-day row, and never shifts entries across DST boundaries; Agenda view groups from today forward 60 days with Overdue first and has no drag.
- **AC-F11-9** Display toggles control visibility of each entry type; project windows and cycle windows are off by default; toggles and last mode persist device-locally and never write Org.
- **AC-F11-10** Stale snapshot disables drags, nudges and completion; reload restores selection by task ID; invalid timestamp forms are reported with path:line instead of plotted.

---

## 7.12 F12 — Project overview, goals/areas and milestones

### Purpose

Give each project a home: why it exists, what state it is in, how far along it is, which milestones mark progress, what blocks it, which notes and updates belong to it, and its task list. Goals and Areas provide the strategy layer above projects (the single-user replacement for initiatives). Milestones checkpoint projects. No teams, leads, members or stakeholders exist.

### Entity rules

- **Project:** node with `EXP_TYPE: project`, stable UUIDv7 `ID`, optional `EXP_KEY`, optional workflow keyword treated as project status (`TODO` Planned, `NEXT`/`ACTIVE` In progress, `WAITING` Paused, `SOMEDAY` Backlog/Idea, `DONE` Completed, `CANCELLED` Cancelled; no keyword = No status). Workflow keywords are optional for projects; removing a project's keyword is allowed and sets "No status" (unlike tasks which require a state).
- **Area:** ongoing responsibility (`EXP_TYPE: area`), e.g., "Health". Projects belong to an area by outline containment (project file/subtree under area) or `Part of: [[id:<area>]]`.
- **Goal:** desired outcome (`EXP_TYPE: goal`), e.g., "Run a half marathon". Projects, tasks and milestones contribute via `Contributes to: [[id:<goal>]]`; a goal may also contain projects by outline.
- **Milestone:** `EXP_TYPE: milestone`, child of a project subtree or linked to it via `Part of: [[id:<project>]]` (one project only; a second parent is diagnosed). Target date is `DEADLINE`; optional start `SCHEDULED`; description is body; order by `EXP_RANK` ascending then source position.
- **Membership set for a project rollup:** all task nodes (kind `task`, any non-archived state except CANCELLED counted as eligible; INBOX tasks count as open if they somehow live inside a project) that are (a) outline descendants of the project node, (b) in the same file when the project itself is the file node (all top-level tasks), or (c) anywhere with `Part of: [[id:<project>]]`. Deduplicate by node identity. Tasks explicitly linked via `Contributes to:` a goal but not in a project never appear in project rollups.

### Projects list (`/projects`)

```text
┌ Projects                                     [F Filter] [⇧V Display] [＋ New project] ┐
│ [ List | Timeline ]                                                                   │
├───────────────────────────────────────────────────────────────────────────────────────┤
│ ▾ Health                                                                              │
│   Half marathon      ACTIVE   ● On track     60%  ████████░░░░  Target Jan 19  ⚠ 1    │
│ ▾ Work                                                                                │
│   Exponential        ACTIVE   ● At risk      42%  █████░░░░░░░  Target Jan 31          │
│   Website refresh    SOMEDAY  ○ Not reported  0%  ░░░░░░░░░░░░  No target              │
│ ▾ No area                                                                             │
│   Learn ceramics     ACTIVE   ○ Not reported  —   (no tasks)     Target Mar 02          │
└───────────────────────────────────────────────────────────────────────────────────────┘
```

Row anatomy: title, status keyword badge, health chip (icon + text: On track/At risk/Off track/Not reported), progress bar + percent (or `—` if no eligible tasks), target date with overdue warning, open-blocker count, optional milestone count. Grouping default Area (after core grouping supports it; interim None sorted by path/byte_start title). Health comes only from the latest update record (F4); otherwise "Not reported". Derived warning icon (overdue, no next action) is separate from health, with text tooltip.

### Project overview page (`/projects/:id`)

Tabs: **Overview** (default), **Issues**, **Updates**, **Docs**. A right-hand **project details** sidebar (width 300, toggle `Mod-I`, device-local open state) is visible on all tabs on wide screens and contains properties; on narrow screens it moves below the active tab content.

```text
┌ ← Projects / Exponential        [Search tasks in project  /] [⋯]                      ┐
│ Exponential                                         ACTIVE  ● At risk  ██████░░░░ 42%  │
│ [ Overview ] [ Issues 38 ] [ Updates 4 ] [ Docs 2 ]                                   │
├───────────────────────────────────────────────────┬───────────────────────────────────┤
│ Brief                                             │ Status     [ ACTIVE ▾ ]            │
│ Personal project manager in plain Org files.      │ Health     ● At risk (latest)      │
│                                                   │ Priority   [ High ▾ ]              │
│ Description                       [Edit  i]       │ Area       [ Work ▾ ]              │
│ A single-user, local-first ... (Org text rendered │ Goal       [ Life admin ▾ ]        │
│ verbatim, checkboxes clickable).                  │ Labels     [#exponential]          │
│                                                   │ Start      [ Nov 01 ]              │
│ Milestones                           [＋ Add]      │ Target     [ Jan 31 ]  (2d overdue)│
│ ◆ Private beta      Jan 09   35%  ███░░░  done    │ Progress   42%  12/28 tasks        │
│ ◆ List view ready   Jan 20   10%  ░░░░░░           │ Blockers   1 open (TASK-41)        │
│                                                   │ Milestones 2                       │
│ Progress                                          │ Source     projects/exponential.org│
│ 12 done · 14 open · 2 cancelled     42%           │ ID         019b3f00-…               │
│                                                   │ ─────────────────────────────────  │
│ Recent updates                                    │ Linked docs 2  · Add doc          │
│  Dec 20  ● At risk — Waiting on copy review…      │ [Edit project] [Archive] [Delete] │
│  Dec 13  ● On track — …                           │                                   │
└───────────────────────────────────────────────────┴───────────────────────────────────┘
```

- **Header:** breadcrumb, title (click/`e` to edit inline), status picker, health chip, progress bar+percent; overflow contains Copy link, Archive, Delete, Move project…. `Mod-I` toggles project details sidebar.
- **Overview tab content order:** (1) Brief (first paragraph of the project description; if body is empty, shows "Add a brief"; no new schema property); (2) Description (body with checklists, links, Org verbatim; editing edits body); (3) Milestones list; (4) Progress breakdown; (5) Recent updates; (6) Linked docs preview.
- **Milestones section:** each milestone row shows reorder handle, diamond, title, target date, description excerpt, progress `done/eligible` and bar, overdue/at-risk marker; `Enter` or click opens milestone editor panel/pop-up with Title (edits milestone headline), Target date picker (`DEADLINE`), Start (optional `SCHEDULED`), Description (body edit), Delete milestone (confirm: deleting a milestone leaves dangling `Part of:` links on tasks, diagnosed as unresolved; confirmation states "N tasks reference this milestone; their links will become unresolved unless removed first" with option "Remove those links in the same batch" default on). `Shift-J/K` reorders focused milestone via `EXP_RANK`; `+ Add` creates milestone child as last child of project with title, optional target date; `Shift-M` on a task assigns/moves milestone via `Part of:` line replacement (remove old milestone `Part of:` then add new, one batch).
- **Progress breakdown:** eligible = non-cancelled tasks in membership set; show done count, open count, cancelled count (excluded), by-state mini-list (counts from evaluator); toggle "By tasks | By effort": by effort enabled only when every eligible task has `:EFFORT:`; otherwise control disabled with "N tasks without estimate"; when enabled show completed effort / total effort and note excluded none. Progress percent = round(done/eligible*100) with 0 when eligible 0 displayed as `—` (not 0%). No historical chart (no snapshots stored; `PLAN-8` future). Blockers count = open tasks in membership set with unfinished/unresolved `Depends on:` prerequisites or state `WAITING`, shown with list link.
- **Updates tab:** chronological newest-first list of update records; "New update" opens composer (F4); each update editable/deletable (pending schema decision: tab disabled with explanation until storage approved; health chip reads "Not reported"). Latest update health feeds header chip and project list.
- **Docs tab:** notes linked to the project by containment or `Part of:`; "New doc" creates note node (`EXP_TYPE: note`) as child of project or in configured notes file with `Part of:` line; list rows title, source path and excerpt (no fabricated updated timestamp); opens `/notes/:id` (F14).
- **Issues tab:** embedded list of membership set using F8 list component, default query `kind:task archived:false` scoped to project tasks; layout toggle List|Board; default grouping State, ordering priority; `c` creates a task in this project/milestone context; Add existing task via `Shift-P` on selected tasks elsewhere or "Add tasks" picker here adding `Part of:` project membership only when the task is outside the project file (cross-file linking semantics). Selection toolbar F16. Custom project views (`VIEW-6`-style "new view" tabs) are deferred in v1 (listed as gap; not required for first implementation).
- **Creation flow (`＋ New project` / palette "New project"):** composer modal fields Title (required), Area (optional picker), Goal (optional picker; writing `Contributes to:`), Status (optional keyword; default "No status" — picker allows none), Priority (none), Labels, Start (`SCHEDULED`), Target (`DEADLINE`), Description/body (optional brief), Template (F17 project template). Target file/placement: chosen Area's file if area is file node or area subtree file; otherwise configured `projects_file` device-local default `projects.org` (creating a new project file requires a workflow declaration; create `projects.org` with a standard `#+TODO` header plus a top-level project node, confirmed by preview). Preview exact diff; submit `node.create` with `EXP_TYPE: project`. If created from a template, create project, milestones, and template tasks in one batch with fresh UUIDv7 IDs.
- **Status change / health:** project status picker uses declared keywords (optional) and writes keyword only; health is never editable directly — only through a new update. Archive project uses `:ARCHIVE:` tag; children inherit archive; confirmation counts descendants. Delete project shows subtree/children count, cross-file linked tasks referenced by `Part of:` that would become unresolved, and requires confirmation; undo if history available.

### Goals and Areas (`/goals`, `/areas`)

- **Goals list:** rows with title, status keyword optional, latest health, progress (eligible descendant/linked projects' task rollup deduplicated: union of project membership sets for projects contributing to the goal plus tasks directly `Contributes to:` the goal), target date (`DEADLINE`), count of contributing projects. Goal detail page mirrors project overview minus milestone-specific actions: brief/description, progress from contributing projects, contributing projects list, updates tab, docs tab, linked tasks. Create goal (`node.create`, `EXP_TYPE: goal`) with title, parent area optional (`Part of:` or containment), status, priority, labels, dates, description.
- **Areas list:** rows with title, count of projects, aggregate progress (union of member project tasks), health from latest area update (optional), description; area detail lists projects and notes under area; create area similarly (`EXP_TYPE: area`); areas are long-running and normally have no target date/status.
- **Links:** project → goal `Contributes to:`; goal → area containment or `Part of:`; task → goal `Contributes to:`; task → milestone `Part of:`. Removing a link edits only the origin line. Cycles are linked per F13 when approved.

### Empty, loading, error and stale states

- No projects: empty state with "New project" and short explanation that a project groups tasks around one outcome.
- Project with zero tasks: progress `—` ("No tasks yet"), Progress section shows "Add tasks in the Issues tab"; Issues tab empty state "No tasks in this project" + "New task (c)".
- Project not found / duplicate ID: error page listing matching locations or "Project not found"; no partial rendering.
- Malformed membership links (`Part of:` missing/ambiguous/cyclic to multiple projects): show warning chip on affected tasks and a diagnostics list in Issues tab; rollup excludes ambiguous tasks and states count excluded ("N tasks with unresolved project links").
- Milestone not linked to any project or linked to multiple: warned in milestone section; unattached milestone listed under "Unlinked milestones" in the project picker only if linked; never silently assigned.
- Stale snapshot: all editable fields/composers disabled; reading allowed; reload preserves active tab and selection.
- Updates tab disabled with explicit notice until schema decision; Health shows "Not reported".
- Long descriptions/notes render with collapsed 24-line preview and Show more in overview; full text in edit mode.

### Edge cases

- Project is a file node vs headline: both supported; if file node, membership includes all top-level task headlines in the file; file-level notes in Outline do not become tasks; moving the project file is a vault-level operation outside the UI (`exp`/filesystem), source path updates after reload.
- Project with keyword after `|` (terminal): status Completed/Cancelled; overdue chips suppressed; progress still computed; terminal projects excluded from active Focus/My work but remain on Roadmap muted.
- Task linked to a project via `Part of:` while also physically inside another project: membership rule includes it in both project sets (duplicate across projects is semantically allowed via `Part of:` as additional membership), each project counts it once; UI shows a notice on the task "Part of multiple projects". Not an error.
- Milestone assigned to task in a different project: milestone picker restricted to current project's milestones, so UI never creates cross-project assignment; existing cross-project `Part of:` link is shown with warning in task detail and excluded from the project's milestone rollup until fixed.
- Goal/area cycles: `Contributes to:` graph cycles diagnosed and refused on add; rollup still terminates via visited set.
- Progress changes when a task is archived: archived tasks excluded from rollups (kind task archived:false membership), so archiving all open tasks can raise percent; progress section shows "N archived excluded" count.
- Cancelling a task removes it from both numerator and denominator, so 1/2 done + 1 cancelled becomes 1/1 = 100%; never show 1/3 or count cancelled as undelivered.
- Deleting a project with cross-file linked tasks: confirmation lists files/tasks whose `Part of:` would dangle; default action removes those links in the same batch; if any file stale, nothing is written.
- Template project creation partially invalid (missing template tag): no project created; missing references listed.
- Health "At risk" does not automatically change status; status picker and health update are independent and both visible.

### Required API / commands and Org-file effects

| Action | Command | Org effect |
| --- | --- | --- |
| Create project/goal/area/milestone | `node.create` (extended entity_type, state optional, planning, body, parent/placement, labels, priority) | Insert managed node with UUIDv7, `EXP_TYPE`, optional keyword, planning line, drawer, body, `Part of:`/`Contributes to:` lines |
| Edit fields | `node.edit_title`, `node.set_workflow_state` (project optional-state rules), `node.set_priority`, `node.set_tags`, `node.set_scheduled`, `node.set_deadline`, `node.set_effort`, `node.set_energy` | Targeted span/property patches |
| Milestone assign | `node.set_milestone` / `relationship.add`/`remove` (`Part of:`) | Add/remove/replace `Part of:` line on task |
| Milestone reorder | `node.set_rank` | `EXP_RANK` on milestone |
| Link goal/area | `relationship.add`/`remove` (`Contributes to:`, `Part of:`) | One labelled line on origin |
| Project move | `node.move` / `node.set_parent` (same/cross file) | Subtree move with journal for cross-file |
| Archive/delete | `node.archive`, `node.delete` (with linked-reference cleanup batch option) | `:ARCHIVE:` tag; delete subtree plus selected cleanup `Part of:` lines on linked tasks |
| Update publish | Proposed `project.add_update` / generic node commands | Child update note per F4 (schema decision) |
| New doc | `node.create` `EXP_TYPE: note` | Note node under project or notes file |

Claims:
- `Contributes to:` relationship label is in schema examples and may not yet be supported by `relationship.add` validation; extend relationship labels to accept it (gap).
- Project status optional keyword removal: `node.set_workflow_state` needs an explicit "clear state" operation valid only for non-task typed nodes (gap; core currently treats state edits via workflow states).
- Shared rollup helper in core (`rollup.progress`, membership resolution, milestone grouping) to be used by project page, projects list, roadmap, goals/areas and CLI `exp summary` so numbers agree everywhere.

### Single-user, local-first adaptation

- No project lead, members, teams, visibility, initiatives-with-enterprise-views, stakeholder updates, chat channels, or project IDs like `P-TEAM-123`; project identity is Org ID (`EXP_KEY` optional display).
- Brief, description, milestones and docs are all editable offline in Org; updates/health are local records in Org once approved; no broadcast or digest email.
- "Project health" is a personal reflection aid from dated updates plus derived overdue/blocker warnings; it never requires a second person to report.

### Tickets, entities and gaps

- Implemented: entity kinds area/goal/project/epic/milestone/note; planning/priority/tags/effort/energy; relationship parsing (Depends on/Related to/Duplicate of/Contributes to/Part of); `exp summary` read command; graph diagnostics; file-vs-headline layouts documented.
- Gaps: project/goal/area/milestone CRUD UI and commands; optional-state clearing for non-task nodes; grouping by project/goal/area; rollup helper; health/updates schema; docs linking and editor; project templates; move/delete cleanup batches; custom project views; `PLAN-5` (neglected goals, overdue commitments, projects without next action) surfaces derived warnings not yet.
- Tickets: `VIEW-5` (milestones, goals, planning cycles, project health), `VIEW-6`, `VIEW-13`, `PLAN-5`, `PLAN-8` (future insights), `ROAM-7` (briefs/notes/checklists; ROAM-2 for related notes), `VIEW-3`, `FRONT-2`.

### Acceptance criteria

- **AC-F12-1** Creating a project inserts one managed `EXP_TYPE: project` node with UUIDv7 in the chosen area's file or configured projects file after a diff preview; cancel leaves bytes unchanged.
- **AC-F12-2** Project rollup membership equals outline descendants + project-file top-level tasks (file-node projects) + `Part of:` links, deduplicated; progress = DONE / non-cancelled eligible; 1 DONE + 1 CANCELLED shows 100% with "1 cancelled"; zero eligible shows `—`.
- **AC-F12-3** Effort-weighted progress is available only when all eligible tasks have `EFFORT`; otherwise disabled with the count of unestimated tasks and never silently mixes weighted/unweighted values.
- **AC-F12-4** Milestones list orders by `EXP_RANK` then source position; `Shift-J/K` reorders with one rank write; adding/assigning a milestone writes exactly one `Part of:` line and removing old assignment deletes the old line in the same batch.
- **AC-F12-5** `Shift-J/K`/picker milestone assignment works from task detail (F3) and from project Issues tab; target-date picker writes only the milestone's `DEADLINE`; deleting a milestone with linked tasks confirms and removes the selected `Part of:` lines atomically.
- **AC-F12-6** Health chip shows "Not reported" until an update exists; with update storage approved, latest update health appears on project page, project list and roadmap; editing project status never changes health.
- **AC-F12-7** Issues tab lists project tasks with F8 semantics and `c` creates a new task in project context; "Add tasks" adds `Part of:` membership only for cross-file tasks, not duplicates of containment.
- **AC-F12-8** Goal and Area detail rollups deduplicate tasks across contributing projects and direct links; cycles in `Contributes to:` are refused with path; archived tasks are excluded with a count shown.
- **AC-F12-9** Deleting a project with cross-file linked tasks lists affected tasks and writes the project deletion plus selected dangling-link removals atomically; any stale revision writes nothing.
- **AC-F12-10** Goal/area/project/milestone pages follow empty/loading/error/stale states; unresolved links or duplicate IDs render diagnostics with path:line and never crash rollups.
- **AC-F12-11** A project created from a template creates project, milestones and template tasks in one batch with fresh UUIDv7 IDs and zero partial writes on failure.

---

## 7.13 F13 — Cycle and review view

### Purpose

A repeating planning period (commonly a week or two) that limits work-in-progress to a chosen scope and gives the user a structured review: what was completed, what carried over, what to drop, and what to pull next. The benchmark product scopes cycles per team and auto-creates them; single-user Exponential replaces that with one personal cadence and explicit membership.

### 7.13.1 Storage decision (must be approved before membership ships)

**Recommended option A — explicit cycle entity and existing `Part of:` membership (needs schema increment):**

- Add one entity kind `cycle` to `EXP_TYPE` permitted values. Cycle node fields: `:EXP_TYPE: cycle`, `:ID: <uuidv7>`, optional `:EXP_KEY:`, headline title (e.g., `2026-W52`), `SCHEDULED: <start>` (period start), `DEADLINE: <end>` (period end; date-only), optional workflow keyword to mark lifecycle (`ACTIVE` current/open; terminal when closed; absence = planned), body for a short focus note/description. Cycles live in a dedicated file such as `cycles.org` (or a headline under a configured planning file) and are discovered like any managed node.
- Task membership: existing relationship line `Part of: [[id:<cycle-id>][<cycle title>]]` in the task body. No new task property needed.
- Rollups/reviews derive membership from `Part of:` cycle links; closing a cycle sets its keyword terminal or adds `CLOSED:` via lifecycle command; all cycle state recovers from Org files alone.
- Why: one new enum value, reuses planning lines and relationships, visible and editable in external editor, no hidden device state, allows multiple overlapping periods if desired (e.g., weekly review + monthly theme), and old readers that do not recognize `cycle` simply skip it (schema already specifies unknown `EXP_TYPE` values do not match positive `kind:` filters). Requires schema doc update, core `EntityKind::Cycle`, parser/index support, `kind:cycle` query, grouping by cycle, cycle label resolution and `Part of:` target validation.

**Alternative option B — device-local cadence with derived windows (no Org change; interim only):**

- A device-local cycle definition `{label, start, end, cadence}` and device-local task membership list. Cycles and membership do NOT sync and are lost if the device store is deleted; deleting the index and reading files on another device cannot recover cycle plans. Use only as a clearly badged "This device only" interim if cycle planning is needed before schema approval; never present it as authoritative. The cycle picker in F1/F3 can then show "Cycle is device-local (not in Org)" and views warn that other clients will not see membership.

Until the decision (option A) lands, cycle controls are disabled everywhere with "Cycle storage not decided" (per F1/F3), and `/cycles` renders an explanatory empty page describing the pending decision; no fake cycles are seeded.

### Cycle lifecycle (option A)

| Aspect | Rule |
| --- | --- |
| Planning/creation | `node.create` `EXP_TYPE: cycle`, title required (default suggestion `<year>-W<ISO week>` for weekly cadence, editable), start and end dates required (date-only; end ≥ start; default next Monday–Sunday for weekly cadence using snapshot today), optional focus note body, state `TODO`/planned or no state. Stored in `cycles.org` (created with standard header after confirmation) or selected planning file |
| Current cycle | Cycle whose `[SCHEDULED, DEADLINE]` contains snapshot local `today` and is not terminal. At most one current cycle is assumed but not enforced; if several overlap, `/cycles` shows a chooser "Overlapping cycles" |
| Upcoming | Start date > today and not terminal; hidden by default in cycle picker except "Add to cycle" future choices |
| Past / closed | Deadline < today or terminal keyword; review available; excluded from default picker |
| Membership | Task's `Part of:` line references the cycle ID. A task may belong to at most one cycle in v1; adding to another cycle replaces the existing `Part of:` cycle line only (other `Part of:` lines for milestones/projects remain). UI validates and shows both edits in preview |
| Removing | Deleting the `Part of:` line from the task; task returns to unscheduled planning pool (Backlog/All tasks) |
| Closing | Review action "Close cycle" sets the cycle node's workflow keyword to terminal `DONE` (via `node.complete` with explicit time, but a cycle is not a task; reuse `node.set_workflow_state` to terminal; closure adds `CLOSED:`/LOGBOOK per lifecycle rules for state-bearing nodes) — or leaves dates to expire naturally. Closing never changes member task states |
| Carryover | Explicit review batch: move unfinished member tasks' cycle `Part of:` link to the next cycle, remove it (back to backlog), or keep them in the closing cycle (no write) |
| Next cycle | Created manually or via "Create next cycle" defaulting to the day after current end + same cadence length; not auto-created silently |

### Cycles list (`/cycles`)

```text
┌ Cycles                                          [F Filter] [⇧V Display] [＋ New cycle] ┐
│ ▾ Current                                                                             │
│   2026-W52   Dec 21 – Dec 27   ACTIVE   6/11 done  54%  █████░░░░░  2 carried · 1 over  │
│ ▾ Upcoming                                                                            │
│   2027-W01   Dec 28 – Jan 03   TODO     0/0                                               │
│ ▾ Past                                                                                │
│   2026-W51   Dec 14 – Dec 20   DONE     8/10 done  80%  2 unfinished → Review            │
└───────────────────────────────────────────────────────────────────────────────────────┘
```

Row anatomy: title, date range, state, progress (`done/eligible` excluding cancelled), progress bar, overdue count, carried-over/open count, "Review" action for past cycles or current cycle's "Review now". Empty: "No cycles yet" + "New cycle"; if option A not approved, show the storage-decision explanation instead.

### Cycle view (`/cycles/:id`)

```text
┌ ← Cycles / 2026-W52            ACTIVE   Dec 21 – Dec 27 (day 4 of 7)   [Review cycle…]   ┐
│ Scope: 11 tasks · 14:30 estimated · j/k · Enter · Space · s state · Shift-P remove       │
├──────────────────────────────────────────────────────────────────────────────────────────┤
│ ▾ NEXT (3)                                                                                 │
│   TASK-21  Draft launch note            1:30   Due Dec 24                                  │
│ ▾ ACTIVE (3)                                                                               │
│   TASK-18  Renew domain registration    0:30   Overdue 2d                                 │
│   TASK-24  Review checklist             —                                          ⚑ blocked │
│ ▾ DONE (5)                                                                                 │
│   TASK-12  Ship schema docs            1:00   Done Dec 22                                  │
│ ▾ Removed from cycle / no longer matching (0)                                              │
├──────────────────────────────────────────────────────────────────────────────────────────┤
│ Progress  5/11 done · 1 cancelled excluded · 2 open overdue · 3 unestimated                │
└──────────────────────────────────────────────────────────────────────────────────────────┘
```

- Header shows state, date range with elapsed/total days from snapshot today, total scope and effort, Review button. Main area is the standard F8 list component filtered by membership (`Part of:` current cycle) and non-archived; grouping State default, ordering priority; cancelled tasks listed in a collapsed "Cancelled" section or counted as excluded from progress while still visible (count separately).
- Scope changes during a cycle cannot be historically reconstructed (no creation timestamps until `IDX-9`, no snapshots); the view shows current scope and current progress only. Never present "scope added mid-cycle" or trend charts until `PLAN-8`/`IDX-9`.
- `Shift-P` is project assignment, not cycle; use explicit "Remove from cycle" action/command palette and picker; adds/removes `Part of:` cycle line.
- Capacity insight (optional, after `PLAN-4`): header may show `Effort in scope 14:30` vs device-local daily capacity configured in settings (e.g., 6h/day × remaining days) with a warning "Scope exceeds remaining capacity by 2:30"; purely informational, never blocks adding tasks. Until capacity exists, show total effort and unestimated count only.

### Review interaction

Trigger: "Review cycle…" action on the cycle view or past-cycle row (no dedicated key; use command palette "Review cycle"). Opens a full-width review panel (or route `/cycles/:id/review`) with four sections computed from the snapshot plus explicit user choices:

```text
┌ Review 2026-W52 · Dec 21 – Dec 27                                      [Close ✕] ┐
│ Completed (5)      TASK-12, TASK-14, TASK-19, TASK-22, TASK-31          5 done    │
│ Cancelled (1)      TASK-27                                   excluded from total│
│ Carried over (4)   TASK-18 overdue 2d · TASK-21 due Dec 24 · TASK-23 · TASK-26   │
│   For each carried task: (•) Move to next cycle (2027-W01)                       │
│                          ( ) Return to Backlog (remove from cycle)                 │
│                          ( ) Leave in 2026-W52                                      │
│ Unestimated (3)    TASK-21, TASK-23, TASK-26                               [Edit]  │
│ Open blockers (1)  TASK-24 blocked by TASK-18                                      │
│                                                                                    │
│ Cycle note (optional): [ looked at copy review delay                         ]      │
│ [Cancel]                          [Apply decisions & close cycle  ⌘⏎]              │
└─────────────────────────────────────────────────────────────────────────────────────┘
```

1. Review loads current members grouped by outcome: Completed = DONE members; Cancelled = CANCELLED (excluded from progress); Carried over = all non-terminal members (NEXT/ACTIVE/WAITING/SOMEDAY/TODO/INBOX) with overdue flag and deadline; Unestimated = non-terminal members without effort; Open blockers = non-terminal members with unfinished/unresolved prerequisites. Clicking a task opens peek stacked over review (Esc returns focus to same task row in review).
2. Default decision for each carried task: **Move to next cycle** if a next upcoming cycle exists (earliest start > current end, non-terminal), otherwise **Return to Backlog**. User may change per task using radio/segmented control or keyboard `1/2/3` within focused row; "Apply to all" action sets all carried tasks to one choice. Leaving tasks in the closing cycle is allowed; if the cycle is closed they remain referenced by a closed cycle and appear in no active planning view unless All tasks shows a "Past cycle" chip.
3. Cycle note is optional prose stored as an update-style child note under the cycle node (`EXP_TYPE: note`, tag `:update:` proposed; follows the update storage decision) with the review's action summary as optional note prose only; do not persist derived stats. If update/comment schema not approved, hide the note field.
4. Confirm "Apply decisions & close cycle" builds one previewable batch:
   - For each carried task moved to next cycle: replace its cycle `Part of:` line target with next cycle ID (retitle label). Cross-file tasks may live in multiple files, so batch includes every affected file revision. Preview lists each file and exact line change.
   - For each returned task: delete its cycle `Part of:` line.
   - For left tasks: no change.
   - If user chose "Close cycle": set cycle workflow keyword to terminal state via lifecycle (with explicit local time supplied), adding CLOSED/LOGBOOK on cycle node only (cycles carry a declared active keyword from creation so they can be closed and appear on the agenda; a node without a keyword is a note; if the file lacks terminal keywords, disable Close).
   - Apply is atomic per file with all-or-nothing precheck; partial I/O failure reports per-file outcomes and undo covers applied prefix. After success reload, show summary toast "Cycle closed · 4 moved, 1 returned" with Undo.
5. If "Close cycle" is not chosen (review current mid-cycle), only carryover moves/removals/note apply; cycle stays open and is re-reviewed later.
6. Cancel/Esc discards unsaved decisions with confirmation when any non-default choice or note exists.

### Edge cases

- No next cycle exists: "Move to next cycle" disabled with "Create next cycle first" button; default becomes Return to Backlog.
- Member task completed during review in another writer: stale revision blocks batch; reload regenerates sections and preserves compatible choices by task ID.
- Task references a deleted/ambiguous cycle: shown as "Unresolved cycle link" diagnostic in All tasks and excluded from cycle rollups; removal offered in task detail.
- Overlapping cycles: cycle view shows tasks for the selected cycle only; task may not have two cycle `Part of:` lines (UI replaces; existing file with two cycle links is diagnosed and excluded from both rollups with warning). Detection uses target `EXP_TYPE: cycle`.
- Task linked to both a cycle and milestone/project via multiple `Part of:` lines: updating cycle membership removes/replaces only the line whose target is a cycle, leaving milestone/project lines byte-identical.
- Overdue carryover remains overdued in next cycle with its original `DEADLINE` (not auto-rescheduled); next cycle scope may then be over capacity warning.
- Closing a cycle whose terminal keyword does not exist in its file: close disabled; moving tasks still available.
- Empty cycle (no members): progress `—`; review shows zeros and only close/note.
- Cancelled-only cycle: eligible 0, `—`; not 100%.
- Review with 200+ carried tasks: virtualization and "Apply to all" bulk choice; batch preview paginated by file.

### Required API / commands and Org-file effects

| Action | Command | Org effect |
| --- | --- | --- |
| Create cycle | `node.create` with `EXP_TYPE: cycle`, state, `SCHEDULED` start, `DEADLINE` end, body | New cycle node in cycles file with drawer/planning line |
| Add/remove task | `node.set_cycle` (or relationship add/remove of `Part of:` targeting cycle) | Replace/add/remove cycle `Part of:` line only |
| Review carryover | `batch.preview` + `batch.apply` (cycle link replacements/removals + optional cycle state close + optional review note) | Per-file line edits + cycle terminal closure/LOGBOOK + optional child note |
| Close only | `node.set_workflow_state` terminal (with explicit time) | Cycle keyword, CLOSED, LOGBOOK |
| Capacity settings | `local.prefs` | Device-local |

Core additions needed: `EntityKind::Cycle` parsing/indexing/grouping/query filter; cycle membership resolution by target type; rollup/eligible helper shared with F12; batch preview/apply.

### Single-user, local-first adaptation

- No team auto-cycles, auto-scheduling per team, cycle capacity auto-balancing, cycle co-owners, or completion statistics compared across people. One personal cadence with explicit membership and explicit review decisions.
- No automatic rollover at midnight; the cycle ending does not mutate tasks or create a next cycle without the user confirming the review batch. Predictable beats surprising.
- With option A, cycle plan and history survive index deletion and sync through the user's Git/file sync workflow; option B is explicitly device-only.

### Tickets, entities and gaps

- Implemented: planning date semantics, `Part of:` relationship syntax, lifecycle commands, recurrence, `exp summary`.
- Gaps: cycle schema decision and core entity; cycle CRUD; membership picker/commands; cycles list/view; review batch; next-cycle creation; carryover semantics; capacity (`PLAN-4`); insights (`PLAN-8`); Focus integration (`PLAN-9`); update/note storage for review notes.
- Tickets: `VIEW-5` (planning cycles), `PLAN-1`, `PLAN-4`, `PLAN-8`, `PLAN-9`, `IDX-8` (eligible/state queries), `FRONT-2`; new schema/core ticket needed for cycle entity.

### Acceptance criteria

- **AC-F13-1** Until the cycle storage decision is approved, all cycle pickers and `/cycles` show the pending-decision state and no cycle data or membership is written to Org or device store.
- **AC-F13-2** With option A implemented, creating a cycle writes one managed `EXP_TYPE: cycle` node with UUIDv7 ID, state, start `SCHEDULED`, end `DEADLINE`, and rejects end-before-start before any request.
- **AC-F13-3** Adding a task to a cycle replaces only an existing cycle `Part of:` line (or appends one) and leaves milestone/project `Part of:` lines byte-identical; removing deletes only the cycle line.
- **AC-F13-4** `/cycles` groups cycles into Current, Upcoming and Past using snapshot `today` and terminal state; a cycle with both dates containing today and non-terminal is Current; progress equals DONE / non-cancelled eligible and shows `—` when eligible is 0.
- **AC-F13-5** The review panel lists Completed, Cancelled (excluded), Carried over, Unestimated and Open blockers exactly from snapshot facts; defaults are Move to next cycle when a next cycle exists, else Return to Backlog.
- **AC-F13-6** Applying review decisions produces a preview listing each affected file and exact line change; a stale file aborts the whole batch with zero writes; success moves/returns each task as chosen and closes the cycle only when requested.
- **AC-F13-7** Carryover does not modify `DEADLINE`, `SCHEDULED` or state; an overdue task remains overdue in the next cycle.
- **AC-F13-8** Tasks with multiple cycle links, deleted cycles or ambiguous cycle targets are diagnosed and excluded from rollups rather than counted twice.
- **AC-F13-9** Undo after applying review restores exact bytes for every affected file when revisions still match; if any file changed externally, undo refuses with the file named and never partially restores.
- **AC-F13-10** Keyboard-only review: `j/k` moves carried rows, `1/2/3` set that row's decision, Enter confirms, Esc cancels with dirty confirmation; focus returns to the Review button after cancel.
- **AC-F13-11** A note entered in review is stored only through the approved update-note schema; without that schema the note field is hidden, and no derived statistics are persisted to Org.

---

## 7.14 F14 — Documents, notes and checklists

### Purpose

Long-form context attached to work: project briefs, specs, checklists, meeting notes and standalone notes. Documents are managed Org note nodes, readable and editable in external editor, never executable and never mistaken for tasks.

### Entity and membership

- A document is a node with `EXP_TYPE: note` (explicit or inferred because it has no workflow keyword), with stable `ID` when managed. It may be a headline (`* Notes`) or a file node (`:PROPERTIES: ... :EXP_TYPE: note` + `#+TITLE:`). Untyped ordinary headings and file-level text are note-like content too and remain readable in Outline/Note viewer without being promoted.
- Note membership: notes inside a project/goal subtree or file, or linked by `Part of: [[id:<project/goal/cycle>]]`; related notes use `Related to:`. No duplicate storage; linking is a labelled line in the note body.
- Built-in `/notes` list query: `kind:note archived:false` sorted by title (or source path then position when `sort:title` ties). No created/updated timestamps (gap `IDX-9`), so the list does not sort by recency; source path is shown.
- File-level notes from an unversioned file (`#+TITLE` + prose before first headline) are read-only unless the file has an ID; edits go only through a body patch that understands the file preamble; use `node.edit_body` on the file node; file nodes need ID for writes. If the file has no ID, Note viewer offers "Add note metadata" (assigns file ID and `EXP_TYPE: note`) with preview; otherwise read-only. Never assign IDs on read.

### Entry points

- Sidebar **Docs / Notes**, command palette "Go to notes", `/notes`; project/goal Docs tabs; `/notes/:id`.
- Create: project Docs tab `+ New doc`; command palette "Create note" (no dedicated global single-key in v1 to avoid conflicts); `o`/`O` sibling on a note row; from note template picker (`Alt-C` inside note creation dialog).
- Backlinks: opened from `id:` link, related note, project Docs tab.

### Wireframe — note page

```text
┌ ← Notes / Runbook: weekly review                       [Copy link] [Copy ID] [⋯]         ┐
├──────────────────────────────────────────────────────┬─────────────────────────────────────┤
│ Runbook: weekly review                                │ Source   notes/weekly-review.org    │
│                                                       │ ID       019b3f80-…                 │
│ Description                                           │ Type     note                       │
│                                                       │ Parent   Notes (project)            │
│ Run this every Friday at 16:00.                       │ Linked   Part of: Weekly review     │
│                                                       │ Links                                    │
│ 1. Clear Triage (state INBOX)                         │  - Runbook: weekly review (self)     │
│ 2. Review Waiting and blocked tasks                   │  - Generic doc links; no external     │
│ 3. Check project health and write updates             │                                      │
│                                                       │ Backlinks                              │
│ - [ ] Confirm next week's calendar                      │  - 2026-W52 cycle (Related to)        │
│ - [ ] Archive finished notes                           │                                      │
│                                                       │ [Edit metadata] [Archive] [Delete]    │
│                                                       │                                      │
│ [ Edit  i ]                                           │                                      │
└──────────────────────────────────────────────────────┴─────────────────────────────────────┘
```

### Step-by-step interaction

1. **Create note:** dialog fields Title (required), Location/Project (optional project/goal picker or "Notes file"), Template (optional, F17), Body (optional initial text). Managed create writes `:ID:` + `:EXP_TYPE: note`; when created in a project/goal context, inserted as last child of the project/goal subtree in its file (or as top-level note in configured `notes_file` default `notes.org` with `Part of:` line if project lives in another file and user keeps notes separate — default is inside the project subtree when the project is a headline, or in the project file when the project is a file node; if the project is a file node, append a child headline inside that file (the file's own body precedes the first headline). Define: child of the project/goal subtree in the nearest enclosing file; choose the "Separate notes file" checkbox to instead create in `notes.org` with a `Part of:` link). Preview diff before apply if creating a file.
2. **Read:** Org text renders with headings sized by level, lists, checkboxes as interactive boxes, blockquotes via `#+BEGIN_QUOTE`, source blocks and example blocks verbatim in monospace (never executed, never highlighted via remote resources), tables as simple scrollable text, links as clickable data with same safety as F3. Rendered mode displays headings as headings and lists as lists using a minimal read-only Org renderer (not HTML injection); edit mode shows raw Org text. Unknown constructs render as plain text lines so nothing is lost. Toggle "Show Org source" (command palette only; no dedicated binding in v1) displays raw document read-only for inspection.
3. **Edit body:** `i` or click Edit enters raw Org textarea (monospace) with cursor; `Mod-Enter` or Save commits via `node.edit_body` with expected revision; `Esc` dirty guard; draft persisted device-locally. No autosave to disk. The editor inserts no smart transformations; typing `- [ ] ` produces a checklist; toolbar buttons insert Org syntax at cursor (heading `* `, bullet `- `, numbered `1. `, checklist `- [ ] `, quote block, code block skeleton) using plain text insertions; there is no slash-menu rich editor in v1.
4. **Toggle checklist:** click box or `x` on focused checklist line; `node.toggle_checklist` patches one bracket character. Checklist items are local to the document and never become tasks. A note header may show a read-only count of checked/total items computed from its body.
5. **Promote a checklist line to task (optional convenience):** overflow on a checklist line "Create task from item" opens the composer with title prefilled; on confirm adds the task (managed) and leaves the checklist line unchanged unless user checks "Remove from note" (then edits the note body in the same batch); never automatic.
6. **Links and backlinks:** "Add link" inserts an Org link line; "Link to project/goal/cycle" adds/removes `Part of:` line; "Relate to" adds `Related to:`; `id:` links in body are parsed into backlinks; clicking a backlink opens that note/task; missing targets render unresolved with raw ID. Link picker searches notes/tasks/projects.
7. **Rename / archive / delete:** rename edits title inline (`e`); archive adds `:ARCHIVE:` tag (descendants inherit); delete removes note subtree after confirmation listing embedded links that will become unresolved, with optional "remove `Part of:` links from this note" irrelevant (subtree removal covers note body) but other notes/tasks linking to this note by ID keep dangling links and show diagnostics; confirmation states count of incoming links that will become unresolved. Undo if history has bytes.
8. **Outline/backlinks:** sidebar in note page lists source, linked memberships, outgoing links, incoming backlinks with context path. `ROAM-2` target; until then only direct `id:` link resolution from snapshot.

### Empty, loading, error and stale states

- `/notes` empty: "No notes yet" + "Create note".
- Note not found: error page with search notes action.
- File-level note without ID: read-only banner "Read-only file note (no ID). Add note metadata to edit." with preview action.
- Unsupported/malformed Org text: rendered as literal text lines; editing still possible through raw textarea only if spans parse; otherwise edit disabled with path:line diagnostic.
- Stale conflict on save: keep textarea content and draft, alert, Reload; never merge automatically.
- Loading: skeleton lines; stale snapshot disables edit/toggle.

### Edge cases

- Note containing source blocks with code-like text never executes; clicking a link inside a code block is not an action (renderer ignores links in verbatim blocks).
- A note with a workflow keyword is a task, not a note (`EXP_TYPE` explicit wins; otherwise keyword makes task). Document picker queries `kind:note` so state-bearing headlines never appear.
- Note body containing a line `Depends on: [[id:…]]` is parsed as a relation by schema rules; in a note page show it under Links & relations rather than duplicate in description; avoid accidental relation lines in notes (help text shows how Org links are parsed).
- Checklist syntax variations `[X]`, `[x]`, `[-]`: normalize display only, patch preserves/replaces with `X`/space; `[x]` counts checked; never rewrite casing on read.
- Very large documents (> 1 MB): render lazily/virtualize by block; edit textarea warns "Large document may be slow" but still works; request body limit 64 KB per RPC frame (web server) → long document saves exceeding frame limit must be chunked or rejected with clear error before send ("Document exceeds 64 KB frame; split note"). This is an existing protocol limit; flag it.
- Two notes share title: identity by ID/path; link picker shows path disambiguation.
- Deleting a note that is the target of `Part of:`/`Related to:` from other nodes: confirmation lists incoming linkers; no cascade link rewriting.
- Creating `notes.org` when absent: confirm and create a minimal valid file; no ID for file node unless user chooses managed note file.
- README/docs mention "documents" but schema calls them notes; UI labels list as "Notes", UI label **Docs** for project-attached notes and **Notes** globally; both filter `EXP_TYPE: note`/inferred notes; use "Docs" in project tab per benchmark and "Notes" in sidebar, documented. No functional difference.

### Required API / commands and Org-file effects

| Action | Command | Org effect |
| --- | --- | --- |
| Create note | `node.create` with `EXP_TYPE: note`, placement/parent, optional `Part of:` line | Managed note node/file; body initial text |
| Edit body | `node.edit_body` | Replace only body span of the note; preserves heading/planning/drawer/children |
| Toggle checklist | `node.toggle_checklist` | One bracket char inside `[ ]`/`[X]`/`[-]` |
| Link membership | `relationship.add` / `relationship.remove` | Add/delete `Part of:` / `Related to:` line |
| Rename | `node.edit_title` | Headline text patch |
| Archive/Delete | `node.archive` / `node.delete` | `:ARCHIVE:` tag; subtree removal after confirmation |
| Add metadata to file note | `node.promote` extended for note/file (`ID`, `EXP_TYPE: note` in file drawer) | Insert file property drawer or add keys before `#+TITLE`; preview required |

Web frame limit note: `POST /api` bodies are capped at 65,536 bytes; document saves larger than the limit must be sent as chunked span edits designed in the protocol ticket or refused with explicit guidance (gap: large body writes; consider splitting body edits into per-block patches).

### Single-user, local-first adaptation

- No collaborators, mentions, comments on documents (comments schema separate), sharing permissions, published docs, or hosted editor embeds. One user edits plain Org; An external editor remains fully supported as co-editor via the same files.
- No remote images/fonts/analytics in rendered documents; external links are inert until confirmed.
- Documents are fully recoverable from `.org` files; no device-local draft is authoritative.

### Tickets, entities and gaps

- Implemented: `EXP_TYPE: note` parsing, file/headline notes, `id:` link/alias/backlink resolution (`ROAM-1`), body spans in Org parser, `node.edit_title`.
- Gaps: note renderer/editor, outline-controlled block renderer, checklist toggle, note CRUD UI, project Docs tab, backlinks UI (`ROAM-2`), in-app briefs/notes/checklists (`ROAM-7`), open in external editor/deep links (`ROAM-3`), large-document chunked writes, file-note metadata promotion.
- Tickets: `ROAM-2`, `ROAM-7`, `ROAM-3`, `ROAM-1`, `VIEW-3`, `VIEW-6` (navigation to source), `FRONT-2`.

### Acceptance criteria

- **AC-F14-1** `/notes` lists only note-kind nodes (including untyped notes without workflow keywords) and never tasks; rows show title and path:line; selecting opens the note page.
- **AC-F14-2** Creating a note inside a project inserts one managed `EXP_TYPE: note` node as the last child of the project subtree with UUIDv7 ID; choosing separate notes file instead writes `Part of:` linking the project; preview shows exact diff.
- **AC-F14-3** Editing a body text and pressing `Mod-Enter` sends exactly one `node.edit_body` with expected revision; surrounding headline, drawer, planning and child nodes are byte-identical; Esc with dirty text prompts draft/discard; stale revision preserves text and offers Reload.
- **AC-F14-4** Toggling a checklist changes only one bracket character; checklist boxes never appear in task views/boards and never count toward project progress; the document's checklist count matches parsed items.
- **AC-F14-5** Headings, lists, quotes, tables and blocks render as described; source blocks are never executed and links inside them are inert; unknown Org constructs appear verbatim and survive edits.
- **AC-F14-6** `id:` links resolve via the backlink index; incoming and outgoing links show in the sidebar with source location; unresolved targets show the raw ID with a warning and no crash.
- **AC-F14-7** Adding/removing `Part of:` or `Related to:` edits only that line; deleting a note lists incoming linkers in confirmation and does not rewrite their links; undo restores bytes when revisions match.
- **AC-F14-8** A file-level note without an ID is read-only with an Add note metadata preview; no ID is allocated on read; confirming inserts file metadata preserving all other bytes.
- **AC-F14-9** Saving a body that would exceed the 64 KB request limit is refused client-side with the frame-limit explanation and no partial write; splitting/chunked save behavior is covered by its protocol ticket.
- **AC-F14-10** Empty, loading, error, stale and read-only states follow §7.14; no companion remote asset or request is made while rendering a document.
