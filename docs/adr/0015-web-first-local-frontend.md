# 0015. Adopt a web-first local frontend

**Status:** Accepted. Supersedes [0004](0004-immediate-mode-gui.md) and [0013](0013-neovim-motion-daemon.md). Amends the key map in [0005](0005-command-driven-interaction.md) without changing its command semantics. Amended by [0017](0017-local-web-launch-token.md) for one-shot local loopback launch URL token provisioning, [0018](0018-native-android-client.md) for D-10 and Android platform timing (native Kotlin/Compose phone client; mobile web best-effort only), and [0019](0019-solidjs-web-frontend.md) for the D-03 renderer and build.

## Context

The egui and Neovim desktop prototype did not pass manual UX review. It coupled
the product direction to a native immediate-mode stack and an embedded motion
daemon while the domain core, Org edits, index, CLI and loopback service were
already shared. The consolidated [web frontend design guide](../frontend-design.md)
(FRONT-2) specifies a dense, keyboard-first, single-user local web client that
reuses the existing loopback `WebServer`, shared commands and Org vault.

The product direction is to proceed with the web-first local frontend. This
decision records the architecture and the open decisions that were left to
FRONT-1 before implementation starts. `AGENTS.md` and the accepted ADRs remain
authoritative over boundaries.

## Decision

### Web-first frontend and delivery

The framework-free renderer preference below is historical; [0019](0019-solidjs-web-frontend.md)
adopts SolidJS without changing the loopback service or vault boundary.

Adopt a browser-based single-page frontend served by the existing local service
on numeric loopback (`127.0.0.1`/`::1`) over one Org vault. The server returns
the static app shell for non-API routes; the browser renders views from
same-origin JSON-RPC reads and commands. Prefer framework-free ES modules and
DOM rendering unless a build dependency earns its cost while preserving strict
CSP and bounded bundle size. No server-rendered templates, hosted backend,
remote assets, external fonts, icons, telemetry, inline scripts or executable
vault text.

Bundle the built shell, fonts and hashed assets in the service binary or a
versioned sibling asset directory deployed with the service. Assets are
content-hash versioned and immutable; entry HTML and `/api` responses are
`no-store`. Rollback serves the previous bundled asset version; the Org schema
does not change. Reading never writes vault bytes or allocates IDs. There is no
second authoritative browser database, offline write queue, optimistic vault
mutation or CRDT/OT layer.

### Fate of the prototype and ADRs 0004 and 0013

Supersede ADR 0004: do not adopt egui/eframe/wgpu as the product frontend.
The egui preview was a retired prototype; its implementation, assets and
native checks have been retired and removed from the workspace, leaving ADR
0004 and ADR 0013 as historical reference only. Its completed visual and view/test
work (`GUI-1`, `GUI-2`, `GUI-6`, `VIM-1`, `VIM-2`, `VIEW-1`) remains reference
material, not a dependency for web tickets. `GUI-3`, `GUI-4` and `GUI-5` are
cancelled or merged into the web path.

Supersede ADR 0013: the embedded Neovim motion daemon is retired from the
product path. The browser uses a bounded in-page key engine with explicit
contexts, counts, prefixes, remapping, browser-conflict reporting and IME-safe
input dispatch (`VIM-12`). Do not embed Neovim, spawn subprocesses or interpret
vault text as executable code in the browser.

Keep [ADR 0005](0005-command-driven-interaction.md) accepted for command-driven
interaction: every keyboard, pointer, drag/drop, menu and palette action
dispatches the same named command with the same explicit target and validation.
Do not rewrite its accepted history; this ADR records the web key-map
amendments.

### Web key-map amendments to ADR 0005

`Mod` means Cmd on macOS and Ctrl elsewhere. Inputs, IME composition and open
pickers get first refusal; typed prose never fires shortcuts. `Esc` peels one
layer at a time. Do not use `role=application`.

- Global: `Mod-K` or `:` opens the command palette/command line; `/` opens
  global search; `Mod-F` opens the in-view quick field; `f` opens the filter
  builder; `Mod-B` toggles list/board layout; `c` opens the composer; `Alt-C`
  opens templates; `Mod-,` opens settings; `?` opens help.
- Navigation: `g i` Inbox notifications, `g m` My Work, `g t` Triage, `g a`
  All tasks, `g b` Backlog, `g p` Projects, `g v` Views, `g c` Cycles,
  `g r` Roadmap, `g s` Settings; `j`/`k` move, `h`/`l` move horizontally or
  collapse/expand, `gg`/`G` move to bounds, `PageDown`/`PageUp` (macOS alias
  `Ctrl-D`/`Ctrl-U`) move half a page, `H`/`M`/`L` move viewport bounds,
  `Enter` opens detail and `Space` toggles peek.
- Views wait for no leader: `Shift-V` opens Display, `Alt-V` saves a view,
  `z a` folds a branch/group, `v` enters Visual selection, `Shift-J`/`Shift-K`
  extend the Visual range or reorder the active row in manual order,
  `x`/`Shift-X` select a row/range, `Mod-A` selects all visible items and `Esc`
  clears selection. Anchor flip is unbound by default (D-14); `o` is reserved
  for quick-open.
- Tasks: `s` state, `p` priority, `t` tags, `e` edits title, `i` edits body,
  `Shift-D` deadline, `S` scheduled, `Shift-E` effort, `m o`/`m O` create a
  sibling below/above, `Shift-O`/`Mod-Shift-O` create a sub-task,
  `m p`/`Shift-P` project, `m s`/`Shift-M` milestone, `m r`/`m b`/`m x`/`m m`
  relate/blocked-by/blocking/duplicate and `m l` links. `x` selects on rows and
  completes/reopens only on detail or peek.
- Triage: `1` accept, `2` cancel, `3` or `m m` duplicate, `s` schedule,
  `h` snooze and `a` archive. Inbox notifications use `u` read/unread,
  `Alt-U` mark all read, `h` snooze, `Backspace` dismiss and `Shift-Backspace`
  dismiss read.
- Undo/redo: `Mod-Z` undoes and `Mod-Shift-Z` redoes (`Ctrl-Y` on
  Windows/Linux). Never bind redo to `Ctrl-R`; `Ctrl-R` remains browser reload.
  Do not hijack `Mod-L` or browser-owned shortcuts.
- Detail panel toggle uses the view-header control. Binding `Mod-I` is deferred
  (D-16). Peek stack back `[` is handled by the D-13 key-map amendment or the
  on-screen control (D-17).

Schema-gated controls remain disabled with a named reason until a separate
accepted schema revision approves saved views in Org, templates, comments,
project updates/health, rules in Org, a persisted cycle entity or
`IDX-9` created/closed timestamps. Never ship placeholder writes.

### Product language, routes and conflict handling

Ratify D-01: **Triage** is the intake queue at `/triage` for non-archived
`INBOX` tasks; **Inbox** is the device-local notification centre at `/inbox`.
My Work tabs are Focus, Due, Waiting, Triage and Activity. Use Task, Tags,
Effort, Goal, Note/Doc, Project, Milestone, Area, Cycle (review period),
Reminder, Activity and Saved view consistently in UI, keys, docs and tests.
Never render teams, members, assignees, watchers, sharing, hosted AI or billing
controls.

Ratify D-02: `/backlog` is the Backlog category (`TODO`/`SOMEDAY`) after
`IDX-8`; before that it shows all non-archived work grouped by epic with a
visible interim notice. Preserve all-tasks grouped-by-heading as the saved
default (or `/tasks?group=...`); `/tasks` and `/active` remain built-ins and
`/outline` and `/list` remain aliases. D-03 is the SPA/bundled-assets decision
above.

Ratify D-15: conflict recovery is read-only in the MVP. Show conflicts through
Inbox → Conflicts filter until `WEB-10` provides a dedicated read-only
diagnostics route; never auto-resolve, auto-rebase or auto-retry. `WEB-10`
may add the dedicated route but no resolution writes or acknowledgement
controls in the web MVP.

### State placement and schema boundary

Use exactly three stores: vault Org files, device-local values outside the
vault/sync tree, and disposable derived state (SQLite/FTS/index caches).
Device-local state is keyed by the vault fingerprint (canonical vault path plus
stable vault ID) and never enters Org drawers or Git.

- **Cycles (D-05):** do not persist a cycle entity in v1. `/cycles` and cycle
  pickers use derived device-local review windows and show a pending-decision
  reason until a separate schema ADR approves `EXP_TYPE: cycle`; never fake
  windows, membership or history.
- **Rules (D-06):** MVP rules are device-local JSON with explicit
  export/import; execution history, watermarks and dedupe are device-local.
  Rules stored in Org require a separate accepted schema decision and are not
  part of v1.
- **Saved views (D-06):** custom saved views are device-local with a visible
  "This device only"/"Not synced" badge until a schema-reviewed inert `views.org`
  representation is approved (`VIEW-14`). Built-in views remain read-only by
  ID; personal overrides stay device-local with an explicit reset.
- **Preferences, reminders, notifications (D-06/D-07):** preferences,
  reminders, quiet hours, notification records, snooze/read/dismiss and triage
  snooze are always device-local. Explicit reminders never edit `SCHEDULED`,
  `DEADLINE` or other Org bytes; only Org planning dates cross devices.
  Browser notifications are an optional adapter only while the page is open;
  native closed-window delivery waits for the re-scoped macOS helper.
- **Drafts, undo/redo, favorites, recents:** device-local or session-local
  keyed by vault/Org ID; drafts carry base revisions and expiry; stale drafts
  never auto-apply. Tokens and parsed vault snapshots are never persisted.
- **Schema-gated features:** templates, comments, project updates/health, rules
  in Org, persisted cycles and `IDX-9` created/closed timestamps require a
  separate accepted ADR/schema revision before enabling. `IDX-8`/`IDX-9` never
  infer timestamps from file mtimes or opaque IDs. No comment composer, update
  publisher or cycle node is added in v1.
- **Optional semantic search (D-11):** evaluate only after `IDX-7` publishes
  corpus, gain, latency and cost evidence. A local model is off by default,
  never changes exact/filter ranking and must account for device-local model
  cost including Android before adoption. Use full-text search for the MVP.

### Service contract, change feed, token and security

Extend the existing `WebServer` contract through `WEB-7` and `RPC-6`:
capability handshake before rendering write affordances; paged `view.query`,
`search.query`, `node.detail` and read-only diagnostics; per-command preview,
apply, batch and undo with exact expected file revisions, `retry_scope`/
`retry_key`, actor label and structured error codes `-32001`/`-32003`/
`-32004`/`-32005`/`-32006`/`-32007`/`-32008`/`-32602`. Existing
`system.ping`, `system.commands`, `vault.snapshot`, `mutations.retry_scope`,
`node.edit_title`, `changes.subscribe` and `changes.poll` remain the registered
baseline; `auth.authenticate` stays TCP-only.

Revision, conflict and retry semantics follow ADR 0002, ADR 0006, ADR 0007,
ADR 0011, ADR 0012 and ADR 0014: stale revisions write zero bytes; uncertain
outcomes never auto-retry or mint a new retry key; the client never writes
optimistically; success is shown only after confirmed revision plus refresh.
Persist retry ledgers and move journals only in the private coordination
directory outside the vault.

Change feed (D-09): use same-origin JSON-RPC polling with the existing opaque
`changes.subscribe`/`changes.poll` cursor for the MVP. Enforce no CORS, exact
`Host`/`Origin`, bearer token only in headers and bounded events; resubscribe
and rescan on `-32005`; hidden tabs poll no faster than 2 seconds. An
authenticated same-origin stream/WebSocket/SSE may replace polling later only
if it stays on the same loopback origin, keeps tokens out of API and
change-feed query strings (the one-shot shell launch navigation exception is
governed by ADR 0017) and passes security/cursor tests.

Token provisioning (D-08): the service generates an OS-random per-instance
bearer token. Deliver it through a trusted local channel or the connection
gate password field typed by the user; keep it in page memory only for that
session. Except for the one-shot local launch navigation permitted by
[ADR 0017](0017-local-web-launch-token.md), never place it in a URL, query
string, history, referrer, `localStorage`/`sessionStorage`, cookies, DOM
attributes, logs, telemetry, notifications, service-worker cache or synced
files. Under ADR 0017 the local preview launcher may put the token in the
initial loopback `/?token=...` navigation URL opened by `--open`/`just web`;
the shell must replace the URL with `history.replaceState` and verify removal
before any RPC or auto-connect, fail closed to a stripped reload/manual entry
if stripping fails, preserve the token only in page memory afterwards, and keep
`/api` and change-feed query strings token-free. Service restart and reload
after stripping require re-entry. Deep links never embed tokens. Use strict
`default-src 'none'` CSP, `no-store` API responses, no CORS or LAN binding,
exact Host/Origin checks, vault content rendered as text nodes (never
`innerHTML` or executable Org), external link allowlists, CSV formula
neutralisation and bounded request/response/handler resources. Tokens and paths
never enter notification payloads, logs or clipboard fallbacks.

### Platform timing and browser verification

macOS is the primary implementation target now: a local service and browser
frontend replace the retired egui preview. The re-scoped macOS helper
(`MAC-1`–`MAC-3`, thin menu-bar/quick-capture/native-notification wrapper
around the local service, no second UI stack) is paused until after the web
MVP and re-scoped as S5 work. It is not a prerequisite for the web artifact.

Android (D-10, amended by [0018](0018-native-android-client.md)): the planned
phone path is a native Kotlin/Compose client using local Org files and shared
core contracts, built as later device-constrained work after the web MVP and
real-device results. Mobile web is not the phone path and gets best-effort
support only. Keep shared Org files and core, and pause `AND-1`–`AND-7` until
then with no egui assumption. No earlier `AND-*` scope is promised. Reduce
stale planning dependency wiring only as the rewritten tickets state.

Browser support and test tooling (D-12): support current and previous major
versions of WebKit-based macOS browsers, Chromium-based browsers on macOS and
Linux, and Gecko-based browsers on macOS and Linux in the MVP; mobile browsers
are out of MVP and best-effort only, not the Android phone path
([0018](0018-native-android-client.md)). Keep deterministic Node/DOM unit
harnesses in the normal workspace suite. Add dev-only headless browser
automation in Linux CI for routes, keyboard, multi-tab, reload, offline network
log and CSP, plus automated accessibility checks and contrast fixtures. Run
manual macOS screen-reader and real-IME/clipboard checks with a recorded
protocol per release; unavailable platform checks are recorded unverified, not
passed. Native egui screenshot/system checks were removed with the prototype
and are not acceptance for the web frontend. Performance budgets and fixtures are owned by
`WEB-8`; security tests cover the guide's verification matrix.

### Roadmap and backlog disposition

MVP is S0–S2: direction/contracts (`FRONT-1`, `FRONT-2`, `WEB-6`–`WEB-8`,
`VIM-12`, `RPC-6`), read-only daily workspace (`WEB-13` on `WEB-1`–`WEB-7`),
then safe capture/editing (`WEB-14` on `RPC-6`, `VIM-3`–`VIM-11`,
`GUI-7` rewritten web draft recovery, `VIEW-2`/`VIEW-3` parts, `VIEW-4` bulk,
`VIEW-7`, `VIEW-11`/`VIEW-12`, `CLI-5` parity, `RPC-4`/`RPC-5`). S3–S5
(planning, notifications/automation/templates, insights/Git-linking/optional
surfaces) start only after MVP exit checks pass.

The FRONT-1 dispositions in `TODO.org` preserve every completed ID and key,
rewrite web-adapted tasks, cancel retired egui/team/excluded tasks
(`GUI-3`–`GUI-5`, `VIM-7`, `AI-3`), pause `MAC-1`–`MAC-3` and `AND-1`–`AND-7`
as `SOMEDAY`, preserve the web roadmap tickets `WEB-6`–`WEB-14`, `RPC-6`,
`VIM-12`, `PLAN-12`, `AI-6`, `VIEW-14`/`VIEW-15`, and add split tickets under
existing epics. No open web ticket depends on a retired egui-only task. See
[`docs/frontend-design.md`](../frontend-design.md) §1.6–§1.8 and
`docs/design/research/05-feature-inventory-and-local-adaptation.md` §8–§9 for
the detailed slice and disposition tables.

### Decision register

| ID | Resolution |
| --- | --- |
| D-01 | Triage `/triage` = `INBOX` task intake; Inbox `/inbox` = notifications; My Work tabs Focus/Due/Waiting/Triage/Activity. |
| D-02 | `/backlog` category after `IDX-8` with interim grouped-by-epic notice; `/tasks`/`/active` built-ins; `/outline`/`/list` aliases; preserve grouped default. |
| D-03 | Static SPA shell over same-origin JSON-RPC, bundled versioned assets, strict CSP, no remote assets/executable vault text. Renderer amended by [0019](0019-solidjs-web-frontend.md). |
| D-04 | ADR 0004/0013 superseded; prototype/Neovim daemon retired and removed; ADR 0005 command semantics kept with web key-map amendments. |
| D-05 | No persisted cycle entity in v1; derived device-local review windows and pending pickers; schema ADR required for `EXP_TYPE: cycle`. |
| D-06 | Rules device-local JSON with export/import; saved views device-local until inert `views.org` schema approval (`VIEW-14`); preferences/reminders/notifications always device-local. |
| D-07 | Reminders device-local only; never edit Org planning dates; only Org dates cross devices; browser notifications only while open. |
| D-08 | Per-instance OS-random token via trusted local flow or connection gate; memory only, never API URLs/storage/DOM/logs; one-shot loopback launch URL token allowed by ADR 0017 under fail-closed stripping; macOS wrapper after web MVP. |
| D-09 | Same-origin JSON-RPC change-feed polling with opaque cursor via `changes.subscribe`/`changes.poll`; optional same-origin stream later only with tests. |
| D-10 | Amended by [0018](0018-native-android-client.md): native Kotlin/Compose Android phone client using local Org files and shared core contracts after web MVP/device resources; mobile web and embedded web UI/service rejected as phone path; `AND-*` paused, no earlier scope promise. |
| D-11 | Semantic search only after `IDX-7` evidence; local model off by default, never changes ranking, account for Android cost. |
| D-12 | Support current/previous WebKit, Chromium and Gecko browsers on macOS/Linux; Node DOM harness plus headless CI browser checks, automated a11y, manual macOS screen-reader/IME/clipboard protocol. |
| D-13 | Web key-map amendments applied: `Space` peek, `Mod-K`/`:`, `Mod-Z`/`Mod-Shift-Z` redo (no `Ctrl-R`), `x` row/detail distinction, `Mod-B`, `m o`/`m O`, `t`, `m l`; schema-gated features stay disabled until separate approval. |
| D-14 | Visual anchor flip unbound; `o` remains quick-open; reviewer may bind a non-conflicting key later. |
| D-15 | Read-only conflict centre route via `WEB-10`; interim Inbox → Conflicts filter; no auto-resolution or resolution writes in MVP. |
| D-16 | Detail panel toggle uses view-header control; `Mod-I` deferred. |
| D-17 | Peek stack back `[` bound in D-13 amendment or on-screen control. |

## Alternatives

- **Keep egui/Neovim as the primary frontend:** rejected after failed manual
  UX review and because it duplicates input/accessibility maintenance while
  the loopback service and shared commands already support one local web client.
  Removing it preserves accepted history and recorded token decisions without
  carrying prototype dependencies forward.
- **Server-rendered pages:** rejected because dense keyboard-first views,
  peeking, selection and local state need a client store and key engine; a
  bundled static SPA keeps the Rust service thin and avoids a second template
  authority.
- **Native desktop shell first (Tauri/Electron)** or hosted web service:
  rejected for the MVP because the browser already runs against the loopback
  service and Android timing requires later device evidence; ADR 0018 adopts
  Compose for the later native Android phone client.
- **Persist cycles, rules, templates or saved views in Org now:** rejected
  until a separate schema decision preserves Org readability, round-trips and
  migration; device-local storage keeps the MVP inside schema v1.
- **Streaming change feed, persistent token in URL/keychain or persistent
  browser storage:** rejected for MVP complexity and token-leak risk; polling
  with the existing cursor and memory-only tokens satisfy local-first and
  security boundaries with testable behavior. ADR 0017 narrows the URL rule
  only to a one-shot local launch navigation that is stripped before RPC; it
  does not permit persistent, shareable or API-query tokens.
- **Start native Android implementation now:** rejected until post-MVP
  real-device evaluation; ADR 0018 adopts the native Kotlin/Compose client as
  the later phone path without starting it early or pausing web MVP work.

## Consequences and unresolved risks

- The browser requires the local service to edit or read current vault data; it
  is not an offline editor. CLI and native paths remain offline; the web shell
  shows a clear unavailable/stale state without caching vault data or queueing
  writes.
- Manual macOS screen-reader, real IME/clipboard behavior and browser-specific
  shortcut conflicts remain release checks; automated DOM tests cannot prove
  native input/accessibility. Cross-browser CSS/IME behavior and screen-reader
  announcements carry platform-specific cost.
- Device-local state (drafts, undo, favorites, reminders, rules, snoozed
  notifications) is lost if the browser profile/service state is cleared; this
  is acceptable because Org remains authoritative and the loss is documented.
- The token handoff UX (typed connection gate, restart re-entry and optional
  local launcher) still needs a small S1 usability/security test, and browser
  extensions or other local processes remain a local-security risk.
- Performance budgets on 10,000-task/1,000-file fixtures and bundle size must
  be measured by `WEB-8`; without a browser framework/CDN, virtualization,
  focus management and DOM update discipline are implementation risks.
- Android timing, optional macOS closed-window delivery, semantic search
  adoption and all schema-gated features remain open or deferred; none blocks
  the S0–S2 MVP.
