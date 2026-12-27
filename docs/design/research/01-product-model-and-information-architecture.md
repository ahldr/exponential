# Product model and information architecture for the web frontend

Research appendix; `docs/frontend-design.md` is normative.

Status: research specification for FRONT-2. Companion documents cover visual
system, interaction and keyboard, and feature inventory.

Evidence labels used throughout:

- **Observed**: documented behavior or terminology of the benchmark issue
  tracker, reviewed December 2026 from its public product documentation.
- **Current**: behavior already defined by Exponential's Org schema, ADRs,
  core commands or bundled web preview.
- **Recommended**: a proposal for Exponential that requires engineering work or
  a product decision; it is not existing behavior.

Product copy must not use the benchmark's brand name. This document refers to
it only as the benchmark product or benchmark issue tracker.

## 1. Product stance

Exponential is a single-user, local-first project manager backed by Org files.
The frontend is a dense, keyboard-first projection of that vault, not a second
database. Every entity shown in navigation, search or a view is derived from
Org files; every write is an explicit, revision-checked Org edit.

Core stance:

- **Work is Org.** A task, project, goal, milestone or note is a node in the
  vault. Deleting the index never loses state.
- **Views are lenses.** A view never owns work. Saved views persist their
  definition; personal layout choices stay device-local.
- **One person, no tenancy.** There are no teams, members, roles, assignees,
  watchers, sharing or permissions to model in v1.
- **Offline and local by default.** The browser needs the loopback service but
  never the internet. Assets, fonts and icons are bundled; no remote requests.
- **Explicit writes only.** Reading, searching, opening, favoriting, sorting
  and filtering never write the vault.
- **Honest gaps.** A capability with no safe Org representation is shown as
  read-only with a reason, or omitted, rather than stored in a side database.

### 1.1 Benchmark pattern adopted, adapted or rejected

| Benchmark pattern (Observed) | Exponential stance | Label |
| --- | --- | --- |
| Dense sidebar with personal and workspace sections | Adopt structure, collapse teams into one vault | Recommended |
| Issues, sub-issues, projects, initiatives, cycles, milestones, views, documents | Map onto Org kinds; rename initiatives to Goals, cycles to review windows over time windows | Recommended |
| Five priorities with Urgent, custom per-team workflows, point estimates, multiple people | Compress to Org priority, Org workflows and EFFORT duration; one user | Current mapping + Recommended |
| Notification Inbox and separate Triage queue | Keep `Inbox` as the unprocessed Org task queue; move notifications to `Activity` | Decision required (D-01) |
| Bulk field editing, DnD board, contextual menus | Adopt only through shared named commands with previews and stale checks | Recommended |
| Comments, reactions, subscriptions, mentions, sharing, integrations, AI agents | Exclude from v1 | Recommended |
| Custom dashboards, SLAs, releases, customers, triage rotations, multi-team projects | Exclude; revisit only after a schema ADR | Recommended |

## 2. Information architecture and global navigation

### 2.1 Application shell

The shell has six persistent regions. Only one connection gate exists.

| Region | Contents | Persistence |
| --- | --- | --- |
| Connection gate | Token field, Connect, status, error. Shown before the first successful snapshot. Token is never stored in browser storage and never placed in API or persistent URLs; a one-shot local launch `?token=` is stripped before connect per ADR 0017. | Session only |
| Left sidebar | Vault header, primary actions, personal section, Favorites, workspace section, optional Areas/Tags, footer utilities. Collapsible to an icon rail. | Width and collapse state device-local |
| Top bar | Sidebar toggle, history arrows (recommended), breadcrumbs, favorite star, view/entity title menu, contextual tabs region below when needed, right-side controls (counts, Filter, Display, layout, in-view search, detail panel toggle). | Nothing in vault |
| Main region | Active view, entity page, or settings. | Route |
| Right panel / peek | Toggleable property/details panel (`Cmd/Ctrl+I` recommended) or transient peek (`Space`). Peek never changes route; panel state is device-local. | Device-local |
| Overlay layer | Command menu (`Cmd/Ctrl+K`), global search (`/`), quick-open, create dialog (`C`), keyboard help (`?`), confirmation and preview dialogs, persistent status/conflict banner. | Transient |

Global status states in the vault header and status line:

1. **Disconnected before first load**: gate only; no vault content.
2. **Connected**: vault label, local `today`, read-only badge when mutations are
   not registered, connection status.
3. **Stale after change or date rollover**: keep last snapshot, show persistent
   banner, disable all writes and drag/drop, require explicit Reload. Existing
   contract (Current).
4. **Disconnected with loaded data**: keep data visible, mark stale, probe
   reachability only, never replace or auto-retry a write.
5. **Read-only**: browsing/search work; every create/edit/delete affordance is
   absent or disabled with the reason "Vault is read-only".
6. **Saving / conflict / uncertain outcome**: per-operation state; stale edit
   conflict forces reload before further edits; uncertain outcome (`-32007` or
   disconnect during write) is never retried automatically.

### 2.2 Sidebar: exact order, groups and collapse

Recommended expanded order, top to bottom:

| Order | Group / item | Behavior |
| --- | --- | --- |
| 0 | Vault header | Vault name/path, connection state, read-only badge; menu holds Reload, Reconnect, Settings, Diagnostics, About. No workspace switcher (one vault per session). |
| 1 | Primary actions | **New task** (`C`) and **Search** (`/`). Disabled in read-only/stale for New task; Search stays available. |
| 2 | Personal | **Inbox** (count of non-archived `INBOX` tasks), **My Work**, **Activity** (unread count from device-local notifications). |
| 3 | Favorites | Appears only when at least one favorite exists. Contains favorites and one-level folders, in user order, then items. Each section header is collapsible. |
| 4 | Workspace | **Projects**, **Goals**, **Views**, **Cycles**, **Notes**, **Archive**. Fixed order. |
| 5 | Optional scopes | **Areas** (only when at least one `EXP_TYPE: area` node exists), **Tags** (collapsed by default; top tags ordered by open task count desc then name, plus "All tags"). |
| 6 | Footer | **Help** (`?`) and **Settings** (device-local preferences, workflow sources, diagnostics). |

Observed benchmark pattern: personal items at the top, Favorites above workspace
and team entries, workspace-level Initiatives/Projects/Views, and per-team
groups (team pages: Triage, Issues, Cycles, Projects, Views, archives). Teams
have no Exponential equivalent; see 2.9.

Collapse rules:

- Every section header collapses/expands with mouse, Enter/Space when focused,
  and a single-key command (`T` on a focused group header recommended as
  observed pattern for list groups; sidebar uses its own command to avoid
  accidental collapse).
- Collapse state is device-local, keyed by vault identity plus section key.
- Items hidden by permission or empty state do not leave an empty section
  header. A filtered sidebar search temporarily expands matches and restores
  collapse state on clear.
- Active item has a distinct selected state; Inbox/My Work/Activity also carry
  counts. Other items have no badge by default.
- Sidebar item context menu: Open, Favorite/Unfavorite, Copy link,
  Edit/Duplicate/Delete for views, Rename not available for derived views;
  opening in a new tab is not required in v1.
- Sidebar width: structural spec 232 px expanded, 48 px collapsed rail; the
  visual specification owns exact metrics (232 px, never drag-resizable).

### 2.3 Teams adaptation for one user

The benchmark treats a team as the owner of workflow states, cycles, labels and
issues; workspaces contain teams; members have roles. Exponential has one
person and one vault. Resulting adaptations:

| Benchmark concept (Observed) | Exponential adaptation | Support |
| --- | --- | --- |
| Workspace | Vault session in the local service | Direct, one vault |
| Team / sub-team / private team | No team entity. Optional Areas from `EXP_TYPE: area` scope navigation; workflow is declared per file and source file is visible as metadata. | Adapted |
| Team membership, guests, roles, permissions | None; loopback token gates the whole vault | Excluded |
| Team-scoped labels | Tags are vault-global by effective tags; file/ancestor origin shown on hover | Adapted |
| Team-scoped cycles | One vault-level cycle configuration, device-local | Adapted |
| Team-scoped triage | One vault-level Inbox queue | Adapted |
| Multi-team projects | A project may contribute to multiple goals and contain areas of work; no team ownership | Adapted |
| Issue identifier prefix per team | Optional `EXP_KEY`; no automatic prefix allocation in v1 | Adapted |

### 2.4 Top bar, breadcrumbs and tabs

Top bar left to right (recommended):

1. Sidebar toggle.
2. Back and forward (browser history works regardless; visible buttons help
   discoverability and touch).
3. Breadcrumb trail: `Vault › Section › Item › Tab`. Examples:
   `Exponential › Projects › Run a half marathon › Issues`,
   `Exponential › Views › Weekly review`, `Exponential › My Work`.
   Middle segments truncate with ellipsis; the final segment is current and not
   a link. Clicking a section returns to that section index with default state.
4. Favorite star for favoritable pages (task, project, goal, milestone, saved
   view, note, cycle, area, label view).
5. View/entity title menu (chevron): Edit view, Duplicate view, Copy link,
   Reset display overrides, Delete (saved views only).

Top bar right side (view pages): total count / effort summary (click toggles
count versus summed effort), Filter, Display options, layout switch (List /
Board, or List / Board / Timeline for projects and goals), in-view search
(`Cmd/Ctrl+F`), detail panel toggle. On entity pages: Share is absent; the
menu offers Copy local link, Open source file path display, and destructive
actions.

Tabs:

- Tabs appear in the page header below the breadcrumb and title, only for
  pages that define them. Arrow keys move between tabs; the active tab is in
  the URL.
- **My Work**: `Focus` (default), `Due`, `Waiting`, `Inbox`, `Activity`.
- **Project**: `Overview` (default), `Issues`, `Milestones`, `Activity`.
- **Goal**: `Overview` (default), `Projects`, `Activity`.
- **Cycle**: `Issues`, `Progress`, `Activity`.
- **Inbox**: `Open` (default), `Snoozed` (device-local), `Recently triaged`
  (device-local, 7 days).
- Task detail is a page with a right properties panel, not a tab set;
  description, sub-tasks, relations and activity are stacked sections.
- Switching tabs preserves the view's loaded query and scroll position per
  scope when returning within the same session (recommended).

### 2.5 Favorites and recent items

Both are personal and device-local. They are keyed by stable Org ID (or saved
view ID) and must never be written into the vault.

| Aspect | Favorites | Recent items |
| --- | --- | --- |
| Eligible types | Task, project, goal, milestone, note, area, saved view, cycle, label view | Task, project, goal, note, area, saved view, cycle |
| Storage | Device-local store keyed by vault identity | Device-local store keyed by vault identity |
| Order | User-defined; keyboard reorder when focused; one level of folders | Most recently opened first, deduplicated by entity ID |
| Capacity | No hard cap; recommend warning beyond 200 | Last 25 items; recent searches last 10 |
| Missing target | Show muted "Unavailable" entry with remove action; opening shows diagnostic. Never redirect to a same-title node. | Drop on load if ID absent; if ID ambiguous show diagnostic entry |
| Vault writes | None | None |
| Clearing | Removing a favorite never edits vault | Switch vault or clear history in Settings |

Observed benchmark patterns adopted: star toggle, sidebar Favorites section,
favorite folders, `O F` open-favorites shortcut, `Alt+F` toggle. Favorites
reorder by drag and by explicit Move up/down commands; folders are optional in
v1 and single-level.

### 2.6 Search and command entry points

Four separate entry points with distinct scopes:

| Entry point | Invocation | Scope | Behavior | Writes |
| --- | --- | --- | --- | --- |
| Global search | `/` or sidebar Search | Whole vault: tasks, projects, goals, notes, milestones, areas, views, tags | Full-text over indexed title, body, tags and `EXP_KEY`; accepts shared query-language filters; shows recent items and recent searches before typing. Results grouped by entity type; ranking from index contract; exact key resolves even when archived. Empty/ambiguous key shows diagnostic. | None |
| Command menu | `Cmd/Ctrl+K` | Actions and navigation | Contextual actions for current selection; Create actions; Navigate to sections/views; Favorites; Recent. Each domain action maps 1:1 to a named command. Query results include entities and commands in one list with type prefixes. | Only via chosen command |
| In-view search | `Cmd/Ctrl+F` | Currently loaded view | Temporary title/key filter over loaded items; highlights matches; Escape clears and restores scroll/focus; never edits the saved view or URL. | None |
| Quick-open | `O` prefix menu (`O I` tasks, `O P` projects, `O G` goals, `O F` favorites, `O V` views, `O T` tags, `O N` notes) | Recent plus title/key partial search | Fast keyboard open; `O I` with empty input lists recent tasks. | None |

Search rules:

- Scope prefixes typed followed by a space (`i `, `p `, `g `, `n `, `v `,
  `f `, `t `) narrow results, as observed in the benchmark command menu.
- Query-language filters (`state:`, `tag:`, `priority:`, `deadline:`,
  `scheduled:`, `kind:`, `archived:`) may be entered directly in global
  search. Parse errors surface byte-offset diagnostics and leave prior results
  or an empty explanatory panel; they never silently widen the query.
- Search results show entity icon, title, human key if unique or muted ID,
  state, and source file. Match highlighting is text-only.
- Search never searches file contents outside the index contract, never sends
  queries to a remote service, and never executes Org source blocks.
- Command menu sections: **Actions** (context), **Create**, **Navigate**,
  **Favorites**, **Recent**. Unavailable actions are disabled with a one-line
  reason when the command exists but cannot run (read-only, stale, missing
  field command); inapplicable actions are omitted.
- Command menu keeps the last selected item and focus on close unless the
  action navigates.
- One documented key per command appears right-aligned when bound; the full
  reference is Help (`?`).

### 2.7 Routes and deep links

Use History API paths under the local origin; the bundled server must serve the
app shell for unknown non-API paths, or use hash routes if server routing is
not added. IDs in routes are percent-encoded Org IDs; keys and titles are never
canonical identity (Current, Org schema).

| Route | Page | Notes |
| --- | --- | --- |
| `/` | Redirect to `/my-work` or last visited page | Last page device-local |
| `/inbox` | Inbox queue | Query parameter `tab=open|snoozed|recent` |
| `/my-work` | My Work | `tab=focus|due|waiting|inbox|activity` |
| `/tasks` | All Tasks | Query in URL for temporary filters |
| `/active` | Active Tasks | Unstarted + Started categories |
| `/backlog` | Backlog | Backlog category (see D-02) |
| `/board` | Status Board | Board layout of non-archived tasks, status grouping |
| `/tasks/:orgId` | Task detail | Right panel state by query `?panel=1` |
| `/keys/:key` | Alias resolver | Resolves a unique `EXP_KEY`, replaces URL with `/tasks/:orgId`; ambiguity page otherwise |
| `/projects` | Projects index | List / Board / Timeline |
| `/projects/:orgId` | Project | `tab=overview|issues|milestones|activity` |
| `/goals` | Goals index | List / Board / Timeline |
| `/goals/:orgId` | Goal | `tab=overview|projects|activity` |
| `/cycles` | Cycles index | Current / Upcoming / Past |
| `/cycles/:cycleId` | Cycle | `cycleId` is a window identifier, not stored in vault |
| `/views` | Saved views index | |
| `/views/:viewId` | Saved view | Transient filter params optional |
| `/notes` and `/notes/:orgId` | Notes | Tree and detail |
| `/areas/:orgId` | Area page | Scoped projects, goals, tasks by membership |
| `/tags/:tag` | Label/tag view | Effective tag filter |
| `/archive` | Archive | Archived entities by type |
| `/activity` | Activity / notifications | Device-local state overlay |
| `/settings` | Settings | Preferences, workflow sources, diagnostics, storage |

Breadcrumb/route invariants:

- Reloading any route reproduces the same page and transient filters; display
  overrides come from local store, not URL (unless explicitly toggled to
  include them).
- Invalid ID: "Not found" with back link, never fallback to first item.
- Duplicate ID: diagnostic listing each path and position, no open target.
- Archived ID: open in read-only archived banner with Restore action when
  available.
- No IDs are parsed out of titles or file paths for routing.

### 2.8 Empty, loading and error states

- First load before snapshot: sidebar skeleton with disabled actions, main
  region "Connecting to vault".
- Connecting after token submit: inline status, no spinner that blocks the
  token field.
- Empty view: icon-less neutral message naming the scope and the filter that
  produced it, clear-filter action when filters are active, create action when
  writable and the view supports creation. No marketing copy.
- No results in a group: group header still renders if Show empty groups is on,
  with a "New task in <group>" affordance on boards when writable.
- Missing entity: Not found page.
- Parse or index diagnostics: non-blocking banner with count and link to
  Diagnostics; ambiguous IDs and unsupported workflows are always visible in
  detail views.
- Errors from writes are persistent until dismissed or resolved, with command
  name, target, and recovery instruction.

### 2.9 Sidebar counts

| Item | Count definition | Cap |
| --- | --- | --- |
| Inbox | Non-archived tasks whose keyword is `INBOX` | `999+` |
| My Work | Open non-archived tasks needing attention: overdue deadlines plus `NEXT` unblocked tasks due today or earlier, deduplicated | `999+`; tooltip states definition |
| Activity | Unread device-local notifications | `999+` |
| Saved view | No count by default | n/a |
| Projects / Goals / Cycles | No count on sidebar items | n/a |

Counts update from the current snapshot only. Stale counts are shown with the
stale state; never computed from a hidden background request.

## 3. Entity and workflow model

### 3.1 Entity catalogue

"Managed" means an Org node with an ID; unmanaged captures and headings remain
readable but cannot be targeted by ID-based edits (Current).

| UI entity | Org representation | Identity | Key fields | Notes |
| --- | --- | --- | --- | --- |
| Task (issue) | Headline with workflow keyword; explicit `EXP_TYPE: task` allowed; must have state | Org `ID`; optional `EXP_KEY` | title, keyword, priority, effective tags, `SCHEDULED`, `DEADLINE`, `CLOSED`, `EFFORT`, `EXP_ENERGY`, body, relations | Core unit of work. Subtask is a task nested under another task. |
| Subtask (sub-issue) | Task headline structurally nested under a task | Same as task | Same fields; state independent | No state/priority/project inheritance. Only effective tags and `EXP_ENERGY` inherit as defined by schema. |
| Project | Headline or typed file node with `EXP_TYPE: project` | Org `ID` | title, body, tags, optional workflow keyword, `SCHEDULED` start, `DEADLINE` target, `EFFORT` optional, relations | Finite body of work. Progress derived from member tasks. |
| Epic | `EXP_TYPE: epic`; may have a workflow keyword | Org `ID` | title, state optional, body, relations | Group of related deliverables inside a project or standalone. No benchmark direct equivalent. |
| Goal (initiative) | `EXP_TYPE: goal` | Org `ID` | title, body, tags, optional workflow keyword, `DEADLINE` target, priority, relations | Desired outcome. Projects contribute via `Contributes to:` relation. Nested goals allowed structurally. |
| Area | `EXP_TYPE: area` | Org `ID` | title, tags, body | Ongoing responsibility; navigation scope and optional structural parent of goals/projects. |
| Milestone | `EXP_TYPE: milestone` nested under a project (direct or through non-milestone headings) | Org `ID` | title, body, `DEADLINE` target date, tags optional | Checkpoint within one project; membership by structural containment. |
| Note / document | `EXP_TYPE: note` or any headline/file without a recognized task keyword and without a typed project/goal/etc.; file node uses `#+TITLE` | Org `ID` for addressable notes | title, body, tags, relations | Notes never become tasks automatically. File notes show relative path when untitled. |
| Tag (label) | Org tags, `#+FILETAGS`, ancestor tags | Tag string | Effective tag set | No separate entity file. Tag view is a filtered task list. |
| Saved view | Declarative record stored in a vault Org note (recommended, see 6.6) | View ID owned by definition | label, entity scope, query, layout, grouping, ordering, display properties | Shared, versioned with the vault. Personal overrides device-local. |
| Cycle (review window) | Not an Org entity; derived from cycle configuration and planning dates | Window ID derived from start date | label, start, end, cooldown, cadence | Device-local configuration in v1 (see 3.9). |
| Relationship | Labelled `id:` link line in node body | Edge (source ID, kind, target ID) | `Depends on`, `Related to`, `Duplicate of`, `Contributes to`, `Part of` | Store one direction; derive inverse edges. |
| Activity entry | Derived from planning timestamps, `LOGBOOK`, `CLOCK`, `CLOSED`, file revisions and change feed | Derived | time, actor label if available, kind, subject | No stored activity entity. Missing history is not reconstructed. |
| Comment / reaction | Not in Org schema | n/a | n/a | Excluded v1. Body notes serve as issue notes. |
| Notification | Device-local derived notification | Device-local ID | kind, subject ID, created time, read/snoozed state | Never written to vault. |
| Favorite / recent item | Device-local pointer | Entity ID / view ID | type, id, order, folder | Never written to vault. |

### 3.2 Workflow states, categories and custom states

Observed benchmark model: each team has an ordered workflow of statuses, each
status belonging to one of six fixed categories (Triage, Backlog, Unstarted,
Started, Completed, Canceled). Categories have fixed order; states within a
category can be reordered; at least one state exists per category; boards show
state columns; lists can group by state or category; a reserved Duplicate
status sits in the Canceled category and is applied when an issue is marked
duplicate.

Current Exponential model: each file declares `#+TODO` keywords; keywords after
`|` are terminal; without a declaration only `TODO` and `DONE` are recognized.
Default managed workflow:

```org
#+TODO: INBOX TODO NEXT ACTIVE WAITING SOMEDAY | DONE CANCELLED
```

Category mapping (Recommended; deterministic and derived, never written back
to the vault):

| Org keyword | Org meaning (Current) | Benchmark category | Terminal | Board/list order | Icon semantics |
| --- | --- | --- | --- | --- | --- |
| `INBOX` | Unprocessed capture | Triage | No | 1 | Inbox/tray, attention tint |
| `SOMEDAY` | Uncommitted | Backlog | No | 2 | Dashed circle, muted |
| `TODO` | Accepted, not started | Unstarted | No | 3 | Empty circle |
| `NEXT` | Ready | Unstarted | No | 4 | Empty circle with ready mark; "ready" flag for Focus/Ready views |
| `ACTIVE` | In progress | Started | No | 5 | Half-filled circle |
| `WAITING` | Externally pending | Started | No | 6 | Circle with pause/wait mark |
| `DONE` | Completed | Completed | Yes | 7 | Filled check circle |
| `CANCELLED` | Closed without delivery | Canceled | Yes | 8 | Crossed circle |

Rules for arbitrary workflows:

1. Exact keywords `INBOX`, `SOMEDAY`, `TODO`, `NEXT`, `ACTIVE`, `WAITING`,
   `DONE`, `CANCELLED` use the mapping above wherever they appear in a
   declared workflow. `CANCELED` (US spelling) is also mapped to Canceled as a
   display alias if declared.
2. Terminal keywords other than Canceled aliases map to **Completed** by
   default because they close work as delivered. A device-local category
   override can reclassify one to **Canceled** for grouping and progress.
3. Unknown active keywords default to **Unstarted**, unless a device-local
   override assigns Triage, Backlog, Started, Completed or Canceled. An
   override changes display/grouping/reporting only; it never rewrites
   `#+TODO` or headline keywords.
4. Unknown active keywords retain their declaration order relative to other
   unknown keywords inside the same category; across categories the fixed
   category order wins.
5. Files without `#+TODO` recognize only `TODO` (Unstarted) and `DONE`
   (Completed). Other uppercase words are not states.
6. Files with unsupported or ambiguous declarations (for example malformed
   sequences that schema rules decline to interpret) keep their content
   readable. Affected nodes appear in an "Undeclared state" group at the end of
   status-grouped views with a diagnostic; state edits are disabled.
7. A view spanning multiple files unions declared keywords in vault-relative
   path order, adding each keyword on first appearance. Display order is
   category order, then first-appearance order within the category. If two
   files declare the same keyword, it is one state.
8. A headline with an explicit task type but no recognized state cannot be a
   valid task (Current schema: a task must have a workflow keyword). It is
   shown as an invalid task diagnostic, excluded from task creation flows, and
   never silently assigned a state on read.
9. State edits change only the headline keyword. Status changes never move
   subtrees, complete children or complete parents (Current).
10. Completing a repeating task must use the validated completion operation:
    retains ID, advances repeating timestamps, resets keyword to reopen state
    and appends the `LOGBOOK` completion entry. A plain state command is not
    sufficient for repeating tasks (Current schema rule; shared command gap).

Board column order default is category order then declaration order:
`INBOX | SOMEDAY | TODO NEXT | ACTIVE WAITING | DONE | CANCELLED` for the
default workflow. This differs from the current bundled board, which lists
keywords in raw declaration order; keeping an optional "Declaration order"
board display option preserves the Org-native order. On boards grouped by
status, all declared states render as columns including empty ones; on other
groupings empty groups are hidden unless **Show empty groups** is on.

System-managed duplicate state: when a task is marked as a duplicate, the
adapted flow sets `Duplicate of: [[id:original]]`, moves the task to a terminal
Canceled state (`CANCELLED` by default) in one previewed, validated operation,
and shows a top banner linking to the original. Merging attachments or comments
is excluded because neither exists in v1.

### 3.3 Priority

| Benchmark level (Observed) | Org token (Current) | UI label | Priority icon (Recommended) | Sort position |
| --- | --- | --- | --- | --- |
| Urgent | none | — | — | not supported as stored value |
| High | `[#A]` | High | Three filled bars | 1 (highest) |
| Medium | `[#B]` | Medium | Two filled bars | 2 |
| Low | `[#C]` | Low | One filled bar | 3 |
| No priority | absent | No priority | Dashed/empty bars | 4 (last) |

Rules:

- Org has three explicit levels plus absence; the benchmark has four plus
  absence. Do not synthesize a stored Urgent value in v1. "Urgent" may appear
  only as a saved-view filter preset over explicit conditions (for example
  `[#A]` with a deadline at or before today); it is labeled as a preset, not a
  field value, and is never shown as an editable priority.
- Priority sorting in every list/group places items without priority last in
  both directions (matches the benchmark's "no priority always last" and the
  core query contract that missing sort values remain last). Descending order
  is High, Medium, Low, No priority; ascending is Low, Medium, High, No
  priority.
- Manual reordering within a priority group uses `EXP_RANK`. Dragging an item
  into another priority group changes priority (requires the proposed
  `node.set_priority` command) and rank; dragging across groups while
  read-only or without the command is disabled.
- Priority has no custom levels. Additional granularity is expressed with
  workflow states or tags.
- On a newly created task without an explicit priority, no priority is shown;
  creation dialogs may prefill a recommended priority from the current view
  group when created via a column/group "+", never silently for normal `C`
  creation.

### 3.4 Estimates and effort

| Aspect | Benchmark (Observed) | Exponential (Current schema + Recommended) |
| --- | --- | --- |
| Field | Estimate points from team scale | `EFFORT` duration value such as `0:45` or `2:30` |
| Scales | Fibonacci, exponential, consecutive-integer and T-shirt; extended; zero vs unset | None; free nonnegative duration. `0:00` is explicit zero, absence is unestimated |
| Storage | Numeric points per team scale | Org duration in property drawer; never converted or written as points |
| Display | Points, scale labels | Human duration ("45m", "2h 30m"); edit field accepts `H:MM`; invalid input rejected with format hint |
| Aggregation | Sum points; missing counts as 1 by default | Sum explicit durations in minutes only. Show "n of m estimated" beside effort totals; never impute missing estimates |
| Progress graphs | Effort or count; unestimated default 1 | Count-based by default. Effort-weighted optional: sums explicit `EFFORT` only; tasks without EFFORT excluded and counted in "n unestimated" note |
| Estimate entry | `Shift+E` | Same shortcut recommended, mapped to proposed `node.set_effort` |
| Sorting | Not a primary ordering in issue lists except filters | Filter/group not provided v1; effort is a sortable display property when explicitly enabled |

`EXP_ENERGY` (`low`, `medium`, `high`; nearest explicit inherits from local
value, physical ancestors, then file drawer) is an Exponential-only load
dimension. It can appear as a display property, a grouping option and an input
to Focus ordering and capacity views. It does not propagate across
`EXP_PARENT` links (Current).

### 3.5 Labels and tags

- Labels are Org tags, including `#+FILETAGS` and outline ancestor tags
  combined with local tags into the effective tag set. Only effective tags
  filter, group and display; provenance (file, ancestor, local) is available on
  hover.
- A tag view (`/tags/:tag`) lists non-archived tasks whose effective tags
  include the exact tag. Tag matching is case-sensitive (Current query
  semantics).
- Label selection displays colored/neutral chips with `#tag` text; colors are
  a stable hash of the tag name for display only, not stored.
- Unknown tags can be created from the tag picker only when the tag-write
  command exists; otherwise the picker allows choosing existing tags only.
- Rename, merge and unused-tag cleanup are backlog work (VIEW-10) requiring
  previews of every affected `FILETAGS`, ancestor and local span. Do not offer
  partial in-place rename before that exists.
- Tag groups and single-select label groups (benchmark) are excluded v1.
  Slash-containing conventions, if present as literal tags, remain plain tags.
- `ARCHIVE` is reserved as archive state, not a user label: excluded from the
  tag picker, grouped separately in tag views.

### 3.6 People, roles and assignment

Observed: assignee, creator, subscribers, comments, mentions, triage rotation,
project lead and members. Exponential is single-user; there is no identity
field in the Org schema.

- No assignee, creator, subscriber, watcher or mention UI. Do not add
  decorative avatars or fake "assigned to me" state.
- **My Work** is a curated lens over the whole vault: open work the user is
  expected to move, derived from states, planning dates and blockers.
- `WAITING` plus body notes capture externally pending work. The UI never
  parses free body text into metadata fields; body text renders only as prose.
  Waiting state and labelled relations carry the structured context.
- CLI, daemon or agent writes may carry a self-reported actor label. Activity
  and change attribution display that label where available; it is
  attribution, not authentication or a people directory.
- Project/goal "lead" is implicitly the single user and is not displayed.

### 3.7 Projects and project status

- Projects are finite. A project is a `project` node; its description is the
  body (project brief/spec lives in the same node). Project documents are
  notes attached with `Part of:` or `Related to:` relations plus body links.
- Task membership: every task structurally contained under the project node
  (through headings, epics or milestones) is a member; in addition, a task
  with `Part of: [[id:project]]` is a member. Deduplicate by Org ID. A task
  may belong to more than one project only through explicit `Part of:` links;
  progress counts it in each membership.
- Progress formula (Recommended, derived at render time):
  - `completed` = member tasks whose category is Completed.
  - `open` = member tasks in Triage, Backlog, Unstarted or Started categories.
  - `canceled` = Canceled category, excluded from numerator and denominator.
  - displayed percentage = `completed / (completed + open)`, rounded to whole
    percent; zero denominator shows "No tasks", empty bar and no percentage.
  - a parent task counts once; its subtasks also count individually because
    they are tasks. Completed parents do not auto-close children (Current).
  - invalid/undeclared tasks are excluded from both sides and reported in a
    diagnostic count.
- Project status is derived unless explicitly declared (Recommended):
  - If the project headline/file carries a recognized workflow keyword, map
    its category: Backlog/Unstarted → Planned; Started → In Progress;
    Completed → Completed; Canceled → Canceled; Triage/INBOX → Inbox.
  - Otherwise derive: Canceled if all members are Canceled and at least one
    exists; Completed if at least one member is Completed and no member is
    open; In Progress if any member is in Started category or the project's
    `SCHEDULED` date is today or earlier and it has open work; else Planned.
  - "Paused", "On track", "At risk" and "Off track" are not derived and not
    stored in v1. Show deterministic risk hints instead: overdue target date,
    blocked member count, no remaining next action (deferred to PLAN-5).
  - Derived status is visually marked as derived in detail and never written
    back.
- Project start/target: `SCHEDULED` is start (date or datetime), `DEADLINE` is
  target. Projects without dates still render in lists; timeline places
  undated items in an "Undated" group. Supporting coarse timeframes
  (year/quarter/month) requires a schema decision; v1 accepts Org dates only.
- Project templates, updates with health indicators, project graphs/velocity
  predictions, multi-lead and member notifications are deferred or excluded.
  Project counts and textual notes replace structured updates in v1.

### 3.8 Goals (initiatives) and areas

- **Goal** maps the benchmark initiative: a broader outcome above projects.
  Goal properties in v1: title, description body, tags, priority, optional
  explicit state, `DEADLINE` as target date, and structurally nested sub-goals
  (recommended one parent). No owner field (single user), no lead team, no
  initiative labels distinct from tags.
- **Project membership** is curated, not filter-based (observed benchmark
  distinction between initiatives and project views): a project belongs to a
  goal when its body has `Contributes to: [[id:goal]]`, or when it is
  structurally contained under the goal node. Both are accepted; deduplicate
  by ID. A project may contribute to multiple goals (the benchmark allows an
  initiative to contain projects, and sub-initiatives roll up; multi-goal
  contribution is the natural Org relation behavior). A goal's project list
  includes projects of nested sub-goals and marks which are directly owned
  versus rolled up.
- **Goal status** derived: Canceled if explicit CANCELLED or all contributing
  projects Canceled; Completed if explicit DONE or all contributing projects
  Completed with at least one; In Progress if any contributing project is In
  Progress; Planned otherwise. If no projects contribute: explicit state wins,
  else Proposed when no scheduling evidence, Planned when it has a target date
  or future `SCHEDULED`.
- **Goal progress** rolls up all unique member tasks across contributing
  projects and nested goals using the project progress rules. Canceled tasks
  are excluded. If a task belongs to two projects in the same goal, count once.
- **Area** is an ongoing responsibility, not a benchmark entity. It scopes
  navigation (projects, goals, tasks in its structural subtree plus explicit
  membership via `Contributes to:`/`Part of:` to the area) and never has
  completion progress. It appears in sidebar under Areas when present.

### 3.9 Cycles mapped to review windows

Observed benchmark cycles: team-owned repeating time boxes, 1–8 weeks,
configurable start weekday, optional cooldown, upcoming cycles, auto-add,
rollover of unfinished issues, completed work attribution to previous cycle,
capacity and burndown graphs, cycle success scoring completed + 25% started.

Exponential schema has no cycle assignment property and no persisted history
of state transitions beyond what is logged in files. Recommended v1:

- Call the feature **Cycles** in navigation with the subtitle "review periods".
  Configuration is device-local: cadence length 1–8 weeks (default 2 weeks),
  start weekday (default Monday), optional cooldown days (default 0), number
  of upcoming windows generated (default 2, max 8), enabled flag. A vault-level
  note may later store shared configuration; until then changing devices can
  change windows and this is documented.
- A cycle is a local-date window `[start, end)` with an identifier derived from
  its start date, so window pages are stable per device and reproducible from
  config.
- Membership is derived, not assigned:
  - **Planned in window**: tasks with `SCHEDULED` inside the window (any open
    state). Tasks scheduled before the window that remain open cannot be
    proven to have been open at window start without recorded historical
    state, so they are not included as planned. Planned in window is exactly
    tasks whose local `SCHEDULED` date falls inside the window.
  - **Due in window**: tasks with `DEADLINE` inside the window.
  - **Completed in window**: tasks in Completed category with a `CLOSED`
    timestamp inside the window. Tasks without `CLOSED` are reported under
    "Completed (closure time unknown)" and excluded from timeline charts.
  - **Carryover**: tasks with `SCHEDULED` before window end that are still in
    an open category now (no completed-in-window requirement). Carryover is a
    current snapshot, not historical.
  - **Active now**: tasks in Started category with `SCHEDULED` in window or
    `DEADLINE` in window; no invented start timestamps.
- Cycle detail (`Issues`, `Progress`, `Activity`):
  - Issues tab lists membership with reason badge (planned, due, completed,
    carryover) and standard list/board controls; manual add writes
    `SCHEDULED` to the chosen window date only after preview, not a cycle ID.
  - Progress tab shows scope counts/effort, completed, started (current state),
    carryover, and a completion ratio. A success metric using Completed + 0.25
    × Started (observed benchmark convention) may be shown only when labeled
    as an adapted summary; no historical burndown, capacity dial or velocity
    prediction in v1.
- Rollover, auto-add active work and moving unfinished items into the next
  window are not automatic. A "Move unfinished to next window" bulk action is
  a previewed batch of `SCHEDULED` date edits, never a stored cycle
  reassignment. Persistent cycle assignment and automatic rollover need a
  schema extension and are deferred.
- Weekly review views (PLAN-1) reuse the same window engine.

### 3.10 Milestones

- Milestones are `EXP_TYPE: milestone` nodes inside a project, nested under the
  project node or under non-milestone grouping headings within it. Membership
  of tasks is by structural containment under the milestone. `Part of:` links
  to a milestone do not establish milestone membership in v1 (avoids two
  competing mechanisms); such links render as relations only.
- Fields: title, optional body/description, optional `DEADLINE` target date,
  tags optional. Order is outline order; `EXP_RANK` can override manual order
  as with any board/list ordering. Reorder milestones through `node.set_rank`
  or move within project through `node.set_parent` + rank (proposed UI action).
- Progress uses the same completed/open rule over descendant tasks. Zero tasks
  → "No tasks". The next incomplete milestone in outline/date order gets a
  subtle "Current" marker derived only from completion; no stored focus field.
- Target date states derived from local today: Completed (all member tasks
  terminal), Overdue (open tasks and date before today), Upcoming, No date.
- Milestones cannot be shared across projects, cannot be converted to
  projects in v1, and do not display in issue list rows outside their project
  context except as an optional property.
- Timeline: milestones render as diamonds on the project bar at their target
  date; clicking filters the project's Issues tab to that milestone.

### 3.11 Relations, dependencies and duplicates

| Relation (Current schema) | Direction stored | Derived inverse | UI label | Effects |
| --- | --- | --- | --- | --- |
| `Depends on: [[id:X]]` | Dependent → prerequisite | `Blocks` on X | Blocked by / Blocks | Unfinished prerequisite blocks dependent regardless of dependent state. Canceled, missing or ambiguous prerequisites require resolution and do not silently satisfy dependency; cycles diagnosed. |
| `Related to: [[id:X]]` | Symmetric, store once | Same edge both ways | Related | Informational link. |
| `Duplicate of: [[id:X]]` | Duplicate → original | `Duplicates` on original | Duplicate of / Duplicates | Banner on duplicate linking to original; marking duplicate also moves the duplicate to Canceled terminal state after preview. |
| `Contributes to: [[id:X]]` | Contributor → goal/project/area | `Receives contributions from` | Contributes to | Goal/project/area membership as defined above. |
| `Part of: [[id:X]]` | Member → container | `Includes` | Part of | Additional project membership for tasks; note attached to project; no structural parent change. |

Rules:

- Relationship lines live in node bodies as single native `id:` links on
  labelled lines; multiple edges of the same kind are separate lines. The UI
  edits them only through `relationship.add` (existing for add) and a proposed
  remove command; it never rewrites arbitrary body text.
- A blocked task/issue shows a blocked indicator in list, card, peek and
  detail with the blocker title(s) on hover/inline. Blocked is not a workflow
  state.
- The benchmark automatically converts references in descriptions/comments into
  related issues. In Exponential, plain `id:` links in prose are ordinary Org
  links unless a labelled relationship line exists; do not infer structured
  relations from prose or inline mentions in v1.
- Duplicate merge flow: choosing "Mark as duplicate" opens target picker
  (cannot target self), previews `Duplicate of` addition plus state change to
  first Canceled terminal state and any rank/parent consequences, then commits
  as one validated operation. If batch/preview is unavailable the action is
  disabled with reason, not split silently into partial writes.
- Dependency warnings: missing target ID, ambiguous duplicate ID, cycle and
  prerequisite canceled are shown as distinct diagnostics; none auto-resolves.

### 3.12 Notes and documents

- Notes are `EXP_TYPE: note` nodes: file note (`#+TITLE`, optional ID) or
  headline note. Untyped non-task headlines appear as notes/headings (Current).
- `/notes` shows the vault note tree grouped by file and hierarchy; project
  and goal Overview lists resources: notes with `Part of:` or `Related to:`
  relation to the entity. Only structured relations are listed in the Resources
  section; plain body links render in prose only (Recommended).
- Note detail renders body as text/markdown-like Org content with Org syntax
  shown safely: headings, lists, checklists (read-only rendering), links,
  emphasis, source blocks as inert preformatted text, no embedded execution, no
  remote image fetch, no HTML injection.
- Creating a note uses the proposed note creation path via `node.create` with
  type note; editing body uses proposed `node.edit_body`; until available
  documents are read-only.
- Nested pages, inline comments, version history and sharing are excluded v1.
  Outline containment gives note nesting for free.
- Task body notes are the same body-rendering component; checklists are
  rendered read-only until the checklist edit command exists, and are never
  workflow state.

### 3.13 Activity, comments and history

Observed benchmark: per-issue activity feed with field changes, comments,
reactions and description history; project/initiative update history; audit
log; notification subscriptions.

Exponential v1 Recommended:

- No stored activity stream. Timeline entries derive from recorded vault facts:
  - state change entries in `LOGBOOK` (including completion log lines),
  - `CLOSED` timestamp when present,
  - `CLOCK` intervals and open clock,
  - `SCHEDULED`/`DEADLINE` current values (date changes are not recorded
    historically; display current value labeled as planning data, not an
    event),
  - file revision changes observed by this browser session and change-feed
    actor labels when the service provides them (self-reported attribution).
- Entries show recorded time when it is real recorded data; entries derived
  from current values do not invent timestamps. The UI never says "created on"
  unless a recorded creation timestamp exists in the file or index.
- A device-local write journal may record this browser's successful commands
  (command, target ID, local time, revision before/after, result) and show
  them in Activity until cleared. It is explicitly labeled local and is never
  used to recover state or to retry writes.
- Task comments, reactions, mentions and inline comments are excluded v1;
  project/goal update posts with health are excluded v1. Plain notes can be
  attached as resources.
- Subscriptions are excluded. Activity/notifications derive from device-local
  preferences (PLAN-10): overdue deadlines, due-today, reminders, rule
  notifications, conflict/stale events.

### 3.14 Identifiers and keys

| Need | Use | Never use |
| --- | --- | --- |
| Internal identity, deep links, writes | Native Org `ID`, opaque, case-sensitive, UUIDv7 for new managed IDs | Line number, file path, title, index position, `CUSTOM_ID` |
| Human reference in UI and prose | `EXP_KEY` when present and unique in the vault, e.g. `EXP-42` | Generated key that looks like a real one |
| Fallback when no key | Muted truncated Org ID (for example first 8 chars) with full ID in tooltip/copy action | Invented sequence numbers |
| Ambiguous key | Key is not shown as identifier; ambiguity badge opens list of all matching paths/locations | Picking first match |
| URL key alias | `/keys/:key` resolves only unique key, then canonicalizes to `/tasks/:orgId` | Treating key as persistent storage identity |

- Moving a node never changes its ID (Current schema; benchmark issues receive
  a new team-prefixed identifier on team move, which Exponential must not
  copy). Existing IDs across moves stay stable; independent copies get new IDs.
- Key allocation, if added as an explicit command, must be a deliberate edit
  (proposed `node.set_key`), previewed, with conflict check; reading never
  allocates IDs or keys.
- Project and goal human keys follow the same optional `EXP_KEY` mechanism.

### 3.15 Archive and deletion

| Concept | Benchmark (Observed) | Exponential v1 (Recommended) |
| --- | --- | --- |
| Archive meaning | Automatic archival of old closed work; archived items searchable and restorable, not editable until restored | Effective `ARCHIVE` tag (Current index semantics). Derived, reversible by removing the tag through proposed `node.unarchive` |
| Manual archive | Not available | Explicit Archive command (`node.archive` exists) with confirmation; writes tag/archive representation only |
| Views | Hidden by default, include-archived toggles | Excluded from all default views (`archived:false`); `archived:true` filter, Archive page, and Include archived display toggle reveal them |
| Open by link | Works, read-only | Opens at `/tasks/:id` with archived banner and disabled edit/drag/drop/tag/state controls; Restore becomes available when command exists |
| Reindex | n/a | Archived state recovers from effective `ARCHIVE` tag after deleting index (Current data-integrity rule) |
| Auto-close/archive | Configurable rules on inactivity | Excluded: the frontend never schedules background vault writes |
| Delete | Soft delete recoverable 30 days in Recently deleted; permanent after | `node.delete` removes the selected subtree after preview and explicit confirmation. No 30-day trash. Recovery is only local undo if that operation is available or Git/backup outside the app. Never promise trash retention |
| Recently deleted | Separate tab | Omitted unless a durable trash store outside the vault is added later |

Deleting a task with sub-tasks removes the subtree; preview lists every
removed node by title and ID plus affected incoming links, which become
dangling. Cancel is the non-destructive way to close work; archive is the
way to hide closed work.

## 4. Field and information priority

Fields derive from the node and context rules in sections 3 and 6. "Optional"
means off by default in Display properties; "context" means implied by a
grouped or scoped page.

### 4.1 Task list row

Left to right in the row; one line; title flexes; metadata right-aligned:

| Order | Field | Default | Content and behavior | Why |
| --- | --- | --- | --- | --- |
| 1 | Selection box | Shown on hover, selection, or multi-select mode | Checkbox; `X` selects highlighted row | Bulk actions need it without stealing space |
| 2 | State icon | Always | Category glyph plus tooltip with exact keyword and category; WAITING uses wait mark; INBOX uses attention mark | Fast workflow scan; shape and label not color alone |
| 3 | Human key or fallback ID | Optional (default shown when unique key exists, muted) | `EXP-42` or truncated ID; copy ID available | Cross-reference; title remains primary |
| 4 | Title | Always | Single line, ellipsis; search match highlighted; completed/canceled titles muted | Primary content |
| 5 | Blocked indicator | Always when blocked | Gavel/flag-style neutral icon with tooltip listing blocker count/titles | Prevents starting unready work |
| 6 | Tags | Optional (show up to 2, then `+N`) | Effective tags as chips/labels | Categorical scan; overflow avoids row wrap |
| 7 | Priority | Optional (default on when priority present) | Icon per 3.3; no icon for no priority | Scanning importance |
| 8 | Deadline (Due) | Optional (default on) | Local date; overdue/today tint with text/shape; date-only due through end of day; datetime shows time | Urgency |
| 9 | Scheduled | Optional (off by default) | Local date; not shown as due | Planning start distinct from due (Current) |
| 10 | Effort | Optional (off by default) | Duration e.g. 45m | Capacity without noise |
| 11 | Energy | Optional (off by default) | Low/medium/high mark | Load planning |
| 12 | Sub-task progress | Shown on parent rows when it has child tasks | `2/5` with completed excluding canceled from denominator; never replaces parent state | Rollup visibility (VIEW-13) |
| 13 | Project / parent context | Context only in project/goal/area pages; optional elsewhere | Short project name | Avoid repeating scope |
| 14 | Source path | Diagnose/optional off | Relative path, never primary | Traceability |

Excluded from rows: body, assignee, comments count, created/updated
timestamps, SLAs, numeric estimate scale. Row height and type sizes belong to
the visual specification.

### 4.2 Board card

Top to bottom, fixed width (visual spec owns exact size):

1. Top meta row: key or muted ID (optional), priority icon (optional),
   blocked indicator, sub-task progress.
2. Title: up to 3 lines with ellipsis; muted for completed/canceled.
3. Labels row: up to 2 labels then `+N` (optional).
4. Footer meta row: deadline (optional default on), effort (optional), energy
   (optional).
5. Context labels on grouped boards: group determines state or property, so no
   duplicate state badge unless grouping is not by status (show state icon in
   top meta row then).
6. No description, comments or full assignee. Peek (`Space`) reveals all.

Column/group header: group label, state/category icon when status grouping,
count or summed effort (click toggles), collapse toggle (`T` when focused),
plus button for status columns when writable ("New task in <state>", state
prefilled; priority group prefill optional). Hidden columns listed in Display
options and at board end; dragging to a hidden column is not supported; change
group via keyboard/menu command instead.

### 4.3 Peek panel

Keyboard-owned transient overlay or side panel attached to the selected row or
card. Same information hierarchy as task detail but single-column and
compact:

- Header: full identifier (key + copyable ID), state icon + state selector,
  title (editable when writable), close/back.
- Properties strip: priority, deadline, scheduled, effort, energy, tags,
  project/parent, milestone, sub-task progress (selectors open pickers).
- Body: rendered description/notes (read-only prose; inline checklists shown
  as state read-only); no arbitrary HTML.
- Sub-tasks: first five with state icon and title + "N more".
- Relations: blocked by, blocks, related, duplicate of, contributes to, part
  of as compact rows.
- Activity: latest three derived entries.
- Close (Esc or Space) restores focus and selection to the same entity ID;
  if it vanished, select the nearest remaining item and announce the change
  without silently opening another task.

### 4.4 Task detail page

Main column, then right properties panel (`Cmd/Ctrl+I` toggles):

1. Breadcrumb/back; title (inline editable, validation same as command).
2. State selector and primary actions: Complete (state terminal; repeating
   tasks use validated completion), Mark duplicate, Archive, Delete (danger in
   overflow menu only), Favorite.
3. Description/body renderer and editor entry (edit only when command exists).
4. Sub-tasks list: nested with add sub-task, reorder, state toggle; progress
   header uses completed/(completed+open), canceled excluded; empty state
   "Add sub-task".
5. Relations grouped by kind with add/remove and picker search; blocked banner
   with blockers and dependency diagnostics.
6. Activity section derived per 3.13.
7. Right panel: State, Priority, Labels, Project, Milestone, Goal(s) via
   Contributes to, Scheduled, Deadline, Effort, Energy, Rank (diagnostic),
   Org ID (copy), Source file and line (jump/read-only), Workflow keyword and
   category, Archived badge/restore.

No comments box, no subscribers, no assignee.

### 4.5 Project, goal and cycle items

| Surface | Fields in order | Defaults |
| --- | --- | --- |
| Project list row | Status icon+label, name, progress bar + %, target date, priority icon, labels (2 + overflow), member task counts `done/total`, blocked count | Status grouped, priority/time order, completed collapsed to last group |
| Project board card | Status, name (2–3 lines), progress, target date, priority, labels; no lead/health/updates | Grouped by status |
| Project overview | Header with status, name, favorite; description body; progress summary; milestones list (name, target date, progress, Current marker); resources (related notes); activity; properties panel (status, priority, tags, start, target, goal, task counts, parent project, ID/path) | Overview tab default |
| Goal list row | Status, name, progress rollup, project count, target date, priority, labels; health omitted | Grouped by status |
| Goal overview | Header status/name; description; contributing projects grouped direct then rolled up from sub-goals; progress; activity; properties panel (status, priority, tags, target date, parent goal, areas) | Overview default |
| Cycle list item | Window name/date range, state (Current/Upcoming/Closed/Paused), planned count, completed count, carryover count, effort sum + unestimated count | Current first, then upcoming, then past descending |
| Milestone row in project | Diamond status, name, target date, progress %, task count, current marker | Outline order; overdue date tinted |

### 4.6 Property visibility defaults

| Property | Task list row | Task card | Peek/detail | Project row/card | Goal row |
| --- | --- | --- | --- | --- | --- |
| State | Icon always (grouped context may hide header repetition) | Icon always unless grouped by status | Always | Always | Always |
| Key/ID | Muted when unique key exists | Optional off | Always in header | Optional off | Optional off |
| Priority | On | On | Always | On | On |
| Tags | Off (show up to 2 when on) | Off | Always | Off (2 + overflow when on) | Off |
| Deadline/Due | On | On | Always | Target on | Target on |
| Scheduled | Off | Off | Always | Start off | Off |
| Effort | Off | Off | Always | Optional total only; default row count/progress | Off |
| Energy | Off | Off | Always | n/a | n/a |
| Blocked | On when applicable | On | Always | Blocked count context | n/a |
| Sub-task progress | On for parents | On for parents | Always | n/a | n/a |
| Labels count overflow | +N | +N | Full list | +N | +N |

Display properties change visibility only; they never change membership
(unlike filters). Group totals default to count; click toggles to summed
effort when estimates exist (observed benchmark count/estimate toggle).

## 5. View taxonomy

### 5.1 Built-in views

| View | Route | Entity / query | Purpose | Default layout | Default grouping | Default ordering | Tabs / controls | Writes / actions |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Inbox (capture queue) | `/inbox` | Tasks `state:INBOX archived:false` | Review unprocessed captures and decide next action | List only | None | Manual/outline order; priority then deadline toggle in Display | Tabs Open, Snoozed (local), Recently triaged (local) | Accept → `TODO`/`NEXT`; Schedule → set `SCHEDULED`; Duplicate; Cancel → `CANCELLED`; Snooze local; Open detail; Favorite; Bulk versions. No Board layout. |
| My Work | `/my-work` | Curated subsets of open non-archived tasks (no assignee) | Daily execution lens | List only | Focus grouping (5.2) | Focus order per group | Tabs Focus, Due, Waiting, Inbox, Activity; Display grouping override allowed | Open, complete, state/priority/tags/dates when commands exist, bulk select; no drag ordering across Focus groups |
| All Tasks | `/tasks` | Tasks `kind:task archived:false` incl. completed/canceled | Complete task inventory and custom filter base | List | Status category (Show empty off) | Priority desc, ties by path/position | List/Board toggle, Filter, Display, in-view search | All task actions; create; bulk; Save as view |
| Active | `/active` | Tasks in Unstarted or Started categories, non-archived | Current actionable work | List | Status category | Priority desc | Same as All Tasks | Same as All Tasks |
| Backlog | `/backlog` | Tasks in Backlog category (`SOMEDAY` by default), non-archived | Uncommitted future work | List | Status state (usually one) | Priority desc then manual | Same | Schedule/activate, priority, archive, delete, bulk |
| Board | `/board` | Same as All Tasks | Status board execution | Board | Status state, all declared columns including empty | Manual rank inside column | Group/display/search; Show empty groups on | Drag/keyboard state move, create in column, reorder, bulk |
| Projects | `/projects` | `kind:project archived:false` | Plan and browse finite work | List | Status derived | Priority desc then target date | List/Board/Timeline, Filter, Display, completed visibility option | Create/edit project when commands exist, favorite, open, archive, bulk where supported |
| Goals | `/goals` | `kind:goal archived:false` | Outcome portfolio | List | Status derived | Priority then target | List/Board/Timeline | Create/edit goal, link project, favorite, archive |
| Cycles | `/cycles` | Derived windows | Review cadence | List | Current, Upcoming, Past headings | Window start | Cycle config menu | Config device-local; open window; no stored assignment |
| Notes | `/notes` | `kind:note` and untyped note nodes, non-archived | Knowledge and specs | Tree/list | By file then outline | Outline order (manual) | Filter, in-view search | Open; create/edit body when commands exist |
| Views | `/views` | Saved view definitions | Manage saved perspectives | List grouped by scope/type | Type (Task, Project, Goal) | User order | Filter | New, edit, duplicate, delete definition, favorite |
| Archive | `/archive` | Entities with effective `ARCHIVE` | Restore hidden work | List tabs Task, Project, Goal, Note | Type | Archive discovery order | Per-type tabs | Open read-only, restore when command exists |
| Activity | `/activity` | Device-local notifications + derived activity | Attention center | List, grouped by day/type | Unread priority first | Newest first | Display options: show snoozed, unread first | Mark read/unread, snooze, delete notification (local), open subject; no archive |

Legacy built-ins from the current preview (`inbox`, `backlog`, `outline`,
`list`, `board`) are addressed in D-02. **Outline** is retained as an Org-native
navigation view (all non-archived nodes grouped by file and heading hierarchy,
including notes), outside the benchmark-inspired section list. Saved views can
use any supported layout for their scope.

### 5.2 My Work content and Focus ordering

No one is assigned tasks. My Work is a deterministic daily lens over open,
non-archived work.

Tabs:

| Tab | Membership | Ordering |
| --- | --- | --- |
| Focus (default) | Open non-archived tasks in Triage, Backlog, Unstarted or Started categories, grouped as below | Deterministic Focus groups, then priority desc, deadline asc (dated first), scheduled asc, then vault path/source position |
| Due | Non-archived open tasks with `DEADLINE` today or earlier, or `SCHEDULED` today or earlier, plus deadlines within 7 days when Next 7 days is on; grouped Overdue, Today, Next 7 days | Deadline/scheduled asc, then priority desc |
| Waiting | Tasks in `WAITING` plus tasks whose dependency state is blocked by unfinished, canceled, missing or ambiguous prerequisites | Group Waiting (state) then Blocked (dependency), each with state reason or blockers inline; priority then deadline |
| Inbox | Same as `/inbox` open tab, embedded list | Manual order |
| Activity | Last 50 entries from derived activity plus local write journal entries | Newest first |

Focus groups (in order; empty groups omitted; each task appears once, first
matching group):

1. **Overdue** — open task with `DEADLINE` before local today (date-only due
   counts overdue starting the next day).
2. **Due today** — open task with `DEADLINE` equal to local today.
3. **Active** — tasks in the Started category whose keyword is `ACTIVE`.
   `WAITING` is excluded from Active and appears only under Blocked / waiting.
4. **Ready** — state `NEXT` with no dependency block and not deferred by a
   future `SCHEDULED` date.
5. **Upcoming** — open task with `SCHEDULED` after today or `DEADLINE` within
   the next 7 local days.
6. **Unstarted** — `TODO` unblocked.
7. **Blocked / waiting** — blocked open tasks and `WAITING`, shown for
   awareness after actionable sections.
8. **Inbox** — `INBOX` tasks needing triage.
9. **Someday** — `SOMEDAY`.

Within groups: priority descending (No priority last), then earliest deadline
(dated before undated), then earliest scheduled, then stable path/source
position. Focus is a grouping option available only in My Work; another
grouping chosen by the user persists device-locally as an override.

The benchmark "Focus" grouping attempts an ordered priority model; this
deterministic group list is Exponential's adapted equivalent. The ranked
Focus view using capacity/energy is separate backlog work (PLAN-9).

### 5.3 Layouts

| Layout | Entities | Structure | Essential behavior |
| --- | --- | --- | --- |
| List | Tasks, projects, goals, cycles, notes, archive | Groups with sticky headers; rows per item; collapsed group toggle per group; group count/effort toggle | Inline peek, selection, bulk actions, nested sub-tasks toggle, manual reorder only when grouping permits (manual ordering enabled in list) |
| Board | Tasks, projects, goals | Horizontal columns from single grouping dimension; optional swimlane rows from sub-grouping; manual ordering inside columns | Drag between columns commits one field change (state, priority, project, milestone, tag, energy; only when command available); keyboard move uses same command; moving to top/bottom; hidden columns; show empty groups; create in column |
| Timeline | Projects, goals | Horizontal time axis; rows = items or grouped; bars from start (`SCHEDULED`) to target (`DEADLINE`); milestone diamonds; dependency arrows for `Depends on` among projects/goals | Zoom week/month/quarter/year; scroll time; no issue rows; drag bar edits dates only when proposed schedule command exists; otherwise read-only with detail link |
| Calendar | Tasks, milestones, habits | Month grid and agenda list; entries on local calendar dates | Recommended Org-native view, not observed benchmark issue layout (see 5.5) |
| Outline | All nodes | File and heading tree with type/state markers | Org-native navigation; expand/collapse, keyboard hierarchy, notes included |

### 5.4 Display options matrix

| Option | Applies to | Values / default | Persistence |
| --- | --- | --- | --- |
| Layout | Tasks views: List/Board; projects, goals: List/Board/Timeline; Inbox, My Work, Archive: fixed | Saved default per view; personal override device-local; `Cmd/Ctrl+B` toggles List/Board | View definition + device-local override |
| Grouping | Task: None, Status (state), Status category, Priority, Project, Parent task, Milestone, Label/tag, Energy; Project: Status, Priority, Goal, Target date, Start date, Tag; Goal: Status, Priority, Area, Target date | View default; My Work default Focus; Triage/Inbox/Activity only ordering and grouping none | View definition + override |
| Sub-grouping | List and Board where supported | None default; secondary dimension from allowed grouping fields; board rows = swimlanes | Device-local unless saved |
| Ordering | List views; Board columns manual only | Manual (`EXP_RANK`), Priority (default where specified), Deadline, Scheduled, Title, Target date, Start date | View definition + override |
| Sort direction | All except Manual | Ascending/descending; default descending priority, ascending dates/title | View definition + override |
| Nested sub-tasks (list) | Task list views | Off by default in All/Active/Backlog; toggle shows children indented under parents; parent without visible children unaffected. My Work and project Issues default On | Device-local |
| Show sub-tasks only / parents only filters | Task views | Via Filter (`parent` conditions); no separate toggle required | Filter/view |
| Show empty groups | List/Board | Off default; On default for status Board (declared states shown) | View definition + override |
| Show archived | Task/project/goal/note views | Off default; On includes effective-ARCHIVE items with badge | Device-local override |
| Show completed/canceled | Task views | Shown in last groups unless filter; can hide via filter; project/goal lists offer Completed visibility: hide, last 7 days, last 30 days, all (default last 30 days in Completed group) | View definition + override |
| Show triage/inbox tasks in project Issues | Project Issues tab | Off default (benchmark hides triage in project views); hidden count noted and still included in project progress | Device-local |
| Hidden columns (board) | Board | Hide via column menu; listed at board end and in Display; hidden columns do not accept drops | Device-local |
| Zoom | Timeline, Calendar | Timeline default Month; Calendar default Week (agenda alongside); options Week/Month/Quarter/Year for timeline, Day/Week/Month for calendar | Device-local |
| Display properties | All list/card views | Per entity defaults in 4.6; ordered toggle checklist | View definition + override |
| Count vs effort totals | Group headers and view header | Count default; toggles to summed effort where estimates exist | Device-local |

Grouping by properties not in the shared query language (project, parent,
milestone, energy, tag) requires extending query/evaluation or evaluating the
grouping in the frontend over fully loaded results. Either way the filter
string remains the shared query language; diagnostics must not claim filter
support that the server query cannot express. Backend contract dependency,
section 7.

### 5.5 Calendar view (recommended, Org-specific)

The benchmark documentation reviewed defines list, board and timeline layouts
and due-date filters; it does not expose a first-class issue calendar view.
Exponential should add a calendar because its planning model is date-centric.

- Views: Month grid plus collapsible Agenda list for the visible range
  (default), Week, Day.
- Entries:
  - Task on its `DEADLINE` (labeled Due, red/overdue state derived from local
    today; date-only spans the whole day; date-time placed at local time).
  - Task on its `SCHEDULED` (labeled Scheduled, distinct icon; future
    deferral).
  - Milestone at `DEADLINE` (diamond).
  - Habit/repeating task occurrences according to Org repeater semantics
    (`+`, `++`, `.+`, max bound for habits) computed by core recurrence rules,
    not ad hoc browser math.
- Overlap of scheduled and deadline on one task shows two distinct chips; no
  deduplication.
- Clicking a chip opens peek; keyboard navigation moves day/week and opens
  selected entry. No drag editing in v1 (would need schedule command and
  preview); "Reschedule" in peek is the write entry when available.
- Unscheduled tasks appear in a side "No date" tray, collapsed by default, not
  as fake all-day events. Dates use local calendar days and never convert to
  UTC instants (Current schema planning rules).

### 5.6 Timeline and roadmap

- Scope: projects and goals only. Tasks appear in list, board and calendar,
  not on the project timeline (matches observed benchmark restriction).
- Project bar: from `SCHEDULED` (start) to `DEADLINE` (target). Missing start:
  bar starts at target with a "no start" marker; missing both: Undated group
  below dated rows. Derived/actual completion is not fabricated; no predicted
  completion date.
- Goal rows group contributing projects; nested sub-goals roll up. Goal bar uses
  its own `SCHEDULED`/`DEADLINE` when present, else spans contributing project
  bars visually with a "derived span" style; no writes.
- Milestones as diamonds at target date on project bars, with progress on
  hover/click.
- Project/project and goal/goal `Depends on` relations draw end-to-start
  arrows (from prerequisite target end to dependent start). A dependency is
  drawn violated when the prerequisite is not Completed and the dependent has
  started (`SCHEDULED` reached) or its start date is before prerequisite target
  end; violated style plus text, not color alone. No dates on an end: no arrow
  in timeline, relation still shown in detail.
- Zoom: Week, Month (default), Quarter, Year. Scroll buttons and horizontal
  scroll/trackpad; keyboard moves focused time cursor.
- Drag to reschedule is disabled until a previewed schedule command exists. No
  dependency creation by dragging in v1 (add relation from detail).

### 5.7 Saved views

A saved view is a declarative, non-executable value with:

| Field | Required | Content |
| --- | --- | --- |
| `id` | Yes | Stable view identifier independent of label; created once |
| `label` | Yes | Display name, unique case-insensitively recommended; renameable |
| `entity` | Yes | `task`, `project` or `goal` |
| `query` | Yes | Canonical shared query string, e.g. `kind:task tag:health state:NEXT sort:priority deadline:today` |
| `layout` | Yes | One supported layout for entity |
| `grouping` | Yes | None or one supported group key |
| `subgrouping` | No | One secondary group key or none |
| `ordering` | Yes | Manual or supported sort key; direction except for Manual |
| `display_properties` | Yes | Ordered visible property IDs |
| `flags` | Yes | show_empty_groups, nested_subtasks, show_completed_window, board hidden columns |

Behavior:

- Query is exactly the shared query language semantics from Org schema
  (`kind:`, `state:`, `tag:`, `priority:`, `scheduled:`, `deadline:`,
  `archived:`, free text, `group:`, `sort:`); saved view columns extend it
  without adding executable syntax. The view's grouping/ordering fields are
  authoritative UI state and map to the query `group:`/`sort:` clauses for
  parity; if both present they must agree (validation error at save time).
- Scope: task views cover the whole vault or an area/project/label context
  when embedded on that page. Project and goal views filter their entity kind.
- Create: from `/views` ("New view" choosing entity) or from a filtered
  built-in view using Save view (observed `Alt/Option+V` shortcut
  recommended); built-ins cannot be overwritten, only Save as new view.
- Edit: name menu → Edit view (label, query); Duplicate view; Delete view with
  confirmation stating it is shared/versioned in the vault.
- Favorites: star adds to sidebar Favorites; also listed under Views.
- Ownership field is not useful single-user; do not display.
- Saved views attached to project (contextual views) are deferred; project
  Issues tab already covers scoped work. Goal view attachments are deferred.
- Persistence: shared definitions live in a version-controlled Org note
  (Recommended representation: a dedicated note such as a views file using
  headline per view with a plain-text definition block containing label,
  entity, query and display fields; parsed as data only). Because schema v1
  reserves no view syntax, introducing this representation needs a documented
  convention and tests that preserve unrelated bytes; until then views may be
  stored device-locally with a clear label "This device only". Personal
  overrides (layout, grouping, hidden columns, display property overrides)
  are device-local by default and never rewrite the shared definition. Saving
  overrides back to a saved view definition is an explicit command.
- Built-in views cannot be deleted; Reset display overrides restores defaults.

### 5.8 Inbox and triage actions

Adapted from observed benchmark triage actions (accept, decline, duplicate,
snooze) to Org:

| Action | Effect in Org | Preconditions / UI |
| --- | --- | --- |
| Accept | Set state to `TODO` (default) or `NEXT` (choice); optionally set priority/date after in same flow | Validated state command; repeating task use completion only for closing, not accept |
| Schedule | Set `SCHEDULED` date/time (optional deadline) | Proposed schedule command; date picker accepts structured date input only in v1 |
| Duplicate | Add `Duplicate of:` relation + set state `CANCELLED` | Target picker excluding self; preview both changes; single validated batch/operation; if unavailable disabled |
| Cancel / decline | Set state to `CANCELLED` | Optional note cannot be auto-appended without body-edit command; v1 no comment prompt |
| Snooze | Device-local hide until chosen local datetime or until new activity on task if detectable from snapshot revision | Never writes `SCHEDULED` or vault properties; hidden in Snoozed tab |
| Keep in Inbox | No action | Default |
| Enforce priority before leaving | Optional per-vault setting (device-local) warning only | Not a hard block unless user enables it; benchmark can require priority |

Triage does not apply to every inbox task's origin; all `INBOX` tasks
regardless of source (CLI capture, external editor, agent) enter the same queue.

## 6. Mapping to Org schema and local-first boundaries

### 6.1 Concept mapping

| Benchmark concept (Observed) | Org representation (Current unless marked) | Support level | Notes |
| --- | --- | --- | --- |
| Issue | Task headline with workflow keyword; `EXP_TYPE: task` | Direct | Needs ID for persistent edits |
| Sub-issue / parent issue | Nested task headline | Direct with different inheritance | No state/priority/project inheritance; tags and energy inherit per schema |
| Workflow status | File `#+TODO` keyword | Direct | Categories derived; custom state classification needs device overrides |
| Custom workflow states | Declared keywords | Direct | Unknown semantics classified conservatively |
| Workflow category | Derived (Recommended) | Adapt | Not persisted |
| Priority | `[#A]`, `[#B]`, `[#C]`, absent | Adapt | Urgent unsupported as value |
| Estimate | `EFFORT` duration | Adapt | No scales/points; no imputation |
| Due date | `DEADLINE` | Direct | Date-only due through that day |
| Start/defer date | `SCHEDULED` | Direct | Not the same as due |
| Created/updated timestamps | Not stored reliably | Excluded/deferred | TODO IDX open item for creation timestamp |
| Labels | Org tags incl. `#+FILETAGS` and ancestor tags | Direct | Effective tags; rename/merge needs previews |
| Label groups | None | Deferred | Plain tags only |
| Assignee / creator / subscribers | None | Excluded | Single user |
| Project | `EXP_TYPE: project` | Direct | Status/progress derived |
| Milestones | `EXP_TYPE: milestone` under project | Direct with structural membership | No shared milestones |
| Project lead/members/teams | None | Excluded | |
| Project status | Derived or optional explicit project keyword | Adapt | No stored custom statuses |
| Project health/updates | None | Excluded v1 | Deterministic risk hints later (PLAN-5) |
| Initiative | `EXP_TYPE: goal` | Adapt | Projects contribute via `Contributes to:` or containment |
| Sub-initiative | Nested goal | Adapt | Structural nesting; no multi-parent beyond contributions |
| Cycle | Derived local-date window + device-local config | Adapt | No stored membership; rollover deferred |
| Issue relations | Labelled `id:` lines in body | Direct | Inverse derived |
| Duplicate | `Duplicate of:` + Canceled state | Adapt | Previewed combined operation |
| Documents | `EXP_TYPE: note`, file or headline | Direct | Read-only body until edit command exists |
| Project resources | Notes with `Part of:`/`Related to:` | Adapt | No uploads/attachments |
| Comments/reactions | None | Excluded v1 | Body notes are not comments |
| Activity feed | Derived from logbook, planning timestamps, clocks, revisions | Adapt | Gaps are shown honestly |
| Notifications | Device-local (PLAN-10) | Adapt | Never vault metadata |
| Views | Shared saved definition + local overrides | Adapt | See 5.7 |
| Search | Core index full-text + shared query language | Direct | No client replica |
| Archive | Effective `ARCHIVE` tag | Direct | Restore via proposed command |
| Delete/trash | `node.delete`; no trash store | Adapt | No 30-day recovery promise |
| Workspaces/teams/members/roles | None (vault session, optional Areas) | Excluded/Adapt | |
| Integrations, public links, sharing, email intake | None | Excluded | Loopback only, no outbound |
| SLAs/releases/customers/asks | None | Excluded | |
| Dashboards/insights | None v1 | Deferred | PLAN-8 personal insights |
| In-app agents / AI generation | None in frontend v1 | Excluded as UI feature | Local CLI/MCP agent interfaces remain separate (ADR 0007) |

### 6.2 Shared views, persistence and device-local state

| Data | Store | Versioned | Recovery after index deletion |
| --- | --- | --- | --- |
| Tasks, projects, goals, milestones, notes, tags, states, dates, relations | Org files | Yes (Git) | Fully recovered by scanning files |
| Workflow declarations | `#+TODO` in Org files | Yes | Recovered |
| Archived state | Effective `ARCHIVE` tag | Yes | Recovered |
| Saved view definitions | Vault Org note when convention adopted; otherwise device-local | Depends | Device-local views lost on new device; document |
| Favorites, recent items, favorite folders | Device-local browser storage | No | Lost; never affects vault state |
| Sidebar collapse, last route, zoom, layout/display overrides, group collapse | Device-local browser storage | No | Lost |
| Notification read/snooze state, local write journal, local snooze of inbox tasks | Device-local browser storage | No | Lost; never represented as vault facts |
| Cycle configuration | Device-local v1 | No | Lost; derived windows change after reconfiguration |
| Connection token | In-memory only (Current web preview) | No | Never stored |
| Index database | Disposable derived cache | n/a | Rebuilt |

Device-local storage must be namespaced by vault identity (canonical vault
path or stable vault ID supplied by the service) and must not be written to the
vault or to a remote origin. Clearing site storage must leave the vault intact.

### 6.3 Local-first and session rules

- Frontend loads only bundled assets from the loopback origin. No CDN fonts,
  icons, telemetry, analytics, remote images or external requests, including in
  rendered Org bodies.
- The client never keeps a second authoritative replica or an offline write
  queue. Last snapshot is read-only when disconnected or stale.
- Writes require connected, fresh snapshot, writable vault, exact target IDs
  and file revisions from the snapshot; mutations are never applied
  optimistically to the displayed snapshot before confirmation and refresh.
- Use existing error behavior: stale conflict forces Reload before further
  edits; retry conflict requires fresh capability; uncertain outcome requires
  reload and inspection, never automatic retry.
- Every command published in UI has a command name and explicit target. Buttons,
  keyboard shortcuts, menus, drag/drop and command menu route to the same
  command with the same validation (ADR 0005).
- Org content is data: render as text/DOM text nodes, never `innerHTML`,
  never execute source blocks, file-local variables, macros or evaluation.
- Planning dates use local calendar dates supplied by snapshot `today`;
  relative date views and overdue flags recompute when a new snapshot reports a
  new `today` after Reload.

### 6.4 Frontend data contract gaps

Current snapshot nodes expose id, path, byte start, title, workflow keyword,
terminal flag, key, kind, priority, tags, archived, scheduled, deadline, rank,
body, outline level and epic grouping. To implement this specification the
service contract needs extension (proposed, not existing):

| Need | Missing data / capability |
| --- | --- |
| Effort and energy fields | Node `effort` (duration), effective `energy` |
| Closure and clock history | `closed`, clock intervals, logbook entries |
| Relations | Structured edges with kind, source ID, target ID, resolution status (resolved, missing, ambiguous) |
| Membership / hierarchy | Parent ID, child IDs, explicit `Part of`/`Contributes to` links for project/goal/area/milestone rollups |
| Per-file workflow declarations | Workflow keyword list/order and terminal split per source file, diagnostics for unsupported declarations |
| Diagnostics | Ambiguous IDs, duplicate keys, invalid tasks, missing prerequisites, dependency cycles |
| Arbitrary queries and grouping | Evaluate shared query filters/group/sort beyond five built-ins (for filtered views, saved views, project/goal scopes) |
| Saved view definitions | Convention and read/write path for view records in vault notes |
| Write commands | Proposed commands in 6.5, preview/batch, and completion-with-repeater operation |
| File revision per node | Revision for write preconditions (service already tracks per file; expose with snapshot) |
| Change/activity attribution | Optional change feed events with actor label; never required to render current state |

The service should keep read endpoints cheap: full snapshot refresh after
mutations, conditional unchanged checks with `known_revision` and `today`, and
no automatic polling that silently replaces stale views.

### 6.5 Commands

Current shared domain commands (exact names from `system.commands`):

| Command | Target + payload | Writes | Used by | Availability |
| --- | --- | --- | --- | --- |
| `node.create` | Node ref (provisional), title, entity type, optional parent; task requires valid state | New headline/node | New task, subtask, project, goal, milestone, note | Core command exists; browser mutation wiring partial (only title edit currently wired) |
| `node.set_workflow_state` | Target ID, state keyword | Headline keyword | State selectors, board column move, Quick complete for non-repeating, triage accept/cancel | Core command exists |
| `node.set_parent` | Target ID, optional parent ID | Refile subtree | Move under parent, board/list regrouping by parent where applicable | Core command exists |
| `node.set_rank` | Target ID, optional rank | `EXP_RANK` property | Manual ordering, card moves to top/bottom | Core command exists |
| `relationship.add` | Edge source, kind, target | Labelled relation line | Relate, block, duplicate link, contribute, part of | Core command exists |
| `node.edit_title` | Target ID, title | Headline title | Inline title edit in detail/peek | Core + browser wired |
| `node.archive` | Target ID | Archive representation | Archive action | Core command exists |
| `node.delete` | Target ID | Removes subtree | Delete action with preview/confirmation | Core command exists |

Proposed commands needed for the fields and actions in this specification
(none are claimed as implemented):

| Proposed command | Purpose | Notes |
| --- | --- | --- |
| `node.unarchive` | Remove archive state | Required for Restore |
| `node.set_priority` | Set/clear `[#A]`/`[#B]`/`[#C]` | Board priority group moves, priority picker |
| `node.set_tags` / `node.add_tag` / `node.remove_tag` | Local tags only; preserve inheritance | Tag editing must never rewrite inherited file/ancestor tags unintentionally |
| `node.schedule` | Set/clear `SCHEDULED`, `DEADLINE`; date or datetime | Must preserve repeaters unless explicit edit; validate Org timestamp forms |
| `node.set_effort` | Set/clear `EFFORT` | Validate duration |
| `node.set_energy` | Set/clear `EXP_ENERGY` | Local override semantics |
| `node.complete` / `node.reopen` | Completion with repeater advancement, reopen state and logbook entry | Repeating tasks must not use bare state command |
| `node.edit_body` | Precise span edits for notes, project description, doc body | Preserve unrelated bytes/blocks; checklist edits separate or included |
| `relationship.remove` | Remove one relation edge | Never touch unrelated body lines |
| `node.set_key` | Assign/change `EXP_KEY` with uniqueness check | Explicit action only; never on read |
| `node.set_type` | Promote note/capture to typed managed node | Adoption flow with preview |
| `node.duplicate` | Copy node with new IDs | Copy does not reuse IDs |
| `view.save` / `view.update` / `view.delete` | Saved view definition writes | Via vault-note edit; not executable code |
| `batch.preview` / `batch.apply` | Multi-field actions (triage duplicate, bulk edits) | Preview shows exact spans; apply revision-checked, retry-keyed |

UI rule for unavailable commands: hide create buttons in read-only mode; when
the vault is writable but a specific proposed command is not registered,
render the field/action disabled with tooltip "Not available yet" and never
persist the change elsewhere.

## 7. Recommended defaults and open decisions

| ID | Question | Recommended default |
| --- | --- | --- |
| D-01 | Existing "Inbox" view shows `INBOX` tasks; benchmark Inbox is notifications and Triage is intake | Keep **Inbox** as the unprocessed task queue (it maps benchmark Triage) and call notifications **Activity**. Put triage actions in Inbox. Avoids breaking current web/egui routes and the Org meaning of `INBOX`. |
| D-02 | Existing built-in `backlog` view lists all non-archived tasks grouped by top-level heading; benchmark Backlog means backlog-category tasks | Make `/backlog` the Backlog-category view (SOMEDAY). Preserve the all-tasks-grouped-by-heading behavior as a saved default view or `/tasks?group=...`; update built-in view definitions and tests deliberately. Keep `/tasks` and `/active` as new named built-ins. Legacy `/outline` and `/list` remain aliases for Outline and All Tasks. |
| D-03 | My Work tabs adapted from benchmark assigned/created/subscribed/activity | Use Focus, Due, Waiting, Inbox, Activity. Created/subscribed do not exist for one user. |
| D-04 | No Urgent priority in Org | Three levels plus none; Urgent only as a clearly labeled preset filter. Revisit only with a schema ADR. |
| D-05 | Project status not stored by schema | Derive status; optional explicit workflow keyword on project headlines overrides derivation. Never write derived status. |
| D-06 | How projects belong to goals | Accept `Contributes to:` relation and structural containment; deduplicate; support multiple goals. Prefer explicit relation for non-contained projects. |
| D-07 | How tasks belong to milestones | Structural containment only in v1; `Part of:` to a milestone is display-only relation. |
| D-08 | Cycle storage | Derived local-date windows from device-local config v1; no cycle property or automatic rollover. Persistent assignment is a future schema decision. |
| D-09 | Category of custom workflow keywords | Deterministic defaults in 3.2 plus device-local overrides; never write category metadata into `#+TODO`. |
| D-10 | Shared saved view storage | Versioned Org note with declarative data only, after documented convention; until implemented, device-local views explicitly labeled. Personal overrides always device-local. |
| D-11 | Editing archived items | Read-only until restored through `node.unarchive`. |
| D-12 | Duplicate action atomicity | Requires preview + combined validated operation; disabled otherwise. |
| D-13 | Status updates/health in projects/goals | Omit structured updates/health v1; activity derived from recorded facts; risk hints later (PLAN-5). |
| D-14 | Board category order vs raw declaration order | Default Board status columns in category order; offer Declaration order display option. |
| D-15 | Empty group visibility | Board grouped by status shows all declared states including empty; other groupings hide empty groups by default. |
| D-16 | Timeline drag editing | Read-only in v1 until schedule command + preview exist. |
| D-17 | Calendar scope | Add recommended Org-native calendar for tasks/milestones/habits; never treat SCHEDULED as due. |
| D-18 | Search ranking | Use index contract only; no client fuzzy ranking or stop-word logic beyond core; cap rows with total shown when server provides it. |
| D-19 | Archive restoration / delete trash | No trash store; only undo where supported; cancel is preferred over delete. |
| D-20 | Inbox snooze | Device-local only; does not change workflow or planning dates. |

## 8. Acceptance criteria

Each criterion is testable against a temporary vault copy; fixtures must
compare bytes before and after reads.

### Information architecture and navigation

- **IA-1** Sidebar renders groups in the order of 2.2, hides Favorites until
  non-empty, hides Areas until an area exists, and never renders a Teams
  section or assignee/member controls.
- **IA-2** Collapsing any sidebar section updates only device-local storage;
  vault bytes are unchanged; reload restores collapse state.
- **IA-3** Navigating among Inbox, My Work, Projects, Views, Goals, Cycles,
  Notes and Archive changes the URL to the routes in 2.7 and browser
  back/forward restores the previous view.
- **IA-4** Opening `/tasks/<OrgID>` for a task with unique `EXP_KEY` shows the
  same task as `/keys/<EXP_KEY>`, and the alias route canonicalizes to the ID
  route. A duplicated key opens an ambiguity page listing every match and
  performs no navigation to a guessed task.
- **IA-5** A deep link to an unknown ID shows a Not found state without
  selecting the first task in the vault.
- **IA-6** Opening an archived task via link shows the archived banner and
  leaves state/title/tag editing and drag/drop disabled.
- **IA-7** Favorites can add, reorder, fold into a single-level folder and
  remove a task, project, goal, note and saved view; all changes survive reload
  via local storage and produce an empty vault diff. A deleted or missing
  target renders an unavailable row, not another item.
- **IA-8** Recent items show the last 25 opened entities newest first without
  duplicates, and update after opening items from search, project lists and
  task links.
- **IA-9** Command menu opens from any page, lists contextual actions and
  navigation, and every enabled domain action displays its bound key and
  invokes one named command with an explicit target.
- **IA-10** Global search with bare terms finds matches in title, body, tags
  and `EXP_KEY`; an exact `EXP_KEY` returns the archived task too. An invalid
  filter reports a byte-offset diagnostic and does not widen the result set.
- **IA-11** In-view search filters visible rows by title or ID as text is
  typed; Escape restores full membership, scroll position and focus; saved view
  definition is unchanged.
- **IA-12** With internet access disabled, the page loads and every view,
  search and preference action works from the loopback origin with no failed
  external requests.
- **IA-13** Disconnecting after load keeps the last snapshot visible, marks it
  stale, disables writes/drag/drop, and only explicit Reload replaces data or
  clears stale state. A date rollover reported by the snapshot also marks
  relative-date views stale.
- **IA-14** In read-only mode every create/edit/archive/delete control is
  unavailable with a readable reason; browsing, search, favorites and display
  options still work without vault writes.

### Entities and workflow

- **WF-1** For a file declaring the default workflow, Board status columns
  appear in order `INBOX, SOMEDAY, TODO, NEXT, ACTIVE, WAITING, DONE,
  CANCELLED`, including empty declared columns, and each column's tasks match
  the state icon category mapping in 3.2.
- **WF-2** A file with `#+TODO: BACKLOG TODO REVIEW | DONE WONTDO` treats
  `BACKLOG` and `REVIEW` as declared active keywords grouped as Unstarted by
  default and `WONTDO` as a terminal keyword grouped as Completed by default;
  setting a device-local Canceled override for `WONTDO` changes grouping and
  progress only and leaves the vault byte-identical.
- **WF-3** Changing a task to DONE leaves subtask keywords unchanged; a
  completed subtask does not change its parent keyword (Current rule).
- **WF-4** Completing a repeating task retains its Org ID, advances every
  repeating `SCHEDULED`/`DEADLINE` timestamp, resets to the reopen state and
  appends the completion log entry; plain state edits cannot produce a
  half-updated repeat.
- **WF-5** Priority displays `[#A]` as High, `[#B]` as Medium, `[#C]` as Low,
  absence as No priority, and sorts no-priority tasks last in both directions.
  No UI control can store Urgent.
- **WF-6** Effort `0:45` displays as 45m, sums as 45 minutes with other
  explicit durations, and tasks without EFFORT are counted separately as
  unestimated; no value is imputed as 1 point.
- **WF-7** Effective tags on a task combine file tags, ancestor tags and local
  tags, and a tag view lists exactly tasks whose effective tags contain the
  exact tag.
- **WF-8** A task nested under a milestone nested under a project counts in
  both milestone and project progress; a task directly under the project
  counts only in project progress. Canceled tasks are excluded from numerator
  and denominator; zero eligible tasks shows "No tasks", not 100%.
- **WF-9** A project with no workflow keyword shows derived status per 3.7 for
  fixtures where all work is open, one member is ACTIVE, all members are
  DONE/CANCELLED, and where the project has explicit DONE/CANCELLED. Derived
  status changes never modify the file.
- **WF-10** A project with `Contributes to: [[id:goal]]` appears in the goal's
  direct projects and a project nested under a sub-goal appears as rolled up
  in the parent goal; progress counts a shared task once per goal.
- **WF-11** Marking a duplicate preview shows both the `Duplicate of:` line and
  the Canceled state change; cancelling writes nothing; confirming creates one
  relation and one state change with no other body edits.
- **WF-12** Unfinished prerequisites block a dependent in every state;
  canceled, missing and ambiguous prerequisites are reported as diagnostics
  and do not count as satisfied; dependency cycles are reported by path.
- **WF-13** A file without `#+TODO` recognizes only TODO and DONE as states;
  another uppercase word is not rendered as a workflow state.
- **WF-14** A cycle window `[start, end)` lists as planned tasks with
  SCHEDULED inside the window, as completed tasks with DONE and CLOSED inside
  the window, and as carryover open tasks scheduled before window end; tasks
  without CLOSED are separated and never invented as dated completions.

### Views and field priority

- **V-1** Inbox lists only non-archived `INBOX` tasks, supports accept to TODO
  or NEXT, schedule, duplicate, cancel and device-local snooze, and has no
  board layout option.
- **V-2** My Work Focus fixture placed in one vault yields groups in the exact
  order Overdue, Due today, Active, Ready, Upcoming, Unstarted, Blocked/
  waiting, Inbox, Someday, with a future-SCHEDULED NEXT task absent from Ready
  and an overdue task appearing once in Overdue.
- **V-3** All Tasks, Active and Backlog return the exact membership in 5.1;
  archived tasks are excluded by default and included when archived:true is
  active.
- **V-4** Toggling List/Board preserves filter, grouping and ordering (with
  manual ordering only on board columns where configured). Moving a card from
  `TODO` to `ACTIVE` commits exactly one `node.set_workflow_state` for the card
  ID and after save the outline shows the task under its original parent with a
  new keyword and unchanged rank semantics.
- **V-5** Group headers show count by default and summed effort after toggle;
  toggling display properties changes only visible fields, never which tasks
  are listed.
- **V-6** Project Issues tab excludes INBOX tasks by default, shows a note that
  n are hidden and still counted in progress, and includes them when "Show
  triage issues" is enabled.
- **V-7** Timeline renders only projects/goals, places project bars from
  SCHEDULED to DEADLINE, puts undated projects in Undated, draws milestone
  diamonds on target dates, and renders a violated dependency with a distinct
  non-color-only style.
- **V-8** Calendar places a date-only DEADLINE task on that local date through
  the full day and a SCHEDULED task with a distinct Scheduled marker; a habit
  occurrence matches core recurrence evaluation for the fixture; unscheduled
  tasks stay in the No date tray.
- **V-9** Saving the current filter succeeds only when the view has a label
  and valid query; the saved view appears in sidebar Views/Favorites and
  reopens with the same membership. Editing its label does not change its ID
  or entity membership.
- **V-10** Changing grouping, visible properties or hidden board columns
  stores a device-local override, leaves vault bytes unchanged, and Reset
  display overrides restores the saved view definition.

### Boundaries and writes

- **B-1** Every vault mutation in acceptance tests is sent with a target Org
  ID and expected file revision; stale revisions are rejected without file
  change and leave the UI stale until Reload (Current contract).
- **B-2** Searching, filtering, opening, sorting, favoring and collapsing
  sections produce zero vault bytes changed and no index writes beyond normal
  read reconciliation.
- **B-3** Deleting a task with subtasks previews the full removed subtree and
  dangling incoming links; cancelling leaves bytes unchanged; confirming uses
  `node.delete`; no trash UI or 30-day restore promise is shown.
- **B-4** Archiving hides the item from default views, includes it under
  archived:true and Archive, and never moves or rewrites unrelated file bytes;
  restore removes archive state through one command.
- **B-5** Proposed fields whose commands are not registered render disabled
  with a reason and never persist to local storage as vault-like state.
- **B-6** Removing the index and rebuilding from files restores every task,
  project, goal, milestone, state, tag, date, relation and archive state shown
  before; only device-local favorites, layout, cycle configuration and
  notification history are lost.
- **B-7** Org body content containing scripts, HTML, remote image links or
  file-local evaluation directives renders as inert text and triggers no
  execution or network request.
- **B-8** Multi-select bulk edit shows a preview of each affected node and
  span; applying uses one revision-checked operation per contract (batch if
  available), and one stale conflict aborts remaining writes and marks views
  stale.
