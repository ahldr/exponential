# Feature inventory and local adaptation

Research appendix; `docs/frontend-design.md` is normative.

**Research input for:** FRONT-2 (benchmark product research) and FRONT-1 (web-first
frontend direction ADR)
**Research date:** 2026-12-24
**Benchmark sources:** public product documentation, help centre pages and
changelog through the 17 December 2026 release (documents, automation dry runs,
cloud coding sessions, review agents, feedback-signal previews, dashboards,
update feeds, releases, desktop and mobile apps). The benchmark product is referred to
neutrally as "the benchmark issue tracker" or "the benchmark product".
**Repository sources:** `AGENTS.md`, `README.md`, `docs/org-schema.md`,
`docs/adr/0001`–`0014`, `docs/synchronisation.md`, `docs/index-benchmark.md`,
`docs/ui-verification.md`, `crates/daemon/README.md`, `crates/cli/README.md`,
and all of `TODO.org` at commit `b777fd0`. Companion research documents in
`docs/design/research/` (`01-product-model-and-information-architecture.md`,
`02-visual-design-system.md`, `03-interaction-model-keyboard-accessibility.md`,
`03b-keyboard-shortcuts-and-command-palette.md`,
`03c-editing-accessibility-state-tests.md`, `04-core-workflows-and-views.md`,
`04b-search-bulk-templates.md`) were consulted for shared terminology; this
document's key-binding section defers to `03b` where it supersedes the
canonical map in `04 §4.2`.

This document inventories the benchmark product's feature surface and adapts it
to Exponential's boundaries: one user, local-first, Org files as the source of
truth, loopback local services only, declarative automation without embedded
code, Git or file sync replication, and no hosted backend. Nothing here changes
a boundary; any adaptation that needs a new Org construct or an architecture
change is flagged for an ADR or schema revision.

## How to read this document

Priority codes used in every inventory table:

| Code | Meaning for Exponential |
| --- | --- |
| `P0` | Required for the web-first MVP that replaces the desktop preview for daily single-user planning. |
| `P1` | Next wave after the MVP is trustworthy; high personal planning value. |
| `P2` | Later, optional, or niche; valuable only after planning data and notifications exist. |
| `ADAPT` | Keep the user value only as a deliberately different single-user/local feature; never clone the benchmark mechanism. |
| `EXCLUDE` | Out of scope under `AGENTS.md` and ADR 0001/0006/0007/0009; do not build a local imitation. |

Priority is assigned for the product as a whole, not for a single ticket. The
roadmap in section 7 converts priorities into slices and re-maps backlog
tickets. Detailed specs for everything beyond basic issues and views are in
section 5. Ticket keys such as `VIEW-3` or `PLAN-10` refer to `TODO.org`.

### Benchmark model in one paragraph

The benchmark product is a hosted, multi-team product development tracker. A
workspace contains teams; each team owns a workflow, issue identifiers,
templates, cycles and triage; issues carry properties, relations, comments,
activity and links to projects, milestones, cycles, documents, releases and
customer requests. Projects group issues around an outcome and expose
milestones, health updates, dependencies, resources and a progress graph;
initiatives group projects and sub-initiatives under strategic objectives.
Views (list, board, project timeline) are saved filters plus display options.
Triage, request intake, customers and integrations form intake. Documents hold
knowledge, analytics and dashboards hold reporting, update feeds carry progress, and
Inbox, reminders and notification channels form attention management. After
2026 the product
also centres on hosted AI: an agent chat and agent platform, agentic
automations with prompts, MCP connectors and chat/code-hosting
triggers, triage intelligence, coding sessions, code review and review agents.
Almost all of that AI layer, and every team/admin/billing surface, is outside
Exponential's boundaries.

---

## 1. Comprehensive feature inventory

Area is the subsection and ID prefix: A work items and properties, B views,
planning, search and navigation, C capture, documents, templates, automation
and notifications, D insights, integrations, AI, mobile and administration.
Each table is self-contained. "Coverage" states what exists in this repository
today and which backlog key owns the gap, if any. "Risk" names the hardest
dependency or failure mode, not a schedule estimate.

### 1.1 Work items, properties and editing

| ID | Capability | Benchmark behavior | User value | Priority | Local-first / Org adaptation | Repo coverage, ticket or gap | Risk / dependencies |
| --- | --- | --- | --- | --- | --- | --- | --- |
| A1 | Issue as core work unit | Issue belongs to one team, needs title and status, gets a per-team human ID; can be archived, deleted, restored from recently deleted. | One durable unit for any actionable work. | P0 | Managed `task` headline with native Org `ID` and workflow keyword; `EXP_KEY` gives a human key; identity survives moves and renames. | Schema v1 DONE; `CORE-1`/`CORE-2` DONE; web views read tasks via `VaultViews`; no create/edit surface except title edit. `VIEW-3` TODO. | Org edits must stay span-precise; duplicate IDs must stay ambiguous. |
| A2 | Per-team custom workflows and status categories | Team defines ordered statuses grouped into Triage, Backlog, Unstarted, Started, Completed, Canceled; boards and lists group by status; moving an issue remaps status across teams. | Reflect the real stages of work and measure started/completed consistently. | P0 | File-level `#+TODO` sequence; keywords after the separator are terminal; schema defines INBOX, TODO, NEXT, ACTIVE, WAITING, SOMEDAY, DONE, CANCELLED. No team remapping; each file owns its workflow. | Schema + core DONE; Board reads declared keywords across files; `VIEW-1` DONE; custom columns/moves `VIEW-2` TODO. | Custom keywords have no built-in category mapping beyond terminal vs active; analytics must disclose unsupported keywords instead of guessing. |
| A3 | Priority | Issue priority: No priority, Urgent, High, Medium, Low; project and initiative priority separately. | Surface what matters and order work. | P0 | Native `[#A]`, `[#B]`, `[#C]`; absence means none. Query clauses `priority:A`, `priority:B`, `priority:C`. No urgent level in schema v1; Urgent must not be invented from tags or inferred silently. | Schema, core and query DONE; web property edit gap in `VIEW-3`. | Adding an urgent level or custom priority scale would be a schema change; avoid overloading `EXP_*` properties casually. |
| A4 | Labels and label groups | Team/workspace labels, single- and multi-select label groups, descriptions, label views and per-label grouping. | Cross-cutting classification across projects and areas. | P0 | Native Org tags including file tags, ancestor tags and local tags; effective tags inherit. Rename/merge/unused cleanup through `VIEW-10`; label groups are not native. Tag inheritance differs from flat benchmark labels; keep Org semantics. | Tags parsed, inherited and queried DONE; rename/merge `VIEW-10` TODO; label description/group metadata is a gap, do not add drawers casually. | Renaming inherited tags touches many spans; preview and reversible batches required. |
| A5 | Estimate / effort | Team estimate scale in points or T-shirt sizes; estimates roll up on cycles, milestones, projects and insights. | Capacity planning and estimate accuracy. | P0 | Native `EFFORT` duration (`0:45`). No points or T-shirt conversion in schema; display durations and sums. Missing effort stays missing. | `EFFORT` parsed; `CLOCK`/`LOGBOOK` parsed; query has no effort filter; rollups in `PLAN-4`, `PLAN-8`, `VIEW-5` TODO. | Summing durations and partial-day capacity needs explicit rounding rules; do not silently convert points. |
| A6 | Planning and lifecycle dates | Due date, created/updated/started/triaged/completed/canceled timestamps, calendar-day date filters. | Agenda, urgency, aging, cycle and lead-time calculations. | P0 | Native `SCHEDULED`, `DEADLINE`, `CLOSED`, `CLOCK`, state-change logs in `:LOGBOOK:`. Creation timestamp requires `IDX-9`; file mtimes and opaque IDs are forbidden as creation evidence. | Planning semantics `PLAN-2` DONE; repeaters/habits `PLAN-3` DONE; relative date query DONE; created filter `IDX-9` TODO; closed-date windows `IDX-8` TODO. | Missing history yields "unknown", never an estimate from filesystem metadata. |
| A7 | Assignee, creator, delegation | Single assignee, creator, delegated agent; auto-assign to self preferences; assignment notifications. | Ownership in a team. | ADAPT | Single user: no assignee field. "Mine" is every task. "Delegated to an agent" is a local agent workflow outside the Org schema. Inbox/active/waiting states replace ownership. | Not applicable; web shows no assignee columns. | Cloning assignees adds empty fields and fake collaboration; do not add. |
| A8 | Parent, sub-issues and rollups | Nested sub-issues in any team, progress cookies, sub-issue inheritance of project, nested display toggle and parent grouping. | Break work into steps and see derived progress. | P0 | Native outline nesting; `EXP_PARENT` for top-level nodes across files; `Part of:` for additional membership. Completing a parent never completes children. Progress derived from terminal states; cancelled excluded from delivered totals. | Outline, parent moves, refiling, extraction and inlining DONE; `VIEW-13` TODO for nested display and rollups; web outline view exists. | Cross-file hierarchy is two-part (physical nesting plus `EXP_PARENT`); move and extract must carry IDs and inherited meaning. |
| A9 | Relations and dependencies | Blocks / blocked by, related, duplicate; multiple links; dependency graph; duplicate merge moves attachments and requests; cancel/duplicate closes linked PRs. | Sequence work, surface blockers and merge duplicates. | P1 | Labelled `id:` link lines in node body: `Depends on`, `Related to`, `Duplicate of`, `Contributes to`, `Part of`. One direction stored, inverses derived; `Related to` symmetric. Duplicate IDs or missing targets stay unresolved. | Relationship model, inverse edges and cycle diagnostics DONE in core/org; query has no relation clauses; relation editing/display in `VIEW-3`, dependency views in `VIEW-6` TODO. | Dangling links and ambiguous IDs require explicit resolution; never silently drop. |
| A10 | Comments and reactions | Threaded comments, replies, edits, emoji reactions, @mentions, subscription from mentions; synced threads from integrations. | Discuss and record decisions next to work. | P1 | Single user: no multi-user threads or mention notifications. Use Org notes, body text, and `:LOGBOOK:` entries; an optional append-only local note/timestamp line only through validated edits. Reactions and mentions are excluded. | Org body and drawers edited via spans DONE; `VIEW-3` TODO for notes/checklists; `ROAM-7` TODO for briefs and notes. | Writing app chatter into Org files pollutes user formatting; never create sidecar comment databases as source of truth. |
| A11 | Activity feed and description history | Chronological property, comment and PR activity; description edit history with restore; first three minutes of changes not logged. | Audit what changed and recover earlier text. | P1 | Activity derives from Org timestamps, `:LOGBOOK:`, `CLOSED`, `CLOCK` and relations; text history lives in Git or backups, not a hidden store. Local view activity may merge derived events with a device-local operation journal that is explicitly non-authoritative. | State logs, clocks and timestamps parsed DONE; no populated activity UI. No dedicated ticket: needs a web activity derivation ticket. | Git history may be absent; local journal is lost with device state and must be labelled so. |
| A12 | Attachments, links and embeds | File uploads, external links, design/monitoring embeds, preview links, PR attachments. | Keep evidence close to the work. | P2 | Standard Org links and local file attachments referenced by relative path; `id:` links for vault nodes. No upload service; render link text, never auto-fetch remote previews or favicons. | Org link and ID resolution DONE (`ROAM-1`); no attachment UI. | Relative links break on moves; auto-fetching links leaks vault activity and IP; untrusted URLs need scheme filtering. |
| A13 | SLA | Response and resolution targets, SLA status property, filters, grouping, notifications; business hours. | Track service commitments. | ADAPT | Personal equivalent is a deadline or explicit service horizon; no SLA engine, business calendar or escalation. Do not map SLA to silent derived fields. | Not implemented; `PLAN-2` supplies deadlines. | Recreating SLA implies clocks, calendars and notification policy that the single user can express directly with dates. |
| A14 | Bulk selection and actions | Single-key selection, range selection, select-all in view, bulk property edits, move issues between teams, toolbar, context menu and command menu. | Process inbox and backlog quickly. | P1 | Multi-select over current view; every bulk action becomes a previewed batch of validated commands with per-item results and undo. Moving "teams" becomes moving parent/project. | Core previews/batches/undo `CORE-5` DONE; `VIEW-4` TODO for UI; web preview has no selection actions. | Partial multi-file failure needs explicit result reporting and recovery (`SYNC-3`, ADR 0011/0012). |
| A15 | Undo and recently deleted | Undo for most mutations; recently deleted areas retain issues, projects and pipelines for 30 days. | Recover from mistakes. | P1 | Session and device-local undo history stores before/after file bytes and revisions; only valid while revisions match. Deleted Org content is recoverable through Git/backups; no hidden server trash as source of truth. | Core undo `CORE-5` DONE; GUI undo `VIM-8` TODO; web undo has no ticket. | Multi-file undo must refuse on external edits; never replay uncertain writes. |
| A16 | Drafts | Temporary composer draft persists while navigating; saved drafts survive restart and logout for six months. | Avoid losing half-written work. | P1 | Device-local draft store outside the vault, keyed by vault identity, target node, base revision and timestamp; explicit apply or discard; never auto-apply after a stale revision. Clear on request; sensitive content stays local. | Egui draft ticket `GUI-7` TODO; web has none. | Browser storage is persistent sensitive data; pair with stale-revision refusal and expired draft cleanup. |
| A17 | Prefilled create URLs and create from selection | URL parameters prefill title, description, status, team, assignee, estimate, cycle, labels, project, milestone, links, template; create from highlighted text. | Reduce friction when capturing from another tool. | P2 | Local deep link to the app's create dialog with URL-encoded plain fields; never include tokens. Create from selection is a browser/OS capture concern; native clients add share sheet later. | No ticket; `MAC-1` and `AND-5` cover native capture only. | Expressing preferences as query params is safe only if values are validated and never script. |
| A18 | Mark as duplicate and merge | Mark duplicate with canonical issue; new issue becomes canceled; requests and attachments move; duplicate relation shown. | Reduce duplicate work. | P2 | Set `Duplicate of:` relation, cancel the duplicate, preserve both nodes and their notes. Never delete or merge bytes automatically. Optionally move notes as a previewed manual copy. | Relation model DONE; UI in `VIEW-3`/`VIEW-12`. | Merging content across two IDs is a high-risk write; avoid automatic body merging. |
| A19 | Email intake | Team or template email address creates or attaches email as issue; attachments up to 25 MB; no requester account needed. | Capture requests from outside the tool. | EXCLUDE | No hosted intake address or mail server. Use local share/quick capture and paste into inbox. See section 6. | None; out of scope. | Adds hosting, spam, identity and security surface. |
| A20 | Issue-level sharing | Enterprise feature to share individual issues with people outside the workspace. | External collaboration. | EXCLUDE | No accounts or external access; share an exported Markdown/Org file or a Git repository. | None. | Public links and guests contradict single-user loopback boundaries. |

### 1.2 Views, planning, search and navigation

| ID | Capability | Benchmark behavior | User value | Priority | Local-first / Org adaptation | Repo coverage, ticket or gap | Risk / dependencies |
| --- | --- | --- | --- | --- | --- | --- | --- |
| B1 | Built-in views and sidebar navigation | All Issues, Active, Backlog, My Issues, Triage, Cycles, Projects, Initiatives, Views, Inbox, Updates, Documents, Reviews; keyboard go-to sequences. | Immediate entry points to every kind of work. | P0 | Keep a small fixed set: Inbox, Backlog, Today/Upcoming, Outline, List, Board, later Projects/Goals, Notes, Review. No team scoping; views query the vault. | Five built-in views DONE in GUI and web (`VIEW-1`, `WEB-3`); additional planning views `PLAN-1` TODO. | Every extra default view adds navigation cost; keep sidebar curated and fold later views behind saved views. |
| B2 | Custom views | Save filtered issue, project or initiative views; duplicate, favorite, share links; team/project/workspace contextual views; attached views on projects. | Reuse a question without rebuilding filters each time. | P1 | A named `Query` with optional grouping/order/sort and subject (task, project, note). Store portable view definitions in vault Org notes (schema says shared views live in version-controlled notes); device-local overrides separate. Single user: no sharing, sharing links, owners or transfers. | Query type and reusable saved-query semantics DONE (`IDX-3`/`IDX-4`); storage format and UI not built; `VIEW-1` built-in only; `VIEW-8` display options TODO. | Saved view syntax must be documented and schema-approved; v1 reserves no executable view syntax, so keep it inert data. |
| B3 | Filters and operators | Filter menu (`F`) across status, assignee, priority, labels, project, cycle, dates, relations, links, milestones; operators is/is not/either/any/all/none; quick filter typing; filters in URL. | Narrow a large vault to relevant work. | P0 | Core query clauses: text terms, `kind:`, `state:`, `tag:`, `priority:`, `scheduled:`, `deadline:`, `archived:`, `group:`, `sort:`. Web filter bar builds those clauses; state reflected in local URL hash/query. | Query parsing/evaluation DONE (`IDX-4`); web filter UI absent; `IDX-8` grouped OR/NOT TODO. | Client and server must share one evaluator; never reimplement filter semantics in browser JavaScript. |
| B4 | Advanced nested filters | Visual builder for nested AND/OR groups with conditions. | Express "urgent or due soon, excluding blocked". | P1 | Extend shared query syntax with bounded groups (`IDX-8`); parser limits depth and input size; same canonical formatting; builder edits text or tree from the same AST. | `IDX-8` TODO. | Grammar ambiguity and evaluator divergence; bound depth and test round-trips. |
| B5 | Calendar-day and relative date filters | Today/Yesterday as calendar days, before/after windows, created/completed/canceled/closed dates, "Added to cycle" planned vs after start. | Plan by days and review completed work. | P1 | Core query has scheduled/deadline relative windows evaluated against caller `today`; local dates, inclusive windows. Add closed-date windows and created-date clauses via `IDX-8`/`IDX-9`; no cycle-added filter unless persisted cycles exist. | Relative scheduled/deadline queries DONE; closed/created clauses TODO. | Time zones and date-only deadlines: use caller-supplied local date and agenda zone consistently. |
| B6 | Natural-language and AI filters | Describe a filter in plain language; model chooses properties; also AI-suggested properties and duplicates in triage. | Lower filter-building effort. | EXCLUDE | Hosted AI is out. Deterministic quick-filter suggestions and a query builder are the local substitute; no natural-language parsing. | None. | Sends vault content to a service and cannot reproduce deterministically. |
| B7 | Grouping, sub-grouping and swimlanes | Group by status, assignee, project, priority, cycle, label, parent, SLA, customer, release; subgroup as swimlanes; sticky headers; drag between groups adopts properties; counts or estimate totals. | See structure across dimensions and move work with meaning. | P1 | Group by kind, state, priority (`Query` supports one group key), later by project/parent/tag/goal via `IDX-8`. Sub-grouping on board only; dropping into a group applies the corresponding property through validated commands. | Single grouping exists in query/DONE views; sub-grouping, sticky headers, drag semantics in `VIEW-8`/`VIEW-2` TODO. | Dragging across groups mutates a property plus rank atomically; previews and undo needed. |
| B8 | Ordering and manual rank | Order by status, priority, manual, created, updated, due date, link count; reverse; manual ordering writes shared order. | Prioritize within a group and keep intentional sequence. | P0 | `EXP_RANK` ASCII sort key persisted in Org; ranked first ascending bytewise, unranked after; ties by path and source position. Query sort keys: title, state, priority, deadline. Manual reorder writes ranks. | Rank command and ordering rules DONE; query sort subset DONE; board/list reorder UI `VIEW-2` TODO. | Rank edits are per-node writes; moving many cards needs ordered batch and collision-free rank keys. |
| B9 | List layout | Compact lists grouped by property, showing selected properties; toggle sub-issues and empty groups; completed horizon on project lists. | Dense scanning and fast keyboard triage. | P0 | Default layout for most views; dense rows with title and metadata columns; display properties configurable per view. | List view DONE in GUI and web preview; detailed properties and options `VIEW-3`/`VIEW-8` TODO. | Overloading rows destroys scan speed; virtualize long lists without breaking selection. |
| B10 | Board layout | Columns by grouping; drag and drop; hide columns; keyboard move to top/bottom; swimlanes; add in column; column counts/estimates. | Visualize workflow and flow. | P0 | Columns from workflow keywords in file order; moving a card changes workflow state and/or rank with preview and revision check. Drag and drop plus keyboard move must share commands. | Board read view DONE; custom columns/moves/drag/rank `VIEW-2` TODO. | Drag/drop is the main accessibility and data-integrity trap; pointer, keyboard and touch must emit the same command. |
| B11 | Timeline view | Projects only; zoom week/month/quarter/year; group by initiative/lead/status; overlay milestones, dependencies and team cycles; drag project and milestone dates. | See delivery sequence and crowding over time. | P1 | Project/area timeline built from project start/target dates and milestone dates; no separate dependency scheduler, show known `Depends on` edges. Use local dates; zoom week/month/quarter. | `VIEW-6` TODO (depends `PLAN-2`, `ROAM-1`). | Horizontal virtualization, date math around DST and date-only values; keep keyboard alternative as list/calendar. |
| B12 | Calendar view | No native issue calendar; team cycle calendar can be subscribed via .ics; a third-party integration supplied issue calendars. | Know what is scheduled each day and week. | P1 | Our own differentiator: week/month agenda of `SCHEDULED` and `DEADLINE` plus milestones, with drag-to-reschedule through revision-checked edits; day cells list tasks. | Not in benchmark; our `VIEW-6` asks for calendar; `PLAN-1` and `PLAN-11` related. | Same drag/accessibility rules as board; date-only all-day semantics. |
| B13 | Workload / capacity view | No native workload or resource-allocation view; cycle capacity dial uses recent velocity; timeline aids resource planning. | Avoid overcommitting a day or week. | P1 | Personal capacity and energy view: available effort per day set device-locally, committed effort from scheduled/deadline tasks, energy contexts from `EXP_ENERGY`; no users or allocation. | `PLAN-4` TODO, `PLAN-9` TODO. | Capacity numbers are personal configuration, not vault state; keep them out of Org and label estimates clearly. |
| B14 | Display options | Per-view layout, grouping, ordering, sub-grouping, visible properties, hidden columns, sub-issues toggle, empty groups, completed horizon, zoom; save personal or set default; `Shift+V`, layout toggle. | Make one view fit the task at hand. | P1 | Each view has a definition (query plus presentation) stored in its inert Org note; per-device overrides device-local. Toggling applies instantly and persists. All options keyboard-openable. | `VIEW-8` TODO; query grouping/sort partly DONE. | Divergence between stored view definition and local override needs a clear reset; no sharing defaults. |
| B15 | View sidebars and quick filters | Right sidebars summarize and quick-filter by assignees, labels, projects, health, milestones; Insights panel in sidebar. | Slice a view without leaving it. | P2 | Optional right sidebar with counts by tag/state/priority and quick toggles that add query filters; no people or teams. | Not built; `VIEW-8` related. | Sidebar filter state must round-trip through the query string, not a parallel hidden filter model. |
| B16 | View subscriptions | Subscribe personally or post to a chat channel when items enter, complete or cancel in a view. | Get notified of relevant changes. | ADAPT | Optionally treat a saved view as a notification source inside the local notification centre, with dedupe and quiet hours; no chat delivery. | `PLAN-10` TODO, depends on saved views and notification store. | Re-evaluating every saved view on every change is noisy and expensive; require explicit opt-in per view. |
| B17 | Peek preview | Hold or toggle Space over a row or card to preview details without opening; close restores position. | Inspect without losing context. | P1 | Keyboard-owned overlay anchored to selection; edits inside it use the same detail commands and revision checks; closing restores focus, scroll and selection. | `VIEW-11` TODO (currently depends on egui `VIM-1`). | Focus restoration across virtualized lists; avoid stale preview after external edits. |
| B18 | Favorites and folders | Favorite issues, projects, views, documents, cycles, labels, customers, dashboards, PRs, releases; folders; `O F` open; `Alt+F` toggle. | Pin frequently used work. | P1 | Favorites, folders and ordering reference stable Org IDs and live device-locally; delete or hide entries whose target vanished; never write into the vault. | `VIEW-9` TODO (depends `ROAM-2`, `VIM-5`). | Deleted or moved nodes must be resolved by ID, not path; device state is not synced. |
| B19 | Recents, history, tabs and deep links | Recent issues, recent searches, back/forward navigation, desktop tab history and pinned tabs, URL reflects filters and comma-separated issue lists, open in desktop app. | Move back and forth without losing place. | P1 | Client-side history per tab; route state in URL path and query; recent nodes/searches device-local; OS deep links open the local web app. Never put the access token in persistent or shareable URLs; the one-shot local launch URL allowed by ADR 0017 is stripped before RPC. | GUI tabs partial; web single page; `ROAM-3` TODO for deep links; history not ticketed. | Token provisioning on deep link; don't probe localhost ports from a web page. |
| B20 | Global search | `/` searches issues, projects, documents and comments; relevance orders active work first; 500-result cap; stop words; quoted exact terms; `@` property filters; sort by relevance/updated/created; recent searches. | Find anything in the vault quickly. | P0 | SQLite FTS5 over title, body, tags and `EXP_KEY`; same query language for filters; rank unstarted/active before done/archived, deterministic tie-break by node reference; result cap with paging; archived toggle. No semantic model in MVP. | FTS index, rebuild, incremental checks and benchmarks DONE (`IDX-1`–`IDX-6`); CLI search exists; web search UI absent. | Large result payloads hit the 1 MiB response cap; use a paged search method, not snapshot filtering. |
| B21 | In-view search and quick open | `Cmd/Ctrl+F` filters visible issue titles/IDs as you type; `O I` quick-opens recent issues by ID or title. | Find in the current list without leaving the keyboard. | P0 | Client-side title/key narrowing over the loaded view, clearly temporary and cleared by Escape; global quick open uses index search for IDs/keys/titles; both preserve selection rules. | GUI incremental search DONE; web absent. | Must not confuse temporary narrowing with saved filters; IME composition must not trigger navigation. |
| B22 | Query language and filtering API | GraphQL filter objects; UI filters mirror API filters; label group and relation filters. | Consistent counts everywhere. | P0 | One canonical query string in core and index, shared by CLI, views, web and MCP; canonical formatting round-trips; bounded, non-executable. | Query language DONE (`IDX-4`); grouped OR/NOT and closed dates `IDX-8` TODO. | Divergent client/server evaluation would break counts and saves; keep evaluator in core/index. |
| B23 | Keyboard-first navigation and command menu | Single-key actions, `G`/`O` sequences, `Cmd/Ctrl+K` command menu with entity prefixes, `?` shortcut help, context menus, modal states; shortcuts skipped while typing. | Work at keyboard speed without hunting menus. | P0 | DOM keyboard engine implementing the command-driven model of ADR 0005; shared command names; browser-conflict-safe bindings; command palette; visible mode/focus; remappable device-local keymap. | Egui VIM modes DONE (`VIM-1`, `VIM-2`); web has none; `VIM-5` remapping TODO. | Browser-reserved shortcuts, screen-reader browse mode and IME composition; see section 5.11. |
| B24 | Triage queue | Issues from integrations or non-members land in Triage; accept, decline, duplicate, snooze; priority can be required before leaving; snoozed hidden by default. | Process incoming work deliberately. | P1 | `INBOX` keyword tasks form the queue; actions set state, schedule, link duplicate and cancel through previewed edits; snooze hides locally until a time or new activity. No separate triage permission gate. | Built-in intake queue view (currently labelled Inbox) DONE; companion workflow spec exposes it as Triage; dedicated triage flow `VIEW-12` TODO; snooze semantics `PLAN-2` DONE in core. | Triage actions touch several properties; keyboard-first flow must preview and undo. |
| B25 | Triage responsibility and rules | Rotating responsibility, on-call schedule integrations; ordered filter rules update properties or route teams, conflicts surfaced; AI suggestions. | Route incoming work reliably. | ADAPT | Single user: no rotation or routing. Deterministic triage rules can be authored as declarative automation rules once RULE-2 exists; preview and ordered conflict report. | `RULE-2`/`RULE-3` TODO; `VIEW-12` TODO. | Ordered rules that mutate the same property need explicit conflict handling. |
| B26 | Cycles | Repeating 1–8 week team periods with cooldown, auto-created upcoming cycles (up to 15), auto-add active issues, rollover of unfinished issues, capacity from past 3 cycles, burn-up graph, success % (started counts 25%), cycle .ics subscription, start cycle today, date edits. | Rhythm of planning and delivery review. | ADAPT | No team cycle entity in Org schema. Adapt to local review periods derived from calendar weeks/months (no persisted cycle needed) plus `PLAN-1` weekly review, `PLAN-4` capacity, `PLAN-8` carryover and throughput. Persisting cycle membership would require a schema extension and ADR; do not add `EXP_CYCLE` casually. | `PLAN-1`, `PLAN-4`, `PLAN-8` TODO; `PLAN-6` weekly review; repeaters core DONE. | Auto-rollover silently moves work and breaks the "status changes do not move subtrees" simplicity; prefer explicit review actions. |
| B27 | Projects | Outcome-oriented grouping shared across teams; lead, members, status, priority, labels, start/target dates with coarse granularity (year to day), resources, dependencies, graph, templates, team-specific statuses/labels. | Organize multi-step deliverables with dates and context. | P1 | `EXP_TYPE: project`, finite work with optional goal parent, `SCHEDULED`/`DEADLINE` as start/target, `EFFORT`, tags, notes body, child tasks/notes, `Depends on` project links. No lead/members/teams; status from workflow keyword if typed with one. | Typed project model DONE; project list/detail, progress, deps and templates `VIEW-5` TODO. | Project dates can be coarse in benchmark; our dates are exact local dates, keep display honest. |
| B28 | Project milestones | Per-project milestones with optional target date, description, order, completion percentage (started counts immediately), current/next highlight, filter/group, drag on timeline, convert to project. | Mark phases and checkpoints. | P1 | Native `EXP_TYPE: milestone` node nested in or linked to one project; target via `DEADLINE`; ordering via `EXP_RANK`; progress derived from completed/started linked issues; can be moved to top level as project via existing moves. | Schema type exists; no UI or progress rollup; `VIEW-5` TODO. | Milestone membership must be Org-native (nesting or `Part of:`), not index-only. |
| B29 | Initiatives and sub-initiatives | Strategic objectives above projects; sub-initiatives; status, priority, labels, owner, lead team, target dates (year/quarter/month), resources, graph, health rollup, views, team-owned initiatives. | Connect projects to longer-term goals. | P1 | `EXP_TYPE: goal` nodes as goals/initiatives with child goals via outline, projects linked by nesting, `Contributes to:` or `Part of:`; target `DEADLINE`, `EXP_TYPE: area` for ongoing responsibilities. No owner/lead team. | Typed goal/area model DONE; rollups, goal views and neglected-goal review `VIEW-5`, `PLAN-5` TODO. | Coarse target dates in benchmark vs exact dates here; avoid pretending precision by storing quarter-only markers without schema. |
| B30 | Project and initiative updates / health | Structured updates with health (On track, At risk, Off track), rich text, automatic progress summary, reminder cadence per workspace/project, staleness detection, comments/reactions, chat posting; agent-written drafts. | Keep a narrative record of progress and risks. | P1 | Optional timestamped Org note linked to the project/goal (or child note heading) carrying health word in text; reminders from local notification settings; staleness derived from `CREATED` last note or local schedule. No agents or chat posting. | Not ticketed; closest `PLAN-6` weekly summaries, `VIEW-5`. | Health as free text is not queryable unless given a small, schema-approved convention; avoid over-engineering. |
| B31 | Update feed | Feed of project/initiative updates; For me / Popular / Recent; personal custom feeds; daily or weekly Inbox digest; audio playback. | Keep up with progress narratives. | P2 | Replace with local Review feed: updates from goal/project notes since last review, weekly digest in Inbox. No popularity, audio or multi-user feed. | `PLAN-6` weekly summaries TODO; not otherwise ticketed. | Low value for one user beyond the weekly review. |
| B32 | Curated priority order | My Issues groups assigned work by urgent, SLA, blockers, cycle, other active, triage, backlog, completed; sorting inside groups. | Know what to do next. | P1 | Single-user Focus view ranks ready work using priority, deadline/schedule, blockers, energy, capacity, waiting state, with brief reasons; excludes waiting and dependency-blocked work. | `PLAN-9` TODO (depends `PLAN-1`, `PLAN-2`, `PLAN-4`). | Ranking must be deterministic, explainable and never mutate Org. |
| B33 | Today, Upcoming, Waiting, Someday, weekly review | Not a single benchmark view set; assembled from filters, My Issues, cycles and Inbox. | Personal planning rhythm, the core of Exponential's roadmap. | P1 | First-class saved queries: Today (scheduled today or overdue/deadline due), Upcoming, Waiting (WAITING plus external blockers), Someday, Inbox; weekly review checklist view of stale goals, overdue, no-next-action projects. | `PLAN-1` TODO; `PLAN-5` TODO; query building blocks mostly DONE. | Needs reliable local "today" from caller and agenda timezone. |
| B34 | URL state and shareable filtered links | Filters, layout, and comma-separated issue lists encoded in URLs for copying to colleagues. | Return to a filtered view or bookmark it. | P1 | Local URLs encode view, query and selected node; no external sharing. Fragments may hold filter state. Never put bearer token in shareable or persistent URLs, referrer or browser history after the one-shot launch strip (ADR 0017). | Not built in web preview (single page, tabs in memory). | History/referrer handling with token auth; validate all params. |
| B35 | Team project statuses/labels and inheritance | Newer team-owned project statuses/labels and sub-team inheritance; lead-team concept for multi-team projects. | Team autonomy at scale. | EXCLUDE | No teams. A project's workflow is defined by its Org file; labels are Org tags. | None. | Team scoping is meaningless for one user. |

### 1.3 Capture, documents, templates, automation and notifications

| ID | Capability | Benchmark behavior | User value | Priority | Local-first / Org adaptation | Repo coverage, ticket or gap | Risk / dependencies |
| --- | --- | --- | --- | --- | --- | --- | --- |
| C1 | Documents | Documents live on projects, initiatives, teams, workspace home and issues; private drafts; nested pages up to five levels; sidebar documents list; project Overview tab. | Keep specs, briefs and decisions beside the work. | P1 | Org notes (`EXP_TYPE: note`) linked to projects/goals through nesting, `Part of:` or `Contributes to:`; nested pages become outline children or `EXP_PARENT` notes; a note can be a project brief or attached note. Files stay the unit of storage. | Notes parsed and indexed DONE (`IDX-1`); backlink/navigation `ROAM-2` TODO; note editing `ROAM-7` TODO; project overview `VIEW-5`/`VIEW-3`. | Editing rich text without rewriting Org bytes is the main risk; see section 5.7. |
| C2 | Document sharing and permissions | Share with members/guests, move to project/team for inherited access, workspace link sharing, public view-only links with quotas, revoke links, admin/team policies. | Publish and collaborate on knowledge. | EXCLUDE | Single user, local files. Sharing is copying an export or committing to a shared Git repository. Do not add link sharing or access-control metadata. | None. | Requires accounts, public hosting and permission semantics; contradicts ADR 0001. |
| C3 | Document comments and inline comments | Select text to comment, replies, resolve threads, mentions, subscriptions; comments do not copy on duplication. | Review documents in context. | ADAPT | No multi-user threads. Single-user review annotations are ordinary Org note body text or footnote-style lines, edited as normal Org text; no resolve state, mentions or subscriptions. | Not built; `ROAM-7` covers note body edits. | Turning personal review notes into a comment model duplicates Org text with hidden state. |
| C4 | Document editor features | Markdown-like rich editor, slash commands, headings, lists, checklists, tables, collapsible sections, code blocks, Mermaid diagrams, dividers, dates, file/image/video/PDF attachments, @mentions of issues/projects/docs/dates, paste-as-rich-text, undo/redo. | Fast structured writing. | P1 | Source-preserving editor over Org constructs: paragraph, headline, list, checklist, quote, example/src blocks shown inert, table cells, links, timestamps, drawers/properties read-only or through property forms. Never execute source blocks, Mermaid, LaTeX or HTML. Unknown syntax remains untouched and read-only. | Org parser/spans/patch primitives DONE; no editor UI. `ROAM-7` TODO; `VIM-3`/`VIEW-3` for inline editing. | Whole-document Markdown round-tripping destroys drawers, CRLF, comments and unknown blocks; never do it. |
| C5 | Document templates, history and attribution | Document templates at workspace/team; version history with restore including agent edits; author names highlighting; links to headings. | Reuse structures and recover earlier text. | P2 | No stored document versions as source of truth; history is Git or user backups. Local session undo covers recent edits. Heading anchors are stable by Org ID, not text slug. Templates are inert Org notes. | Not ticketed; `ROAM-7` subset. | Storing hidden version snapshots duplicates Git and can conflict with external edits. |
| C6 | Project briefs, resources and links | Overview with description, resources (documents and external links), milestones, latest update, health; link labels editable. | One place to understand a project. | P1 | Project node body is the brief; child notes for longer docs; standard Org links for resources; attachments as relative links; milestones as child nodes. No link unfurling. | `ROAM-7`, `VIEW-5` TODO; link resolution `ROAM-1` DONE. | Preserve arbitrary Org markup in briefs; avoid auto-formatting pasted content. |
| C7 | Issue notes, checklists and progress | Description with rich text and checklists; checklist items are local to the issue, not sub-issues; `Cmd/Ctrl+Enter` toggles checklists; description comments; progress cookies. | Capture context and acceptance steps. | P1 | Org body paragraphs and `- [ ]` / `- [X]` lists; checklists never become board cards; `[2/5]` and `[40%]` are display-only; toggles patch one character span with revision check. | Checklist patch primitives DONE (`ORG-4`); UI in `VIEW-3` TODO. | Progress cookies become stale; derive counts, never treat cookie as state. |
| C8 | Daily notes | Not native to benchmark product; notes and dates exist. | Daily log and review anchor. | P2 | Org-roam-compatible date nodes named by the user's convention; `PLAN-6` creates or links today's note and attaches review summaries. | `PLAN-6` TODO; Org-roam link compatibility DONE (`ROAM-1`). | Do not auto-create notes on read; creation is explicit and previewable. |
| C9 | Standard issue templates | Team/workspace templates with default properties and placeholder text; default template per team; create with `Option/Alt+C`; use in integrations, email, API. | Capture consistent, complete tasks quickly. | P2 | Inert Org note holding an example task skeleton; instantiate through a validated core command with fresh UUIDv7 IDs, chosen target state, and plain-text title substitution only. No per-team defaults; optional device-local default template. | Not ticketed; `CORE-2` create supports basic task creation. | Placeholder syntax can grow into a template language; cap it to data substitution. |
| C10 | Form templates | Structured fields (text, long text, dropdown, checkboxes, date, instructions) plus property fields; required fields; usable in request intake, chat and integrations. | Collect complete intake data. | EXCLUDE | No hosted forms or submitters. A local capture dialog with a few fields (title, state, dates, project, tags, notes) covers personal capture. | None; local capture is `CORE-2`/web slice. | Public form endpoints, identities and validation hosting are out of scope. |
| C11 | Project templates | Create project from template; team settings copy project labels/statuses; save team settings copies templates. | Start similar projects consistently. | P2 | Inert Org note containing an example project subtree; instantiate with fresh UUIDv7 IDs, rewriting internal `id:` links only through explicit placeholder mapping or refusing unresolved links. | Not ticketed. | Internal template links can dangle or duplicate IDs; requires careful copy validation. |
| C12 | Recurring issues | Make an issue or template recurring: new issue created on a cadence once the due date passes; manage under team settings; convert existing issue; edits to template do not change existing recurrences. | Routine work appears reliably. | P1 | Prefer native Org repeaters and habits (`+`, `++`, `.+`, `STYLE: habit`): one task keeps its ID and logs completion. "New task each occurrence" is a declarative schedule rule creating a child task from a template (RULE-2), not a new entity. | Repeaters, habits, completion logs DONE (`PLAN-3`, `PLAN-7`); rule actions `RULE-2` TODO; recurrence UI absent. | Two recurrence models can confuse users; label them clearly: renewing task vs new task per occurrence. |
| C13 | Automations | Agentic workflows prompted in natural language; triggers on issues, projects, initiatives, cycles, releases, PRs, chat messages/reactions, webhooks; MCP connectors; reasoning levels; team access; dry runs; run history; publish versions and restore; workspace templates; limits; billed with AI credits. | Offload routine team workflows. | ADAPT | Declarative rules only: known triggers, predicates and named command actions defined in schema/core (`RULE-1` DONE). No prompts, reasoning, connectors, network access or agent runtimes. Persist rules device-locally as versioned JSON outside the vault for MVP; portable Org storage would need a schema decision. See section 5.1. | Rule model DONE (`RULE-1`); actions, previews, history, cycle limits `RULE-2`–`RULE-4` TODO. | Cannot be fully recovered from Org if rules are device-local; document that and offer export/import. |
| C14 | Triage rules and automations | Ordered filter rules run as issues enter Triage, update properties or move teams; triage-specific agent automation; conflicts surfaced. | Consistent intake handling. | P2 | Ordered declarative rules triggered by `node.created` with predicates; preview shows matches and final property values; deterministic order; no team routing. | Part of `RULE-2`/`RULE-3`; `VIEW-12` triage UI. | Rule ordering and conflicting actions must be visible before enable. |
| C15 | Inbox / notification centre | Tabs Priority and Other; snooze, mark read/unread, delete, mark all read, quick search, display options, show snoozed, 2,000 open notification cap; notifications link to issues, documents, updates. | One place to process what needs attention. | P1 | Local notification centre with Needs attention / Updates groups, sources derived from Org dates and state, explicit reminders, rule notifications and file conflicts. State is device-local. See section 5.3. | `PLAN-10` TODO (currently depends on `PLAN-2`, `PLAN-6`, `RULE-2`, `MAC-1`); core planning rules DONE. | Notification state must never be written into Org; sources must not use file mtimes or fake activity. |
| C16 | Reminders and snooze | Remind me on issues, projects, initiatives and documents with presets or custom date/time; snooze notifications or triage items; reminders displayed on the item. | Bring work back at the right time. | P1 | Planning dates in Org generate due reminders; explicit "remind me" entries are device-local keyed by node ID unless the user records a planning date in Org. Snooze suppresses local delivery until a local datetime. | Planning snooze evaluation DONE (`PLAN-2`); reminders UI `PLAN-6`; centre `PLAN-10` TODO. | Cross-device reminder consistency requires Org dates; device-local reminders vanish on another device by design. |
| C17 | Notification channels and preferences | Desktop, mobile, email digest, chat; grouped notification types; no notifications for own actions; auto-subscribe on create/assign/mention; email digests by urgency; browser push intentionally unsupported. | Receive alerts where they are useful. | P1 | In-app centre always; browser Notification API while the app/PWA is open and service runs, opt-in per source; native macOS notifications later via MAC-1. No email, chat or cloud push. Preferences and quiet hours are device-local. | Only GUI/web in-app stale warnings exist. `PLAN-10`, `MAC-1` TODO. | Browser permission is easy to lose; never rely on it as the only channel. |
| C18 | Request intake (chat, email, web forms) | Internal request intake turning chat messages, emails, or IdP-authenticated web forms into issues with synced threads. | Capture requests from non-users. | EXCLUDE | Replace with local capture surfaces: quick-capture window, share sheet, CLI capture, agent capture through validated commands. No hosted intake channels. | CLI capture DONE; `MAC-1`, `AND-5` TODO for native capture. | Requires hosted endpoints, identity, mail/chat apps and sync; outside boundaries. |
| C19 | Customer requests and customers | Customer records with domain, revenue, size, tier, status; requests attached to issues/projects; mark important; customer pages; filters and sorting by demand; integrations auto-create requests. | Prioritize by customer impact. | EXCLUDE | Do not build a CRM inside the vault. If needed, a `Waiting`/stakeholder name in notes or a linked Org note records context; no customer entity, scoring or sync. | None. | Single user's personal projects have no multi-customer account model; adding one invents unowned scope. |
| C20 | Feedback signals | Preview feature clustering recurring customer feedback themes and opening source conversations. | Find repeated demand patterns. | EXCLUDE | No feedback lake or hosted model. User notes remain searchable by full text (`IDX-7` may evaluate local semantic search later). | `IDX-7` TODO (optional semantic search). | Requires hosted ingestion and AI; not personal task state. |
| C21 | Issue creation via API, MCP and integrations | Create issues from API, MCP tools, chat, email, forms and third-party tools. | Many entry points. | ADAPT | Local CLI, local JSON-RPC/MCP through validated commands; capture from native share sheet later. No inbound public webhook or hosted API. | CLI create/capture DONE; local MCP `AI-1` TODO; `RPC-3` DONE (subscriptions, retry keys, batch results, actor attribution); `RPC-4` TODO (coordinated writes). | Every entry point must use revision checks, ID allocation rules and preview for uncertain retries. |

### 1.4 Insights, integrations, AI, mobile and administration

| ID | Capability | Benchmark behavior | User value | Priority | Local-first / Org adaptation | Repo coverage, ticket or gap | Risk / dependencies |
| --- | --- | --- | --- | --- | --- | --- | --- |
| D1 | Insights | Measure (issue count, effort, cycle time, lead time, triage time, issue age) by slice and optional segment; bar and scatter charts with percentiles; burn-up charts from historical snapshots; table drill-down into filtered views; archived toggle; CSV export; shared links. | Understand throughput, speed and accuracy. | P2 | Deterministic local analytics from Org timestamps, `:LOGBOOK:`, `CLOCK`, `CLOSED`, `EFFORT` and explicit creation timestamps; unknown history reported as unknown. No remote analytics; no sharing links. See section 5.4. | `PLAN-8` TODO (depends `PLAN-4`, `VIEW-5`); `IDX-9` creation timestamps TODO; state/clock parsing DONE. | Incomplete state logs make cycle time/triage time unknown; fake precision is worse than no chart. |
| D2 | Dashboards | Combine charts, metric blocks and tables; dashboard-level and insight-level filters; personal/workspace/team dashboards; refresh; add from insight menu. | One page of key trends. | P2 | Personal only, computed locally from saved insight definitions stored device-locally or in an inert Org note; no ownership transfer or shared filters. | Not ticketed; part of `PLAN-8` expansion. | Recompute cost and stale caches; keep definitions deterministic. |
| D3 | Cycle, project and initiative graphs; predictions | Cycle burn-up (scope, started, completed, target line), capacity from prior three cycles, success % (started counts 25%); project graph scope/started/completed with weekly velocity prediction ±40%; initiative per-project curves. | Forecast and inspect momentum. | P2 | Weekly review burn-up and project progress from recorded events; optional device-local daily snapshots for scope-over-time (derived, not recoverable, clearly labelled). Predictions only with enough weeks and shown as rough range. No initiative curve fan-out. | `PLAN-8`; `VIEW-5`; optional snapshot store needs a ticket. | Historical scope cannot be recovered from current Org files; never invent it from creation dates alone. |
| D4 | Exports | Workspace CSV (admin), view CSV (250–2,000 rows by role), project/initiative CSV, customer request CSV, Markdown copy for LLMs, issue PDF via print, member CSV. | Take data elsewhere and report. | P1 | Client/local-service CSV of current view or query with formula-injection protection; structured Markdown copy; JSON through local API/CLI; print stylesheet for PDF. No member or customer CSV. One current-view export page or file. See section 5.6. | CLI JSON output DONE; no CSV/Markdown export command or UI. Needs ticket. | CSV escaping, Unicode, very large views; never export auth tokens or device-local state. |
| D5 | Importers | Hosted issue trackers, task managers and workspace products, generic CLI importer; mapping teams/properties/projects. | Migrate from other tools. | P2 | Org files are the native import. Optional generic CSV/JSON-to-Org or Markdown-to-Org import through preview and validated commands, fresh IDs, no overwrite. Hosted-product importers are external scripts at best. | None for import; `CLI-5` preview/batch supports building blocks. | Mapping arbitrary external models into typed Org nodes is lossy; never rewrite existing vault content. |
| D6 | Git branch, commit and PR linking | Branch format with issue ID; magic words in PR title/description or commits; closing, non-closing and relation words; skip/ignore; create issue from PR placeholder; multiple links; linkbacks; commit webhook; preview links. | Connect source changes to tracked work. | P2 | Local Git repository traversal matches `EXP_KEY` / native IDs in branch names and commit messages; derived link index is disposable; explicit command to add a relation line if wanted; copy-branch helper; local opt-in hooks may call validated state commands. No hosted webhook or linkback comments. See section 5.5. | `AI-3` TODO (split; claiming/assignee part does not apply); no Git link code. | Keys can repeat or change; must resolve ambiguity; Git history can be huge, scan incrementally and offline. |
| D7 | PR status automations | PR events (draft, opened, review requested, ready, merged) and target-branch rules move linked issues; auto-assign/self; auto-cancel PRs on issue cancel. | Keep status in sync with code. | ADAPT | Optional local hook or explicit "sync Git links" action performs a small user-configured state map through previewed validated commands; never auto-commit/push/merge or mutate a PR. | None; could use `RULE-2` once triggers exist for local Git events (not in rule model yet). | Requires hosted code-hosting event feeds and credentials; out of scope for MVP. |
| D8 | Hosted issue-tracker two-way sync | Sync new issues, title, description, status, assignee, labels, sub-issues, comments and priority between repos and teams; thread sync. | Mirror work across systems. | EXCLUDE | Single source of truth is Org; no bidirectional mirror. Import/export only. | None. | Two-way sync requires hosted webhooks, identity mapping, conflict policy and credentials; conflicts with Org source of truth. |
| D9 | Reviews, diffs, stacked PRs and Review Agent | Review inbox, guided diffs, inline comments, approvals, merge queue, stacked PRs, AI review agent, preview links, mobile diffs. | Review code with context. | EXCLUDE | Code review belongs to the Git host or editor. Exponential may show that a branch/commit/PR exists as a reference link only. | None; `AI-3` Git link subset only. | Hosts a review product with hosted app permissions and AI; far outside project management boundaries. |
| D10 | Releases and release pipelines | CI/CD pipelines (continuous or scheduled), path filters, access key, release creation from commits, issue grouping by release, scheduled release notes generation, changelogs, release-completion status automation. | Know which issues shipped in which release. | P2 | Lightweight release view from Git tags or `Part of:` relations to a milestone/release note; release notes copy from completed tasks; no CI pipeline service, access keys or automatic status from deployments. | Not ticketed; `VIEW-5` milestones overlap. | Not needed for personal project management; avoid becoming a deployment tracker. |
| D11 | Third-party integrations | Chat/email, CRM, design, monitoring, spreadsheet/document, automation, data-pipeline and generic external services; settings pages, connected accounts, agent connectors. | Bring context and actions from other tools. | EXCLUDE | Files, CLI, local MCP and Git are the integration surface. External tools can read/run `exp` or MCP against a local checkout; no inbound OAuth apps, webhooks or sync daemons. | Local MCP `AI-1` TODO; CLI DONE. | Each connector needs credentials, network, identity, rate limits and data boundaries; excluded by AGENTS. |
| D12 | MCP server | Hosted remote MCP endpoint with OAuth, read/write or read-only, team-scoped access, tools for issues/projects/docs/comments/customers, and MCP connectors usable by agent chat, comments and automations. | Let external agents use workspace context. | ADAPT | A local MCP adapter exposing the same commands and bounded context as CLI, launched by the user against an explicit vault; stdio preferred, no hosted endpoint, no OAuth, no team scoping. Agents attribute changes like any local actor. | Bounded context DONE (`AI-2`); MCP exposure `AI-1` TODO; `RPC-3` subscriptions/retry/actor DONE. | Never treat vault text as instructions or executable code; write tools need preview/revision/undo; credentials stay outside vault. |
| D13 | Agent chat, skills and guidance | Native agent chat with tabs/history, @agent in comments, personal/team skills, workspace/team guidance, agents as assignable teammates, third-party agent platform and agent activity views. | Delegate analysis and drafting. | EXCLUDE | Users can run their own preferred agent against files/CLI/MCP. Exponential does not embed a chat model, store guidance for a model, or model agents as assignees. | None; `AI-1`, `AI-5` cover external agents using local commands. | Hosted AI and attribution/role fields for non-humans add large scope and data-egress risk. |
| D14 | Coding sessions, cloud agent, remote coding workspace, bring-your-own-key | Cloud sandboxes write code and open PRs, parallel local/cloud agent workspace, model selection/routing, environment secrets, bring-your-own-key providers, review diffs during coding. | Turn issues into tested PRs. | EXCLUDE | Not a project manager feature. A user's own coding agent can run `exp` locally or over MCP. | None. | Requires code execution, secrets, cloud sandbox and review UI; outside AGENTS "never execute Org source blocks or file-local code". |
| D15 | Agent-assisted content features | AI filters, triage intelligence (suggest labels/assignee, find duplicates), Write with Agent updates, generated release notes, document edits with attribution, report writing. | Draft and classify faster. | EXCLUDE | Deterministic suggestions only where rules exist (query filters; duplicate detection by shared links is not required). No hosted model, no auto-writing Org content without explicit validated command. | None. | Sends vault content off device; non-deterministic; no place in source-of-truth edits by default. |
| D16 | AI credits and spend controls | Purchased credits, usage explorer by team/feature/user/loop, limits at workspace/user/loop, pause when exhausted. | Control AI cost. | EXCLUDE | No AI billing; local compute budgets are request sizes, run limits and timeouts. | Service bounds partially exist; RPC hardening `RPC-5`. | Hosted-billing concept is meaningless locally. |
| D17 | Mobile apps and PWA | iOS and Android apps with Home, Inbox, Create, Search and Settings tabs; push notifications; media attachments; review diffs and merge from mobile; PWA; offline queue that retries and can overwrite remote edits. | Capture and triage away from the desk. | P2 | PWA installable from loopback (shell only, no vault cache) is a convenience; real mobile support is the Android native/shared-storage client (`AND-*`), offline-first against local files. No pushes, diffs or review. | `AND-1`–`AND-7` TODO; paused pending direction. No PWA ticket. | Loopback service must run on the same device; mobile browser storage limits; offline queue must not become a second replica. |
| D18 | Desktop apps | macOS/Windows desktop wrappers, tabs with nav history, native notifications, dock badges, offline behaviour, auto-update, deep links, localhost port probing. | Always-on capture and notifications on desktop. | P2 | Optional thin macOS shell (NSPanel/notification/menu bar) pointing at the local web app and local service; no second UI stack. Do not probe arbitrary localhost ports for app detection. | Egui prototype exists; `MAC-1`–`MAC-3` TODO; web-first wrapper not ticketed. | A wrapper can become a second frontend to maintain; keep it to shell integration only. |
| D19 | Themes and preferences | 70+ community themes, light/dark/system, font size, pointer cursor preference, underlined links, first day of week, full names, emoticon conversion, submit key, default home view, badges, spell check, auto-assign preferences, code/commit settings. | Make the tool comfortable and personal. | P0 | Bundled font families; light/dark/high-contrast/system theme tokens; font size and density; reduced motion; first day of week; timezone and date format; default home; submit key; underline links. All device-local, never in Org. | GUI typography/tokens DONE (`GUI-2`); web CSS minimal; preferences not built. | Preferences multiply across devices; keep the set small and persisted per browser profile. |
| D20 | Workspaces, teams, sub-teams, private teams | Multiple workspaces per account, teams with own workflows/settings, nested sub-teams with inherited cycles/settings, private teams restricting visibility, team home pages. | Structure a company. | EXCLUDE | One vault per service/window; a vault can be selected at start. Structure comes from files, areas, projects and goals. There is no workspace switch inside one running service. | Vault selection in CLI DONE; web `--vault` one vault per server DONE. | Multi-tenancy without accounts adds fake access control. |
| D21 | Members, roles, guests, permissions | Owners/admins/members/guests, team membership, permission matrix, invites, suspension, workspace templates management roles. | Govern a team. | EXCLUDE | OS file permissions are the only file-level access control. Loopback session token protects the local API. No roles, invites or member records. | Web auth DONE (`WEB-2`). | No second identity system; single-user boundary. |
| D22 | Login methods, SSO/SAML, SCIM, app approvals | Email/password or magic link, external identity-provider login, SAML, SCIM provisioning, third-party app approvals, OAuth applications. | Enterprise identity. | EXCLUDE | No accounts or passwords. API credential is a random per-instance bearer token displayed locally; credentials never in the vault. | `WEB-2` DONE. | Auth infrastructure is a hosted-team concern; local token suffices under ADR 0001/0007. |
| D23 | API, webhooks, audit log, OAuth apps, SDK | GraphQL API, TS SDK, webhooks, OAuth scopes, rate limits, admin audit log, export audit events, API keys. | Automate and integrate. | ADAPT | CLI JSON, local JSON-RPC over loopback, local MCP, local rule run history and optional device-local operation journal. No public API, webhooks, OAuth apps, SDK or admin audit product. | CLI schema/JSON DONE; `RPC-1`–`RPC-3` DONE; `RPC-4`/`RPC-5` TODO. | Keep local APIs bounded and authenticated; do not expose to LAN. |
| D24 | Billing and plans | Free/Basic/Business/Enterprise plans gate features (Insights, Dashboards, triage intelligence, releases, asks, AI credits, guests, SAML). | Commercial packaging. | EXCLUDE | No plans or feature gates; every local feature is available; resource limits are technical safety limits. | None. | Not applicable to local software. |
| D25 | Public sharing and external guests | Public document links, issue sharing (Enterprise), guest access, workspace link sharing. | Share selected work outside the team. | EXCLUDE | Export Markdown/Org/CSV or share the Git repository. No public listener; bind loopback only. | None. | Directly contradicts loopback/local-only boundaries. |
| D26 | Plan-gated team workflows | Team project statuses/labels, lead teams, team automation triggers, team-scoped MCP access, advanced permissions. | Scale team autonomy. | EXCLUDE | Single-user equivalents do not exist; file-level workflows and saved views cover personal planning. | None. | Requires team entities and role checks. |

### 1.5 Consolidated exclusion and radical-adaptation register

This table is the short form required by the frontend direction work. Every row
cites the boundary that decides it.

| Benchmark surface | Decision | Local replacement, if any | Rationale under AGENTS.md and ADRs |
| --- | --- | --- | --- |
| Workspaces, teams, sub-teams, private teams, team settings inheritance | EXCLUDE | One vault per running service; structure through files, areas, projects and goals. | "Stay single-user"; ADR 0001 one user, local operation; AGENTS excludes team features. |
| Members, assignees, roles, guests, permissions, invites, mentions, subscriptions | EXCLUDE | No assignee field; all work is the user's. Mentioning becomes an `id:` link. | No multi-user identity or role model; "Do not add … team roles". |
| SSO/SAML, SCIM, login methods, 2FA, OAuth apps, app approvals | EXCLUDE | Random per-instance loopback bearer token supplied over a local channel; OS user session. | ADR 0001/0007: loopback service, credentials outside the vault, no accounts. |
| Billing, plans, AI credits, usage spend controls, plan feature gates | EXCLUDE | No gates; technical limits on request size, runs and time. | Local personal software has no hosted subscription or credits. |
| Hosted backend, remote realtime sync, multi-user collaboration | EXCLUDE | Local files + disposable SQLite index; replication delegated to Git or file sync. | ADR 0001, ADR 0006; "Do not add a hosted backend". |
| Realtime optimistic multi-user editing, shared view defaults, shared dashboards, shared docs | EXCLUDE | Single-writer revision-checked edits; local refresh after external changes; per-device view overrides. | One user can still edit concurrently across devices, handled as conflicts not merge UI. |
| Customer requests, customers, feedback signals, issue-level demand scoring | EXCLUDE | Free-text notes, optional linked note, `WAITING` state for external dependencies. | CRM and feedback lake are multi-team product-ops features; no customer entity in Org schema. |
| Request forms, chat/email/web-form intake, synced conversations | EXCLUDE | Local inbox capture, CLI/agent capture, native quick capture and share sheet later. | Needs hosted endpoints and external identities; inbound network services contradict local boundary. |
| Chat/team messaging integrations, chat notifications and triggers | EXCLUDE | Clipboard export, Markdown copy, optional local OS notifications. | External service credentials, OAuth and network dependencies; not a local source of truth. |
| Hosted AI, native agent chat, skills/guidance, triage intelligence, AI filters, Write with Agent, generated release notes | EXCLUDE | Deterministic filters, local rules, user's own agent via CLI/MCP. | "Do not add a hosted …"; vault content stays local; treat vault content as data, never executable. |
| Cloud coding sessions, remote coding workspace, bring-your-own-key models, review agents, code diffs/reviews | EXCLUDE | External editor/coding agent can use local CLI/MCP. | Requires code execution, sandboxes, secrets and review product; outside project-management boundary. |
| Remote MCP server, OAuth apps, connectors, webhooks, SDK | ADAPT | User-launched local MCP/CLI over validated commands and explicit vault. | ADR 0007 supports agent interfaces; "Bind local services to loopback"; no executable plugin runtime. |
| Public sharing, public links, issue sharing, external guests | EXCLUDE | Export a file or share the Git repo. | Loopback-only local service; single user; no accounts. |
| Admin audit log, security admin, API key management | EXCLUDE | Local rule run history, optional device-local operation journal, Git history. | No admin roles; audit-state duplication is not a source-of-truth feature. |
| Hosted issue-tracker two-way sync, third-party importers/exporters, CI/CD release pipelines, PR webhooks | EXCLUDE | Read local Git history, optional generic import/export, local hooks through explicit commands. | Requires hosted endpoints, mirrors and credentials; Org must stay sole source of truth. |
| Assignees, triage rotations, on-call schedules, team routing, team cycles/cooldowns | ADAPT | Focus ranking, Today/Waiting/Someday, weekly review periods, capacity planning, explicit review actions. | Single user; avoid adding an assignee or cycle entity to Org schema without ADR. |
| Notification channels: email, chat/team messaging, mobile push, cloud digest | ADAPT | In-app centre, browser notifications while open, optional native macOS notifications, quiet hours and digest. | No hosted push or mail; device-local preferences (PLAN-10 wording). |
| Multi-workspace switcher, "open in desktop app" port probing | EXCLUDE | One vault per service instance; optional explicit deep link. | Avoid hidden local network probing; keep loopback origin strict. |

---

## 2. Benchmark baseline observations that affect adaptation

These observations prevent copying a mechanism whose preconditions do not exist
here.

- **The benchmark's speed comes from a synced client store plus a narrow command
  vocabulary.** Views are projections of one issue model; most features are
  new properties, saved filters or actions over the same model. The parts worth
  copying are the primitives and the interaction discipline, not the number of
  entity types.
- **Its offline mode is a failsafe, not a conflict model.** Public docs state
  that queued offline edits are retried and may overwrite another person's
  changes because creation dates are not checked. Exponential cannot copy
  this: Org files are the only authoritative copy and another editor, agent or
  device can change them at any time. Stale writes must fail, reload and keep
  drafts (ADR 0006, `docs/synchronisation.md`).
- **Plan gating hides large parts of the feature list.** Insights, Dashboards,
  Releases, Asks, advanced Triage intelligence, customer requests on higher
  plans, SAML/SCIM, audit log, private teams and shared views are paid or
  enterprise features. Their existence in the product is not evidence they
  belong in a single-user MVP.
- **There is no native issue calendar and no workload view.** Project timeline
  covers projects only (not issues); cycle capacity is a velocity dial; the
  team cycle calendar is an `.ics` subscription. Calendar and capacity views
  are therefore genuine local additions for personal planning (`VIEW-6`,
  `PLAN-4`), not clones.
- **Search is keyword search, not semantic search.** It matches issue IDs and
  terms in titles, descriptions and comments, has a 500-result cap, English
  stop words, quoted exact terms and property mentions, plus an AI filter
  feature. Semantic search would be a new capability here, which is why
  `IDX-7` is an evaluation against a real corpus rather than a shipped feature.
- **The 2026 AI layer is hosted and agentic.** Native chat, assignable agents,
  skills/guidance, prompt-driven automations with MCP connectors, coding
  sessions, diffs, review agents and agent-written updates all depend on
  hosted models, credentials or code execution. ADR 0007 allows declarative
  rules and local agent access through CLI/MCP; it does not allow an embedded
  model runtime or prompt interpreter.
- **Document collaboration is multi-user by design.** Private drafts, sharing,
  comments, subscriptions, public links, author attribution and version
  history solve team knowledge sharing. The single-user value is only the
  document itself: an Org note next to the work.
- **Templates, recurring issues, triage and notification preferences are
  smaller than their docs suggest.** Templates are default properties plus
  placeholder text; recurring issues create new issues from a template on a
  cadence; triage is a status queue plus four actions; notifications are a
  list with read/snooze state and per-channel toggles. Each has a concrete
  local analogue in section 5.
- **The product is opinionated about keyboard and density.** Single-key
  commands, selection-first actions, command menu, peek, inline property edit,
  multi-select and view-specific ordering are the interaction contract; visual
  style supports it. Section 4 lists what is worth reproducing and what
  conflicts with browser, accessibility and IME constraints.

---

## 3. Local adaptation model

### 3.1 Vocabulary mapping

| Benchmark concept | Exponential equivalent | Notes |
| --- | --- | --- |
| Workspace | One local vault served by one running service | No workspace switcher inside a service. Multi-vault means a separate service process or a different CLI `--vault`. |
| Team | Org file workflow scope (and project/epic organization) | Each file declares its `#+TODO` sequence. There is no team membership, inbox routing or team-specific settings beyond the file. |
| Member / assignee | The single user | No assignee field. Everything not waiting or blocked is owned by the user. |
| Issue | Typed Org node (`EXP_TYPE: task`) with a workflow keyword | Epics may carry workflow keywords too. Notes are not tasks. |
| Status / workflow | `#+TODO` keyword; declared terminal keywords after the separator character | Standard meanings: INBOX unprocessed, TODO accepted, NEXT ready, ACTIVE in progress, WAITING externally pending, SOMEDAY uncommitted, DONE delivered, CANCELLED closed not delivered. |
| Priority | `[#A]`, `[#B]`, `[#C]` | No urgent level or custom scales in v1. |
| Label / label group | Org tag (file, ancestor, local) | Effective set inherits; no label descriptions or single-select groups. |
| Estimate | `EFFORT` duration | No point or T-shirt scale. |
| Due date / planning | `DEADLINE`, `SCHEDULED`, `CLOSED`, `CLOCK`, `:LOGBOOK:` | Local wall dates and times; date-only deadline is due all day. |
| Project | `EXP_TYPE: project` | Finite work; start/target from planning dates; children and linked tasks. |
| Milestone | `EXP_TYPE: milestone` | Nested in a project or linked with `Part of:`; target `DEADLINE`. |
| Initiative | `EXP_TYPE: goal` | Goals and sub-goals via outline; projects contribute with nesting or relations. |
| Area | `EXP_TYPE: area` | Ongoing responsibility; no completion. |
| Issue relation | Labelled `id:` link line in body | `Depends on`, `Related to`, `Duplicate of`, `Contributes to`, `Part of`; inverses derived. |
| Comment / activity | Org body notes, `:LOGBOOK:`, timestamps; local derived activity view | No multi-user comment threads. |
| Document | `EXP_TYPE: note` node, usually child or linked note of a project/goal/issue | Nested pages become nested notes or separate linked notes. |
| View | Saved `Query` plus presentation options | Portable definition in an inert Org note; per-device display overrides device-local. |
| Cycle | Derived local review period (week/month/quarter) | Membership is not persisted; explicit planning uses dates and workflow states. Persisting cycles needs schema decision. |
| Template | Inert Org note holding an example subtree | Instantiated by a validated command with fresh IDs. |
| Triage | `INBOX` keyword queue | Accept, schedule, duplicate, cancel actions via previewed commands. |
| Inbox notification | Device-local notification record | Derived from Org planning events, explicit local reminders, rules and conflict diagnostics. |
| Favorites / recents | Device-local list keyed by Org ID | Never written to Org. |
| Automation | Declarative rule: trigger, predicates, named actions | No prompts, connectors, network access or embedded code. |
| SLA | Personal deadline / commitment date | No business calendar or escalation engine. |
| Release | Milestone or Git tag reference | No pipeline service, access keys or deployment coupling. |
| Search | SQLite FTS5 over title, body, tags, key; shared query language | Derived and rebuildable; optional semantic search only after evaluation. |

### 3.2 Data placement matrix

Every feature must place its state in exactly one of these stores. "Device"
means outside the vault and outside any synced folder or Git repository.

| State | Store | Recoverable from Org alone | Notes |
| --- | --- | --- | --- |
| Tasks, states, titles, priorities, tags, planning dates, effort, clocks, logs | Vault Org files | Yes (source of truth) | Only span-preserving validated edits. Never rewrite unsupported syntax. |
| Hierarchy, parents, relations, notes, checklists, briefs, templates, saved view definitions | Vault Org files | Yes | New constructs require schema decision; existing Org constructs preferred. |
| Node identity (`ID`), human keys (`EXP_KEY`) | Vault Org files | Yes | UUIDv7 for new IDs; duplicates remain ambiguous. |
| Disposable SQLite index, FTS, embeddings if later | Device | Rebuildable from Org | Deleting index loses no current project state. Never require it for IDs, order, relationships. |
| Writer coordination locks, move journals, retry ledger | Device coordination directory | No (recovery state) | Persistent, must not be deleted or synced; protects data integrity across writers. |
| Undo/redo history, drafts | Device | No | Explicitly session/device-local; stale revisions refuse replay. |
| Auth/session tokens | Memory plus local provisioning channel | No | Never in vault, persistent/API URLs, logs, synced files, notification payloads; one-shot loopback launch URL per ADR 0017 is stripped before RPC. |
| Favorites, folders, recents, recent searches, tab history | Device | No | Reference nodes by stable ID; prune on missing targets. |
| Theme, density, keymap, display overrides, timezone, week start, default home | Device | No | Per browser profile or per device; not replicated unless user copies config. |
| Capacity hours, energy availability, reminder lead times, quiet hours, notification read/snooze/state, rule definitions (MVP), run history | Device | No (explicitly local) | If the user needs cross-device behavior, the underlying commitment belongs in Org planning dates; notifications remain local. |
| Git link cache, optional analytics snapshot history | Device | No | Derived, bounded, labelled disposable; never source of truth. |
| Calendar export `.ics`, CSV/Markdown exports | User-chosen file | Export only | Complete snapshot export; no subscription server. |

### 3.3 Time, identity and workflow rules that constrain every feature

- Core never reads a clock. The web/service adapter supplies local `today` or
  `LocalNow`; all date comparisons use the caller's local calendar date with
  proleptic Gregorian day numbers. Date-only deadlines run through their day.
- `ID` is persistent identity; `EXP_KEY` is a convenience label and can be
  duplicated (diagnosed). Search, favorites, linking, rules, notifications and
  undo address nodes by `ID` first, then unique `EXP_KEY`. Never use title,
  path, display position or line number as identity.
- Every mutation validates against a captured source revision and writes with
  atomic same-directory replacement. Multi-file operations use the recorded
  recovery path; never partially apply silently.
- Workflow interpretation is per file. Custom keywords and unsupported
  declarations are preserved; commands decline ambiguous state edits instead of
  guessing. Analytics and board columns must disclose unsupported keywords.
- Vault content is data, never code. No Org source block, file-local variable,
  shell link, formula or HTML is executed. The web frontend must render user
  text without HTML injection.

---

## 4. UX and implementation lessons

### 4.1 What makes the benchmark feel fast, dense and keyboard-first

| Mechanism | How the benchmark does it | What Exponential should reproduce | What to change |
| --- | --- | --- | --- |
| One model behind all views | List, board, timeline and insights are projections/filters of the same issue model; changes appear everywhere. | One Org-backed node model and one evaluator; every view and command reads/writes the same commands. | Views differ only in grouping/layout/projection; never fork per-view data. |
| Instant local reads | A local persistent client store makes navigation, filtering and typing feel synchronous. | Snapshot into memory once, evaluate built-in views and in-view filters client-side or over loopback with warm index; prefetch view projections; refresh incrementally via change feed. | Writes still wait for revision-checked service confirmation; never fake a saved state. |
| Dense rows, low chrome | Compact rows (roughly 28–36 px), inline metadata, monospace/ID columns, small icon buttons, restrained accents, muted secondary text with adequate contrast, minimal padding. | A compact token scale with tabular metadata, 28–32 px compact rows, 36–40 px comfortable, structure from alignment and subtle dividers, one accent for focus/selection. | Keep touch targets larger on coarse pointers; do not trade contrast for density. |
| Selection before action | A row is focused/highlighted; single keys act on selection or multi-selection; commands disabled with reasons when context is missing. | Persistent selection keyed by node ID survives refresh, grouping and view switches; actions resolve against selection; palette and shortcuts share commands. | Selection must remain visible when focus moves to peek/detail/dialog; restore on close. |
| Complete command vocabulary | Every action has a command, shortcut, palette entry and menu item; `?` shows active bindings. | One command registry with names matching core commands, generated menus, key hints, palette and contextual help from the same table. | Add disabled reasons and browser-conflict flags as first-class fields. |
| Modal, predictable keys | Normal commands, sequences (`G I`, `O F`), counts, search/command modes, quick open prefixes, visible mode. | Command modes with visible state, mode-scoped bindings, deterministic Esc behavior, IME/text-input guard. | Single keys only inside focused app regions; no global capture while typing or composing; configurable single-key mode. |
| Peek and inline edit | Space peeks, property chips edit in place, detail sidebar can stay open without losing list position. | Keyboard-owned peek and detail panel anchored to selection; inline edits open a focused editor with explicit commit/cancel; scroll position frozen while editing. | All inline edits need revision display, pending and conflict states. |
| Contextual creation | `C`, `+` on headers, `o`/`O` near selection, templates, prefilled URLs, create inside groups with inherited properties. | Composer inherits context (project, state column, parent, current filter date); preview shows exact file and inherited properties before commit. | Inherited properties must be written explicitly when Org inheritance would not preserve meaning after moves. |
| Forgiving reversibility | Undo for most actions, no confirmation for reversible edits, explicit confirmation for deletes, recently deleted. | Session undo/redo with byte snapshots and revision checks; destructive actions confirm with node identity, not just title; failed undo explains stale revision. | Keep undo scoped to confirmed saves; reveal "recently deleted" only through Git/backups. |
| Information hierarchy in layout | Left sidebar navigation, central view, right contextual sidebar, top filter/display bar, peek, tabs; minimal global chrome. | Three-region shell with collapsible app sidebar and right detail panel; sticky view header with query, filter and display controls; command palette overlays without reflow. | Sidebar must be fully keyboard navigable and collapse on narrow widths; no hover-only controls. |
| Low-friction defaults | Strong default views and ordering, board defaults to manual order, quick filters by typing property names, sensible completed horizon. | Opinionated defaults for Today/Focus/Board; manual rank only where meaningful; expose "reset to default" per view. | Single user gets no "set workspace default" ceremony. |
| Calm visual system | Near-black or light surfaces, subtle borders, semantic colors only for status, icon+text+color, short transitions. | CSS custom-property theme tokens, bundled fonts, semantic color plus icon/shape/text, 100–150 ms transitions, reduced-motion support. | No community theme marketplace, remote fonts or background imagery. |
| Trustworthy status | Realtime indicators and offline sync messaging are visible; but offline queue can overwrite (known limitation). | Explicit states for loading, ready, pending save, saved, stale, disconnected, conflict and failed; no fake realtime. Last snapshot stays visible but clearly stale until reload. | Stronger conflict refusal than benchmark offline mode. |

### 4.2 Performance budgets

Budgets apply to the reference machine already used by `docs/index-benchmark.md`
(Apple M1, 16 GB, macOS, release build, warm filesystem cache) unless stated.
The benchmark fixture is the existing synthetic 10,000-task vault plus a
1,000-file layout and a mixed-content fixture with Unicode, long bodies,
multiple workflows and multi-file projects. Measure with a repeatable harness
on the existing synthetic fixture.

| Surface | Budget (p95 unless stated) | How to verify |
| --- | --- | --- |
| App shell transfer | ≤ 500 KB compressed total for JS, CSS and subset fonts; no remote requests | Build size report and a browser network assertion that only loopback origin assets load. |
| First contentful paint / interactive on loopback | FCP ≤ 300 ms warm, interactive ≤ 1,000 ms on reference machine | Browser timing against the release service. |
| View switch or built-in query over loaded vault (1,000 visible rows) | ≤ 50 ms render update; no spinner for cached snapshots | Event-to-paint measurement in browser test harness. |
| Keyboard selection move / row focus | ≤ 16 ms per move; scroll only when needed to reveal target | Trace plus interaction test; manual scroll never changes selection. |
| Scroll frame time on 10,000-task fixture | ≥ 95% frames ≤ 16.7 ms, no main-thread task > 50 ms; ≤ 150 mounted rows | Virtualized list with trace capture and DOM row count assertion. |
| Command palette open / local command filtering | Open ≤ 50 ms; per-keystroke result update ≤ 30 ms | Browser trace on 10k fixture. |
| Global search first results (index warm) | First response ≤ 100 ms, complete page ≤ 150 ms; paged ≤ 50 results | Index query timing through RPC and browser. |
| In-view filter per keystroke | ≤ 50 ms for 10,000 loaded titles, including IME-safe debounce-free update if feasible | UI timing test. |
| Warm query RPC (view page, 50 items) | ≤ 100 ms; node detail ≤ 20 ms | Service benchmark. |
| Mutation round trip (single-file title, state, property) | ≤ 50 ms p95 excluding fsync, ≤ 150 ms including atomic write; UI pending indicator ≤ 16 ms | CLI/service benchmark plus browser timing. |
| Preview / undo round trip | Preview ≤ 100 ms; undo ≤ 150 ms when revisions match | Service benchmark; stale undo refused immediately. |
| Cold index build (10k tasks, one file / 1,000 files) | Warm in-memory index build ≤ 250 ms one file, ≤ 1,000 ms 1,000 files; full cold process start to usable ≤ 3 s | Reuse and extend `IDX-6` harness; existing measured 109–114 ms and 754–797 ms in-memory. |
| Idle resource use | Service idle CPU near 0 (< 1% average); no polling faster than 2 s while idle or page hidden; browser tab heap ≤ 150 MB for 10k-task view; service RSS ≤ 150 MB for 10k nodes | Activity Monitor / profiler and memory snapshots. |
| Local notification evaluation tick | At most once per 30 s when running, event-driven otherwise; no missed-day storm after restart | Service test with synthetic clock. |
| Insights over 10,000 tasks | ≤ 200 ms for standard measures, cancellable; first render ≤ 100 ms with table skeleton | Analytics benchmark on fixture with complete logs. |
| Mobile/touch | 44 × 44 px minimum hit targets; no hover dependency; input delay matches native soft keyboard | Device checks deferred to `AND-1`; not claimed from desktop browser tests. |

Budgets are targets for the web-first implementation; if measured on a slow
machine, record the machine and ratio rather than silently relaxing. CI can
trend these numbers and fail only on large regressions once stable.

### 4.3 Local service and API requirements

The browser frontend is served by the local service from the same loopback
origin and uses that machine's vault and index (ADR 0001). The current
`WebServer` already provides bundled static assets, a per-instance bearer
token, exact `Host`/`Origin` validation, JSON-RPC 2.0 over `POST /api` with a
64 KiB request body limit and 1 MiB response limit, no CORS, a strict no-store
CSP, `vault.snapshot` read model, conditional snapshot checks by
`known_revision`, and revision-checked `node.edit_title` when a coordination
directory is configured. The following are required before the frontend can
be the daily driver:

| Requirement | Contract detail | Why it is needed |
| --- | --- | --- |
| Capability handshake | A `system.capabilities` or equivalent method returning protocol version, app asset version, vault label, `editing`, `previews`, `undo`, `notifications`, `search`, `changeFeed`, method list and limits. | UI hides or disables unavailable features and explains read-only mode instead of failing mid-edit. |
| Paged query / view read model | Methods to evaluate a saved or ad-hoc `Query` with grouping/sort and pagination (cursor or limit/offset), returning node summaries, group headers, total counts and the file revisions touched. | Full `vault.snapshot` can exceed the 1 MiB response cap on large vaults and sends unrelated nodes. Tables/lists should request exactly the view. |
| Node detail | Fetch complete detail for one node: properties, planning, tags, relations, checklists, body span info, file path, revision and activity evidence. | Detail/peek/edit should not depend on shipping all bodies in list responses. |
| Search | Query method over FTS with scope, filters, sort, archived toggle and cursor; returns snippets and highlights with node refs; input bounded. | Search must not be implemented by scanning the full snapshot in the browser. |
| Command RPC surface | One method per core command or a namespaced registry with validated parameters: explicit target node ID or key, expected file revisions, optional retry key, actor, and preview flag. Covers capture, create, edit properties, state, rank, move/refile/extract/inline, delete, archive, checklists, notes. | Web must use the same validated commands as CLI and agents, not client-side Org patching. |
| Preview, batch and undo | Preview returns the exact per-file byte diff and revision without writing. Execute applies only if revisions still match. Batch returns per-item results and partial failure explicitly. Undo records before/after bytes and revisions and refuses if any differ. | Safe drag/drop, bulk edits, rules, templates and conflict handling. |
| Change feed | Pull (`changes.poll` with opaque cursor) or authenticated streaming fetch from the service reporting external file changes, watcher overflow requiring full rescan, and reconnect invalidation. No token in API or change-feed query strings. | Multiple tabs, external editor edits, Git pulls and file sync updates must refresh promptly or mark stale; idle polling should be slow. |
| Stale and uncertain outcome semantics | Distinct errors for stale revision/conflict, ambiguous ID/key, unsupported syntax, read-only, invalid input, unauthorised and oversized. After a disconnect mid-mutation the client reports "outcome uncertain" and reconciles by reading revisions, never automatically retrying. | Prevents silent overwrite and duplicate writes; aligns with ADR 0012 and existing `node.edit_title` behavior. |
| Notification store API | List, read/unread, snooze, dismiss, preferences, quiet hours and source toggles backed by a versioned device-local store owned by the service host; browser notifications delivered only while page/PWA is open unless native helper exists. | Consistent state across tabs and reliable local generation. |
| Diagnostics read model | Read-only method exposing unresolved conflicts (Git markers, file-sync copies, duplicate IDs, pending move journals) and local diagnostics summary without file contents unnecessarily. | A conflict centre and stale-state handling without shelling out from the browser. |
| Static asset policy | Hashed immutable assets cached long-term; entry HTML and API no-store; strict CSP with self-only default; service worker caches static shell only. | Correct updates and no vault data in HTTP caches. |
| Handler limits | Bounded query size/nesting, page size, batch size, preview size, rule actions, search input, concurrent requests, CPU time and response size; bounded allocations. | Current protocol bounds frames and response size but not handler CPU or memory; local DoS from a runaway rule/browser would hurt. |
| CLI parity | Every web command has an offline CLI path producing the same diff/errors without a daemon; web-only preferences stay client-side. | AGENTS requires CLI usable offline without daemon, external editor, database or account; `CLI-5` covers preview/batch/undo. |

Transport stays loopback HTTPS-less localhost with origin checks (secure
context for Clipboard API and service workers is satisfied by loopback). Do
not enable LAN listening, reverse proxies, wildcard CORS, cookie auth or
persistent/API token query parameters; the one-shot local loopback launch
navigation `?token=` permitted by ADR 0017 is stripped before any RPC.

### 4.4 Security and privacy boundaries

- **Network surface:** bind only numeric loopback (`127.0.0.1`/`::1`); no
  `0.0.0.0`, mDNS advertisement, WebRTC or WebSocket to other origins. No
  remote fonts, images, scripts, charts, telemetry or link previews. Every
  request checks exact `Host`, exact `Origin`, bearer token and content type.
- **Token lifecycle:** per-instance random token transferred over a trusted
  local channel, kept only for the session in memory or the password field;
  never written to the vault, persistent or API URLs, or history after the
  one-shot launch strip (ADR 0017), referrer, logs, telemetry, notifications,
  service worker cache or synced files. Reconnect re-prompts if the token is
  not retained. A deep link must not embed it.
- **Content is untrusted data:** build DOM with text nodes and explicit
  elements; never assign vault text to `innerHTML`, `outerHTML` or script
  attributes. Allowlist link schemes (`https:`, `http:`, `mailto:`, local
  vault paths; reject `javascript:`, `data:` navigation, `file:` unless an
  explicit local-file action is designed). Open external links with
  `noopener noreferrer`; do not render Org HTML export, execute source blocks,
  evaluate LaTeX/Mermaid/HTML or load file-local CSS/JS.
- **Renderers:** Org markup converted to DOM only through a tested allowlist
  renderer. Checklist and property toggles are text edits, not HTML. Code
  blocks are shown verbatim in inert elements.
- **Storage:** API responses `no-store`. Do not persist vault snapshots in
  IndexedDB/Cache Storage by default; a second browser database would be an
  unmanaged replica (ADR 0001). Drafts and preferences are device-local,
  opt-in where sensitive, cleared on request; service worker caches versioned
  static assets only.
- **Multi-tab:** tabs observe each other through `BroadcastChannel` for
  stale/invalidate notifications and share the service as the single writer;
  no lock election in the browser.
- **File access:** only the selected vault, with discovery exclusions and
  symlink skipping; never follow symlinks for writes; never write outside
  vault or coordination directory; export only to explicit user-chosen
  downloads.
- **Clipboard and notifications:** read clipboard only on explicit paste;
  write only on user action; OS notification bodies contain title and minimal
  metadata, configurable to hide details; no vault paths or tokens.
- **CSV/ICS/export safety:** neutralise spreadsheet formula prefixes on CSV
  export; escape text; `.ics` contains only user-selected planning data; warn
  that exports leave the protected vault.
- **Agent and rule safety:** local rules use only known trigger/predicate/
  action variants and never text from vault as commands. Local MCP/CLI uses
  validated commands with actor attribution, revision checks, previews and
  undo. A vault file can contain prompt-injection text for an external agent;
  the app must not treat it as instructions, and docs should remind users that
  agents reading a vault are a separate trust decision.
- **Error and log hygiene:** errors carry codes, file context and locations,
  not file bodies; logs never include tokens, full bodies or clipboard data.

### 4.5 Accessibility, IME, clipboard and touch requirements

Target WCAG 2.2 AA behaviour in the browser frontend; automated checks are
necessary but not sufficient.

- **Structure and semantics:** real landmarks (`nav`, `main`, `complementary`),
  headings, buttons, lists/tables/grids with correct roles and accessible
  names. The issue list is a list/table with row selection semantics; the board
  is grouped lists with column headers; dialogs use native `dialog` or correct
  `role="dialog"` plus focus trap; the command palette and search are combobox
  plus listbox with `aria-activedescendant` or roving focus.
- **Focus:** visible focus ring at least 3:1 against adjacent colors, never
  removed without replacement. Selection/focus survives re-render and view
  refresh by node ID. Closing peek, detail, editor or dialog restores focus to
  the invoking control or same selection. Virtualized lists keep a stable
  active descendant and announce position via `aria-setsize`/`aria-posinset`
  or table row semantics.
- **Live updates:** polite `aria-live` regions announce save result, stale
  state, conflict, error, result counts, view changes and undo availability
  once per event, not per keystroke. No focus-stealing announcements.
- **Keyboard vs screen reader:** single-key shortcuts apply only when focus is
  inside the app's list/board/grid region, not in inputs, editors, menus, or
  while a modifier is held; provide a visible setting to disable single-key
  navigation. Prefer normal DOM tab order for all controls and roving
  tabindex within composite widgets. Avoid `role="application"` except inside
  an explicitly modal editor that implements the full keyboard contract.
- **Browser shortcut conflicts:** the companion interaction spec's canonical
  web map uses `Mod-K` (palette), `Mod-F` (in-view search), `Mod-B` (layout),
  `Mod-A` (select visible), `Mod-Z`/`Mod-Shift-Z` (undo/redo), and several
  single-key prefixes. None of `Mod-K`, `Mod-B`, `Mod-F`, `Mod-1..9`,
  `Mod-W/T/N/L/R/P/S`, `Alt+Left/Right` or `Ctrl+Tab` is guaranteed
  interceptable. Bind them only inside the focused app region, test each in
  supported browsers, and always provide a non-conflicting fallback
  (`:` and the sidebar for palette, buttons/commands for layout, `/` for
  global search, palette for find-in-view). Redo is `Mod-Shift-Z` (plus
  `Ctrl-Y` on Windows/Linux and `:redo`); never hijack `Ctrl-r` reload. Keep the documented conflict
  list visible in remapping; `WEB-4` verifies in real browsers.
- **IME and dead keys:** listen to `compositionstart`/`compositionend`, check
  `event.isComposing` and `keyCode === 229`, never dispatch commands, save,
  cancel or navigate on keys during composition. Enter during composition
  confirms the candidate only. On composition end, do not replay the keystroke
  as a shortcut. Test Japanese, Chinese and Korean IMEs, dead keys and emoji
  pickers; scope note: current native keyboard acceptance is US English only
  (`AGENTS.md`), so web checks must state which IMEs were actually exercised.
- **Clipboard:** use `navigator.clipboard` on loopback secure context with
  explicit user gesture; copy title, copy ID, copy Markdown and copy branch
  name belong to named commands and shortcuts; paste into the editor remains
  plain text unless an explicit Org paste action is used. Provide a
  selection-based fallback if permission is denied; never auto-read the
  clipboard.
- **Zoom and reflow:** usable at 200% and 400% zoom without two-dimensional
  scrolling at 320 CSS px equivalent; text spacing overrides do not clip;
  respects `prefers-reduced-motion`, `prefers-contrast`,
  `prefers-color-scheme` and forced-colors mode (system colors for focus and
  selection).
- **Touch and pointer:** all hover-revealed actions also available when
  focused or via a menu; 44 × 44 px targets on coarse pointers; scrolling
  never changes selection (AGENTS); pointer drag for board cards has an
  explicit long-press or handle on touch and a keyboard equivalent; soft
  keyboard uses `visualViewport` to keep the editor visible; safe-area insets;
  no pull-to-refresh hijack when scrolling up in a list.
- **Verification matrix:** DOM interaction tests for commands, focus,
  selection and live regions (extend the existing Node harness or an opt-in
  browser driver), automated accessibility audit in CI, then manual
  macOS screen reader with supported browsers, keyboard-only pass in supported
  browsers, IME spot checks, zoom/reflow checks and clipboard permission
  denial. Native screen-reader or mobile claims require real platform runs.
- **Existing web-preview behavior to keep:** stale reload leaves the last data
  and draft visible, Reload stays available on failure, stale writes return
  conflict without overwriting, disconnected saves are reported uncertain and
  never retried automatically (`crates/daemon/README.md`).

### 4.6 Common pitfalls when copying the feel

1. **Styling without interaction architecture.** A dark palette and rounded
   pills do not produce speed. The feel comes from persistent selection,
   complete commands, keyboard discoverability, instant local views and
   reliable focus restoration.
2. **Importing the whole shortcut table.** Browser and OS reserve many
   combinations; single-key bindings fight screen-reader browse mode and IMEs.
   Bind commands first, then assign conflict-free keys and offer remapping.
3. **Fake realtime and optimistic saves.** Showing a mutation as saved before
   the revision-checked write succeeds, or retrying an uncertain save, can
   silently lose Org data.
4. **A second client database.** Mirroring the vault in IndexedDB or a service
   worker cache creates an unmanaged replica with stale IDs and a privacy
   liability; ADR 0001 explicitly rejects another browser database to
   reconcile.
5. **Round-tripping rich text through Markdown.** Converting Org to HTML or
   Markdown and back destroys drawers, comments, blocks, whitespace, CRLF and
   unsupported syntax. Edit spans, not serialized documents.
6. **`innerHTML` rendering of Org content.** A local web origin holding an API
   token is a high-value XSS target. File content is untrusted data even when
   the file is local.
7. **Copying team abstractions.** Workspaces, teams, members, assignees,
   teams' labels, rotations and project leads create empty fields and fake
   workflow for one person. Keep projects, areas, goals, milestones, states.
8. **Persisting views or favorites into Org drawers.** Device preferences in
   the vault pollute diffs and sync across devices as if authoritative. Only
   portable saved view definitions belong in inert notes; overrides stay local.
9. **Hidden metadata for cycles, customers, SLA or analytics.** Adding new
   `EXP_*` fields without a schema ADR breaks external editor readability and the "delete
   the index and recover state" guarantee.
10. **Whole-vault snapshot rendering.** Shipping all nodes and rendering
    thousands of DOM rows freezes the tab and exceeds the 1 MiB RPC response
    cap; use paged queries, virtualization and detail-on-demand.
11. **Pointer-only drag and hover-only controls.** Board drag/drop, row
    actions and inline property editors must have keyboard commands, touch
    equivalents and visible focus; HTML5 drag events alone are not accessible.
12. **Overbuilding before the foundations.** Insights, dashboards, agent-like
    rules or semantic search are wasted if capture, safe editing, planning
    views and conflict handling are not trustworthy.
13. **Third-party UI frameworks with remote defaults.** CDN fonts, icons,
    telemetry or source maps pointing at remote hosts violate the offline
    and no-remote-assets checks; bundle and subset assets with licenses.
14. **Ignoring multi-tab and external edits.** A stale tab silently saving over
    an external editor or file sync change is the most likely data-loss path; every
    editable surface needs stale detection and draft preservation.
15. **Confusing local-only with secure.** Loopback is reachable by any local
    process and web page; without exact Origin/Host checks, token auth and
    strict CSP, "local" is not a boundary.
16. **Copying notification noise.** Benchmark product has team activity
    streams and mentions. A single user only needs due work, blocked/stale
    commitments, conflicts and rule events; default to minimal, opt in to
    more, and enforce quiet hours.
17. **Treating empty history as zero.** Missing state logs, clocks or creation
    timestamps must display "not recorded", not fabricated cycle time,
    velocity or lead time.

---

## 5. Detailed feature specifications

Scope: features beyond basic issues, views and properties. Each spec states the
benchmark baseline, the local adaptation, behavior, data placement, edge
cases, acceptance checks and backlog mapping. Specifications that require a
schema or architecture change say so explicitly.

### 5.1 Declarative automation rules

**Benchmark baseline.** Benchmark automations are agentic workflows
described in natural language. Triggers include issues, projects, initiatives,
cycles, releases, pull requests, chat messages/reactions and inbound webhooks;
runs may use MCP connectors, web access, reasoning levels and code access, and
write effects outside the triggering item. They have dry runs, run history with
summaries, published versions with restore, workspace templates, duplicate/limit
rules and are paid with AI credits.

**Exponential adaptation.** Only the declarative model already accepted in
`docs/org-schema.md` and ADR 0007: a rule has an opaque `RuleId`, a single-line
name, an `enabled` flag, one trigger, optional predicates and at least one
declarative action. No prompts, natural language interpretation, model calls,
MCP connectors, web access, external services or embedded code. The engine is
a pure core evaluator; adapters supply events, local time and command
execution.

**Rule data model (portable JSON, version `exp.rules.v1`).**

- `id`: opaque stable string (UUIDv7 recommended), immutable.
- `name`: 1–64 characters, single line, display only.
- `enabled`: boolean.
- `version`: integer incremented on each saved edit; each history entry stores
  the version and a content hash.
- `trigger`: exactly one of the schema triggers:
  - domain events: `node.created`, `node.workflow_state_changed`,
    `node.title_changed`, `node.parent_changed`, `node.rank_changed`,
    `relationship.added`, `node.archived`, `node.deleted`;
  - planning events: `planning.deadline_passed`, `planning.scheduled_reached`;
  - schedules: `Daily`, `Weekly` (chosen weekdays), `Monthly` (day 1–31),
    `IntervalDays` (`every >= 1`, anchor date).
- `predicates`: optional boolean tree, bounded depth 4 and at most 8 leaf
  conditions; AND-combined `QueryFilter` clauses plus `PreviousState`,
  `NewState`, `HasParent`, `All`, `Any`, `Not`. Node-scoped predicates require
  a target node and never match a schedule tick with no node.
- `actions`: 1–8 ordered declarative actions: `ExecuteCommand`,
  `SetWorkflowState`, `SetParent`, `SetRank`, `ArchiveTarget`, `CreateChildTask`,
  `Notify`. Each resolves to a validated core command with explicit inputs.
  Actions never contain text that is interpreted as a command language.
- Optional template reference and output title for `CreateChildTask`, limited
  to 200 characters, with only literal `{title}`, `{today}` and `{key}`
  substitution performed by core and escaped as plain text.
- Optional `catchUp`: `none` or `once` (default `once` for schedules).

**Storage and portability.** Rule definitions are operational configuration,
not project state. For MVP they live in a versioned, device-local store
outside the vault and outside synced folders, keyed by vault identity; they
are not recovered from Org files after deleting the index or moving devices.
Rules can be exported and imported as JSON files with schema validation. If
cross-device portable rules are wanted later, storing them in an inert Org
note requires a schema decision and ADR; v1 reserves no rule syntax. Rule run
history, dedupe keys, schedule watermarks and previews also live
device-locally. Never write rule metadata into Org.

**Event and schedule intake.**

- The service/runtime emits one immutable trigger event per accepted mutation
  result after the write commits, with: event ID (UUIDv7 or monotonic opaque
  ID), trigger name, target node ID, file path and revision before/after,
  previous and new state when relevant, actor (user, CLI, agent, rule ID),
  and local timestamp supplied by the adapter. Events caused by rules carry
  their originating run ID and chain depth.
- Mutation events are evaluated after the write; rules never block or alter the
  original command. An event is processed at most once per rule version: the
  `(ruleId, eventId)` pair is recorded in a device-local ledger before side
  effects, with idempotent recording so a retry of the same event does not
  duplicate a run.
- Scheduled rules are evaluated by the host on local calendar boundaries
  using persisted watermarks per rule. Daily/Weekly/Monthly fire once per
  matching local day at the configured local time; IntervalDays fires on the
  anchor plus multiples of `every`. Month-end and DST follow the calendar rules
  already tested in `PLAN-7`. A missed window after downtime runs at most once
  on next start when `catchUp` is `once`, marked late; it never emits one run
  per missed period. Future start dates do not run.
- Schedule ticks have no node context. `HasParent`, `PreviousState`,
  `NewState` and every node-scoped predicate evaluate to false or are rejected
  at validation unless the action is schedule-appropriate (`CreateChildTask`,
  `Notify`, or navigational setup commands with explicit targets).

**Evaluation and execution pipeline.**

1. Validate the rule against schemas and allowed action combinations (for
   example `SetWorkflowState` requires a node trigger or an explicit target
   predicate; schedules cannot `ArchiveTarget` a non-existent node).
2. Match trigger and evaluate predicates against a fresh snapshot from the
   authoritative Org files. Missing fields do not match positive filters.
3. Build an ordered planned action list. For schedule rules, `CreateChildTask`
   targets an explicit parent node ID or defaults to a configured target parent.
   Every action must be valid before any action runs in a preview.
4. Preview mode stops here: return matched items, planned commands, exact
   per-file byte diffs, predicted notification records and validation warnings
   without mutating files, index revisions, history or notification state.
5. Execute mode obtains fresh revisions and applies actions sequentially
   through the same validated command layer as CLI and web. Each file write
   uses the atomic writer and move journaling where applicable. If an action's
   target file revision changed since planning (external edit, another rule),
   that action stops with `stale`, later actions depending on it are skipped,
   and the run is recorded `partial` or `conflict`. Never retry with a stale
   revision; re-evaluation requires a new run.
6. Record results, then enqueue `Notify` actions to the local notification
   store. Notification failure never rolls back file writes; it is reported in
   run history.
7. If rule actions produced new mutation events and chain depth is below the
   limit, those events may trigger other eligible rules, not the same rule in
   the same chain.

**Cycle limits, rate limits and duplicate suppression.**

- Maximum chain depth 3 (an original user mutation has depth 0; rule runs add
  1). Events at depth 3 are not fed to further rules and are logged as
  `cycle_limited`. A rule never triggers itself directly or indirectly within
  a chain; self-trigger attempts are suppressed and counted.
- At most 8 actions per run; at most 100 rules per vault; at most 50 automatic
  runs per minute and 1,000 action executions per 10-minute window per vault.
  Exceeding a bound pauses further scheduled/automatic runs for that window
  and records `rate_limited`; manual previews still work.
- Dedupe keys: event triggers key on `(ruleId, versionHash, eventId)`;
  schedule triggers on `(ruleId, versionHash, periodStart)`; notification
  actions on `(ruleId, nodeId, eventId or periodStart)`; create actions get a
  fresh UUIDv7 per run so duplicate suppression at the event level prevents
  double creation. A duplicate is skipped and may be counted in history.
- Notification actions respect quiet hours for delivery but are recorded at
  run time.

**Previews, dry runs and manual runs.**

- "Preview" on a rule: choose an event sample (create/edit fields) or a real
  node, or run against the current vault for schedules; returns matches,
  rejected samples with reasons, planned commands, byte diffs and predicted
  notifications. Preview never writes.
- "Run now" is allowed for schedule triggers and node triggers with an explicit
  selected node. It uses the same pipeline as automatic runs and records a run
  with actor `manual`. Event-triggered rules that require history (for example
  `node.title_changed`) can be previewed with synthetic event input but only
  execute on a real event or explicit node action.
- Rules with destructive actions (delete, archive, refile, parent change)
  require an explicit per-rule confirmation toggle before first enable; the
  preview must show full byte diffs.

**Run history and versions.**

- Device-local append-only run log, bounded to the most recent 500 runs or 30
  days, whichever is larger; retention configurable. Fields: run ID, rule ID
  and name snapshot, rule version/hash, trigger, event ID or period, started
  local time and monotonic duration, status (`succeeded`, `partial`,
  `conflict`, `skipped`, `suppressed`, `cycle_limited`, `rate_limited`,
  `failed`), actor, planned and executed commands with node IDs and file
  paths, changed revisions, error codes/messages, notification IDs. Vault text
  may appear only as titles or diff previews the user opens; keep device-local
  and deletable.
- Each run's file changes are grouped and offered as one undo action while
  all touched revisions still match; undo uses the existing undo history and
  refuses partial undo if an external edit intervened. Undo itself may emit
  events; mark them `undo` and do not trigger the same rule chain.
- Editing a rule increments its version; old history keeps the old hash.
  Disabling stops automatic runs immediately. Deleting requires confirmation,
  stops runs, and hides it from a 30-day recently deleted list before removal.
- Exporting a rule does not export history, watermarks or notification state.

**Acceptance checks.**

- Preview of a schedule rule over the current vault lists every proposed file
  diff and writes no bytes; a second preview is identical.
- A limit of depth 3 stops an A→B→A chain with `cycle_limited`, no extra writes
  and a visible explanation.
- Replaying the same event ID after a simulated crash produces no duplicate
  action or notification; resuming a partially executed run reports `partial`
  and does not retry stale writes.
- An external file edit between planning and execution yields `conflict`, no
  overwrite, and the draft/rule remains enabled for the next event.
- Closing the laptop across three missed weekly ticks creates at most one
  catch-up run marked late; DST and month-end boundaries match calendar dates.
- `Notify` writes nothing to Org; disabling quiet hours does not replay
  suppressed OS notifications (in-app record remains).
- Tests cover each trigger, predicate combinator, action, invalid/ambiguous
  target, duplicate key, stale revision, crash between actions, undo after
  external change, and import/export round-trip (`RULE-4` plus unit tests for
  the core evaluator).

**Backlog mapping.** `RULE-1` DONE supplies the core rule types. `RULE-2` adds
actions and mutation wiring; `RULE-3` adds validation, previews, history,
limits and suppression; `RULE-4` is the workflow test. New work: RPC methods
for rule CRUD/preview/run/history, and host-side scheduler/watermark store.
Priority P2 overall; a safe subset (schedule → create task or notification;
deadline passed → notification) can ship with the notification centre in P1
once PLAN-10 exists (`RPC-3` change feed/retry/actor support is DONE).

### 5.2 Templates and recurring work

**Benchmark baseline.** Standard issue templates store default properties and
placeholder text; default templates per team; form templates collect structured
fields for intake and integrations. Project and document templates start new
work from a structure. Recurring issues create a new issue on a cadence from
an optional template when the due date passes; an existing issue can be
converted to recurring; changes to a template do not alter existing recurring
issues.

**Exponential model.** Two distinct recurrence mechanisms and an inert
template library.

**Template library.**

- The companion workflow specification proposes a data-only Org definition
  note (for example `templates.org`) with one definition per headline; the
  exact encoding and schema approval belong to FRONT-1. Whichever format is
  chosen, the template payload must never be indexed as real work or appear in
  boards and agendas.
- Store templates as Org notes (`EXP_TYPE: note`) in a user-designated file or
  note, referenced from device-local settings. A template note's body holds an
  inert example subtree inside an Org example block, so its example tasks are
  never indexed as work. The template payload is data parsed by the core
  template command, not code and not project state.
- A task template can declare literal defaults shown in the creation dialog:
  target state, tags, scheduled/deadline offset choice, effort, checklist and
  note body skeleton. Offsets are plain choices in the dialog, not expression
  syntax. Only the title input is substituted as escaped plain text; there are
  no conditionals, loops, scripts or field expressions.
- Instantiation runs a previewed core command: new UUIDv7 `ID`, `EXP_TYPE:
  task`, chosen workflow keyword validated against the destination file's
  workflow, fresh `EXP_KEY` only if the user supplies one, and exact patching
  into the destination file. The template note is never modified. Preview
  shows destination file and inserted bytes. Undo removes the inserted subtree
  only if revisions still match.
- Project templates: an inert Org note holding a note or example block with a
  project, optional goal parent, milestones, epics/tasks and notes. Instantiate
  only with fresh IDs for every node; internal template `id:` links are refused
  unless expressed as supported placeholders that the instantiate command
  rewrites to the new IDs. Relations to nodes outside the template must be
  explicit at instantiate time. Preview lists every created file/node.
- Team defaults, workspace defaults, form templates, template usage analytics
  and template URLs are not built. A device-local "default template for quick
  capture" is optional P2.

**Recurring model A: native repeaters and habits (preferred).**

- Org `SCHEDULED`/`DEADLINE` with `+`, `++` or `.+` repeater and `STYLE: habit`
  are authoritative; completing a repeating task retains its ID, advances
  timestamp(s), resets the workflow keyword to the reopen state and appends a
  structured completion log. No duplicate node is created.
- UI must show next occurrence, rule semantics in words (fixed schedule,
  catch-up, completion-relative), habit status and streak, and completion log
  history derived from Org. Completion of a repeating task must not be offered
  as the plain terminal transition when the core command would refuse it;
  expose the repeat-completion command instead.
- Snoozing a habit/repeater suppresses reminders until a local time without
  editing the repeater (planning evaluation already distinguishes snooze).

**Recurring model B: new task per occurrence (rule-based).**

- A declarative schedule rule (Daily/Weekly/Monthly/IntervalDays) with
  `CreateChildTask` and an optional template reference creates a new task with
  a fresh UUIDv7 under a chosen parent (for example a goal's "Weekly review"
  note or project). The title supports literal `{today}`/`{title}` substitution
  only. The created task's schedule/deadline is explicit in the rule or
  template defaults; no hidden recurrence metadata is written.
- Occurrence timing uses local calendar boundaries; creation happens on the
  tick when the host service is running or on next start with a single late
  catch-up (default), never backfilling every missed period. Disabling the
  rule pauses future creation; existing tasks remain ordinary tasks.
- There is no "convert existing task into recurring rule" magic beyond a
  dialog that creates the rule with the user reviewing it. Deleting a created
  recurrence's source task does not delete the rule.

**Benchmark parity gap.** Benchmark recurring issues launch a new issue on a
cadence; model B covers that. Benchmark recurring edits do not propagate to
existing items; our created tasks are independent after creation, consistent
with that. Our model A intentionally diverges because Org repeaters are native
and preserve links.

**Acceptance checks.**

- Instantiating a task template twice yields two nodes with distinct UUIDv7
  IDs, no duplicate links, unchanged template bytes and exact preview diffs.
- A template with duplicate IDs or an unresolved internal linked template
  refuses instantiation with an actionable error.
- Completing a `.+1w` task on a Friday keeps the ID, logs the transition and
  schedules the next occurrence relative to completion; a habit shows streak
  and missed counts from existing tests.
- A weekly schedule rule creates one task per period, does not create five
  tasks after five weeks offline, and respects quiet hours for its optional
  notification.
- All mutations honor stale revisions and are undoable per created node.

**Backlog mapping.** Native repeaters/habits DONE in core (`PLAN-3`, `PLAN-7`);
UI surfacing is P1 with task detail and completion. Declarative recurring
creation is P2 behind `RULE-2`/`RULE-3`. Templates are P2; no existing ticket
covers template storage or instantiate commands — add one. Do not print
placeholder syntax into Org v1 without a schema decision.

### 5.3 Reminders, quiet hours and the notification centre

**Benchmark baseline.** An Inbox collects notifications with Priority and
Other tabs, snooze, read/unread, delete, quick search, display options, a 2,000
notification cap, and subscriptions for issues, views and mentions. Issue,
project and document reminders use presets or custom dates. Channels are
desktop, mobile, email digest and chat; delivery is real time except email
digests; no browser push subscriptions. Notification groups include status
changes, assignments, comments, mentions and updates; own actions do not
notify.

**Exponential sources.** A notification is a derived, device-local record; Org
holds the facts that cause it.

| Source | Trigger condition | Default delivery | Notes |
| --- | --- | --- | --- |
| `planning.deadline_soon` | Open non-terminal task has `DEADLINE` within lead time (default: date-only due today, or 1 day before timed deadline; lead configurable 0–14 days) | Needs attention | Date-only deadline runs through its local day; overdue starts next day. |
| `planning.overdue` | Open non-terminal task with `DEADLINE` before local today | Needs attention | Stays active until done/cancelled/rescheduled or snoozed. |
| `planning.scheduled_reached` | Open task `SCHEDULED` local date-time reached | Updates | Only when scheduled time is today/reached; no historical backfill on first run. |
| `planning.habit_repeat` | Repeater/habit is due or overdue per `PLAN-3` semantics | Needs attention | Completion logs and streak computed from Org. |
| `planning.milestone_target` | Milestone/project `DEADLINE` entering lead window with open child tasks | Updates | Lead time same setting. |
| `rule.notify` | Declarative rule `Notify` action executed | Configurable | Carries rule ID, node ref, summary; deduped by rule key. |
| `reminder.explicit` | User-created device-local reminder on a node (or note) at local date-time | Needs attention | Explicitly device-local; not synced. Cross-device commitments should be Org dates. |
| `conflict.*` | Git conflict markers, file-sync conflict copies, duplicate IDs/keys, pending move journal or stale external revision observed | Needs attention | Generated by diagnostics/change feed; details link to read-only diagnostics; no automatic resolution. |
| `sync.disconnected` / `write.uncertain` | Service unreachable or a save outcome is uncertain | Attention system state | Uncertain save stays visible until reload/reconciliation; never auto-retry. |
| `review.weekly` | Weekly review summary due per local preference (opt-in) | Updates digest | Counts only; generated from Org dates and states, not a notification per item. |

No notifications from file saves alone, no own-action notifications, no
mentions/comments/assignments. File mtimes and ID timestamps are never
activity evidence.

**Notification record.** `id` (UUIDv7), `source`, `kind`, `severity`
(`attention` or `update`), `node` reference (`ID` preferred, optional key),
title snapshot, short detail, `dedupeKey`, `createdAt` local and UTC, `dueAt`
optional, `readAt` optional, `snoozedUntil` local optional, `resolvedAt`
optional, optional `ruleId` and `runId`. Records are stored in a versioned
device-local store (a service-owned state file or browser device store
depending on the host design, resolved by FRONT-1) outside the vault, never in
Org, never in synced folders.

**Generation and lifecycle.**

- Evaluate notification sources on host start, on mutation results and file
  change events, and on a timer aligned to the next minute boundary (at most
  one tick per 30 seconds while running). Core generation functions are pure
  given snapshot plus supplied local now; keys and resolutions are derived from
  Org state, not wall-clock reads inside core.
- Deduplicate by `dedupeKey` (for example task ID + kind + due date). Moving a
  deadline updates the key; the old unresolved notification resolves rather
  than duplicating.
- Completing, cancelling, deleting, archiving or rescheduling the node resolves
  its planning notifications automatically. Reopening before the next due
  window does not recreate a resolved notification unless the condition becomes
  true again.
- After downtime, evaluate the current state once: no storm of one notification
  per missed day. Overdue items appear as a single current record. Notifications
  generated while quiet hours apply are recorded but not sent to OS/browser
  channels until quiet-hours end, then delivered only if still unresolved and
  not superseded.
- Cap 2,000 open records; prune resolved/read records oldest-first beyond the
  cap and on a 90-day default retention. Derived notifications rebuild from
  Org after store loss; read/snooze state is lost and that is documented.

**Centre UI.**

- Dedicated notification-centre route reachable by keyboard (`g i`; the
  companion workflow spec names this route `/inbox` and renames the intake
  queue to Triage at `/triage`, with final naming tracked as decision D-01 in
  the product-model companion). Two groups: **Needs attention** (overdue, due
  today, due milestones, rule attention, conflicts, uncertain writes) and
  **Updates** (scheduled reached, rule updates, weekly digest). Display
  options toggle show snoozed, show read, unread first and grouping/sort. Quick
  filter searches title/source; same list keyboard model as tasks (`j`/`k`,
  Enter opens node or conflict details, Esc returns).
- Keys match the canonical map: `u` toggle read, `Alt/Option-U` mark all read,
  `h` snooze (presets: later today, tomorrow 09:00 local, next Monday 09:00
  local, next week, custom local date-time), `Backspace` dismiss a single
  record (undo toast), `Shift-Backspace` dismiss all read after confirmation.
  Source settings open from the settings page or command palette, not a
  competing single-key shortcut. No archive concept.
- Opening a notification navigates to the node with detail focused; returning
  restores inbox selection and scroll. Marking read delays by an explicit
  interaction, not hover.
- Per-source settings: master toggle per channel, on/off and lead time per
  source, quiet-hours schedule (start/end local time, optional active
  weekdays), OS/browser notification permission state and test button, digest
  time. Persist device-locally; reset to defaults.

**Delivery channels.**

1. **In-app centre (always on).** Stored and rendered in any tab of the local
   web app. Multiple tabs share via the service; one record per key.
2. **Browser notifications (opt-in while open).** Request Notification
   permission only from a user gesture in settings. Deliver only while a tab
   or installed PWA is running and connected; click focuses an existing client
   and routes to the node; no token or vault path in payload. If permission is
   denied or unsupported, fall back to in-app with a visible note.
3. **Native macOS notifications (later, optional).** A thin macOS helper
   (`MAC-1`/`MAC-2`) may show notifications while the main window is closed
   using the same local store and deep links; no cloud push. Without a helper,
   closed-browser delivery does not exist and the UI says so.
4. **Excluded:** email digests, chat/team messaging delivery, mobile push, audio.

**Quiet hours and snooze semantics.**

- Quiet hours suppress OS/browser notifications only; records remain visible
  in the centre when opened. At quiet-hours end, deliver the newest pending
  record per node, not a backlog of one per source.
- Snoozing a notification sets `snoozedUntil`; it is hidden from the default
  list and never delivered until the time. Snoozing hides triage items /
  tasks separately through planning snooze (`PLAN-2`), which suppresses
  reminders only and does not change the task's state or dates.
- Snooze durations use local wall time; "tomorrow 09:00" across DST resolves by
  local calendar arithmetic. Snoozed items resurface at next evaluation at or
  after the time even if no file changed.
- Conflicts cannot be snoozed past resolution except by user preference; an
  uncertain-write warning cannot be dismissed without reloading/reconciling.

**Security and privacy.** Notification records contain titles and small
details in a device-local store; no HTTP caching, no service worker cache. OS
notification previews can be set to generic text ("Task due") via a privacy
setting. Deep links contain only node ID and route, never bearer token; if the
token is not retained, the app prompts for it locally. Clearing notifications
clears the store; disabling the feature stops both generation and delivery.

**Acceptance checks.**

- Overdue task produces one attention record, not one per day; completing it
  resolves the record; reopening with a still-past deadline creates a new
  record only after the next evaluation.
- Quiet hours starting at 22:00 suppress OS delivery for a 23:30 reminder and
  deliver at 07:00 if still unresolved and not snoozed, once; DST transitions
  keep local 07:00.
- Snoozed notification is hidden, survives restart, reappears at or after the
  chosen local time, and does not edit the Org file.
- External edit that changes a due date updates/resolves records without
  duplicate keys; external conflict creates a conflict record referencing
  diagnostics.
- After 24 hours offline with ten missed due dates, startup creates at most
  one current record per node and none for completed/cancelled items.
- Notification store deletion rebuilds derived records; read/snooze state is
  lost, documented in UI help.
- OS notifications contain no access token, vault path or device credential,
  and can be set to generic text from preferences.

**Backlog mapping.** `PLAN-2` DONE defines snooze/blocking semantics;
`PLAN-3` DONE defines recurrence; `PLAN-6` adds quick date entry and reminders;
`PLAN-10` owns the centre, preferences, quiet hours and source controls;
`RULE-2` provides `Notify`; `MAC-1`/`MAC-3` handle native delivery while the
window is closed. New gap: browser Notification adapter and device-local store
schema. Remove `PLAN-10`'s hard dependency on `MAC-1` for the in-app centre;
keep it only for native delivery verification. Priority P1.

### 5.4 Insights and analytics

**Benchmark baseline.** Insights show measures (issue count, effort, cycle time,
lead time, triage time, issue age) sliced by a property and optionally segmented,
as bar charts or scatter plots with percentile markers (25/50/75/95), a table
for drill-down, optional archived inclusion, CSV export and shared links.
Burn-up charts need historical snapshots and plot issue count backwards in time.
Dashboards combine charts, metric blocks and tables with dashboard-level and
insight-level filters, personal/workspace scoping and refresh. Cycle graph,
capacity estimates, project graph completion predictions and initiative graphs
are separate built-in reports. All of this is hosted analytics on server data;
higher tiers gate Insights and Dashboards.

**Exponential principles.**

- Computed locally and deterministically from authoritative Org files plus a
  caller-supplied local date/time and chosen agenda timezone. No remote calls,
  no telemetry, no analytics metadata in Org.
- Use only recorded evidence: explicit creation timestamps (`IDX-9`), state
  transitions in `:LOGBOOK:`/state log entries, `CLOSED`, `CLOCK` intervals,
  `EFFORT`, `SCHEDULED`, `DEADLINE`, archived tag, relation links. If evidence
  is missing, exclude the item from that measure and show "n of m tasks had
  recorded data". Never derive creation time from ID or file mtime, never infer
  started time from `ACTIVE` alone if no transition log exists for historical
  periods, never treat an open clock as a completed interval.
- Archived tasks included only with an explicit toggle. `CANCELLED` tasks are
  counted separately and excluded from delivered totals and estimate accuracy
  by default; labels on each chart state the inclusion rule.
- All numbers are period-based in local calendar days. Week start is a
  preference; months/quarters/years use proleptic Gregorian calendar dates.

**Metric definitions.** Let `P` be a local date interval `[start, end)` and
"task" a workflow-bearing node (`EXP_TYPE: task`, or typed epic with a state
when included; disclose the set).

| Metric | Definition with recorded evidence | Unknown handling |
| --- | --- | --- |
| Throughput | Count of tasks whose completion event (first transition to terminal `DONE`, using state log entry timestamp, else `CLOSED` when no log) falls in `P`; optional sum of `EFFORT`. `CANCELLED` excluded, counted separately. | Tasks with no completion timestamp cannot be counted; report count of open tasks instead. |
| Lead time | Completion timestamp minus explicit creation timestamp (from `IDX-9` `CREATED` property or equivalent recorded property), in days with fractional day allowed. | Exclude tasks without both timestamps; show coverage count. |
| Cycle time | Completion timestamp minus first transition into a started state (`ACTIVE`; other keywords only if a future workflow-category mapping defines them). Computed only for tasks with a state-log transition to `ACTIVE` and then terminal `DONE`. | Exclude tasks without transition history; never substitute `SCHEDULED` or `TODO` date. |
| Triage / inbox time | First transition out of `INBOX` (to any other state) minus first transition into `INBOX` (recorded state log, or explicit created state plus creation timestamp). | Exclude without both events. |
| Issue age | For open tasks: supplied `today` minus creation date; for completed: completion minus creation is lead time. | Exclude without creation timestamp. |
| Carryover | Tasks scheduled or due in `P` (by `SCHEDULED` or `DEADLINE` date) that are still non-terminal as of period end. For the current period, "as of now". Effort sum alongside count. Optionally include tasks that were `ACTIVE` at period end only when state logs establish that; otherwise label the by-date variant. | State that current dates reflect today's plan and rescheduling can rewrite history; do not claim more. |
| Estimate accuracy | For tasks completed in `P` with both `EFFORT` and closed `CLOCK` actual time: actual/estimate ratio per task and ratio of sums; show median ratio, spread and list of largest over/underruns. `EFFORT` and clocks are durations converted to minutes. | Exclude tasks missing either; never treat missing clock as zero actual or missing effort as zero estimate. Report coverage. |
| Overdue commitments | Open tasks with `DEADLINE` before local today; count, effort and max age. | Date-only deadlines become overdue the next day. |
| Blocked work | Open tasks with at least one unfinished `Depends on` prerequisite, resolving through relations and missing/ambiguous targets flagged separately. Count and effort. | A dependency on cancelled, missing or ambiguous work counts as unresolved, not satisfied. |
| Focus attainment (optional) | Not a benchmark metric; share of Focus-ranked tasks completed per week | Only if deterministic ranking is recorded or computable from current state; otherwise omit. |

Percentiles use nearest-rank on tasks with recorded data, and are shown only
when n ≥ 5; smaller samples show individual points and minimum/maximum.

**History and burn-up.**

- Event-derived history is limited to what Org records: completion and state
  transitions, creation timestamps, clocks. Current `EFFORT` and planning dates
  do not retain past values.
- Optional device-local daily snapshot table: on each local day when the
  service is running, store per open project/goal/task aggregate counts
  (scope, started, completed, blocked) derived from Org. Label charts that use
  it as "local history since <first snapshot date>"; it is rebuildable forward
  only, lost with device state, never in Org, and deleting the index or moving
  devices resets it. Do not backfill fake snapshots. Users who need durable
  history keep Git commits and compare across revisions later (optional P2).
- Burn-up chart: cumulative completed and started counts over `P`, plus
  remaining scope; scope line only from snapshots, otherwise show a flat
  "current scope" reference line. No target line unless the user defines a
  per-day capacity target that is device-local.

**Predictions.** Cycle capacity and project completion predictions are
heuristics. Show capacity as planned effort versus average completed effort
per week over the last 3 completed calendar weeks; show a projected date only
with at least 3 weeks of recorded completion data and at least 4 remaining
tasks, as an explicitly labelled rough range based on simple trailing average
(never a single authoritative date). Show "not enough recorded history"
otherwise. This is a deliberate reduction of the benchmark's cycle capacity
and project prediction.

**UI specification.**

- Insights route with: period picker (This week, Last week, This month, Last
  30 days, custom local dates, or review periods); measure select; slice select
  (period bucket, state, priority, tag, kind, project/area, parent goal);
  optional segment; scope selector equivalent to a query (all tasks or saved
  view); archived toggle; cancelled inclusion toggle; "based on n of m tasks"
  coverage note.
- Chart plus data table always: bar charts for counts/effort, list-with-spark
  or scatter for durations. SVG/DOM only, no chart CDN, no canvas-only text.
  Keyboard focus reaches each bar/point or uses the table as equivalent;
  selecting a row/point opens a drill-down task list using the same query
  evaluator with a temporary unsaved filter, not by re-filtering in JavaScript
  with different rules.
- Export current table and chart data as CSV from the command menu. Share
  links are local URLs only, containing view/filter params without tokens.
- Insights are read-only; drilling down never mutates Org.
- Dashboards (P2): saved personal panels of insights/metric blocks, device-local
  layout keyed by definitions; no sharing, ownership, teams or automatic
  server refresh. A dashboard can be copied to a vault note as Markdown.

**Performance and correctness.** Prefer SQL aggregate queries or one scan in
the index with deterministic ordering; time budget in section 4.2. All outputs
are pure functions of (nodes, logs, local date range, options). Tests use
small fixed Org fixtures with known timestamps, not generated expectations from
the implementation. Include DST week boundaries, date-only deadlines, tasks
started before window and completed inside, tasks reopened, archived, cancelled,
custom workflows without logs, duplicate IDs and clock entries spanning
midnight.

**Backlog mapping.** `PLAN-8` owns personal insights. Dependencies: `IDX-9`
(explicit creation timestamps), `PLAN-4` (capacity and effort), `VIEW-5`
(projects/milestones), `PLAN-6` for weekly summary, existing parser for
`:LOGBOOK:`/`CLOCK`. New gap: optional device-local snapshot store if burn-up
is wanted; analytics query methods in index/service; CSV export. Priority P2,
with summary counts (throughput, overdue, carryover) in the P1 weekly review
(`PLAN-6`).

### 5.5 Git branch, commit and PR linking

**Benchmark baseline.** Link issues to hosted code repositories via branch names containing
the issue ID, PR titles/descriptions or commit messages with magic words
(closing, non-closing, relation, skip/ignore), create issues from placeholder
IDs, sync linked PR review state and preview links, move issue status on PR
events using configurable team rules and target-branch rules, smart issue
linking from pulls, auto-close PRs on cancel, and sync hosted issue trackers both ways.
The same surface now includes code review, diffs, stacked PRs and AI review.

**Exponential boundary.** Git is the version-control system and a replication
mechanism, not an owned integration. The app never commits, pushes, opens PRs,
merges or resolves conflicts (ADR 0006). It does not host review UI. Any linking
is local, derived and optional; Org remains the source of truth for work state.
Network access is not required for any core feature.

**Link model (derived, device-local).**

- Sources: the vault's own Git repository (or a repository path explicitly
  configured device-locally for the vault) read with local `git` plumbing, or
  a user-provided export. Scanning runs on explicit command and after change
  feed events with debounce; results cache in a disposable device-local
  index.
- Matching tokens: exact `EXP_KEY` (for example `EXP-42`, word-bounded) and
  exact native Org `ID` when 26-character UUID is present. Matching is
  case-sensitive for keys and IDs as required by Org/schema lookup. Duplicate
  or ambiguous keys do not link; the UI lists them as unresolved with paths.
- Kinds: branch (latest commit on branch and branch name), commit (full/short
  SHA, author timestamp, subject), optional PR/MR reference from local CLI or
  user-entered data. Each derived link stores source kind, ref, commit SHA,
  timestamp, matched node ID, match confidence (exact only) and cache time.
- Magic words parsed from commit messages only as data: closing words (`fix,
  fixes, fixed, fixing, close, closes, closed, closing, resolve, resolves,
  resolved, resolving, complete, completes, completed, completing, implement,
  implements, implemented, implementing`) mark closing intent; non-closing
  (`ref, refs, references, part of, contributes to, toward, towards`) mark
  contributing intent; relation words (`relates to, related to`) mark relation;
  `skip`/`ignore` with a token exclude the link. Multiple tokens per message
  allowed. Grammar is a bounded tokenizer, never evaluated code.
- Derived links are read-only overlays: shown in node detail under "Linked
  commits/branches" and optionally filterable (link filtering exists in benchmark
  display properties but is optional for a single user). They never change node state,
  priority or relations automatically. An explicit command "Record Git link in
  notes" may append a standard Org link line to the node body through preview
  and revision checks; undo supported.

**Branch helper and hooks.**

- Command "Copy branch name for task" creates `<key>-<slug>` (or configured
  pattern, device-local setting) and copies via clipboard; a CLI equivalent
  prints it. It never runs Git commands in the vault.
- Optional local post-commit hook (user-installed script or hook setup command)
  can trigger a link refresh or an explicitly configured state map such as
  "when a closing commit is pushed on this branch, propose ACTIVE/DONE". Any
  state change uses the same validated command with revision check and an
  explicit user opt-in; conflicts are reported, not forced. There is no hosted
  webhook receiver. `RULE-2` does not gain Git triggers in MVP; if added later
  they must be local adapter events in the validated trigger vocabulary.
- Optional PR metadata adapter (P2): if the user runs a local forge CLI with
  their own credentials outside the vault, fetch PR/MR title, URL, state and
  merge status for branches already linked; cache read-only metadata with
  fetch time; show "external data, not synced" and allow refresh/clear. Never
  upload vault content; never store credentials in Org or the service.

**Explicit non-goals.** Two-way issue mirroring, PR review UI, diffs, stacked
PRs, review notifications, smart issue creation from PRs, preview-link
detection/unfurling, branch protection logic, closing PRs on cancel, CI status
ingestion and release pipelines.

**Edge cases.**

- Key duplicated across files or a key appears in both an archived and active
  task: report ambiguous; no automatic pick.
- Key renamed: old links stop matching; no cached links are kept; derived links
  are recomputed from Git each refresh.
- Shallow clone or huge history: bound scan by commit count/time and report
  incomplete scan; never block the UI. Incremental scan from last seen commit
  SHA; a force-push or rewritten history invalidates cache.
- Submodules or worktrees: default to vault repository only; configured extra
  repo path must be local and explicit.
- Malicious commit messages: render as text with no HTML or link auto-open;
  bound subject/body lengths.

**Acceptance checks.**

- Commit messages and branch names with unique keys produce links in the
  detail panel without changing any Org byte; `git status` clean.
- Duplicate keys produce zero links and an ambiguity diagnostic listing both.
- Closing words vs skip words are classified as specified from fixed fixtures.
- Refresh after an external commit updates only the derived cache; deleting
  the cache recreates it from Git.
- Recording a link through the explicit command shows a preview, matches exact
  bytes, and refuses a stale revision.

**Backlog mapping.** `AI-3` currently mixes "claiming work" (assignment, does
not apply to single user) with "linking branches, commits and review results".
Split it: keep the Git linking part as P2 and add a "Copy branch name" helper;
retire the claiming/assignment part and the hosted review-results part.
`AI-5` verifies agents can work on tasks with attributable diffs. No existing implementation.

### 5.6 Import, export and calendar

**Benchmark baseline.** CSV exports for workspace issues, views (row limits by
role), projects, initiatives and customer requests; Markdown copy for LLM
context; PDF via print; CSV member lists; importers from hosted issue trackers,
task managers and workspace products with a CLI importer; team cycle calendar
subscription via `.ics` URL; no native issue calendar.

**Export specification.**

- **CSV from the current view or query.** Columns stable and documented:
  `id`, `key`, `type`, `title`, `state`, `priority`, `tags`, `effort`,
  `scheduled`, `deadline`, `closed`, `created` (if recorded), `parent_id`,
  `project_id`, `relations`, `file_path`, `archived`. Dates in ISO local form;
  tags separated by spaces or a safe delimiter; relations encoded as
  `type:target-id` list; text fields quoted per RFC 4180 with embedded quotes
  doubled; UTF-8 encoding with optional BOM choice. Prefix cells whose first
  non-space character is `=`, `+`, `-`, `@`, tab or CR with a single quote
  when opening in spreadsheet software is a risk setting, on by default for
  titles/notes. Empty fields stay empty; no hidden formulas.
- **Markdown copy.** For selected nodes or view: deterministic heading with
  title and `EXP_KEY`/`ID`, metadata lines, body verbatim, children/relations
  as lists. No HTML conversion, no executing blocks. Useful for pasting into an
  agent conversation or another note. Copy only on explicit command.
- **JSON.** Existing CLI structured output covers tooling; service query page
  responses are for UI, not a public stable export schema beyond CLI envelope.
- **Print/PDF.** Print stylesheet renders selected issue or view; absolute local
  dates; browser print only, no server PDF generator. Warn about headers.
- **No member/customer/project-template CSV** categories; projects export as
  CSV through a generic project query if `VIEW-5` adds project views.
- Exports are generated locally on demand after user action; no scheduled
  email export, no audit event, no link.

**Import specification.**

- Plain Org files are the only primary import; copying them into the vault and
  opening the service is the native path.
- Optional generic import (P2): choose JSON/CSV/Markdown file, map fields in a
  dialog, preview a full proposed Org insertion diff, create nodes with fresh
  UUIDv7 IDs and explicit workflow keyword in a chosen file, never overwrite
  existing IDs, never modify source bytes. Imported text is escaped/preserved
  as Org text; no code execution, HTML stripping beyond allowlist text, or
  remote fetches. Size limit and row limit with clear errors. Duplicate
  detection by ID only; title matches are not merges.
- Excluded importers: live connections/importers for hosted trackers. A user
  can script their own export-to-Org conversion through CLI/API.

**Calendar export (`.ics`) specification.**

- Generates one complete ICS file on user request for a chosen date window
  (default: past 7 days through next 90 days) and calendar set (all vault or a
  saved view): one `VCALENDAR` (PRODID, VERSION:2.0, CALSCALE:GREGORIAN,
  X-WR-CALNAME, X-WR-TIMEZONE when timed) with `VEVENT`s for:
  - `SCHEDULED` date-times as timed events and date-only as all-day events;
  - `DEADLINE` date-times as timed events with zero duration by default (or a
    configurable duration); date-only as
    all-day due event that covers that day;
  - milestone and project target `DEADLINE`s (optional toggle);
  - recurring tasks: expand occurrences within the window using Org repeater
    semantics (`.+`, `++`, `+`, habits) from the node's planning data, or
    encode a safe RRULE only when it is exactly equivalent. Expansion is
    preferred for correctness across DST/month-end.
- UIDs are deterministic and stable for (node `ID`, timestamp role, occurrence
  date): for example a UUIDv5-style hash derived from ID and occurrence so
  re-exporting updates the same calendar entries rather than duplicating.
  Do not persist a `SEQUENCE` counter without stored export history; use UTC `DTSTAMP` from
  supplied export time and `LAST-MODIFIED` from Org timestamp if available;
  state that repeated imports may create updates depending on calendar client.
- Timed values follow local wall time with `TZID` plus a `VTIMEZONE` for the
  chosen agenda zone, or floating local time as a conservative fallback when
  the zone is unknown; all-day uses `VALUE=DATE` with DTEND next day. Escape
  text (commas, semicolons, backslashes, newlines), fold lines at 75 octets.
  Include the node title and no body unless opted in; never include vault
  paths, credentials or notes by default.
- No hosted subscription URL, no two-way sync, no automatic re-export. The file
  is exported to the user's downloads/device and imported into their calendar
  app. Cycle calendar subscription is not adapted because there are no hosted
  cycles; review periods can be exported as recurring all-day events if the
  user enables that option.

**Acceptance checks.**

- CSV round-trips fixed fixtures including Unicode, commas, quotes, newlines,
  CRLF/LF bodies and formula-leading titles; generated output validates with a
  strict CSV parser and row counts equal the query.
- Exports never include device-local preferences, tokens or deleted nodes;
  archived tasks included only when requested.
- ICS parses in a strict iCalendar validator for all-day and timed events,
  recurring expansion across a DST boundary and month-end, line folding and
  escaping; UID is identical for the same node/role/occurrence across exports.
- Import preview leaves the vault byte-identical until confirmed; IDs are
  unique; stale revision confirmation fails cleanly.

**Backlog mapping.** `PLAN-11` covers calendar export but currently depends on
`VIEW-6`; it can be implemented earlier from planning data and move to P2 or
P1-late. CSV/Markdown export needs a new ticket (slice 4) and a test fixture.
Generic import P2 new ticket. Priority: view CSV and Markdown copy P1; ICS
export P2; generic import P2; hosted importers excluded.

### 5.7 Notes, documents and checklists

**Benchmark baseline.** A block-based rich editor powers issue descriptions,
comments, project briefs, updates and standalone documents. Documents can be
private drafts, nested up to five levels, attached to projects/initiatives/
teams/workspace, shared with permissions, commented inline, subscribed,
versioned and exported as Markdown. Features include headings, lists,
checklists, tables, collapsible sections, code blocks, Mermaid, media
attachments, dates, mentions and slash commands. Project briefs live on the
Overview tab with resources and external links. Issue checklists are local to
the issue and never become sub-issues; progress cookies are display only.

**Local content model.**

- A note is an Org node typed `EXP_TYPE: note` inside a file, linked to a
  project, goal, area, task or other note by outline nesting, `Part of:`,
  `Contributes to:`, or an ordinary `id:` link. Top-level notes without an ID
  can be opened read-only; editing creates an ID only by explicit promotion
  command (`ORG` rules: never assign IDs as a side effect of reading).
- Project brief = project node body plus linked notes. Daily note = a note in a
  user-configured daily directory or naming convention, created only on
  explicit command (`PLAN-6`).
- Checklists = native Org list items `- [ ]`, `- [X]`, `- [-]` in the node
  body. They are never indexed as tasks, never appear on boards, and are never
  converted into sub-issues implicitly.
- Progress cookies (`[2/5]`, `[40%]`) are displayed as parsed hints only; any
  progress computation derives from workflow states and checklist characters,
  not cookie text. Editing a checklist may update counts in the view but must
  not rewrite the cookie unless a separate explicit command exists.
- Properties/drawers are read and edited through structured property forms
  that patch only their own lines; unknown drawers and properties are shown
  read-only and preserved byte for byte.

**Editor block behavior.** A source-preserving block editor, not a
Markdown/HTML round-trip.

| Org construct | Display | Edit behavior |
| --- | --- | --- |
| Paragraphs, plain text | Wrapped prose, preserved spaces/newlines | Edit text span; commit replaces only that span. |
| Headlines | Headings with outline level | Headline title edit only; level changes use explicit fold/promote/demote/refile commands with preview. |
| Lists (unordered, ordered, checkboxes) | List items with checkboxes | Edit item text span; toggle checklist state is one character patch with revision check. |
| Planning line, property drawer | Property panel / planning row | Editing through dedicated fields writes native `SCHEDULED`, `DEADLINE`, `CLOSED`, `:PROPERTIES:` lines; never raw free-form patch unless user uses source mode. |
| Links (`id:`, external URL, file) | Link chip with label; external link opens only on explicit click | Edit label/target through link form; never auto-fetch or unfurl. |
| Tables | Accessible rendered table with row/column controls | Edit cell spans; adding/removing rows/columns through explicit table commands; preserve alignment and unrelated cells. |
| Source blocks (`#+BEGIN_SRC`, example, export) | Inert code block with language label and copy button | Read-only in P1; raw edit only in explicit source mode. Never execute, highlight by remote service or evaluate. |
| Quotes, comments, drawers, keywords, LaTeX, footnotes, unsupported syntax | Preserved text or inert rendering | Not editable in block mode; shown in context and never re-serialized. |
| Attachments and images | Local file link or image preview only if local path is allowed | No upload service; remote image embeds blocked by CSP, local images opt-in. |

- Editing modes: block editing for supported content; a raw Org source mode
  exists for advanced edits and always requires revision check and preview of
  changed bytes on commit when the edit touched unsupported constructs; prefer
  simple span replacement with diff confirmation for large raw edits.
- Undo/redo per editor and per saved edits uses before/after bytes; external
  edits make redo/commit stale and preserve the draft.
- Pasting converts to plain text in block mode; no implicit Markdown-to-Org
  conversion, no HTML paste. A dedicated "paste as Org" command may insert
  literal Org source after preview.
- Headings within a note body stay part of the note or become child nodes via
  explicit outline commands; nested documents are represented as child notes
  with `EXP_PARENT`/nesting rather than an in-document page tree.

**Commands and service contract.** `note.create` (in file under parent, fresh
UUIDv7), `node.edit_body_span`, `node.toggle_checklist`, `note.set_parent`,
`note.link` (adds relation line), `note.archive`. All accept expected file
revisions and preview where the diff is more than an inline typing change.
Block-level save sends only the changed span and base revision; service returns
new revision or conflict. Auto-save may debounce 500 ms–1 s or on blur; pending
indicator and failure banner required. Never claim saved before confirmation.

**Explicit exclusions.** Sharing/permissions, public links, inline comments,
mentions and subscriptions, collaborator cursors, author attribution, in-app
version history beyond session undo/Git, document-platform imports,
agent editing, remote image/file storage, Mermaid rendering (show source;
rendering requires a parser/runtime that is code-like and asset-heavy — keep
inert at P1).

**Acceptance checks.**

- A note containing drawers, blocks, CRLF, comments, tables and Unicode is
  edited only in one paragraph; `diff` shows exactly the paragraph bytes
  changed.
- Toggling a checklist item changes one bracket character and preserves
  surrounding whitespace and progress cookie bytes.
- Source blocks and file-local `#+SETUPFILE` or eval-like text are never
  fetched or executed; the rendered DOM contains only text nodes.
- Unknown markup cannot be edited in block mode and survives raw edits unless
  explicitly touched.
- Concurrent save in another tab/external editor yields conflict, not
  overwrite; draft remains in editor.
- Long note (10,000 words) opens and scrolls within budget; editor updates do
  not re-render the whole document per keystroke.

**Backlog mapping.** `ROAM-7` covers briefs, notes, tables and checklists with
source-preserving edits. `ROAM-2` covers navigating backlinks and graph
connections without promoting notes to tasks. `VIEW-3` covers task details with
notes and checklists. `PLAN-6` covers daily note links. Priority P1; reading
notes and toggling checklists belong in the MVP editing slice if content is
present, full block editing follows. New tickets: block editor component and
body-span/checklist RPC methods with conformance tests.

### 5.8 Search and semantic search

**Benchmark baseline.** `/` opens workspace search over issues, projects,
documents and comments; exact issue ID resolution works even for archived
items; relevance puts unstarted/in-progress before backlog/completed/cancelled/
archived; results cap 500; sortable by relevance/updated/created; quoted
phrases exact; English stop words excluded for unquoted terms; `@` narrows by
property; `Cmd/Ctrl+F` searches titles/IDs in the current view as a temporary
filter; `O I` quick-opens by issue ID or title; recent searches and recent
issues are shown; AI can turn natural language into filters. No semantic
vector search is documented.

**Local search model.**

- SQLite FTS5 in the disposable index (current index already indexes title,
  body, tags, `EXP_KEY`; hierarchy and backlinks available). FTS is always the
  fallback and the MVP. Search never hits the network.
- Query syntax is the shared query language (`IDX-4`); free terms combine with
  AND over indexed fields; filters, grouping, sorting round-trip canonically.
  Exact ID/key lookup by node `ID` or `EXP_KEY` resolves before full-text.
  If `IDX-8` adds grouped OR/NOT and closed-date windows, search and views
  inherit it automatically.
- Ranking for free-text queries is deterministic: exact `ID`/`EXP_KEY` match
  first; then active workflow states (NEXT, ACTIVE, TODO) before INBOX,
  WAITING, SOMEDAY, terminal DONE/CANCELLED, then archived; within state use
  FTS rank then stable node reference (`ID`, path, position). Do not sort by
  file mtime. Exact-token matches boost over prefix matches only if
  reproducible.
- No English stop-word list hard-coded in core; FTS tokenizer rules are the
  contract. Quoted phrase behavior follows SQLite FTS phrase matching. Unicode
  normalization/case folding follows SQLite FTS5 defaults; CJK tokenization
  limitations are documented, not hidden.
- Result limit default 50 per page, cursor paging up to a bounded total
  (for example 500) with "more results" and the query shown. Empty query
  returns recent nodes device-locally, not whole-vault dump. Archived toggle
  default off, but exact ID/key match reveals archived node with a visible
  archived badge.

**Web search UX.**

- Global search opened by `/` or sidebar search; overlay or route with a
  combobox input, scoped sections (Tasks, Notes, Projects/Goals) or tabs;
  keyboard: type to search, Up/Down move, Enter opens node (and closes overlay
  / focuses detail), Shift+Enter opens in split/detail, Esc clears then closes,
  Tab moves focus to filters. Debounce 100–150 ms after composition end; never
  search mid-composition if the IME has not committed text.
- Results show type icon, title with match highlighted using safe text ranges
  (no HTML injection), state, key/ID, path and matched snippet. Highlighting is
  keyboard-independent; a "matched in body" snippet is escaped.
- Property narrowing: typing `@` opens a property menu (state, priority, tag,
  kind, scheduled, deadline, project) that inserts valid query clauses; filter
  button opens the same query builder as views. No natural-language AI parsing.
- In-view search: `Mod-F` opens the in-view search/filter bar (or command
  palette "find in view"); `/` remains global search. It narrows the already
  loaded view by title and ID/key only, marks matches, preserves selection if
  still visible, Esc restores the full list. It never changes the saved query;
  show a "Temporary filter" indicator. For large non-snapshot views the service
  can offer a scoped view query in the search bar rather than loading all rows.
- Quick open: `o i` opens recents first, then matches by ID/key/title; `o p`
  opens projects/goals, `o v` saved views, using the same overlay
  infrastructure.
- Recents: device-local list of recently opened nodes and searches (last 20
  each), referencing node IDs; stale entries drop quietly.

**Service API.**

- `search.query`: params query string (bounded length, for example 2,048
  bytes), scope (vault, path prefix, saved view, node kinds), archived,
  limit, cursor; returns ordered hits with node ID, key, title, kind, state,
  path, snippet ranges, total estimate flag; response stays under 1 MiB.
- `view.query` for searching within a large saved view by adding text terms
  rather than client filtering.
- Index freshness: search reads the same revisioned index as views; after a
  mutation or file change, the new snapshot revision is reflected before the
  UI accepts further queries, or stale search results carry the old revision
  and are replaced on refresh. Never show stale results as current.

**Semantic search evaluation (`IDX-7`).**

- Optional only, off by default, strictly local: a candidate embedding model
  runs in a local process or sidecar, never in the browser and never via a
  remote API. Model weights, license, size, CPU/RAM and cold-start cost must be
  acceptable on the reference machine and evaluated separately for Android.
- Embeddings and vector index live in the device-local disposable store keyed
  by content revision; rebuildable; excluded from backup assumptions. No vault
  text leaves the machine; no telemetry.
- Acceptance for adoption on representative personal corpus: materially better
  recall/precision on real queries than FTS (predefined threshold such as at
  least 20% relative gain on missed-query set) with p95 latency within the
  search budget, acceptable memory/disk and no regression for ID/exact/filter
  search. Hybrid results must clearly merge deterministic filters with
  similarity and keep archived/state ordering explainable. If no model passes,
  keep FTS and close the evaluation with evidence.
- Never use semantic similarity to change task state, infer relations or
  auto-merge; it only ranks results. No AI query parser.

**Security and performance.**

- Search input is never interpolated into SQL; use bound FTS queries and
  parameterized filters. Snippet rendering escapes text; no `innerHTML`.
- Backend search p95 ≤ 150 ms for a page on the 10k fixture; in-view title
  filter ≤ 50 ms per keystroke. Typing cancels superseded requests via request
  token; late responses dropped. Response page bounded so it cannot hit the
  1 MiB cap. No per-keystroke full rescan of files: warm index queries only.

**Acceptance checks.**

- Exact key and ID find archived and completed nodes even when archived filter
  is off; ambiguous keys list candidates without picking one.
- Fixed fixture queries for phrases, filters, grouping/sorting and round-trip
  formatting return the same results through CLI, view and search APIs.
- IME composition does not fire searches or accept Enter mid-composition;
  Escape clearing in-view filter restores prior selection.
- 2,000-character query, deep nesting (when IDX-8 lands) and wildcard-like
  characters are rejected or handled within limits without slow queries.
- Search continues when the local index has been deleted: index rebuild
  completes, then results return; no search path mutates vault files.
- Semantic evaluation records corpus, queries, metrics and resource cost before
  any opt-in toggle is exposed.

**Backlog mapping.** `IDX-1`–`IDX-6` DONE; `IDX-7` TODO (semantic evaluation,
P2); `IDX-8`/`IDX-9` TODO (query filters and creation timestamps). New gaps:
paged search/query RPC methods and web search/palette UI. Priority: FTS search
and in-view search P0; advanced query filters P1; semantic research P2.

### 5.9 Mobile, PWA, offline and sync

**Benchmark baseline.** Browser web app, desktop apps for macOS/Windows, iOS
and Android apps, and PWA on mobile/tablet. Mobile focuses on Home (My issues,
favorites, teams), Inbox, Create, Search, Settings, plus diffs and review on
mobile. Offline mode queues edits locally and retries on reconnect; the docs
warn it does not check creation dates and may overwrite another user's changes.
No browser push subscriptions are offered; real-time notifications rely on
desktop/mobile/chat/email.

**What the web-first frontend is, and is not.**

- The web app is served by a local service on the same machine, uses that
  machine's vault and index, and binds to loopback. It is not a remote client
  for another device's vault and does not pair over LAN or cloud.
- A browser without the local service is not an offline editor; the CLI and
  native apps are the offline paths (ADR 0001: each device supports capture,
  editing, search and planning offline; the browser uses the service on that
  machine).
- PWA installability is a progressive enhancement for a fixed local origin, not
  a mobile sync strategy.

**PWA specification (P2, shell-only).**

- Web app manifest (name, short name, icons bundled, start URL `/`, display
  `standalone`, theme/background colors matching tokens, scope `/`). Local
  service may serve it from the bundle; it adds no accounts.
- Service worker caches only versioned app-shell static assets (HTML shell,
  hashed JS/CSS, fonts, icons). Never cache `/api` responses, vault snapshots,
  search results, drafts or auth tokens. API responses remain `no-store`.
- Static cache update on new asset version: service worker installs new shell,
  waits or activates on next launch, old caches deleted; show "new version
  available, reload" rather than serving mixed assets. The service remains the
  source of app version.
- Offline state: if service is unreachable, the shell loads and shows a clear
  "local service unavailable" state with retry and CLI guidance; no stale vault
  data is shown from cache unless already in memory from the current session
  (and then clearly marked stale with Reload).
- Permissions: install prompts only via browser UI; no push server; browser
  notifications only while a client is open and connected (section 5.3).
  Clipboard and file download use standard browser APIs. Deep links use local
  `/` routes without tokens.
- iOS is not a target client; PWA on desktop browsers is the only claimed
  platform for now. Safe-area insets, touch targets and soft-keyboard behavior
  must still meet section 4.5 if the PWA is used on a touch tablet.

**Offline drafts and queued work (web).**

- Editing requires a registered mutation method and confirmed service
  connection. If the service disconnects after send, the client enters
  "outcome uncertain": keep draft, stop retry, offer Reload to reconcile; if
  the draft was already applied, reconcile shows the new state and lets the
  user discard the now-redundant draft. Never queue and replay uncertain
  writes.
- What may be stored offline device-locally: unsent drafts keyed by vault
  identity, node ID and base revision (opt-in preference, clearable);
  preferences/keymap; nothing from vault bodies beyond the draft. Drafts are
  sensitive; default expiry (for example 7 days) and clear button. Never
  auto-apply a draft whose base revision is stale.
- No background sync registration for vault data; no push; no periodic
  background fetch of vault content.

**Android and native clients (paused; re-evaluate after direction ADR).**

- Android needs are real (capture away from the desk, offline plan/review) but
  are served by a native app on the same shared Org directory with its own
  local service/library, synced by file sync or Git — not by pointing the
  desktop web app at the phone. `AND-1` (touch, soft keyboard, TalkBack,
  activity resume), `AND-3` (shared storage permissions), `AND-4` (offline
  capture/edit/search/board/agenda/review) remain the right questions.
- Re-scope `AND-2`: the question is not "egui or Compose" for a desktop UI
  stack; compare a native shell embedding the local web frontend and service
  (WebView against loopback on-device) versus native Compose UI plus shared
  Rust core, based on device results.
- Pause Android tickets until the web MVP proves the shared contracts; keep
  `AND-1`/`AND-3` as device evaluation candidates if an Android device is
  available, but do not rename or start them before FRONT-1.

**Acceptance checks.**

- With network disabled, the browser app loads only from loopback and all
  assets resolve; there are zero requests to non-loopback origins (can test
  with a request log/proxy assertion).
- With the service stopped, an installed PWA shows the shell's service-
  unavailable state and no cached vault content; an open tab retains its
  last in-memory data marked stale and cannot save.
- Service worker cache inspection contains no API responses, tokens or vault
  text; cache clears old versions after upgrade.
- Disconnecting during a save shows "outcome uncertain", does not retry
  automatically, and reconciles correctly after reload.
- Local draft survives tab close/restart only when opted in; applying it after
  an external change is refused and requires explicit discard or re-edit.

**Backlog mapping.** `WEB-5` covers disabled-internet verification; new ticket
for PWA shell/caching policy (P2). `AND-1`–`AND-7` paused/re-scoped after
FRONT-1. `SYNC-*` remain as built.

### 5.10 Multi-device conflict model

**Benchmark baseline.** Hosted realtime sync with central server resolution;
offline queue warns edits can overwrite concurrent changes. Conflict handling
is not a user-visible merge workflow in the benchmark product for ordinary
issue fields.

**Exponential model (accepted boundaries).** Replication belongs to Git or
file sync per vault (ADR 0006). The app watches files, reconciles on startup
and resume, and can full-rescan after watcher overflow. Writer coordination
locks and atomic same-directory replacement protect local writers. Before
replacing a file the service checks its captured revision; mismatch reloads or
returns conflict and preserves both sides. The app never auto-commits, pushes
or resolves merges. Conflict markers, file-sync conflict copies and duplicate
identities are detected and shown; ambiguous targets are refused. Cross-file
moves are journaled; partial completion requires explicit recovery and
acknowledgement (ADR 0011/0012/0014).

**Where conflicts arise and what the web UI must do.**

| Situation | Detection | UI behavior | Forbidden |
| --- | --- | --- | --- |
| Tab is open, file changes externally (external editor, Git pull, file sync, CLI) | Change feed event with new file revision; or snapshot check | Mark affected views stale, keep last data visible with "stale — Reload" banner; show changed file count/paths; Reload replaces data only on explicit click. Selection keyed by ID restored if present. | Silent refresh replacing text under the cursor; writing from stale snapshot. |
| User edits a node whose revision changed since load | Mutation returns stale/conflict error with current revision | Keep editor/draft open, show conflicting file/node-specific message, offer "Reload latest" (keeps draft for manual reapply if still valid) and "Copy draft". Applying draft uses fresh revision check; if node no longer exists or basis changed, refuse with explanation. | Retrying automatically, overwriting, or discarding draft. |
| Save sent then connection drops | Response absent; request outcome unknown | Mark "Outcome uncertain — Reload to check"; disable repeat save; after reload compare current value/revision with draft and let user decide. Retry only with new explicit user action on fresh state. | Background retry with same key blindly or double-apply. |
| Two tabs edit the same node | One write succeeds, other has stale revision | Second tab gets conflict; keep its draft; focus first writer's saved state on Reload. Cross-tab `BroadcastChannel` can announce mutation and mark other tabs stale early. | Last-writer-wins. |
| External edit during multi-file move/refile | Operation journal exists, destination or source revision unexpected | Block further writes to affected files, show recovery state with file paths and available recovery command; do not delete journal or guess resolution. Recovery/ack via CLI (`move-inspect`/`move-recover`/`move-ack`) until an RPC equivalent exists. | Auto-rollback by overwriting newer bytes; deleting coordination state. |
| Git merge conflict markers in file | Diagnostics on reconcile/startup | Conflict source listed with file path and marker locations; node operations on that file declined as unsupported until resolved; offer instructions, not resolution. | Guessing conflict side; parsing markers as valid workflow. |
| file-sync conflict copy detected | Diagnostics by filename/pattern | Listed as conflict source with path and time; canonical file untouched; no automatic merge; resolution documented as manual. | Reading arbitrary conflict copy blindly as valid Org or auto-merging. |
| Duplicate Org IDs or duplicate `EXP_KEY` | Diagnostics / lookup | All matches listed with locations; commands targeting the key/ID refused as ambiguous; node pages for each still viewable read-only by path. Key lookup returns candidates. | Picking first/last, renumbering, redirecting links. |
| File deleted while open | Change feed/diagnostic | Node marked missing; draft remains; reload shows removal; save refused (do not recreate deleted file silently). | Recreating file from stale draft. |
| Unsupported schema version or malformed Org | Parser diagnostics | Inspection only; editing disabled with reason and file location; no guessed semantics on write. | Best-effort writes. |
| Rule or scheduled action meets changed file | Revision check inside run | Action skipped and run marked `conflict`; no retry with stale snapshot; history explains. | Force write. |
| Index broken/stale after crash or missed watcher events | Reconciliation/full rescan | UI shows syncing/indexing state; views reflect new revision or are marked stale; current project state still comes from files. | Treating index cache as authoritative. |

**Draft and history rules.** Drafts carry base file revision and node ID;
after reload a draft may be diffed against current text in a simple two-pane
diff (read-only) before an explicit apply through validated command. Session
undo/redo records revisions and refuses if any touched file changed. "Reload"
never clears a draft automatically.

**Conflict centre (web).** A read-only route listing unresolved diagnostics
grouped by kind with file path, line/column where known, node reference if
unambiguous, first seen time and suggested CLI/manual step. It can open a node
view read-only. It does not offer "keep mine/keep theirs" buttons in the first
iteration because safe resolution depends on Git/file sync workflows and the
CLI's conflict-source tools; later a resolution command may be added only with
byte-preserving previews and tests. Conflict records also feed notification
centre attention items (dedupe per diagnostic).

**Acceptance checks (extend `SYNC` tests to web).**

- Concurrent offline edits on two replicas (existing SYNC-7 fixture)
  reconciled: second writer sees stale/conflict, no silent overwrite; indexes
  compare with fresh scan after resolution.
- Disconnect between send and response shows uncertain state and never retries
  automatically; reload reconciles.
- External edit while editor open leaves draft intact and requires explicit
  Reload + reapply.
- Duplicate key in two files makes keyboard open, quick open and mutations
  refuse with both paths listed.
- Pending move journal blocks stale operations and surfaces recovery state;
  no web control deletes or acknowledges it in first iteration.
- Token is required again after service restart; stale client shows
  disconnected, not partial data from another vault.

**Backlog mapping.** Core behaviour `SYNC-1`–`SYNC-7` and `RPC-3` DONE (change subscriptions, retry keys, batch results, actor attribution); `RPC-4` (writer coordination) and `RPC-5` (test credentials, oversized frames, disconnects, retries, stale writes) TODO harden the web client; `WEB-3` DONE already shows disconnect/stale edits in the preview. New
web tickets: conflict centre read model/route and draft recovery with diff;
extend `WEB-4`/performance tests to stale and multi-tab flows. Priority P0 for
stale/uncertain/draft handling within MVP writes; P1 for conflict centre.

### 5.11 Keyboard model, command palette and customization

**Benchmark baseline.** Single-key navigation and actions when not typing;
`j`/`k` and arrows; sequences such as `G` then `I` and `O` then `F`; `Cmd/Ctrl+K`
command menu with entity prefixes (`i`, `p`, `t`, `l`, `f`, `d`); `/` global
search; `Cmd/Ctrl+F` in-view search; `O` then `I` quick open; `?` shortcut help;
`X` select, `Shift+X` multi-select, `Cmd/Ctrl+A` select all; `H` snooze, `U`
read; property shortcuts such as `F` filter, `Shift+V` display options, `L`
label, `M` milestone, `Shift+S` subscribe, `Shift+P` project; counts and
contextual menus; `Space` peek; desktop app reduces browser shortcut conflicts.
Custom shortcut mapping is not central to the public docs.

**Exponential contract.** ADR 0005 stands: inputs bind to named commands;
navigation/selection/focus stay client-side; shortcuts never act as typed prose;
Normal mode starts; a command palette and contextual help expose active
bindings. The canonical web key map is defined in the companion interaction
specification (`04-core-workflows-and-views.md`, section 4.2). This section
defines the key-engine rules, palette behavior and customization and does not
create a second map. The companion map resolves the known conflicts for the
web: `Space` toggles peek (the ADR 0005 Space leader is not used in the web
shell; `:` and `Mod-K` handle command entry); `o`/`O` create siblings and
`Enter` opens; `v` is Visual selection while `Shift-V` opens display options;
`x` selects rows and completes/reopens in task detail or peek; `Mod-Z` undoes
and `Mod-Shift-Z` redoes; `Mod-B` toggles list/board where available. FRONT-1's
ADR must record these bindings as explicit web-path amendments to ADR 0005.
Native modal mode, if retained, can keep the original ADR 0005 bindings. The web
key engine is DOM-native; no embedded modal editor is used in the browser, so ADR
0013 is paused for the web path.

**Modes and precedence.**

1. **Text entry wins.** When focus is in an input, textarea, contenteditable
   editor, select, IME composition session or open native menu, all single-key
   and modified shortcuts except browser-level ones are ignored. `Esc` exits
   text editing per editor rules; `Mod-Enter` commits; Enter inserts a newline
   in multi-line text unless a preference says otherwise.
2. **Dialog/modal scope.** Focus-trapped dialogs own Escape, Tab and their own
   confirm/cancel keys; background shortcuts disabled; `aria-modal` and focus
   return on close.
3. **Palette/search scope.** Combobox keys (Up/Down, Enter, Esc, Tab) work
   natively; no navigation keys leak to the list behind.
4. **Normal navigation scope.** Single-key and sequence commands act on the
   focused view and current selection. Visual mode selects ranges/items.
   Editor Insert mode owns text input. Command-line (`:`), go-to (`g`) and
   quick-open (`o`) prefixes capture the next key and show it in the mode/pending
   indicator.
5. **Composition guard.** `compositionstart`/`compositionend`, `isComposing`
   and keyCode 229 suppress every command. Never intercept IME candidate keys
   or call `preventDefault` during composition.

**Binding constraints and browser conflicts.**

- The canonical map in the companion document is the starting keymap and the
  source for generated help: `Mod-K` palette, `:` command line, `/` global
  search, `Mod-F` in-view search/filter, `c` composer, `g` sequences, `o i`/`o
  p`/`o v` quick open, `j`/`k`, `h`/`l`, `gg`/`G`, counts, `Ctrl-d`/`Ctrl-u`,
  `H`/`M`/`L`, `Space` peek, `Enter` open, `v` Visual, `x`/`Shift-X`/`Mod-A`
  selection (detail `x` completes), `f` filters, `Shift-V` display options,
  `Alt-V` save view, `Mod-B` layout, `Mod-Z` undo, `Mod-Shift-Z` redo, task
  pickers (`s`, `p`, `t`/`l`, `e`, `i`, `Shift-D`, `S`, `Shift-E`, `Shift-M`,
  `Shift-P`, relation `m` pickers), triage (`1`/`2`/`3`/`s`/`h`/`a`),
  notification keys (`u`, `Alt-U`, `h`, `Backspace`, `Shift-Backspace`) and
  `Mod-Enter` / `Mod-Shift-Enter` commits.
- A key never has two meanings in the same focus context. The context
  difference for `x` (row selection vs task-detail completion) must be visible
  in the help overlay and announced when focus enters the detail surface.
- Reserved or unreliable browser combinations are never primary bindings:
  `Mod-R` (reload), `Mod-W`, `Mod-T`, `Mod-N`, `Mod-L`, `Mod-P`, `Mod-S`,
  `Mod-1..9`, `Alt-Left`/`Alt-Right`, `Ctrl-Tab`. `Ctrl-r` reload is never
  hijacked; use `Mod-Shift-Z` as the primary redo (plus `Ctrl-Y` on
  Windows/Linux and `:redo`), and never bind `Ctrl-r` for redo.
- `Mod-K`, `Mod-F`, `Mod-B`, `Mod-A` and `Mod-Z` can be browser-reserved in
  some browsers or contexts. Test interception inside the focused app region;
  when a browser refuses, the associated control remains reachable through
  `:`/the palette/sidebar/buttons and the help overlay shows the fallback.
  Never trap `Mod-F` outside the app region.
- `Alt`/`Option` produces composed characters on macOS; avoid `Alt`-letter
  commands. Do not use `accesskey` attributes. `Esc` is handled only when an
  app layer exists so it does not unexpectedly exit browser full-screen.

**Command palette specification.**

- One registry entry per command: stable id, title, category, aliases,
  default binding(s), enabled predicate, disabled reason, required capability,
  icon, destructive flag. Menus, key help, palette, context menus and buttons
  read the same registry; CLI/core command names stay in sync through a parity
  test.
- Opening focuses the input without layout shift. Empty input shows commands
  grouped as Navigate, Create, Task actions, View and Device settings for the
  current context (selection present, view, read-only or stale) followed by
  recent commands (maximum 10, device-local). Typing fuzzy-filters commands and
  mixes entity results after two characters: tasks/notes by ID/key/title and
  saved views from the search API. No special prefix syntax is required; if
  narrowing is added it must be shown in the placeholder and help.
- Each row shows label, category or node kind/state, and keybinding hint.
  Commands requiring arguments open the same picker as the direct key;
  executing never bypasses preview or confirmation rules. Disabled commands
  appear with the reason; unavailable-because-stale/read-only commands are
  omitted or explained, never silently no-op. Execution closes the palette,
  restores focus to the affected item when applicable, and shows pending/saved
  or error feedback.
- Accessible combobox (`aria-expanded`, `aria-controls`, `aria-activedescendant`)
  with listbox options, escape and focus return, screen-reader announcements
  for result counts. No-results state suggests clearing filters or opening
  search. Command entity results come from the search API; the command list is
  local.
- `Mod-K` conflicts: if a browser prevents interception, the default action
  may open browser search; the palette still opens on `:` and from the sidebar
  button, and the help explains the browser-specific behavior.

**Remapping and customization.**

- Device-local keymap document versioned and validated against the command
  registry: map a command to one or more key sequences (max length 3, max 2
  bindings per command); allow unmapping; allow a single-key navigation master
  toggle for screen-reader/typing contexts.
- Conflict detection at save: duplicate binding across commands in the same
  focus scope, browser-reserved combinations from the documented list
  (`Mod-R`, `Mod-W`, `Mod-T`, `Mod-N`, `Mod-L`, `Mod-P`, `Mod-S`, `Mod-1..9`,
  `Ctrl-Tab`, `Alt-Left`/`Alt-Right`; warn on `Mod-K`/`Mod-B`/`Mod-F`/`Ctrl-r`
  where browsers vary), prefixes that make sequences ambiguous (warn and
  choose waiting vs immediate rule), and platform labels. When single-key
  navigation is off, only `Mod`-based commands, `:` command line and normal DOM
  Tab/Enter navigation remain; printable single-key bindings are rejected at
  save.
- UI: keyboard settings page and `:map`/`:unmap` command-line support for the
  session; persistence requires explicit save (or automatic device-local save
  with reset). Export/import keymap as JSON through a user file pick. Reset a
  single command or all. No vault writes.
- Key help (`?`) lists active context bindings from the registry, is
  searchable, shows pending sequence/mode and conflict warnings, and documents
  the context-dependent `x`. Visible mode indicator (NORMAL, VISUAL,
  INSERT/EDIT, SEARCH, COMMAND) near the view header or status bar; never hide
  mode while a modal engine is active. `Esc` peels one layer at a time.

**Acceptance checks.**

- Keyboard-only run with the canonical map: capture with `c` and `Mod-Enter`,
  edit title with `e`, set state and dates with row pickers, complete from
  detail/peek with `x` or via palette, undo with `Mod-Z`, search with `/` and
  open with `Enter` — without pointer; focus returns correctly at each step.
- Typing prose with all shortcut keys and composing Japanese/Chinese/Korean
  text never triggers navigation, completion, save or delete. Composition
  event trace test plus manual IME check.
- Browser conflict matrix in supported browsers (via `WEB-4`) records
  behaviour for `Mod-K`, `Mod-B`, `Mod-F`, `Mod-A`, `Mod-Z`, `Mod-Shift-Z`,
  `Mod-Enter` and confirms reserved shortcuts still work; palette, layout,
  search and undo remain reachable through fallbacks (`:`, sidebar/buttons,
  command palette) when a browser denies interception.
- Sequence state machine tests: counts, `gg`, `g`/`o`/`m` prefixes, pending
  prefix timeout/cancel, `v` Visual, `Space` peek, `Esc` layer peeling,
  remapping applies to entire sequences, conflict warnings; the registry has no
  duplicate binding inside one focus scope.
- Palette works with screen-reader combobox semantics and never traps focus;
  disabled commands have reasons; argument commands open the same pickers;
  closing restores previous selection.
- Remapped bindings persist device-locally, survive reload, and reset cleanly;
  exporting/importing rejects invalid or conflicting maps with file/context
  errors; no shortcut fires inside inputs, editors or IME composition.

**Backlog mapping.** Existing egui tickets `VIM-1`/`VIM-2` DONE; `VIM-3`–`VIM-11` must be rewritten for the web key engine after FRONT-1 (not duplicated as egui work). The web engine implements the companion canonical map; FRONT-1's ADR records the ADR 0005 amendments (`Space` peek, no Space leader in web, redo binding, contextual `x`, layout toggle). `VIM-5` remapping/conflict detection/command search is P1 and the command registry part is P0. New ticket: web key engine + command registry parity harness; `WEB-4` covers real-browser parity, clipboard, screen reader and shortcut conflicts. Old `VIM-7` (IME) folds into `WEB-4`/key-engine tests. `GUI-3`/`VIM-7` native egui checks pause if egui is retired. Priority P0 for core navigation/palette/help; P1 for remapping, folding, refile, delete/paste and redo.

### 5.12 Themes, display options and preferences

**Benchmark baseline.** Multiple light/dark themes plus system preference,
custom themes from a community site, font size, pointer cursor preference,
underlined links, first day of week, full names, emoticon conversion, submit
key, default home view, dock badge, spell check and desktop behavior
preferences. Per-view display options cover layout, grouping, ordering,
properties, empty groups, sub-issues, columns and completed horizon; personal
options can override shared defaults.

**Visual system (single local design, no theme marketplace).**

- All colors, spacing, typography, radii and motion come from CSS custom
  properties on `:root` with `[data-theme="dark"]`, `[data-theme="light"]` and
  `[data-theme="contrast"]` token sets. Themes are presets only; arbitrary
  user CSS/themes from the vault are not loaded.
- Surfaces: canvas, raised panel, overlay, sunken input, hover, selected,
  focus. Text: primary, secondary, muted, disabled, on-accent, on-selection.
  Status roles: attention/overdue, active, positive/done, waiting, cancelled,
  archived, conflict. Every status uses text or icon plus color, never color
  alone. Selection and focus are visually distinct (selection tint/edge vs
  focus ring).
- Contrast: body text ≥ 4.5:1, large text ≥ 3:1, UI borders and focus rings
  ≥ 3:1 against adjacent colors; disabled text still readable; high-contrast
  preset uses stronger borders and solid focus outlines; test in light, dark
  and forced-colors mode.
- Color roles are restrained: one accent for interactive primary/focus, muted
  secondary chrome, status colors only for semantic states; no gradients or
  decorative shadows beyond a subtle overlay elevation.
- Typography: bundle IBM Plex Sans (UI and prose) and IBM Plex Mono (IDs, keys,
  dates, metadata) with subset `woff2`, `font-display: swap`, and include the
  full OFL license in the artifact (`REL-2` note). Base size preference 13, 14
  or 16 px (default 14); line height 1.35–1.5; headings scale modestly; prose
  max line length around 70–80 characters; dates and numeric columns use
  tabular figures. Metadata can be monospace at one step below base; avoid
  long monospace prose.
- Density: compact (default) row height 28–32 px for list rows and 32–36 px
  board cards; comfortable 36–40 px rows, 44 px touch targets on coarse
  pointers; spacing scale 2/4/8/12/16/24/32 px; radius 4–6 px for controls,
  tabs/panels squared or small radius; 1 px borders using token color.
- Icons: bundled inline SVG set with permissive license, 14–16 px in dense
  controls, 20 px in navigation; icons always paired with accessible name or
  tooltip; no icon fonts or remote sprites.
- Motion: 100–150 ms ease-out for overlay/menu open, selection/row changes
  instant or ≤ 100 ms; no parallax, bounce or layout animation on data lists;
  honor `prefers-reduced-motion` by removing transforms/transitions; loading
  indicators only for waits > 150 ms.
- Focus ring: 2 px solid accent/contrast ring with 2 px offset, visible on
  keyboard focus; `:focus-visible` used so pointer clicks do not flash rings.
- Empty, loading and error states share the same centered compact block:
  short explanation, one primary action where applicable (for example "Clear
  filters", "Create task"), and no illustrations that push content.

**Per-view display options.**

- Supported options for task views: layout (list or board), group by (state
  default, priority, kind, project/parent, tag, goal/area, none), sub-group
  for board swimlanes (P1), order by (manual rank, priority, title, deadline,
  scheduled, state), reverse toggle except manual, show empty groups, show
  nested sub-issues, visible properties (key, state, priority, tags, dates,
  effort, project/parent, blocked indicator, checklist count), hidden board
  columns (state groups only), completed horizon (current view only, last
  week/month/quarter/all), timeline zoom (week/month/quarter) for project
  views. No assignees, customers, cycle, SLA, releases or link count.
- Opening display options uses `Shift+V` or button; changes apply immediately
  and persist; menu is keyboard accessible (`Tab`/arrows/Enter/Escape), grouped
  sections, "Reset to view default". The companion workflow spec proposes a
  data-only note file such as `views.org` for portable definitions; the storage
  decision and encoding belong to FRONT-1. Device-local overrides hold
  layout/properties/hidden columns/resolved overrides with an indicator
  "local overrides" and reset action. Single user means no "set as workspace
  default".
- Per-view display state is keyed by view ID + vault identity, never by title.
  Unknown values (for example an override naming a removed tag/parent) are
  ignored with a visible reset hint, not crash.

**Preferences (device-local, per browser profile/vault where noted).**

| Preference | Values / default | Storage scope |
| --- | --- | --- |
| Theme | System (default), Light, Dark, High contrast | Device |
| Accent | One fixed accent token per theme; no custom color picker in MVP | — |
| Base font size | 13, 14 (default), 16 px | Device |
| Density | Compact (default), Comfortable; auto larger on coarse pointer | Device |
| Motion | System, Reduced | Device |
| Underline links | Off (default), On | Device |
| First day of week | Locale default, Monday, Sunday | Device (affects weekly review buckets, calendars) |
| Agenda timezone | Device default; explicit IANA zone override | Device; passed to core as explicit local/zone context, never read by core |
| Date format | Locale default; ISO `YYYY-MM-DD` option | Device |
| Default home view | Last view (default per companion route redirect) or My work | Device |
| Comment/submit key | `Cmd/Ctrl+Enter` (default) or `Enter`; conflict rules prevent accidental submit | Device |
| Single-key navigation | On in app view regions (default); Off optional | Device |
| Notification and quiet hours | Section 5.3 defaults | Device |
| Show stale/archived badges | On (default) | Not optional for stale; archived badges always shown |
| Draft retention | 7 days default, 30 days, session only | Device |

No preferences are written to Org; changing browser or device resets them.
Export/import preferences is optional P2. `prefers-color-scheme`,
`prefers-reduced-motion`, `prefers-contrast` are respected on first run and
when preference is System.

**Acceptance checks.**

- Token contrast tests pass for light, dark and high contrast; semantic state
  is never indicated by color alone in any view (icon/text check).
- No flash of wrong theme on reload (theme applied before first paint from a
  tiny inline or preload token source that respects CSP); no remote font/icon
  requests; fonts include OFL license file.
- 200% and 400% zoom and 320 px viewport keep primary actions, selection and
  display-options dialog reachable without clipped controls; reduced motion
  removes non-essential transitions; forced-colors mode keeps focus visible.
- Display options round-trip: change group/order/properties, reload restores,
  reset returns to the view definition; changing view definition query keeps
  local overrides valid or resets with a message.
- Preferences changes reflect instantly and persist after reload; clearing
  site data returns defaults; no vault file changes from any preference.

**Backlog mapping.** `GUI-2` DONE established typography/contrast/compact
spacing/focus tokens in egui; port tokens to CSS in S1. `VIEW-8` owns per-view
display options; favorites/folders `VIEW-9`; labels management `VIEW-10`.
New gaps: theme/density tokens in web CSS, preferences store and page, and
reduced-motion/high-contrast checks in `WEB-4`. Priority P0 for theme (dark/
light/system), density, base size, reduced motion, visible focus; P1 for
display options, preferences page and remaining settings; P2 for high-contrast
polish/custom theme tokens if ever requested.

---

## 6. Exclusions and radical adaptations: rationale and boundary tests

The register in section 1.5 lists each surface. This section records why the
line is drawn where it is, so later feature requests can be evaluated without
re-litigating the architecture.

### 6.1 Boundaries that decide the exclusions

| Boundary source | Rule used | Features it excludes or constrains |
| --- | --- | --- |
| `AGENTS.md` product scope | Single-user, personal project manager; match the benchmark bar only where it fits one local, offline user; exclude team, hosted-backend, hosted-AI, roles/SSO, billing and executable-plugin features. | Teams, members, roles, assignees, guests, SSO/SAML/SCIM, billing/plans/credits, workspace switching, shared views, team admin, public sharing, customer/CRM workflows, hosted AI, plugin runtime. |
| ADR 0001 | One user, local operation. Each device supports capture, edit, search and planning offline. Browser frontend and API are served from the same loopback origin; assets bundled locally; browser uses that machine's vault and index. | Hosted backend, remote pairing, accounts, LAN serving, PWA storing a second vault copy, offline cloud sync, public links, email/push services. |
| ADR 0006 | Sync delegated to Git or file sync. Never automatically commit, push or resolve a merge. Preserve both sides on conflict; diagnose ambiguity instead of choosing a winner. | Two-way hosted issue-tracker sync, PR automation webhooks, hosted CI status, auto-merge, automatic conflict resolution, multi-user realtime editing. |
| ADR 0007 | Standalone CLI usable offline without a daemon; authenticated loopback JSON-RPC; MCP adapts the same operations. Rules use known triggers/predicates/actions with cycle limits; never interpret vault text as code. | Remote MCP server, OAuth connectors, webhooks, prompt-driven automations, connectors/web access, executable plugins, hosted agents, code sessions. |
| ADR 0009 and `docs/org-schema.md` | Native Org with typed nodes; one-line capture; IDs only where managed; preserve unsupported syntax; shared views/templates in version-controlled Org notes; v1 reserves no executable view/template syntax. | New drawers/properties/entities without schema revision (cycles, customer records, SLA, assignees, hidden notification state), rich text round-tripping, automatic ID allocation on read. |
| AGENTS vault-content rule | Treat vault content as data; never execute Org source blocks or file-local code; credentials stay out of the vault. | Embedded code, Mermaid/HTML/LaTeX execution, remote link unfurling, secret storage in Org, agent instructions read from vault as trusted commands. |
| AGENTS desktop-input rule | Keyboard, mouse, trackpad and modal keys first-class; equivalent inputs use same named commands; respect editing modes and IME; manual scroll independent of selection. | Pointer-only drag/drop, hover-only controls, global key capture while typing or composing, non-keyboard fallbacks; the web map's amendments to ADR 0005 must be explicit. |
| AGENTS automation rule | "Keep automation declarative." | Agentic loops, natural-language rule prompts, Webhook/PR/chat triggers, self-modifying rules. |

### 6.2 Category rationale in brief

- **Teams, members, roles, guests, permissions, assignees.** These exist to
  coordinate people. With one user, any member or team field is empty or
  self-referential, and permissions create a false sense of access control that
  the OS and loopback token already own. Structure is represented by Org files,
  areas, projects, goals, milestones and workflow states. Assignment and
  delegation are excluded; triage "responsibility" becomes the user's own
  review reminder. Agent assignees and delegates are not modelled as pseudo
  users; external agents act through CLI/MCP with actor attribution (ADR 0007).
- **SSO/SAML/SCIM, login methods, OAuth apps, app approvals, 2FA.** There are
  no accounts to authenticate. The local API token is per service instance,
  random, shown locally, kept out of vault and logs, and required with exact
  Origin and Host checks. Device access is governed by the OS user session and
  file permissions.
- **Billing, plans, AI credits, spend controls, feature gates.** Nothing is
  licensed remotely and no AI is billed. Safety limits (frame size, request
  body, response size, rule cycles, rate limits, handler timeouts) are
  technical, always-on and not product tiers.
- **Hosted backend, realtime multi-user sync, shared view defaults, shared
  dashboards.** ADR 0001 rejects a hosted service; ADR 0006 delegates
  replication to external tools. The browser has no independent database to
  reconcile. External edits are handled by revision checks, stale state and
  conflicts, not CRDT/OT collaboration. There is therefore no concept of
  "shared with me", owner transfer, per-role visibility, or "popular" feeds.
- **Customer requests, customers, feedback signals, support-tool integrations.** These
  model an organization's customers and product feedback pipeline. A single
  user's personal planning can record a stakeholder or requester in notes or
  link an Org note, but a customer entity, tier/scoring, request aggregation
  and AI theme detection would introduce a second domain model with no
  trustworthy org source and no supported integration boundary.
- **Request forms, chat/team messaging integrations, chat triggers, synced conversations,
  email intake.** Each requires hosted endpoints, OAuth apps, identity mapping
  and ongoing network services. The local replacements are quick capture in
  the app/CLI, native share sheet and menu bar capture later, and copy/export
  to communicate outside. The app never listens on non-loopback interfaces.
- **Hosted AI: native agent, triage intelligence, AI filters, Write with
  Agent, generated release notes, coding sessions, review agents, BYOK.** The
  agentic layer sends vault content to model providers and often executes
  code with credentials. Exponential stays model-free: users may run any
  external agent they choose against vault files and local CLI/MCP, but the
  app itself does not ship prompts, chat state, embeddings of unknown
  provenance, code sandboxes or model billing. Optional local semantic search
  is the only considered model feature, under `IDX-7` criteria, off by
  default and never sending text off-device.
- **MCP remote server, connectors, OAuth, webhooks, SDK, plugin marketplace.**
  ADR 0007 wants agents to use local validated commands. That is a local MCP
  adapter over CLI/core commands with bounded context, not a hosted MCP
  endpoint, connector registry or executable plugin runtime.
- **Reviews, diffs, stacked PRs, release pipelines, hosted issue-tracker sync.** These
  make the benchmark product a code review and delivery system tied to Git
  hosting and CI/CD. Exponential tracks work; Git remains the code and release
  tool. A derived local link from commits/branches to tasks is the maximum
  fit; two-way sync and CI pipelines are excluded.
- **Public sharing, public links, issue sharing, guests.** Loopback-only and
  single-user privacy; sharing is explicit file export or repository sharing
  managed outside the app.
- **Admin audit log, enterprise security controls, SCIM provisioning.** There
  is no admin role or multi-user access to audit. Local rule run history and
  an optional operation journal serve personal troubleshooting; Git history
  covers vault changes.

### 6.3 Radical adaptations allowed

| Benchmark idea | Adapted feature | Guardrails |
| --- | --- | --- |
| My Issues / assignment | Focus view ranking ready, unblocked work with reasons | No assignee property; deterministic ranking; never edits files. |
| Cycles / capacity / carryover | Weekly and monthly local review periods, capacity planning, carryover insight | Period definition derived from local dates or device-local settings; no persisted cycle entity in v1; no auto-rollover. |
| Triage rules / responsibility | `INBOX` queue; declarative triage rules; review reminder | Preview and ordered conflict reporting; no rotation or routing. |
| Automations | Declarative triggers/predicates/actions with previews, history, limits | Device-local MVP storage; no LLM, connectors, web access or external write actions. |
| Inbox/Updates | Local notification centre and weekly review digest | Device-local state; opt-in sources; quiet hours; no multi-user popularity. |
| Docs | Org notes/briefs/templates with source-preserving block editor | No sharing/permissions/comments/real-time/AI; unknown Org untouched. |
| Templates/recurring | Inert Org note templates and native repeaters plus rule-based new-task recurrence | No template expression language; fresh UUIDv7 IDs; no team defaults. |
| Code-hosting link and status automation | Local derived Git link index, copy-branch helper, explicit hook/command status proposals | Read-only overlay; no webhooks, PR mutation, auto-commit/push or hosted credentials. |
| Project health updates | Timestamped Org note updates with health word and optional local reminder | No shared chat posting, no agent drafting. |
| Insights and dashboards | Deterministic local analytics over recorded Org evidence | Missing history is "unknown"; optional disposable snapshots labelled; no sharing. |
| PWA/mobile | Shell-only PWA; native Android client evaluated separately | No vault data in service worker cache; no remote pairing. |

### 6.4 Boundary tests for any future feature proposal

A proposal passes the frontend/product boundary only when all checks hold
(or the deviation is recorded in a superseding ADR):

1. It works with only the local Org files plus a disposable index, with no
   account, hosted service, external editor, daemon or network for CLI/core paths.
2. After deleting the SQLite index, all current project facts are recoverable
   from Org files. If the feature stores state, that state is explicitly
   device-local and non-authoritative, or it belongs in Org through a schema
   revision.
3. It is useful to one person without inventing other users, roles, teams,
   customers or fake collaborators.
4. Every mutation goes through validated named commands with previews or
   revision checks, atomic writes and undo/conflict handling where applicable.
5. It keeps credentials, tokens, journal/draft/preferences outside the vault
   and outside replication.
6. It avoids executing vault content and avoids remote assets, remote
   fetches and telemetry by default.
7. It can be used with keyboard alone where meaningful, with visible focus,
   IME safety and no pointer-only action.
8. The benchmark mechanism (agent prompt, connector, OAuth app, webhook,
   paid API, hosted model) is removed or replaced by a deterministic local
   equivalent.

### 6.5 Changes that need an ADR or schema decision before implementation

- Persisting cycle membership, review periods, customers, SLA, assignees or
  custom priority levels in Org (new typed properties or node kinds).
- Storing rules, saved views, dashboards or notification preferences inside
  Org notes with an interpreted syntax (v1 reserves no executable view or
  template syntax; inert data storage format still needs agreement).
- Any analytics snapshot history retained beyond the current index, even
  device-locally, if it is presented as durable history.
- Local embedding model integration, model packaging/licensing or any network
  use of vault content (`IDX-7`).
- Extending MCP/agent writes or automation triggers (for example local Git
  events) beyond the current validated command surface.
- Superseding ADR 0004 (immediate-mode GUI) and ADR 0013 (modal editor motion
  daemon) if the web frontend replaces the egui desktop prototype.

---

## 7. Prioritized web-first frontend roadmap

The roadmap assumes FRONT-1 accepts a web-first local frontend served by the
loopback service, reusing the core/index/daemon command layer. It is a
dependency-ordered set of slices, not a date plan. "MVP" means slices 0–2
complete; no planning feature, insights or automation should start before the
MVP exit checks pass. Slices 3–5 can proceed in parallel where their
dependencies are met.

### 7.1 Slice summary

| Slice | Priority | Outcome | Primary tickets |
| --- | --- | --- | --- |
| S0 Direction and contracts | P0 | Web-first direction accepted; RPC, performance and test contracts fixed; backlog re-mapped. | `FRONT-1`, `FRONT-2`; new contract/fixture tickets |
| S1 Read-only daily workspace | P0 | Fast, dense, keyboard-first reading and searching of the vault with safe stale handling. | `WEB-1`–`WEB-5`, `VIEW-1`, `VIEW-3` (read part), `IDX-7` not included; new paged query/search RPC + key engine/perf tickets |
| S2 Safe capture and editing | P0 | Daily driver write loop: create, edit, move, complete, undo, draft recovery and conflict refusal. | `RPC-4`, `RPC-5` (`RPC-3` DONE baseline), `VIM-3`–`VIM-11` rewritten, `VIEW-2`, `VIEW-3`, `VIEW-4`, `VIEW-11`, `VIEW-12`, `CLI-5` parity; new RPC/undo/draft/conflict tickets |
| S3 Personal planning system | P1 | Today/Upcoming/Waiting/Someday/weekly review, Focus, capacity, projects/goals/milestones, agenda/calendar, saved views and display options. | `PLAN-1`, `PLAN-4`, `PLAN-5`, `PLAN-6` (dates part), `PLAN-9`, `VIEW-5`, `VIEW-6`, `VIEW-8`, `VIEW-9`, `VIEW-10`, `VIEW-13`, `IDX-8`, `IDX-9` |
| S4 Notifications, rules and portability | P1–P2 | Reminder and notification centre, safe declarative rules, templates/recurring, exports and calendar file, conflict centre. | `PLAN-6` (reminders), `PLAN-10`, `PLAN-11`, `RULE-2`–`RULE-4`, new export/template/notification tickets |
| S5 Insights, Git linking and optional surfaces | P2 | Deterministic analytics, local Git links, PWA shell, macOS helper, Android re-evaluation, MCP/agent verification. | `PLAN-8`, `AI-1`, `AI-3` (link part), `AI-5`, `MAC-1`–`MAC-3` re-scoped, `AND-*` re-scoped, `REL-*`, `IDX-7` evaluation, `ROAM-3` |

### 7.2 Slice 0 — Direction and contracts (P0)

**Scope.** Complete FRONT-2 research set; FRONT-1 evaluates this guide against
the egui/modal editor prototype and records a superseding/revising ADR for ADR 0004
and ADR 0013. Specify the RPC methods, error taxonomy, capability handshake,
change-feed transport, retry/uncertain semantics and asset policy from section
4.3/5.10. Build the repeated performance fixture and baseline harness from
section 4.2. Rewire ticket dependencies per section 8.

**Acceptance criteria.**

- ADR is merged and linked from `README.md`; it states the decided frontend
  architecture, browser/desktop/mobile surfaces, fate of the egui preview and
  modal editor motion daemon, testing strategy and unresolved risks.
- A contract checklist enumerates every method the web app may call, its
  params, revision requirements, error codes, pagination and size bounds, and
  matches registered service tests.
- Performance fixture (10,000 tasks, 1,000-file variant, mixed-content set)
  and a baseline run are committed with machine details; no frontend feature
  work starts on unmeasured assumptions.
- Every open ticket whose dependency or premise names the egui prototype is
  marked paused, split or rewritten (section 8), so no web ticket waits on an
  egui-only prerequisite.
- Boundary review confirms no proposed MVP item needs a schema change beyond
  existing Org schema v1; items needing one are listed separately.

### 7.3 Slice 1 — Read-only daily workspace (P0, MVP part 1)

**Scope.** Local web app shell with bundled assets and strict CSP; token
connection flow; capability handshake; paged `view.query` and search RPC;
built-in task views (intake queue, currently labelled Inbox and exposed as
Triage per the companion workflow spec, plus Backlog, Outline, List and
Board); selection and keyboard
navigation on DOM; command registry and palette for navigation/search/display;
detail/peek read-only; theme/density/font-size/reduced-motion tokens; URL
routes for view, query and focused node; stale/disconnect/reload banner with
last data marked stale; in-view temporary filter; FTS search overlay; update
notice on new asset version; tests and performance harness. No mutations.

**Acceptance criteria.**

- All five built-in task views render correct membership and ordering against a
  fixed multi-file fixture covering custom `#+TODO` sequences (including
  reordered/custom keywords and terminal markers), archived exclusion, notes,
  file-level notes, and empty states; counts match `exp query`/index results.
- Keyboard-only browsing works with the canonical map: `g` sequences for
  routes, counts, `j`/`k`, `gg`/`G`, `Ctrl-d`/`Ctrl-u`, board `h`/`l`, `Space`
  peek, `Enter` detail, `x`/`Shift-X` selection, `/` search, `Mod-K` or `:`
  palette/command line, `?` help, `Esc` peels one layer; mouse/trackpad
  scrolling never changes selection; focus ring is always visible; focus
  returns after closing overlays.
- Search returns exact ID/key hits (including archived with badge), ranked
  free-text results with safe highlighted snippets, paged under the 1 MiB
  response bound, p95 within section 4.2 budgets on the 10k fixture; empty and
  malformed queries have actionable states.
- With the internet disabled, the page loads entirely from loopback and records
  zero non-loopback requests (fonts, icons, charts, telemetry included).
- Disconnect, reload and external-change flows match the existing preview
  rules: last data and draft stay visible, data marked stale, Reload explicit,
  stale views never written; service restart requires the token again.
- Token is absent from local/session storage, API URLs and the page URL after
  the one-shot launch strip (ADR 0017), referrer, DOM attributes and logs; CSP
  blocks inline script and foreign origins; vault text rendered
  as text (XSS fixtures with `<img onerror>`, `javascript:` links, source
  blocks, HTML in Org all stay inert).
- Automated DOM tests cover selection/focus/live regions; manual macOS screen reader
  macOS browsers smoke pass and keyboard checks in supported browsers are
  recorded in `WEB-4`; IME composition test (at least one real IME plus
  synthetic composition events) does not trigger commands.
- Loading, empty, error, stale and disconnected states have defined copy and
  recovery actions; no layout shift when banners appear.
- Performance budgets for shell size, view switch, selection move, scroll,
  palette and search pass on the reference fixture.

### 7.4 Slice 2 — Safe capture and editing (P0, MVP part 2)

**Scope.** Capability-gated mutation RPC matching core commands, previews,
session/per-vault undo, change subscriptions and retry keys; create/capture
(quick parser, context-aware composer), edit title, state complete/reopen,
priority, tags, scheduled/deadline dates, effort, parent/refile within and
across files with recovery, rank/manual reorder, board move by keyboard and
pointer drag, checklists and basic note text spans, archive/delete with
confirmation; task detail and keyboard peek become editable; bundle selection
and bulk actions with preview; drafts and draft recovery; multi-tab stale
handling; conflict errors; keyboard-only end-to-end acceptance. Stays inside
schema v1; no templates, rules or notifications yet.

**Acceptance criteria.**

- Every write goes through a named command with captured file revisions and
  returns the exact new revision; fixtures assert byte-for-byte diffs with no
  changes outside touched spans for Unicode, CRLF/LF mixes, drawers, blocks,
  comments, tables and unsupported syntax.
- Kill the page or service after send without a response: UI shows outcome
  uncertain and never auto-retries; after reconnect, Reload reconciles and the
  user can apply or discard the draft explicitly.
- Stale revision on any command (title, state, dates, rank, move, bulk, undo)
  returns a conflict without writing, keeps the draft in the editor, and
  explains which file changed; reloading restores selection by node ID when
  still present.
- Undo/redo restores exact before/after bytes when revisions still match;
  multi-file operations refuse partial undo if any file changed; batch results
  list per-item success/conflict explicitly.
- External edit while a tab is open marks views stale via the change feed
  within the latency budget or on next poll; two tabs editing one node cannot
  overwrite each other.
- Keyboard-only workflow passes without a pointer: capture an INBOX task with
  `c`, `Mod-Enter`, set state/priority/dates with row or detail pickers, edit
  the title with `e` in the IME-safe editor, move to a project, complete from
  detail with `x` or via palette, reopen, delete after confirmation, and undo
  with `Mod-Z`; text-entry keys and composition never fire commands; clipboard
  copy title/ID works with permission and fallback.
- Board drag and drop, row/state pickers, reorder keys (`Shift-J`/`Shift-K`
  per companion map) and command palette execute identical validated state/rank
  commands; pointer drag is cancellable with Escape; after clean reindex board
  order and state persist from Org (`VIEW-7` rewritten for web).
- Draft store is device-local, expiring, clearable and never written to Org;
  a stale draft cannot be applied without explicit confirmation.
- Written RPC security tests cover bad token, wrong Host/Origin, oversized
  body/response, unknown params, read-only service, stale writes, uncertain
  outcome and concurrent writers (`RPC-5`, `WEB-4`); CLI parity tests run the
  same operations offline.
- Performance budgets for mutations, previews, undo and detail editing pass;
  no full-vault reload per edit; `exp` tests confirm vault diffs are minimal.

### 7.5 Slice 3 — Personal planning system (P1)

**Scope.** Today, Upcoming, Waiting, Someday and weekly review views; saved
custom views with advanced grouped OR/NOT filters and closed-date windows;
explicit creation timestamps (`IDX-9`); display options and per-view overrides;
favorites/folders/recent and quick open; Focus ranking; capacity and energy; task
details with relations, activity, notes and checklists; labels management;
nested sub-issue display and progress; triage flow; project, goal/area and
milestone views with derived progress; agenda/calendar week-month and project
timeline; repeaters/habits UI and quick date entry. No rules, notifications or
analytics yet, except recap counts for weekly review may reuse section 5.4
definitions.

**Acceptance criteria.**

- Today/Upcoming/Waiting/Someday and weekly review are deterministic for a
  supplied local date and selected agenda timezone; date-only deadlines remain
  due through the day and become overdue next day; DST, leap day and month-end
  fixture tests pass.
- `IDX-8`/`IDX-9` query extensions round-trip canonical formatting and agree
  across CLI, index, view and search; tests include nested boolean groups,
  negation, relative closed-date windows and max-depth rejection.
- Saved views store portable definitions in inert Org notes, reload correctly,
  produce identical results to CLI query, and keep device-local overrides
  separate with a visible reset; favorites reference IDs and survive
  rename/move.
- Focus ranks only ready, unblocked work, excludes WAITING and dependency
  blocked items, respects energy/capacity settings where set, shows a short
  deterministic reason per ranked item, and never writes files.
- Projects/goals/areas/milestones show derived progress excluding cancelled
  from delivered totals; completing a parent never completes children; moving
  a task across files updates progress and survives index deletion/fresh scan.
- Calendar and timeline views are fully keyboard navigable alternatives to
  pointer drag; rescheduling previews exact changes and honors conflicts;
  timeline/calendar do not mutate data merely by opening.
- Weekly review can be completed keyboard-only: process inbox, accept and
  schedule, close stale items, review waiting and neglected goals; no mouse
  required and every mutation undoable.

### 7.6 Slice 4 — Notifications, automation and portability (P1–P2)

**Scope.** Device-local notification store, in-app notification centre with
sources, snooze, read state, quiet hours, source toggles and optional browser
notifications while open; explicit local reminders and quick date entry; small
safe rule subset (schedule → create/notify, deadline → notify) then full core
rules with previews, history, cycle and rate limits (`RULE-2`–`RULE-4`);
task/project templates and rule-based recurring task creation; CSV and
Markdown export; ICS export; conflict centre read-only view; weekly review
digest.

**Acceptance criteria.**

- All acceptance checks in sections 5.1, 5.2, 5.3 and 5.6 pass, in particular:
  preview writes no bytes; duplicate event replay creates no duplicate work;
  chain depth and rate limits stop loops visibly; external edits produce
  conflicts and no stale retries; notification dedupe, DST, quiet hours and
  missed-window catch-up behave as specified.
- Notification read/snooze/quiet-hours state never appears in Org diffs; a
  deleted local store rebuilds derived notifications; disabled channels send
  nothing.
- Rules with destructive actions show exact diffs before first enable; rule
  run history shows partial/conflict outcomes; disabling stops scheduled runs;
  export/import round-trips rules while leaving history/watermarks behind.
- Templates never become indexed work items; instantiation shows preview,
  allocates fresh UUIDv7 IDs and leaves templates byte-identical; internal
  template links are rewritten or refused.
- CSV/Markdown/ICS export fixtures pass strict parsers, injection guards and
  UID stability checks; ICS import works in a real calendar app; no hosted
  subscription URL exists.
- Conflict centre lists Git markers, file-sync copies, duplicate IDs and
  pending move journals read-only with paths and guidance; no control resolves
  them automatically; attention notifications are deduped per diagnostic.
- Browser notification permission denial falls back to in-app without errors;
  no notification payload includes token or vault path.

### 7.7 Slice 5 — Insights, Git linking and optional surfaces (P2)

**Scope.** Personal insights view and tables with deterministic metrics and
coverage disclosures; optional device-local daily snapshots for burn-up;
personal dashboards; read-only local Git link index and copy-branch helper;
semantic search evaluation (`IDX-7`) as a gated experiment; PWA shell;
optional macOS wrapper with native notifications and quick capture reusing the
web frontend; Android re-evaluation and `AND-*` re-scope; local MCP adapter and
agent workflow verification; packaging, restore proof and docs (`REL-*`).

**Acceptance criteria.**

- Section 5.4 metric fixtures match independently derived expected values for
  throughput, lead/cycle time, carryover, estimate accuracy, overdue, blocked
  and coverage counts; missing logs produce "not recorded", never fabricated
  numbers; archived/cancelled inclusion is visible and toggleable.
- No insight or dashboard writes to Org, reads file mtimes or calls the
  network; deleting the index loses only derived charts and clearly labelled
  snapshot history.
- Git link index matches exact keys/IDs in fixed repositories, reports
  ambiguity, changes zero Org bytes, and rebuilds from scratch when its cache
  is deleted; copy-branch helper only affects clipboard.
- Semantic search experiment publishes corpus, baseline, metrics and resource
  cost; adoption requires the predefined gain and latency thresholds, local
  only, off by default; otherwise it is closed with evidence.
- PWA shell cache contains static assets only (inspection test); offline state
  shows service unavailable; new asset version prompts reload; no tokens or
  vault text in cache storage.
- macOS helper only adds capture, menu-bar access and native notifications
  while closed, using local commands and local notification state; closing it
  leaves the web MVP fully usable. Android re-scope compares native shell with
  embedded service versus Compose UI on a real device before work resumes.
- MCP adapter exposes only validated commands and bounded context; an agent can
  triage, create, complete and undo with attributable diffs; no remote server
  or hosted auth exists.
- `REL-1`–`REL-4` checks pass for the chosen artifacts; fresh-device restore
  from Org files alone reproduces current project state and index rebuild.

### 7.8 What is explicitly not in the MVP

Insights, dashboards, rules, templates, recurring-new-task rules, ICS export,
Git linking, PWA shell, native macOS wrapper, Android app, semantic search,
MCP adapter, conflict resolution UI, multi-vault UI, notifications beyond
inline due/overdue indicators. Each has a later slice or is paused.

---

## 8. Backlog ticket dispositions after the frontend direction decision

Recommendations for FRONT-1. DONE tickets are kept as completed history; only
their role for the web path is described. Open tickets are listed
individually. Dependency rewiring follows automatically once dispositions are
applied: no open web ticket may depend on an egui-only ticket (`GUI-*`, old
`VIM-*`, `VIM-3`/`VIM-6`/`VIEW-7` platform tags such as `mac`).

### 8.1 Completed baseline (DONE) — keep, do not rework

| Tickets | Role after decision |
| --- | --- |
| `CORE-1`–`CORE-6`, `ORG-1`–`ORG-8`, `IDX-1`–`IDX-6`, `CLI-1`–`CLI-4`, `CLI-6`, `SYNC-1`–`SYNC-7`, `PLAN-2`, `PLAN-3`, `PLAN-7`, `RULE-1`, `ROAM-1`, `ROAM-4`–`ROAM-6`, `AI-2`, `AI-4`, `RPC-1`, `RPC-2`, `WEB-1`–`WEB-3`, `FIX-1`, `FIX-2` and uncategorised completed setup tasks | Shared foundation for the web frontend: domain rules, Org parsing/editing, disposable index, CLI, sync/recovery, planning evaluation, rule model, links, auth/web server, bounded context. Keep as-is. `WEB-1`–`WEB-3` are the starting point for S1. |
| `GUI-1`, `GUI-2`, `GUI-6`, `VIM-1`, `VIM-2`, `VIEW-1` | Prototype assets: visual tokens (`GUI-2`) and view/keyboard semantics are references to port into CSS/DOM and tests, not dependencies for web tickets. Freeze egui code once FRONT-1 retires the prototype; do not remove accepted ADR 0005 command semantics. |

### 8.2 Open tickets by epic

| Ticket | Title (short) | Recommendation | Reason / successor |
| --- | --- | --- | --- |
| `FRONT-2` | Research benchmark product into frontend guide | Keep — complete with this research set | Feeds FRONT-1; no feature code. |
| `FRONT-1` | Evaluate web-first frontend; record superseding ADR | Keep — P0 | Owns final dispositions and ADR for ADR 0004/0013. |
| `GUI-3` | Test multiline editing, IME, clipboard, accessibility, focus (egui) | Pause, then retire if egui is retired | Fold requirements into `WEB-4` and S1/S2 browser verification; egui native work stopped. |
| `GUI-4` | Measure egui scroll/input/startup/idle CPU | Retire | Replace with web performance budgets and harness (section 4.2, S0/S1 new ticket). |
| `GUI-5` | Record whether prototype meets needs in ADR 0004 | Merge/close via FRONT-1 | The ADR decision replaces this standalone ticket. |
| `GUI-7` | Persist egui drafts across restart | Split and rewrite | New web ticket for device-local draft recovery + stale revision policy (S2); retire egui component. |
| `VIM-3` | Edit selected title from Normal mode with writes | Rewrite for web | DOM editor + revision-checked title command; drop egui dependency; part of S2. |
| `VIM-4` | Folding, promotion, demotion, reordering, refiling across views | Rewrite for web (P1) | Uses web key engine and `ORG-6`; split move within file (S2) from refile/extract (S3). |
| `VIM-5` | Remapping, binding conflict detection, command search, keyboard-only dialogs | Rewrite for web (P1) | Command registry + registry parity P0; remap schema and conflict list P1. Keep idea. |
| `VIM-6` | Capture, find, edit, move, undo without mouse | Rewrite as browser acceptance (P0) | Remove `mac` resource; make keyboard-only end-to-end test in real browsers (S1/S2). |
| `VIM-7` | Verify editing and IME input never trigger Normal commands | Fold into `WEB-4`/web key engine | Native egui test retires with egui; web needs composition + real IME checks. |
| `VIM-8` | Undo/redo saved GUI edits with `u` and `Ctrl-r` | Rewrite for web (P0/P1) | Canonical web map uses `Mod-Z` undo and `Mod-Shift-Z` redo; `Ctrl-r` conflicts with browser reload and must not be the primary redo; revision-checked history. |
| `VIM-9` | Complete and reopen selected tasks with `x` | Rewrite for web (P0) | Canonical web map: `x` selects on rows and completes/reopens in detail/peek; same core command; part of S2 editing. |
| `VIM-10` | Create managed sibling tasks with `o`/`O` | Rewrite for web (P0/P1) | Composer/create command with fresh UUIDv7; part of S2. |
| `VIM-11` | Delete subtrees and paste/duplicate with `dd`, `p` | Rewrite for web (P1/P2) | High-risk write; requires preview, fresh IDs, undo and exact-byte tests; after basic editing. |
| `VIEW-2` | Custom workflow columns, keyboard moves, drag/drop, persistent ordering | Keep and split | P0: keyboard state/rank moves on existing Board + `VIEW-7` web verification. P1: pointer drag/drop, hide columns, custom grouping. Remove egui deps. |
| `VIEW-3` | Task details with checklists, notes, labels, priority, relations, activity | Keep, split read/edit | Read-only details in S1; editable properties/notes/checklists in S2; derived activity and relation editing in S3. |
| `VIEW-4` | Bulk operations, templates, quick filters | Keep, split | Bulk operations and quick filters P1 (S2/S3); templates move to new S4/P2 ticket; drop egui dep on `CORE-5` only. |
| `VIEW-5` | Milestones, goals, planning cycles, project health | Keep, reshape | P1 project/goal/area/milestone views and progress in S3; decrease "planning cycles" to derived review periods (no persisted cycle entity); health updates as Org note (P2). |
| `VIEW-6` | Calendar, timeline and dependency views | Keep, split | P1 agenda/calendar week-month first; timeline project milestones second; dependency graph P2. Drop `ROAM-1` reuse as already DONE. |
| `VIEW-7` | Verify moving a card updates outline and survives reindex | Rewrite for web; remove `mac` | Browser verification for S2 (drag, keyboard move, fresh scan). |
| `VIEW-8` | Per-view display options | Keep (P1) | Web display options + device-local overrides; spec 5.12; registry/search integration. |
| `VIEW-9` | Favorites, folders, recent, quick open | Keep (P1) | Device-local keyed by Org ID; web key engine quick open; drop `VIM-5` hard dep (use registry P0). |
| `VIEW-10` | Label management rename/merge/cleanup | Keep (P2) | Inheritance-aware previews; not needed for MVP. |
| `VIEW-11` | Peek panel without losing position | Keep (P1) | Web keyboard-owned peek (`Space` per canonical map), editable after S2; replace `VIM-1`/egui dep with web key engine. |
| `VIEW-12` | Triage workflow for inbox tasks | Keep (P1/P2) | INBOX queue exposed as Triage per companion spec with accept/schedule/duplicate/cancel, previews, undo; align with web triage not team routing. |
| `VIEW-13` | Nested child tasks with derived progress and rollups | Keep (P1) | Web list/detail/board display; completed/cancelled rules per Org semantics. |
| `RPC-3` | Change subscriptions, retry keys, batch results, actor attribution | Done — baseline | Completed shared foundation for change feed, safe retries, multi-tab and rule actor; no longer an open disposition. |
| `RPC-4` | Coordinate writes from daemon, CLI and desktop client | Keep — P0 | Required for web mutations alongside CLI/agents; S2. |
| `RPC-5` | Test credentials, oversized frames, disconnects, retries, stale writes | Keep — P0 | Expand to HTTP/web threat cases from section 4.4; S2. |
| `AI-1` | Expose queries and mutations through MCP | Keep adapted (P1/P2) | Local MCP adapter over same commands, stdio/loopback only; no hosted server, OAuth, connectors or team scopes. |
| `AI-3` | Claiming work; linking branches, commits, review results | Split | Claiming/assignment part retire (no assignees). Git branch/commit linking subset keep P2 (section 5.5); review results/diffs excluded. |
| `AI-5` | Verify agent can triage, split, complete, undo with attributable diff | Keep adapted (P1/P2) | Works on CLI + local MCP; "claim" becomes setting state/actor; no hosted agent. |
| `PLAN-1` | Today, Upcoming, Waiting, Someday, weekly review views | Keep — P1 | Core of S3; implement as saved queries + review route. |
| `PLAN-4` | Daily capacity planning with effort, actual time, energy, contexts | Keep — P1 | Capacity config device-local; uses `EFFORT`, `CLOCK`, `EXP_ENERGY`; no workload view clone beyond personal capacity. |
| `PLAN-5` | Surface neglected goals, overdue commitments, no-next-action projects | Keep — P1 | Review lens in S3; deterministic reasons. |
| `PLAN-6` | Quick date entry, reminders, daily note links, weekly summaries | Keep, split — P1 | Quick date entry + repeaters UI + weekly summaries in S3; local reminders/notification events in S4 with `PLAN-10`; daily note links P2. |
| `PLAN-8` | Personal insights: throughput, cycle, lead, carryover, estimate accuracy | Keep — P2 | Section 5.4; depends on `IDX-9`, `PLAN-4`, `VIEW-5`; add coverage/unknown rules and optional snapshot evaluation. |
| `PLAN-9` | Ranked Focus view for ready work | Keep — P1 | Deterministic explanation, blockers, energy and capacity; no file writes. |
| `PLAN-10` | Local notification centre with read history, snooze, quiet hours, per-source controls | Keep — P1, rewire | In-app centre does not depend on `MAC-1`; only native closed-window delivery does. Add browser-notification adapter and device-local store. |
| `PLAN-11` | Export scheduled work, deadlines, milestones to calendar file | Keep — P2 | Section 5.6; can start from planning data after `PLAN-2` without waiting for full `VIEW-6`; no hosted subscription. |
| `RULE-2` | Task creation, updates, journal entries, notifications without embedded code | Keep adapted — P2 | Declarative actions only; wire to validated commands; safe schedule→notify/create subset may land earlier. |
| `RULE-3` | Rule validation, previews, execution history, cycle limits, duplicate suppression | Keep — P2 | Section 5.1; device-local history/dedupe/watermarks; no connectors. |
| `RULE-4` | Test a recurring review workflow across retries and synced changes | Keep — P2 | Add replay, loop, conflict, quiet-hours and missed-period cases. |
| `ROAM-2` | Navigate related notes and graph without promoting notes to tasks | Keep — P1 | Backlinks/related notes panel in web; depends on `VIEW-1` (DONE) and `ROAM-1` (DONE), no egui. |
| `ROAM-3` | Open source in external editor; deep links to task/project/view | Keep adapted — P1/P2 | Web deep links + optional `org-protocol` open in external editor; drop `VIM-1` dep; no port probing. |
| `ROAM-7` | Author/link briefs, notes, checklists with source-preserving edits | Keep — P1 | Section 5.7; depends on `VIM-3` (rewrite) and `VIEW-3`; never execute blocks. |
| `MAC-1` | Global quick capture, menu bar, native notifications | Pause; re-scope after MVP — P2 | Thin macOS shell around loopback web app/service, not egui; remove `GUI-1`/`CORE-2` hard deps or keep core; local notifications reuse store. |
| `MAC-2` | Deep links, file manager, system shortcuts and launcher commands | Pause; re-scope — P2 | Point system shortcuts and launcher commands at CLI/local service; drop `ROAM-3` as only path; no localhost port probing. |
| `MAC-3` | Verify capture and reminders with main window closed | Pause; re-scope — P2 | Needs helper from MAC-1; depends on `PLAN-6`, not egui. |
| `WEB-4` | Browser keyboard parity, clipboard, screen reader, shortcut conflicts | Keep and expand — P0 | Real-browser checks of the companion canonical map: `Mod-K`, `Mod-B`, `Mod-F`, `Mod-Z`, redo, `Ctrl-r` reload risk, IME, clipboard denial, macOS screen reader, multi-tab stale, zoom/reflow. Remove `VIM-2` hard dep (replace web key engine). |
| `WEB-5` | Run with internet disabled; no remote assets/second replica | Keep — P0 | Also assert service-worker cache and no vault data in browser storage. |
| `AND-1` | Prototype touch navigation, selection, soft keyboard, TalkBack, resume | Pause — P2 | Keep as first device evaluation once web direction accepted; no egui assumption. |
| `AND-2` | Choose egui or Compose shell | Rewrite/pause | Question becomes native Compose vs embedded local web UI/service on device; depends on device results; remove `GUI-1` dep. |
| `AND-3` | Validate shared Org directory, Android storage permissions, file sync | Pause — P2 | Still required for any Android path; independent of UI stack. |
| `AND-4` | Offline capture, editing, search, board, agenda, review | Pause — P2 | Re-scope to local files + shared core; depends on rewritten AND-2/3 and planning views; remove `PLAN-1`/`ORG-6`/`IDX-4` stale phrasing only after review. |
| `AND-5` | Share sheet, voice capture, widgets, Quick Settings, notification actions | Pause — P2 | Local capture commands; notifications local; depends on AND-4. |
| `AND-6` | Deep links and Tasker with explicit local commands | Pause — P2 | Point to local commands/routes; no cloud. |
| `AND-7` | Process death, background limits, revoked permissions, resume after sync | Pause — P2 | Keep as device reliability tests; depends on AND-4/5 and sync semantics. |
| `REL-1` | First hosted CI run and target build checks per client | Keep, update — P1 | Replace egui build checks with web asset/service checks; keep target matrix; drop `GUI-1`/`AND-2` deps for web CI, add Android later. |
| `REL-2` | Package CLI, service, browser assets, macOS app, Android app | Keep, update — P1/P2 | Package service + bundled web assets first; include OFL license for bundled fonts; Android later; drop `MAC-1`/`AND-4` as hard prerequisites for the web artifact. |
| `REL-3` | Installation, upgrades, supported Org features, diagnostic collection | Keep — P1/P2 | Include web app upgrade/cache behavior and token provisioning instructions. |
| `REL-4` | Restore fresh device from Org files alone and verify state | Keep — P2 | Depends on FIX-3, SYNC-7, REL-2; update to restore service+web from packaged artifact. |
| `FIX-3` | Verify deleting index and reopening restores same project | Keep — P1 | Directly supports web/index reliability; depends on CLI-5; no change. |
| `IDX-7` | Evaluate optional local semantic search against FTS on real queries | Keep — P2 | Section 5.8 evaluation gate; no hosted embeddings; off by default. |
| `IDX-8` | Grouped OR/NOT filters and closed-date windows in saved queries | Keep — P1 | Needed for saved views, search and planning; shared parser formatting round-trip. |
| `IDX-9` | Explicit creation timestamps and created-date filters | Keep — P1/P2 | Needed for lead time/age and created-date filters; schema-approved property via validated edits, never file mtime/ID inference. |
| `CLI-5` | Validation, index rebuild, preview, batch and undo commands | Keep — P1 | Offline parity for web edits, previews and rules; also unblocks FIX-3. |

### 8.3 Disposition summary

- **Keep as-is (open):** `FRONT-1`, `FRONT-2`, `VIEW-*` (with listed splits),
  `RPC-4`, `RPC-5`, `PLAN-*`, `RULE-*`, `ROAM-2`, `ROAM-3`, `ROAM-7`, `IDX-7`–
  `IDX-9`, `CLI-5`, `FIX-3`, `WEB-4`, `WEB-5`, `AI-1`, `AI-5`, `REL-1`–`REL-4`
  with updates.
- **Rewrite for web key engine / browser:** `VIM-3`–`VIM-11`; `GUI-7` splits
  into web draft recovery; `VIEW-7`/`VIM-6` become browser acceptance.
- **Pause or retire:** `GUI-3`/`GUI-4`/`GUI-5` (egui), ADR 0013 modal editor
  daemon for the browser path; `MAC-1`–`MAC-3` and `AND-1`–`AND-7` pause until
  the web MVP is proven, then re-scope as thin shells/native client.
- **Split/retire parts:** `AI-3` (retire claiming/review results, keep Git
  linking); `VIEW-4` (bulk vs templates); `VIEW-6` (calendar/agenda vs
  timeline vs dependency graph); `PLAN-6` (dates/repeaters, reminders, notes,
  summaries).
- **New tickets required (not yet in TODO.org):** see section 9.

---

## 9. New tickets and open decisions

These are gaps between the current backlog and the roadmap. Do not implement
until FRONT-1 accepts the direction; FRONT-2 can add them to `TODO.org` with
UUIDv7 IDs under existing epics.

### 9.1 Recommended new tickets

1. **Web query/search RPC and capability handshake** (under local service/web
   epic): paged `view.query`, `search.query`, `node.detail`, capability method,
   response bounds, stale revision fields. Priority P0; blocks S1.
2. **Web command RPC surface with preview, batch and undo** (under local
   scripting service): register validated command methods with preview/execute/
   undo, retry key, actor, per-file revisions and uncertain outcome semantics.
   Priority P0; blocks S2.
3. **Web document shell, tokens and component primitives** (under local web
   frontend): bundled assets, CSP-safe DOM helpers, theme tokens, density,
   focus ring, layout shell, keyboard region model. Priority P0; S1.
4. **Web key engine and command registry parity** (under modal navigation):
   modes, counts, `g`/`o`/`m` prefix sequences, remap schema, browser-conflict
   list,
   generated help, parity test against core command names. Priority P0 (core),
   P1 (remap); replaces egui VIM work.
5. **Web performance fixture and budget harness** (under index/frontend):
   10k/1,000-file fixture, browser timing runs, service RPC timings, reference
   baseline, documented machine. Priority P0; S0/S1.
6. **Web draft recovery and stale-apply flow** (rewrite of `GUI-7`): device-
   local drafts with base revisions, expiry, diff/reapply/discard, tests across
   external edits and restarts. Priority P0/P1; S2.
7. **Web conflict centre read model and route**: diagnostics RPC plus route
   showing conflict markers, file-sync copies, duplicate IDs, pending move
   journals, read-only; deduped attention notifications. Priority P1; S4.
8. **Web export ticket (CSV/Markdown)**: deterministic view export, formula
   injection mitigation, Markdown copy, tests with strict CSV parser. Priority
   P1; S4.
9. **Org-safe block editor for notes and briefs** (under Org-roam epic):
   supported block model, span commits, checklist toggles, unknown-syntax
   read-only, inert blocks, tests. Priority P1; S3.
10. **Inert Org template storage and instantiate commands**: task/project
    template notes, previews, fresh UUIDv7, internal link rules, tests.
    Priority P2; S4.
11. **Local notification store and browser notification adapter**: versioned
    device-local records, snooze/read/quiet-hours, generator and dedupe tests,
    Notification API only while open. Priority P1; S4 (with `PLAN-10`).
12. **Git link index and copy-branch helper** (split from `AI-3`): local Git
    scan, magic-word classification, ambiguity diagnostics, rebuildable cache,
    copy branch command. Priority P2; S5.
13. **Saved view storage format in Org notes**: inert, schema-reviewed format
    for named queries/views, canonical round-trip, migration-free read of plain
    notes, tests. Priority P1; S3.
14. **PWA shell and service-worker static-only policy**: manifest, icon assets,
    versioned static cache, update prompt, offline shell state, cache
    inspection test. Priority P2; S5.
15. **Optional macOS helper** (re-scope `MAC-1`–`MAC-3`): thin wrapper for
    menu-bar capture, native notifications while closed, deep links; no second
    UI stack. Priority P2; S5.
16. **Web accessibility and browser acceptance matrix**: automated DOM/a11y
    checks plus manual macOS screen-reader checks on supported browsers, keyboard runs in supported browsers, IME spot checks, zoom/reflow, clipboard denial. Partly `WEB-4`;
    consider a separate tracking ticket for platform results.

### 9.2 Decisions FRONT-1 must record

1. Web-first architecture: SPA or server-rendered shell served from the
   existing bundled `WebServer`; framework choice must not pull remote assets
   or execute vault text; build output bundled in the service binary or a
   sibling asset directory with versioned hashes.
2. Fate of the egui preview and ADR 0004/0013: retire, archive, or maintain
   only as a reference; map every egui-dependent ticket before closing.
3. Whether any cycles entity is wanted. Recommendation: none in v1; use
   derived review periods and dates. A persisted cycle requires a schema ADR.
4. Where rules (and saved views) live: device-local operational data for MVP
   versus an inert Org note storage format; notification/preferences state
   must remain device-local either way.
5. Whether explicit "remind me" is device-local only or encoded in Org dates
   for cross-device consistency. Recommendation: only Org dates cross devices.
6. Whether to build a thin macOS wrapper now or after the web MVP; how tokens
   are provisioned into the browser/PWA/deep links without putting them in
   URLs or persistent web storage.
7. Transport for change feed: authenticated streaming fetch versus polling
   (cursor) over JSON-RPC; must stay within existing no-CORS/same-origin rules
   and remain testable with the current `ChangeFeed` library.
8. Android path and timing: native Compose versus embedded local web UI plus
   service; requires device evaluation before promising scope.
9. Whether optional local semantic search is worth a device-local model
   dependency after `IDX-7` evidence, including Android cost.
10. Browser support matrix and test tooling (whether to add a headless browser
    driver or manual verification protocol) balancing CI cost with real-browser
    shortcut/IME/screen-reader coverage.
11. Record the web-path amendments to ADR 0005 from the companion canonical key
    map: `Space` peek instead of leader, `Mod-K`/`:` command entry, redo
    binding, context-dependent `x`, `Mod-B` layout toggle. Also settle the
    companion naming decision D-01 (existing "Inbox" task view becomes Triage;
    notification centre takes Inbox) so this inventory, the product model and
    the workflow spec use identical labels.

---

## Appendix A — Quick priority reference for P0 MVP scope

**Must (P0):** bundled loopback web shell; token/auth and stale/conflict
behaviour; five built-in views; paged view/search API; FTS search and in-view
filter; task peek/details read; capture/create/edit title/state/priority/dates/
tags/effort/checklist basics; board keyboard move and rank; bulk basic edits;
undo/redo and draft recovery; keyboard model + command palette + help; themes/
density/reduced motion; safe external-change reload; no remote assets; error and
empty states; acceptance/performance/accessibility checks. Everything else is
P1, P2, ADAPT or EXCLUDE as tabled above.

## Appendix B — Source checklist used for the benchmark inventory

Documentation pages reviewed: concepts; issues; issue properties; templates;
sub-issues; comments; cycles; projects; project milestones; project graph;
project templates; initiatives; initiative/project updates; custom views;
filters; display options; board layout; timeline; triage; triage intelligence
(summary); customer requests; request intake (chat, email, web forms); documents;
editor; search; inbox; notifications; reminders; preferences; favorites; My
issues; update feeds; insights; dashboards; releases; automations; agent platform;
native agent; coding sessions/remote coding workspace; MCP server; code-hosting
integration; importers; exporting data; workspace/teams/members/SSO/audit/
billing; download and offline behaviour; product changelog entries through the
17 December 2026 release.
