# Local services

## Browser preview

Run `nix develop -c cargo run --locked -p exponential-daemon --example web --
--vault PATH` (without `--vault`, the current directory is used), or run
`just web [vault]` to add `--open`. Open the printed numeric loopback URL and
enter the printed web access token, or pass `--open` to launch the default
browser (`open` on macOS, `xdg-open` on Linux) at
`http://127.0.0.1:PORT/?token=SECRET` after the server binds and the token is
generated. If the browser helper fails, the example prints a warning with the
base URL and stays usable through the printed token. The bundled
page is the S1 daily workspace, read-only unless the service advertises
editing and history capabilities for revision-checked inline title editing,
detail/Peek field editing, capture/New task and session undo/redo. On connect it performs
`system.capabilities` and, when the service advertises `view.query`,
`node.detail` and `search.query`, loads routes from those paged read RPCs
instead of `vault.snapshot`; `diagnostics.list` feeds the read-only diagnostics
page. Routes are History API paths served by the shell: `/triage` maps the
built-in Inbox query (non-archived `kind:task state:INBOX archived:false`) to
**Triage** (D-01), `/inbox` is the device-local notification inbox,
`/my-work` has Focus/Due/Waiting/Triage/Activity tabs whose Focus, Due and
Waiting queries use workflow `terminal:` metadata so custom terminal keywords
stay closed,
`/tasks` and `/list` are List, `/active` uses the shared grouped OR query,
`/backlog`, `/outline` and `/board` use their built-in view evaluators,
`/tasks/:orgId` and `/keys/:key` deep-link task detail (duplicate IDs/keys list
every path:line without selection), `/search` is copyable global search, `/tags/:tag`
filters effective tags, `/views/:viewId` opens built-in or device-local saved
views, `/tags` is an explicit read-only tag-index placeholder, `/settings`
shows device preferences and diagnostics, and reserved
routes show an explicit unavailable state rather than fake data. Unknown IDs,
ambiguous keys, invalid queries, empty results and server errors render inline
states with recovery actions. Org text is inserted into the DOM as text, never
innerHTML or executable code. When stdin is a terminal, press Enter to stop
the service; EOF, closed or non-terminal stdin leaves it running, and Ctrl-C
always stops it. The token is displayed in the terminal, not written to the
vault or browser storage. Do not share it. Without `--open`, the token is not
included in any URL. With `--open`, the launch URL carries the `token` query
parameter transiently: the shell reads it on startup, removes `token` with
`history.replaceState` while preserving the route, other query parameters and
hash, verifies the removal, then fills the password field through its `value`
property and auto-connects. If `history.replaceState` throws, is missing or
silently leaves the token in place, it does not populate the field or
auto-connect with that token and falls
back to `location.replace` on the stripped URL for manual entry, sanitizing
route and last-route persistence if location replacement is unavailable. Once
stripped, the token is not kept in the address bar or history before any RPC,
is not placed in browser storage, DOM attributes, API URLs or service-worker
cache, and is not logged by the service; invalid tokens show the normal
connection error and manual retry remains available. RPC requests trim the
submitted token value, and an HTTP 401 after the daemon restarts with a new
token re-reveals the connection gate with a token-changed message and pauses
background polling until a manual Connect succeeds. Residual limits: the
initial launch URL is briefly visible before deferred scripts run and may
appear in browser session/restore internals; `open`/`xdg-open` receives it in
process arguments visible to local process listings; a stale cached shell from
before this change may not strip it until the shell updates or reloads; and
reloading after stripping or restarting the service requires entering the token
again. Treat the launch URL as sensitive and do not share it. The page keeps
the token in the password field until closed or cleared; it is not saved in
browser storage. Assets are bundled in the
daemon binary with a strict no-store CSP and no remote resources. The shell
loads local `Exponential Sans`/`Exponential Mono` WOFF2 subsets (renamed
weights 400/500/600 derived from IBM Plex in the `@ibm/plex` 6.4.1 package,
under the bundled SIL Open Font License and notice in
`/fonts/`), applies dark/light and comfortable/dense preference tokens before
first paint from device-local preferences, and renders task rows, board
columns, detail/peek, pickers, command palette, dialogs, toasts, banners and
state surfaces through Solid components under `crates/daemon/web/ui/`. Pure
models and safety helpers live in `workspace.js`, `dates.js`, `fields.js`,
`signals.js` and `safe-dom.js`. These modules and the SolidJS runtime are
compiled into the single embedded `/app.js` bundle by Vite and
`vite-plugin-solid`; `browser.mjs` auto-starts the injectable
`app.mjs::createApp` with idempotent disposal.
`workspace.js` holds the pure route, query-parameter, filter, display,
focus-grouping, detail/peek, snippet-range and saved-view helpers.
`dispatcher.js` is the shared revision-checked command dispatcher: it previews
before applying, suppresses duplicate sends, delays the `Saving…` label by
300 ms, confirms only after a successful snapshot refresh, and keeps the draft
for stale or uncertain outcomes without automatic replay or optimistic vault
state. `fields.js` owns shared field validation/date/tag helpers used by the
detail and Peek editors. `drafts.js` stores capture and edit drafts device-locally per vault in
browser storage with required base revisions, 300 ms debounce and default
seven-day expiry; the sidebar Drafts section renders only non-empty drafts,
recovers current-revision edits across reload/restart, treats missing or empty
base revisions as stale, distinguishes paged off-view drafts (with Open task
and `node.detail` revision verification before per-draft hydration), offers
read-only Compare, Discard and Copy text for older-revision drafts and never
auto-applies them. Tokens and vault snapshots
are never persisted there; corrupt stored envelopes are reported and left
untouched on read until a later save replaces them, while unavailable or
throwing storage and rejected writes surface a status notice and fall back to
session memory until a later save succeeds. Vault switches reset session draft
state. `composer.js` holds capture title validation, destination keyword
summaries, capture/create command parameter builders and UUIDv7 generation; the
capture/New task composer uses it with `drafts.js` capture drafts (destination,
state, priority and destination revision; explicit Resume draft with
destination and age), shows the destination and resulting keyword before
submit, keeps State/Priority folded, appends unmanaged captures via
`inbox.capture` without ID/drawer, creates managed tasks via `node.create`
with a fresh UUIDv7 ID and optional priority, relative sibling/sub-task
commands (`m o`/`m O`/`Shift+O`/`Mod+Shift+O` and palette) prefill the same
composer with `placement`/`anchor_id`, declared active state and relative draft
fields, share the dispatcher, history, focus return and read-only gating, and
are documented in
[`docs/web-capture.md`](../../docs/web-capture.md). `history.js` keeps session-local metadata (labels, affected paths,
before/after revisions and byte sizes, delete flags) for applied web mutations
and executes `Mod+Z`/`Mod+Shift+Z` (Windows/Linux `Ctrl+Y`, never `Ctrl+R`)
through the shared dispatcher and RPC-6 `history.undo`/`history.redo`; exact
before/after file bytes remain in the daemon's process-local history and are
never copied to browser storage. The topbar Undo/Redo buttons, palette,
`:undo`/`:redo` and Help use the same named commands; default 200-entry/20 MiB
oldest eviction warns in `#history-feedback` when a delete can no longer be
undone, new mutations clear redo, and stale/external-edit or multi-file
revision mismatches refuse with named paths and zero writes. See
[`docs/web-history.md`](../../docs/web-history.md). In-file structure edits
(promote/demote depth, same-file sibling reorder via `node.reorder_subtree`,
same-file subtree moves via `node.set_parent`) and device-local folds share
keyboard, palette and drag/drop named commands through preview/apply and
history; see [`docs/web-structure.md`](../../docs/web-structure.md). Web
subtree delete (`dd`/`Backspace` preview confirmation) and structural duplicate
(`Alt+P`, fresh IDs, internal id-link rewriting) use the shared
`node.delete_subtree`/`node.duplicate_subtree` commands with history/undo,
separate `y` text copy and a row/card action menu; see
[`docs/web-tree.md`](../../docs/web-tree.md). Board
moves by state and manual rank share keyboard (`Shift+H/L`, `Shift+J/K`, `s`
status picker), palette and cancellable pointer drag through one previewed
target, preview each batch command before `batch.apply`, normalize equal ranks
within the affected column, keep filtered neighbors and empty/custom workflow
columns, refresh focus/selection after confirmation and record one undoable
history entry; VIEW-2 owns hidden/WIP/column configuration; see
[`docs/web-board.md`](../../docs/web-board.md). Row selection
uses native focusable buttons with `peek-current`/`checked`/`visual` row states;
tab strips use roving tabindex with arrow keys; the responsive sidebar drawer
manages scrim, focus trap, Escape close, focus restore and per-vault
device-local collapsed preference. In paged mode the view header keeps the
view name and count together, wires Filter, Display, List/Board, Search and
Peek, and exposes a keyboard-accessible **More** overflow menu with the
protected-vault warning and **Export → CSV / Markdown** items; the unsupported
toolbar Save view control is omitted (device-local save stays available through
`Alt-V`, including macOS Option+V, the palette, `:save` and the modal, whose
dismissal restores a live opener). The in-view filter shows the readable
active query and temporary-filter chips, sends debounced shared `view.query`
requests, keeps raw focused input text/selection mounted across replies, shows
partial-clause validation errors inline without clearing the loaded workspace,
and keeps the temporary filter in the URL; layout segments are explicit and
clicking the active segment does not toggle. Save View and Filter Enter ignore
IME composition, compositionend triggers deferred filter/search queries, and
title submission trims outer whitespace and rejects blank/control/multi-line/
oversized C0/C1/DEL titles before dispatch; acknowledged saves whose refresh
failed clear the written draft, only mark disconnected on transport errors, and
keep HTTP 401 refresh failures in authentication-required state.
Display opens a focus-trapped dialog with grouping, ordering, direction and
property toggles plus disabled unsupported options with named reasons; saved
views, display overrides, recents and theme/density preferences stay
device-local under vault-keyed storage (the legacy unscoped preference key is
migrated on first connect and an absent vault preference falls back to the
theme/density defaults) and never write Org. Detail pages render
the fixed 18-field order, checklist, relations with resolution notes, activity,
diagnostics, archived banners and truncation notices from `node.detail`; peek
uses the same read with a stack back control. Shell controls whose feature is
not wired yet stay disabled with an explicit reason. Vault text is always
rendered through text nodes and allowlisted links, never markup.

The optional PWA shell is a progressive enhancement over the same loopback
origin: `/manifest.webmanifest` and the original, neutral, MIT-licensed icons
under `/icons/` describe the standalone shell; `/pwa-policy.js` is the worker
dependency, `/sw.js` implements the static-only service worker, and the PWA
controller (`pwa.js`) is bundled into `/app.js`. The
worker allowlist is exact and local: it caches only the bundled shell HTML,
JavaScript, CSS, WOFF2 fonts, manifest and icons in a cache named for the
server's content-derived `/asset-version.json` version. It never intercepts or
caches `/api`, `/asset-version.json`, `/sw.js`, vault content, search results,
preferences, drafts or auth material, never queues writes, and never creates a
second vault database. Online shell navigations use the cached versioned shell
until the user accepts the new-version Reload prompt; the new worker waits,
activates on that explicit reload, and removes old shell caches; the controller
clears its tracked installing worker on installed/activated/redundant so the
Reload action never stalls, and system-light boot preference application runs
before first paint. `/sw.js` is
served `no-store` with `Service-Worker-Allowed: /` and a version binding, while
HTML, API responses, the manifest and icons remain `no-store` with strict
`default-src 'none'` CSP (including `manifest-src 'self'` and
`worker-src 'self'`). When the local service cannot be reached (including from
an installed shell loaded from cache), the page shows an explicit "Local
service unavailable" alert with Retry and CLI guidance, disables the connection
gate and never shows cached vault data; the standalone `exp` CLI and native
paths remain the offline editors. New asset content changes `/asset-version.json`
and `/sw.js` bytes so open pages prompt an explicit reload rather than mixing
shell versions, and browser storage is never used for the session token.

The browser preview includes the shared key-engine layer from
`docs/frontend-design.md` §2.7. `commands.js` holds the command registry,
contract mapping for the eight shared domain command names, browser-reserved
chord list and conflict reasons. `keys.js` provides US-layout chord
normalization, context/mode focus stacks, counts, two-key sequences, focus
restoration locators, device-local remappable bindings with conflict checks,
and the DOM event adapter with input and IME composition suppression.
`palette.js` generates the accessible command palette model with ranking,
disabled reasons, nested pages and recents, and `help.js` generates shortcut
help with effective bindings, context differences, disabled reasons, remap
entry and browser-conflict fallbacks. The preview wires `Mod+K`, `:`, `?`,
navigation, selection, layout toggle, title editing and reload to the same
named commands used by pointer controls; the `:` command line routes `:view`,
`:query`, `:reload`, `:save`, `:complete`, `:reopen`, `:undo`, `:redo`, `:map` and `:unmap` through the shared
parser and named commands, and invalid lines announce an inline error without
fuzzy-matching a command. The built-in Inbox task queue maps to the Triage
scope (`s` schedules, `1`/`2`/`3` triage commands, `h` snoozes, `a` archives);
a notification-Inbox view uses the separate Inbox scope (`u`, `Alt+U`, `h`
snooze and `Backspace` dismissal) with no Triage commands leaking across.
On board cards, task focus adds `h` reminder and `Shift+M` milestone actions
while `x` stays row selection; task detail and Peek use the full task scope
where `x` completes/reopens through previewed `node.complete`/`node.reopen`
with explicit local `completed_at`, custom `#+TODO` resolution, parent
confirmation, repeater/habit refusal, refreshed views and undoable history;
the CLI/Org lifecycle writes `CLOSED` and one `LOGBOOK` state entry on ordinary
completion and removes `CLOSED` with a reopen `LOGBOOK` entry on reopen.
Explicit Complete/Reopen palette/Help commands, pending edit/save/lifecycle
and read-only/archived/missing-ID/note/retry-scope reasons are announced. Palette and
Help trap focus, make background content inert while open, and restore focus to
the active item or opener; the palette footer hint group is focusable but not
an activation target, so Enter on it never runs a command. Commands whose
pickers or mutations are not implemented yet remain visible with an explicit
disabled reason rather than writing to the vault. The key-engine API validates
JSON keymap export/import with file/context errors. Remaps are device-local and
never written to Org. Native input, IME composition, dead keys, AltGraph and
browser-reserved chords are never intercepted as shortcuts. The inline Solid title editor on list
rows, board cards, peek and detail is IME-safe: composition, dead keys,
AltGraph and text editing keys never trigger commands or commit early; Enter
or Mod-Enter commits through `node.edit_title` with the captured view/detail
file revision and a fresh retry key, Esc restores the authoritative title and
keeps a local draft, and stale conflicts keep the draft with an explicit
Reload latest/Copy mine action. Confirmed file-revision feedback appears only
after the authoritative `view.query`, `node.detail`/peek or snapshot refresh
succeeds, preserving selection, focus, text selection and scroll; paged edits
show the confirmed revision in the visible polite `#title-feedback` banner.
Selection changes, Peek close/Open controls and `popstate` route changes are
blocked while editing (blocked `popstate` restores the prior URL and a
detached Peek/detail surface closes/resets the editor), and Esc cannot cancel
a pending or awaiting-refresh save. Cancelled dirty title edits flush a recoverable draft to
device-local vault-keyed draft storage (or session memory when storage is
unavailable) and never write draft text to the vault. Paged drafts hydrate from
`view.query` file revisions or `node.detail` model revisions; drafts based on
older revisions show Compare, Discard and Copy text and are never applied
automatically; stale conflicts preserve editor content and require explicit
Reload and reapply. Capture drafts are supported by the same store and wired
to the capture/New task composer (see [`docs/web-capture.md`](../../docs/web-capture.md)).

The paged workspace enables revision-checked title editing when the service
advertises `editing: true` with `node.edit_title` and
`mutations.retry_scope`, detail/Peek field editing per advertised command
(`node.set_priority`, `node.set_tags`, `node.set_scheduled`,
`node.set_deadline`, `node.set_effort`, `node.set_energy`, `node.edit_body`,
`node.toggle_checklist`), capture and managed create when
`inbox.capture`/`node.create` are advertised, complete/reopen when
`node.complete` and `node.reopen` are advertised, in-file structure commands
per advertised method, and session undo/redo when it also advertises
`undo: true` with `history.undo` and `history.redo`. Status changes use the
shared `node.set_workflow_state` picker on board columns, list rows and task
detail/Peek (including the detail/Peek State property trigger) with
refresh-gated confirmation, focus restoration and history; subtree
delete/duplicate, board moves and paged bulk actions share the dispatcher,
retry and history paths. Archive/unarchive, saved-view vault writes and
conflict-resolution dialogs remain disabled with readable read-only or
unavailable reasons; pending title, field, structure, subtree, lifecycle,
history, capture and bulk writes block overlapping mutations with explicit
wait reasons. Detail/Peek state triggers resolve explicit targets even with a
different Peek frame open, disable unsupported/single-state workflows, and
return focus to the surface trigger or heading after cancellation and
stale/error picker paths; structure pickers on detail/Peek share that focus
restoration. Applied, undone and redone mutations broadcast a minimal
`{ type: "vault-changed", vault }` marker over the draft BroadcastChannel;
receivers require an exact non-empty matching vault identity before marking
their retained views stale without auto-reloading or dropping dirty drafts. Undo,
redo and paged reload clear the composer feedback banner, and deleting from
detail selects the nearest surviving neighbor by removal order. Complete and reopen require an
explicit `completed_at` local wall-clock time, write the resolved workflow
keyword plus `CLOSED` and one `LOGBOOK` state entry for ordinary tasks (reopen
removes `CLOSED` and prepends its state entry), and keep unrelated
bytes/line endings/children intact; repeaters and habits remain refused by
shared lifecycle policy. A paged service without editing capability, a
read-only snapshot, archived tasks, notes/no-workflow nodes and unmanaged nodes
without IDs refuse title, field and lifecycle edits with zero preview or
mutation RPCs and zero vault bytes. The legacy
snapshot-only fallback used when a service lacks paged reads keeps the same
revision-checked `node.edit_title` preview path (including `--lock-dir` title
edits) for compatibility with snapshot-only embedders; it is not used by the
bundled service. Detail and Peek render explicit field controls for priority,
local tags (inherited tags remain locked with visible origin), scheduled and
deadline dates, effort, energy, body notes and checklist toggles, with disabled
reasons for missing methods, read-only/stale states, unsupported clearing and
file-level nodes or unsupported bodies; edits preview/apply through the shared
dispatcher, preserve exact CRLF/drawers through the shared commands, retain
stale/uncertain drafts without auto-replay, refresh current surfaces preserving
focus/scroll and record session history. The ledger and pending move journals
still apply as described below. Cross-file refile, archive/unarchive,
relations editing and conflict-resolution dialogs remain later-ticket
surfaces; available write surfaces share the dispatcher, retry and history
paths.

The view header's **More** overflow menu contains **Export → CSV**
(`#export-csv`) and **Markdown** (`#export-markdown`) for the displayed view or
current selection, backed by the browser-local `export.js` module and the same
named commands `view.exportCsv`/`view.exportMarkdown` (plus `:export csv`,
`:export markdown`/`:export md`). Each export asks for confirmation with a
warning that exports leave the protected vault, generates deterministic
UTF-8/RFC 4180 CSV with formula-prefix neutralisation or escaped inert Markdown,
and starts one explicit download. Export sends no RPC, writes no vault or
coordination bytes, never includes the token or device-local state, and bounds
rows/bytes/cell size. Columns, escaping, Markdown layout, limits and remaining
limitations are documented in [`docs/web-export.md`](../../docs/web-export.md).

The read-only conflict centre at `/conflicts` (sidebar **Conflicts**, rendered
from the bundled `/app.js`, source `conflicts.js`) renders `diagnostics.list` findings with path:line and
byte-range locations, server guidance, category grouping, deduped attention
counts and loading/empty/error/stale/disconnected states. It lists Git conflict
markers, sync conflict copies, every duplicate ID/`EXP_KEY` location, unsupported
schema/workflow findings, malformed and non-UTF-8/unreadable files, and retained
move journals in the coordination directory. It never resolves, deletes,
rewrites, moves or auto-fixes files, exposes no write controls or commands, and
falls back to an explicit unavailable state with `exp diagnose` guidance when
`diagnostics.list` is absent (`-32601`) or the response is too large (`-32008`).
Keyboard navigation uses the shared motion commands on focusable rows. Schema,
category, state and verification details are in
[`docs/web-conflicts.md`](../../docs/web-conflicts.md).

The page shows connection loss, reconnect attempts and stale state explicitly.
Polling uses a bounded `view.query` `known_revision` probe on the current
revision (or a one-row revision probe after direct deep links). When a poll
reports a changed revision or the local date changes, the workspace keeps the
last loaded rows/detail, marks them stale in the `role=alert` banner, disables
mutations, refuses new view/search reads until an explicit Reload, and labels
the last data as stale; palette, help and selection remain usable. Automatic
reconnect attempts only probe `system.ping` and report reachability; they never
replace stale data or clear the stale marker. A failed Reload retains the last
data and re-enables Reload. Title submission from paged rows/cards/peek/detail
(when editing capability is advertised) and from the legacy snapshot fallback
goes through `dispatcher.js`: `command.preview` runs before `node.edit_title`
(falling back to direct apply once when preview is not registered), a stale
revision returns `-32003` without overwriting the file while keeping the draft
across explicit Reload, and a disconnected or uncertain save reports the lost
reply, keeps the draft and last readable state unchanged, sends no replay on
reconnect and requires explicit Reload and resubmit. See
[`docs/web-feedback.md`](../../docs/web-feedback.md).

Browser asset checks can be run with `just web-check` (or
`nix develop -c just web-check`), which builds the Vite/SolidJS app, test-client
and visual bundles into `target/web-check`, runs `node --check` on every
JavaScript and MJS file and fixture under `crates/daemon/web/` (excluding
`node_modules`) and runs `node --test` on every `*.test.js` and `*.test.mjs`
suite there, including the asset-parity test that keeps `web.rs`,
`pwa-policy.js`, `index.html` and the perf probe list aligned (the build script
is covered by Cargo rerun inputs and flake checks).
`perf_browser.test.mjs` covers the opt-in performance browser probe's startup,
timeout, signal and cleanup paths; see
[web performance](../../docs/web-performance.md). `board_browser.mjs` is the
opt-in VIEW-7 headless Chrome CDP verification for keyboard/pointer board
moves, exact bytes, outline refresh, fresh scan, undo/redo and stale/read-only
refusals against temporary vaults; `board_browser.test.mjs` covers its CDP
command timeout and cleanup failure reporting paths. See
[web board moves](../../docs/web-board.md#headless-chrome-browser-verification).
Detail/Peek field tests in `web-fields.test.js` cover preview/apply for every
field command, inherited-tag origins, pending/duplicate saves, stale and lost
replies, history labels, focus/scroll refresh, device-local field drafts and
read-only/missing-capability zero-write refusals; the Rust
`field_commands_preserve_crlf_drawers_and_undo_exact_bytes` test verifies
temp-vault CRLF/drawer byte preservation and undo. Inline title-editor tests cover IME/dead-key/
AltGraph suppression, Enter/Mod-Enter preview/apply with captured revisions and
fresh retry keys, delayed pending and duplicate suppression, refresh-gated
confirmation and revision feedback, Esc draft restore, stale Reload latest/
Copy mine and selection/focus preservation, visible paged `#title-feedback`
revision status, Peek close/scrim/Open/toggle/palette-close blocking,
`popstate` URL restoration, read-only/no-ID and paged S1 zero RPC refusals,
and peek/detail surface hosting; the Rust `web_coordination` integration test
verifies exact temp-vault byte diffs. `crates/daemon/tests/web_example.rs` runs
the example with a temporary vault, closed stdin and a fake browser opener to
cover staying alive, `system.ping`, open-failure warnings without the token URL
and SIGINT shutdown; it also exercises `--lock-dir` on macOS, where `examples/web`
and `examples/web_perf` register their `ChangeFeed` so capabilities report
`changeFeed: true` and mutation invalidation events are pollable, and checks
that the perf service child stops cleanly on stdin EOF. Durable draft-store tests cover per-vault
records, base revisions, 300 ms debounce, seven-day expiry, empty removal,
reload/restart recovery, stale Compare/Discard/Copy text, explicit Reload and
reapply, vault switch reset, missing-base stale handling, clean-editor
rebasing, cancel copy, corrupt/unavailable storage and multi-tab dirty-draft
reassertion plus storage-event refresh; see
[`docs/web-drafts.md`](../../docs/web-drafts.md). The export tests cover strict CSV
round-trips, formula-injection payloads, Markdown escaping/inert bodies, limits,
displayed/selection ordering and the explicit download adapter; see
[`docs/web-export.md`](../../docs/web-export.md). The conflict-centre tests
cover diagnostics normalization/rendering, all states, safe text-only output
and zero write commands; see [`docs/web-conflicts.md`](../../docs/web-conflicts.md).
The Node rules/component/workspace tests drive the Vite-built `client.cjs`
`createApp` in fresh jsdom documents from `index.html` with injected fetch,
clock and storage doubles, checking shell states, S1
paged routes/views/detail/peek/search/filter/display/saved
views/diagnostics/stale/disconnect/fallback/empty/error states, zero mutation
calls, keyboard/focus behavior, DOM safety, design tokens, contrast and
geometry. `pwa.test.js` inspects the service worker cache allowlist and
contents, fetch interception for API, version, worker, cross-origin and
navigation requests, cache rotation, asset-version update prompts,
waiting-worker activation and the offline "local service unavailable" Retry
flow. The visual suite requires a
local Chrome/Chromium binary (set `CHROME_PATH` if it is not in a standard
location); when no browser is found those tests report an explicit skip reason
instead of failing the normal `node --test` run. It uses headless Chrome
DevTools Protocol and a local fixture server to capture deterministic
screenshots and measure geometry at desktop, dense, light, compact, mobile, 2x
DPR and §2.9 reading fixtures (hover/focus geometry, menu placement and 200%
zoom). `cargo test -p exponential-daemon
--test web_assets --locked` verifies the served shell, CSP headers, WOFF2
fonts/license/notice and route boundaries. `crates/daemon/tests/web_journey.rs`
(DOM driver `crates/daemon/web/web_journey_driver.js`) runs the keyboard-only
S2 journey against a real Rust HTTP temporary vault: managed capture, state
picker (list/detail trigger and keyboard), priority/scheduled/deadline/effort
fields, edit title, same-file move to project, complete, reopen, duplicate,
delete confirmation, delete undo/redo, full chain undo/redo, stale second tab
via BroadcastChannel with preserved draft and explicit Reload/reapply, raw
stale revision preview refusal and fallback snapshot read-only zero-write
checks, asserting exact bytes and revisions at every stage. Node coverage in
`web-complete.test.js` also exercises detail/Peek state triggers and `s`
pickers, pending/stale/uncertain/disabled workflow changes, wrong-target
Peek/detail isolation, detail/Peek structure-picker stale focus and `m p` from
Peek; `web-drafts.test.js` covers malformed/missing/other-vault
BroadcastChannel markers and marker contents, `web-fields.test.js`/
`web-bulk.test.js`/`web-structure.test.js` cover the expanded pending-write
gates, `web-capture.test.js` covers composer banner clearing on undo/redo/
reload, and `web-tree.test.js` covers nearest-neighbor selection after detail
deletion. `cargo test -p exponential-daemon
--test web_s1 --locked` drives the S1 shell routes, assets and paged RPC
sequence (capabilities, built-in/custom-workflow views, pagination, detail/key
ambiguity, search, diagnostics, stale cursor) against a temporary vault and
asserts zero bytes changed.

Key-engine checks also run with `node --check` on
`crates/daemon/web/commands.js`, `keys.js`, `palette.js`, `help.js` and
`remap.js`, and `node --test` on `crates/daemon/web/vim.test.js`,
`crates/daemon/web/web-keys.test.js` and `crates/daemon/web/remap.test.js`.
They cover key modes, sequences, counts, remap conflicts, IME suppression,
palette, help, disabled reasons and focus restoration with a minimal DOM/fetch
harness. The shortcut editor adds device-local vault-keyed remap persistence
and legacy migrations, per-context conflict diagnostics and resolution, command
search over generated help, validated JSON import/export with a preview dialog
and focus-trapped keyboard confirmation/picker dialogs; see
[`docs/web-keymap.md`](../../docs/web-keymap.md). Clipboard denial and
unavailable-API selection fallback are covered by
`crates/daemon/web/web-clipboard.test.js`; the opt-in served-build
`crates/daemon/web/browser_verify.mjs` run on headless Chrome records the
canonical key map, clipboard allow/deny, synthetic composition, multi-tab
stale, zoom/reflow and reserved-conflict results in
[`docs/web-browser-verification.md`](../../docs/web-browser-verification.md).
`crates/daemon/web/keyboard_browser.mjs` drives the served release build with
`Input.dispatchKeyEvent` only (no pointer events) through keyboard-only
capture, find, title edit, same-file move, complete/reopen, undo/redo, detail
focus restoration, stale conflict reload/retry and shared-command RPC sequence
checks against a temporary vault and `0700` coordination directory; see
[`docs/web-keyboard-verification.md`](../../docs/web-keyboard-verification.md).
Real macOS VoiceOver, native OS IME, physical keyboards, native browser-menu
accelerator interception, native permission-prompt UI, native file pickers and
Safari/Gecko/Linux/Windows/mobile engines remain unverified platform checks.
Shared command feedback checks run with `node --check` on
`crates/daemon/web/dispatcher.js` and `node --test` on
`crates/daemon/web/dispatcher.test.js` and `crates/daemon/web/web-feedback.test.js`;
they cover preview-first title submit, delayed pending/`Saving…` feedback,
duplicate-submit suppression, refresh-gated confirmation, two-tab stale
conflicts and lost-reply uncertainty without automatic replay; see
[`docs/web-feedback.md`](../../docs/web-feedback.md). Session history checks run
with `node --check crates/daemon/web/history.js` and `node --test
crates/daemon/web/history.test.js crates/daemon/web/web-history.test.js`;
they cover session entry metadata/caps/eviction warnings, multi-step undo/redo,
two-tab history, external-edit and multi-file refusal, read-only/capability
gating, paged and fallback refresh, Windows/Linux `Ctrl+Y`, editable/IME guards
and the topbar Undo/Redo status; see
[`docs/web-history.md`](../../docs/web-history.md). Complete/reopen checks run
with `node --test crates/daemon/web/web-complete.test.js` and the Rust HTTP
test `browser_complete_reopen_custom_workflow_preserves_exact_bytes_and_reports_detail_metadata`;
see [`docs/web-completion.md`](../../docs/web-completion.md).

`WebServer` is also embeddable. `WebToken::generate()` creates a fresh
operating-system-random credential for each server instance, independent of
the TCP credential. The embedding application must transfer it to the user
over a trusted local channel and keep it out of logs and the vault. Each API
request requires that token in a bearer authorization header, an exact Origin
matching the server's numeric loopback address and port, and JSON content.
All requests require the exact Host, including the port. No CORS access is
granted. A query string on `/api` is refused with HTTP 400, so bearer tokens are
never accepted from URLs. The optional `--open` helper passes the token only in
the shell's initial `/?token=...` navigation URL per
[ADR 0017](../../docs/adr/0017-local-web-launch-token.md); the shell strips it
and verifies removal before auto-connect or any API request, fails closed if
stripping fails, and the asset responses carry `Referrer-Policy: no-referrer`,
`Cache-Control: no-store` and the strict CSP. The launch URL is a local secret
with residual exposure in the initial navigation, browser session/restore
internals and opener process arguments. Rejected requests discard at most
65,536 bytes plus one additional incoming frame, for at most 100 ms, before
the connection closes, avoiding reset races on strict TCP stacks without
holding connections for unbounded or trickling bodies.
Registered methods have the same authority as on TCP: only register handlers
that the browser should be allowed to invoke. The body limit is 65,536 bytes,
with a ten-second body-read timeout. HTTP/1 request headers have a five-second
read timeout applied to every request header read, including waiting for the
next request on an idle keep-alive connection, so idle keep-alive connections
close after five seconds. The server accepts at most 64 connections by default.
`WebServerConfig` and `WebServer::bind_with_config` adjust the connection cap,
header timeout and graceful-shutdown bound; use `WebServer::bind` for the
defaults. Server shutdown grants connections and handlers one shared
graceful-shutdown deadline; remaining tasks are aborted at the deadline and
runtime teardown uses only the time left. A blocking handler that exceeds that
deadline is detached and may finish in the background. Request dispatch runs
off the async runtime so blocking vault I/O does not stall static assets,
timers or other connections. Do not expose this service through a proxy or to
untrusted local users.

The HTTP API accepts one JSON-RPC 2.0 request or batch per `POST /api`; notifications
return HTTP 204. JSON responses, notifications and error statuses carry
`Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. Authentication
is per request, so `auth.authenticate` is not available over HTTP. Error
envelopes and method registration otherwise match the TCP protocol below.
Assets (`/`, `/app.js`, `/app.css`, `/boot.js`, `/pwa-policy.js`, `/sw.js`,
`/asset-version.json`, `/manifest.webmanifest`, `/SOLID-LICENSE.txt`, `/icons/`,
`/favicon.ico` and the local fonts and notices) are bundled in the daemon
binary. `/app.js` is built from `web/browser.mjs` and the local JavaScript
modules by the pinned Vite/SolidJS toolchain into Cargo `OUT_DIR`; the test-only
`client.cjs`/`visual.js` builds are never served.

`VaultViews::open(vault, editing)` registers `vault.snapshot` plus the bounded
read methods `system.capabilities`, `vault.files`, `view.query`, `node.detail`,
`search.query` and `diagnostics.list` for embedded services. `vault.files` is
the bounded destination-metadata index (per-file path, revision,
`capture_state`, `active_states`, `terminal_states`, `workflow_supported`, plus
`snapshot_revision` and `today`) capped at 4,096 files and 512 KiB; it never
returns nodes, views or file bodies, and over-limit requests fail with
`-32008`. Snapshot, view and node-detail file records always include
`capture_state` (nullable), `active_states` and `terminal_states` (each possibly
empty) and `workflow_supported` so custom or unsupported empty workflows are
explicit. Every read call
is authoritative: it enumerates the Org files, reads their bytes and computes
their content revisions before consulting the per-`VaultViews` derived read
cache. Unchanged vaults reuse the cached parsed outline, in-memory SQLite/FTS
index, node lookup maps and diagnostics without re-indexing; content edits
(including same-size edits with restored mtimes), additions, deletions,
renames and separate vault instances all invalidate the derived snapshot; the
next read rebuilds and replaces the cached entry for later reads.
`today` is never baked into the cached index: a different local date computes a
fresh `snapshot_revision` and query result. The cache holds one snapshot per
`VaultViews`, at most 4,096 files, 32 MiB of source bytes and 8 date-specific
revision tokens; larger vaults are read without caching. Call
`invalidate_read_cache()` to drop the entry eagerly on watcher invalidation or
overflow; correctness does not depend on the watcher because every request
revalidates the file bytes. Reads use `Arc`/`Mutex`-protected snapshots and
serialized SQLite access, return the built-in view results, node metadata and
each file's complete revision, and never write vault or coordination files.
Pass `today` (`YYYY-MM-DD`) for deterministic relative-date queries, and
`known_revision` equal to the previous `snapshot_revision` for a cheap
`{"unchanged": true, ...}` check. If the files or local date changed, it
returns a fresh snapshot with a different `snapshot_revision`; clients must
present old data as stale rather than current. Invalid dates return `-32602`;
unreadable, non-UTF-8 or unavailable vault state returns `-32006`.
`VaultViews` is read-only; register `VaultMutations` separately when edits are
needed and pass `editing` true only when that method is actually registered.
Add `with_coordination_dir(PATH)` (as the example does with `--lock-dir`) to
let `diagnostics.list` report retained move journals without creating or
locking any coordination files.

### Web read methods

All read methods use the same loopback HTTP boundary, bearer token, exact
`Host`/`Origin`, JSON content type, no-store responses and 65,536-byte request /
1,048,576-byte response bounds as the rest of the web service. They never
write vault or coordination files. Parameters reject unknown fields with
`-32602`; invalid queries include `error.data.start`/`end` byte spans. New
structured codes are `-32009` node not found, `-32010` ambiguous node ID or
key, `-32011` read-only operation refused (reserved for mutation clients),
`-32012` unsupported Org syntax (read paths report syntax in diagnostics
instead), and `-32013` query too large. Pagination cursors use `-32005` when
the snapshot revision or query changed, or `-32602` when malformed. Cursors
are validated before the `known_revision` short-circuit, so a malformed cursor
still returns `-32602` even when `known_revision` matches.

- **`system.capabilities`** — no parameters (or empty object/array). Returns
  `protocol_version` (`1`), content-derived `asset_version`, stable
  `vault_id`, `vault` label, flags `editing`, `previews`, `undo`,
  `notifications`, `search`, `changeFeed`, the sorted `methods` currently
  registered (including methods registered after `VaultViews`), and `limits`
  (`request_bytes`, `response_bytes`, `batch_requests`, `view_page_default`,
  `view_page_max`, `search_page_default`, `search_page_max`,
  `search_total_max`, `search_query_bytes`, `query_bytes`, `query_depth`,
  `detail_items_max`, `detail_text_chars`, `batch_items`, `body_bytes`,
  `preview_bytes`, `history_entries`, `history_bytes`). Flags reflect live
  registered methods; `editing` requires `mutations.retry_scope` plus a
  registered mutation method (`node.edit_title`, `inbox.capture` or
  `node.create`). Mutation limits are exposed through this registered handler
  as well as the fallback registry handler.
- **`vault.files`** — optional `today` (`YYYY-MM-DD`); no other parameters.
  Returns `vault`, `snapshot_revision`, `today` and sorted `files` metadata
  (`path`, `revision`, `capture_state`, `active_states`, `terminal_states`,
  `workflow_supported`) without nodes, views or file bodies. Bounded to 4,096
  files and 512 KiB, rejecting larger metadata responses with `-32008`.
- **`view.query`** — parameters: exactly one of `view` (built-in view id) or
  `query` (shared canonical query string, ≤ 8,192 bytes, nesting ≤ 16);
  optional `group` (`kind`, `state`, `priority`, `none`), `sort` (`title`,
  `state`, `priority`, `deadline` with optional `+`/`-` prefix), `direction`
  (`asc`/`desc`), `layout` (`board`, evaluating ad-hoc queries with the shared
  Board columns), `today`, `known_revision`, `limit` (`1..=200`, default 50),
  and either `offset` or opaque `cursor`. Returns canonical `query`, `today`,
  `known_revision`/`snapshot_revision`, `total`, `offset`, `limit`,
  `returned`, `has_more`, `next_cursor`, `grouped`, flat `nodes` or `groups`
  (`label`, `total`, page `nodes`), and `files` with full revisions for files
  containing returned nodes. Board-layout responses instead include
  vault-wide file workflow metadata (including empty files and zero-result
  filters) so custom declared columns survive filtering. Node summaries include
  metadata only, never file bodies. Named views and ad-hoc queries use the shared index/query engine and
  match `vault.snapshot` and `exp query` membership/order; grouped pages keep
  full group totals and emit empty named groups on the first page. A matching
  `known_revision` returns `{"unchanged": true, ...}`.
- **`node.detail`** — parameters: exactly one of `id` or `key` (trimmed,
  non-empty, ≤ 256 bytes, no control characters). Returns `node` summary,
  `file` (`path`, full `revision`), `location`, `span`
  (`byte_start`/`byte_end` and `subtree_byte_end`), `body` byte/line span plus
  editable LF-normalized `text`, `editable` and a disabled `reason` when the
  shared body command cannot edit that section (file-level nodes omit text),
  effective `tags`, `local_tags` and `inherited_tags` (`tag` plus origin
  `source`), `properties` with line/value spans, `planning`, `checklists` with
  span and `offset` for `node.toggle_checklist`, `relations` (`outgoing` and
  `incoming` with resolution `resolved`/`missing`/`ambiguous` and target
  summaries), sorted `activity` evidence (`state_log`, `clock`, `closed`) with
  `activity_recorded`, file `workflow` (`supported`, `declaration`, `active`,
  `terminal`), `lifecycle` (`habit`, `repeating`), direct `children` summaries
  and `open_subtasks` count, file `diagnostics`, and `truncated`. Duplicate IDs or
  keys return `-32010` with every `path:line` location in `error.data.matches`;
  missing nodes return `-32009`. Every detail list (properties, planning,
  checklists, relations, targets, diagnostics, tags, activity) caps at 200
  items and every detail string (node summary fields, property names/values,
  relation ids/descriptions/source fields, diagnostics, activity, tags and
  labels) caps at 4,096 characters; any truncation sets `truncated: true`.
- **`search.query`** — parameters: `query` (shared query string free terms /
  quoted phrases / filter clauses, ≤ 1,024 bytes and ≤ 64 terms), optional
  `scope` (`vault`, kind singular or plural, `path:RELATIVE_PREFIX`,
  `view:BUILTIN_ID`), `filters` (additional shared query string merged with
  `query`, also ≤ 1,024 bytes; `query` plus `filters` together are limited to
  1,024 bytes, and overages return `-32013` with `error.data.field`; group
  clauses are rejected),
  `sort` (`relevance` default, or `title`/`state`/`priority`/`deadline` with
  optional `+`/`-` prefix), `direction` (`asc`/`desc`, only with a field
  sort), optional `archived` (boolean), `today`, `known_revision`, `limit`
  (`1..=50`, default 50), and either `offset` or opaque `cursor`. Top-level
  `archived:true`/`archived:false` clauses in `query` or `filters` govern when
  the `archived` parameter is omitted; conflicting `archived` parameter and
  clause values return `-32602`, and an omitted parameter with no clause
  defaults to `false`. Exact ID/key hits bypass the default archived toggle,
  but an explicit `archived:false` filter clause can still exclude them. The
  response `archived` field reports the effective setting. Returns canonical
  `query`, `scope`, `archived`, `sort`, `direction`, `today`, revisions,
  touched `files`,
  `total` (capped at 500 with `truncated: true`), paging fields and `hits`.
  Hits carry node summaries plus `exact` (`id`/`key`/null), `ambiguous`,
  `matched_fields`, and `snippets` with raw text and safe UTF-8 byte highlight
  `ranges` (`start`/`end`, never HTML). Relevance orders exact identity hits
  first, then state bands `NEXT`/`ACTIVE`/`TODO`, `INBOX`, `WAITING`,
  `SOMEDAY`/custom non-terminal, terminal/unstated, archived last; FTS rank
  (bm25) then deterministic node ref order within bands. Field sorts reuse the
  shared query engine. A blank `query` with active filter clauses (from
  `filters`, `scope` kind/view or filter syntax in `query`) evaluates that
  filtered/sorted set through the shared query engine with empty highlight
  ranges; only a query with neither text nor filter clauses returns no hits.
- **`diagnostics.list`** — no parameters (or empty object/array). Returns
  `vault`, `coordination_checked`, `count` and `diagnostics`
  (`kind`, `scope`, `path`, `line`, `byte_start`, `byte_end`, `message`,
  `guidance`). Vault kinds cover `git_conflict_marker`,
  `syncthing_conflict_copy`, `duplicate_id`, `duplicate_key`,
  `unsupported_schema`, `unsupported_workflow`, `malformed_org`,
  `invalid_utf8`, `unreadable`, `unreadable_directory`, `unreadable_entry` and
  `invalid_utf8_path`. Coordination kinds cover `pending_move_journal`,
  `malformed_coordination` and `unreadable_coordination` for
  `move.journal`/`move.journal.staging` when a coordination directory is
  configured. Unreadable files/directories/entries and non-UTF-8 files or
  names become diagnostics rather than failing the whole scan (a missing or
  non-directory vault root still returns `-32006`); non-Org Syncthing copies
  are named without reading them. Guidance is read-only recovery advice;
  nothing is resolved or deleted.

## Local JSON-RPC protocol

The daemon crate provides an embeddable loopback TCP server, not a standalone
daemon executable. The embedding application supplies the address, authentication
token and method registry. There is currently no standard token provisioning or
service discovery mechanism; keep tokens outside the vault.

## Version and transport

Requests and responses use JSON-RPC **2.0**: every request must include
`"jsonrpc":"2.0"`. This is the only supported JSON-RPC message version. The
`VaultViews` web `system.capabilities` handler reports application
`protocol_version` (`1`) and the live registered `methods` (the base registry
fallback reports `protocol` `"2.0"` and its registered methods); there is no
version-negotiation method.

Connect to the configured IPv4 or IPv6 loopback address. Send one UTF-8 JSON
object or batch array per line, terminated by LF or CRLF; responses are UTF-8 JSON values
terminated by LF. The default request limit is 65,536 bytes, excluding the
line ending; the embedding application can configure it. An oversized frame
receives an error with a null ID and the connection closes. HTTP requests are
not supported. Default read and write timeouts are 30 and 10 seconds, and the
default connection limit is 64; these are also configurable.

An object may contain only `jsonrpc`, `method`, `params` and `id`. The method
must be a nonempty string, `params` must be an object or array when present,
and `id` must be a string, number or null.
A valid request without an `id` is a notification: it is executed but receives
no response, including on method or authentication errors. Malformed requests
receive an error even if they omit an ID. Use an ID for authentication so the
client can confirm success.

A batch contains 1–64 requests, subject to the same frame limit. Empty or
larger batches are rejected before any item executes. Items execute in order,
including authentication, and responses are returned in order as one array;
notifications have no response. A batch of only notifications has no response.
Each item succeeds or fails independently: batches are not transactions, do not
roll back earlier results, and have no batch-level retry key. Individual methods
may define their own retry contract.
Each response line is limited to 1,048,576 bytes, excluding LF. If a result
does not fit, its response is replaced by error `-32008` with the same ID;
the request may already have executed. Do not retry mutations blindly. If even
the minimum error responses cannot fit, the whole batch is rejected before
execution with `-32008` and a null ID. Handler allocations are outside this
limit; built-in change polls separately cap each returned page to three events.
This layer does not bound handler CPU, memory, or execution time. It executes
every authorized batch item and notification in order, even when a response is
replaced by `-32008`; it does not skip work to fit the response budget.

## HTTP adapter

The optional `WebServer` uses the same JSON-RPC validation, ordered batches,
notifications, and 1,048,576-byte response limit as TCP. Its request body limit
is fixed at 65,536 bytes; a 65,536-byte body is accepted, an oversized body
returns HTTP 413 as soon as a frame crosses the limit without waiting for the
rest of the upload, and a body timeout returns HTTP 408, without a JSON-RPC
envelope. Requests to `/api` with a query string return HTTP 400, malformed
Content-Type returns HTTP 415, and rejected bodies are discarded only within
the bounded rejection limit and timeout before closing. The oversized 413 path
reads up to the 65,536-byte body limit, then performs one bounded drain of at
most another 65,536 bytes plus one incoming frame for up to 100 ms before
closing.
HTTP uses a per-server bearer token and exact same-origin checks instead of
`auth.authenticate`; that method returns `-32601` on HTTP requests. Oversized
JSON-RPC responses use `-32008` with the original request ID, as on TCP.

## Authentication and built-in methods

Each connection starts unauthenticated. Call `auth.authenticate` with an object
containing only `token` before calling other methods. A successful response
authenticates that connection; reconnecting requires authentication again.
Unauthenticated calls to other methods return an authorization error.

The following exchange uses a placeholder token, one JSON object per line:

```json
{"jsonrpc":"2.0","method":"auth.authenticate","params":{"token":"example-token"},"id":1}
{"jsonrpc":"2.0","result":{"authenticated":true},"id":1}
{"jsonrpc":"2.0","method":"system.ping","id":2}
{"jsonrpc":"2.0","result":{"status":"ok"},"id":2}
{"jsonrpc":"2.0","method":"system.commands","id":3}
{"jsonrpc":"2.0","result":{"commands":["node.create","node.set_workflow_state","node.set_parent","node.set_rank","relationship.add","node.edit_title","node.archive","node.delete"]},"id":3}
```

`system.ping` and `system.commands` accept omitted parameters, an empty object
or an empty array. They are present when the embedding application uses
`MethodRegistry::with_builtins()`. `system.commands` lists the shared domain
command names, not the registered RPC methods or their parameter schemas.
Those names are not automatically callable over RPC. An embedding application
may register additional methods; `system.capabilities` reports the live
registered `methods` list, including methods added after `VaultViews`
registration. For domain command schemas, see `exp schema` and the
[CLI reference](../cli/README.md).

## Optional change feed

An embedder can register a `ChangeFeed`; it is not registered by default and
does not connect to a vault automatically. The constructor's stream label is
combined with a random per-instance nonce, so a cursor from a prior process
is rejected after restart even when the caller reuses the label, barring a
nonce collision. Labels must be 1–95 UTF-8 bytes. Actors are supplied by the
embedder as attribution labels, not authenticated identities.

`changes.subscribe` accepts no parameters and returns the current position, for
example `{"stream":"...","cursor":3}`. Poll with `changes.poll` and that object
as parameters. The response has the same fields plus `events`, each containing
`sequence`, `actor` and `change`, and `has_more`. Each poll returns at most three
events; continue from its returned cursor while `has_more` is true. The feed
retains the latest 128 changes, each at most 4,096 encoded bytes.
Pass only `{"stream":"...","cursor":3}` as the next poll's `params`; do not
reuse the whole response, because `events` and `has_more` are response-only.
Error `-32005` means the cursor is too old, ahead, or from another feed instance:
subscribe again, rescan authoritative state, then poll for changes during the
scan; repeat if the cursor expires. Subscriptions are polling
cursors, not server-pushed notifications or durable history. The embedder must
coordinate its snapshot and subscription to avoid missing concurrent changes.

`VaultChanges` connects a `VaultWatcher` and index to a feed. The embedder must
run an initial `force_reconcile`, then keep calling `wait_and_reconcile` and
force a full reconcile after suspected missed events. Successful reconciliation
with changes publishes `{"kind":"vault.invalidated"}` with actor `filesystem`;
this identifies the observation source, not who edited the file. Clients must
refresh authoritative state rather than treating it as a per-file change log.
Failed reconciliation also publishes an invalidation and returns the error.
Notification failures are returned separately; the owner must stop relying on
the feed and arrange client resynchronization. This adapter does not run a
background watcher or publish changes made outside its reconciliation calls.

## Optional retry-keyed title editing and command surface

On macOS, an embedder can open `VaultMutations` with an existing canonicalizable
vault directory, a private coordination directory outside the vault (`0700`,
without shared ACLs), and the same `ChangeFeed` used by its readers. `open`
rejects group- or world-accessible mode bits on the directory and ledger
(`0700` and `0600` recommended), requires a regular ledger file, and holds an
exclusive advisory lock on the coordination directory for the ledger's
lifetime; the embedder must still exclude shared ACLs. `open` validates the
canonicalized vault and coordination paths for containment, privacy and ledger
identity and keeps the canonical coordination directory as the operational
writer identity for locks, write journals, transactions and recovery across
working-directory changes. It separately captures an absolute, unresolved
supplied coordination path for move-journal ancestor syncing, so move
publication and history replay sync chained-symlink ancestors as required by
ADR 0011 without letting later cwd changes redirect the gate or journals. Use the same coordination
directory as other cooperating writers. Every mutating call from TCP or HTTP
acquires the shared writer gate before reading or planning and holds it through
its writes, journal publication and history update: title edits, validated
commands, the complete `batch.apply` item sequence and `history.undo`/`redo`
serialize as whole operations. Under that guard every new attempt's recovery
and pending-move checks run before snapshot planning, node resolution or no-op
shortcuts; a retained move journal blocks even unchanged commands with
`-32003`, while an already finished retry key still replays its recorded
receipt. Direct `exp` CLI mutations and move-journal commands use the same
gate, so concurrent CLI and service writes either complete in order or fail
with `-32003`/exit code 5 without overwriting each other. The default registry
and browser preview without `--lock-dir` do not install mutations. On macOS,
`--lock-dir` registers these RPC methods; the bundled workspace calls
`command.preview`, `node.edit_title`, `node.promote_subtree`,
`node.demote_subtree`, `node.reorder_subtree`, `node.set_parent` and
`history.undo`/`history.redo` when capabilities advertise editing and the
corresponding methods (and undo), including paged selection preview and
`batch.apply` for bulk field/state/archive/delete actions (VIEW-4; see
`docs/web-bulk.md`), while the remaining single-item field/delete command
methods and other mutations stay API-only until later web tickets (WEB-14).
The service also registers previews, batch apply and
process-local undo described below; the retry ledger is not an undo store or a
second vault replica.

After authentication, call `mutations.retry_scope` without parameters. Retain
the returned `retry_scope` together with a fresh, unique `retry_key` and your
request. `node.edit_title` also requires the exact Org `id`, the full file
revision (from `exp conflict-sources FILE FILE` or `exponential_org::read_revision`), and the new
`title`. `actor_label` is optional and self-reported. Use a request ID so you
can observe the result. For example, with the scope and revision filled in:

```json
{"jsonrpc":"2.0","method":"mutations.retry_scope","id":10}
{"jsonrpc":"2.0","method":"node.edit_title","params":{"retry_scope":"<scope>","retry_key":"<unique key>","id":"<Org ID>","expected_revision":"<full revision>","title":"Publish notes","actor_label":"agent-1"},"id":11}
```

The key and actor label must be nonblank, free of control characters, and at
most 128 UTF-8 bytes. The ID, revision and title are limited to 256, 96 and
4,096 UTF-8 bytes respectively; IDs and titles must be trimmed and free of
control characters, and the revision must be the full revision token. A
successful result contains `path` (relative to the vault), `id`, `revision`,
`changed`, `files` (the standard before/after revision entry),
`actor` (`shared-rpc-credential`) and `actor_label`, plus `undo_token` when
the change was recorded in process-local history. The shared
credential proves authorization, not who made the request. A real change
publishes a `vault.invalidated` event with the same attribution; a no-op or
receipt replay does not. A watcher can separately publish a filesystem
invalidation for the same edit.

On disconnect or `-32008`, retry with the **original** scope, key and parameters
(the JSON-RPC ID may change). An identical retry returns the prior terminal
result or error, even after restart or subsequent external edits, or `-32007`
if the original outcome cannot be confirmed. A running attempt can also return
`-32007` before it finishes. If uncertainty persists, inspect and reconcile the
vault before deciding whether to submit a **new** operation. Never change the
scope or key just to retry. A different request with the same key or a request
from a replaced ledger's scope returns `-32004`. Parameter and authentication
errors that occur before key reservation do not consume a key.

Keep the ledger (`rpc-retries.sqlite` and any SQLite side files) private,
local and out of replication. The daemon holds an exclusive advisory lock on
the coordination directory for the ledger's lifetime. Opening the ledger fails
while another daemon owns that lock. The ledger retains request data and
receipts without automatic eviction. Do not modify or restore an older copy of
the ledger.

A missing ledger starts a new scope only when no SQLite side files remain. The
new ledger rejects requests from the old scope. If the main file is missing and
a journal, WAL or shared memory file remains, startup fails and leaves the
remaining files untouched for investigation. The write relies on local
filesystems honoring sync and on vault and coordination directory paths
remaining stable. Non-cooperating saves can still race the final revision
check; a receipt is not a lock or a fresh read.

The same coordination directory also holds the private `write.journal` for
multi-file undo/redo writes; keep it with the writer locks and retry ledger,
outside synced vaults. Pending write journals are rolled forward on service open
or the next coordinated write (service or direct CLI) when files match their
recorded before/after images; unexpected content retains the journal and blocks
writes with `-32003` or CLI exit code 5. Do not copy back or delete an
unresolved journal.

## Validated commands, preview, batch and history

`VaultMutations::register` installs the command surface on macOS. The shared
`exponential-commands` crate owns command specification validation, planning,
exact preview hunks, execution and batch primitives; the same crate backs the
offline `exp preview`, `exp apply`, `exp batch`, `exp undo` and `exp redo`
commands. Every method requires authentication on TCP or the per-instance
bearer token on HTTP. The
base registry also answers `system.capabilities` with no parameters, reporting
`protocol` (`"2.0"`), flags (`editing`, `previews`, `undo`, `notifications`,
`search`, `changeFeed`), registered `methods` and basic limits; the `VaultViews`
handler instead reports `protocol_version` (`1`), `asset_version`, `vault_id`, `vault` and
the fuller limits described under Web read methods. Flags are derived from the
registered methods, so a read-only registry reports editing, previews and undo
as false. Methods not registered by the embedder return `-32601`.

`command.preview` and validated commands share a per-`VaultMutations` bounded
planning snapshot cache from `exponential-commands` (also available directly as
`SnapshotCache`). Every request still enumerates the vault, reads and hashes
the file bytes and compares content revisions before reusing cached parsed
node records; content edits (including same-size edits with restored mtimes),
additions, deletions, renames and separate vaults rebuild the entry, and vaults
over 4,096 files or 32 MiB of source bytes read uncached. Preview never writes;
successful single-file command writes refresh the cached entry from the exact
written bytes/revisions, cross-file moves and failed writes drop it, and title
edits invalidate it. Call `invalidate_command_cache()` to drop the entry eagerly
on watcher invalidation; correctness does not depend on the watcher because
every request revalidates the file bytes.

Command methods share the same validation and Org span edits as the CLI where
the CLI has an equivalent operation. `node.edit_title` keeps its existing
parameters and response fields and also returns the standard `files` entry and
`undo_token` when recorded in history. The other command methods accept an
object with:

- `retry_scope` and a fresh `retry_key`, plus optional `actor_label`, using the
  same validation, ledger reservation and uncertain-outcome rules as
  `node.edit_title`. Invalid parameters are rejected before a key is consumed.
- `expected_revisions`: an object mapping each affected vault-relative Org path
  to the exact full file revision (for example
  `{"tasks.org": "<sha256-hex> (128 bytes)"}`). It must name exactly the
  affected file set (one file, or both files for a cross-file move).
- A target and command fields: `node.create` (`path`, `state`, `title`,
  optional canonical UUIDv7 `id`, optional `priority` `high` | `medium` |
  `low`, optional `placement` `end_of_file` | `after` | `before` |
  `last_child` defaulting to `end_of_file`, and required same-file
  `anchor_id` for `after`/`before`/`last_child`), `inbox.capture` (`path`,
  `title`),
  `node.set_workflow_state` (`id`, `state`), `node.complete` / `node.reopen`
  (`id`, optional `state`, required local `completed_at` in `YYYY-MM-DD HH:MM`
  form), `node.set_rank` (`id`, `rank`),
  `node.set_parent` (`id`, `parent`), `node.promote_subtree` /
  `node.demote_subtree` (`id`), `node.reorder_subtree` (`id`, exactly one of
  `before` or `after` sibling ID), `node.set_priority` (`id`, `high` |
  `medium` | `low`), `node.set_tags` (`id`, `tags`), `node.set_scheduled` /
  `node.set_deadline` (`id`, `timestamp`), `node.set_effort` (`id`, `H:MM`),
  `node.set_energy` (`id`, `low` | `medium` | `high`), `node.set_property`
  (`id`, `name`, `value`), `node.edit_body` (`id`, `body`),
  `node.toggle_checklist` (`id`, `offset` line start byte, optional `state`
  `unchecked` | `partial` | `checked`), `relationship.add` /
  `relationship.remove` (`id`, `kind` `depends_on` | `related_to` |
  `duplicate_of` | `contributes_to` | `part_of`, `target`), `node.archive`,
  `node.unarchive` and `node.delete` (`id`); `node.delete_subtree` (`id` plus
  `expected_revisions` naming the target file) removes the selected subtree
  after validating structure and unique IDs and previews `deleted_count`,
  `deleted_ids`, bounded `deleted_titles`/`titles_truncated`, `has_children`,
  `risky`, `large` and `requires_confirmation`; `node.duplicate_subtree`
  (`id`, optional `placement` `after` | `before` | `last_child` defaulting to
  `after`, optional same-file `anchor_id` and `expected_revisions`) copies the
  subtree with a fresh canonical UUIDv7 `ID` for every copied headline,
  rewrites internal `id:` links on active lines including property/logbook
  drawers while preserving literal blocks/comments, refuses external/
  unresolved id links, duplicate or cross-file descendant IDs, additive/mixed
  `ID+` properties and cross-file anchors, and reports `new_id`, `new_ids`,
  `copied_count`, `placement` and `anchor_id`.

`node.create` and `inbox.capture` use the shared Org append rules: fresh managed
IDs are UUIDv7, created tasks carry `EXP_TYPE: task` and insert optional
`[#A]`/`[#B]`/`[#C]` priority, a duplicate managed ID conflicts with the
existing `path:line`, and a repeated identical top-level capture returns
`changed: false`. `node.create` placement inserts the same validated task block
at end of file (`end_of_file`, the default and file-node fallback), after the
anchored headline subtree at the same level (`after`), before the anchored
headline at the same level (`before`), or as the anchored headline's last child
one level deeper (`last_child`), preserving all surrounding bytes, body
indentation and the file's CRLF/LF style; the anchor must be a unique headline
in `path`, unsupported/malformed files and undeclared or terminal states refuse
without writes, and results report `placement` (plus `anchor_id` when anchored).
The shared `exp preview`/`exp apply`/`exp batch` commands accept the same
placement fields; legacy `exp create-task` remains a top-level managed append.
Snapshot/view file records expose
`capture_state`, `active_states` and `terminal_states` for destination previews
and board column validation. `node.set_tags` edits local
headline tags only and refuses adding `ARCHIVE` to a node with children like
`node.archive`. Completing, reopening and `node.set_workflow_state` share the
core workflow transition policy with the CLI: invalid, duplicate or additive
`EXP_TYPE` properties are rejected, declared workflow polarity/ambiguity rules
apply, and transitions into a terminal state or reopen transitions reject
habit and repeating tasks consistently. Ordinary `node.complete` writes the
terminal keyword, adds one `CLOSED: [YYYY-MM-DD Day HH:MM]` when absent and
prepends one `LOGBOOK` state entry at the supplied `completed_at`;
`node.reopen` removes `CLOSED` and prepends its `LOGBOOK` state entry while
preserving existing entries and unrelated bytes. `node.set_parent` refiles within one
file through shared span edits; moving between files uses the metadata-guarded
journaled move and returns `journal_retained: true`. Both paths validate the
shared parent graph (including cross-file `EXP_PARENT` ancestry) before writing
and refuse cycles without changing bytes or creating a journal.
`node.promote_subtree` and `node.demote_subtree` shift every headline in the
target subtree one level up or down using the shared Org span edits and refuse
level-1 promotion without writing. `node.reorder_subtree` moves one subtree
before or after a same-parent sibling in the same file, preserves every byte
outside the moved subtree span, is a no-op when already adjacent, and refuses
self, descendant, non-sibling or cross-file anchors before writing; all three
commands record one history entry, return `id`, `files` and `undo_token` where
changed, and work through `command.preview`, `batch.apply`, `exp preview` and
`exp apply` with the same stale-revision refusal. `node.archive`,
`node.unarchive` and `node.delete` change only the target subtree's spans and
refuse nodes with children; archive uses the local `ARCHIVE` tag.
`node.delete_subtree` removes the selected subtree only after validating
structure, unique vault IDs and the exact revision; `node.duplicate_subtree`
copies a subtree at a same-file placement with fresh UUIDv7 IDs for every copied
node, rewrites internal `id:` links, and refuses external links, duplicate IDs
or placement that would change inherited tags/energy/attachment context. Both
share preview, apply, batch and CLI parity and record exact-byte history; the
existing `node.delete` leaf-only semantics are unchanged.
`relationship.add` and `relationship.remove` preserve file line endings and
EOF termination symmetrically, including files without a final newline;
dependency additions validate cycle reachability from the candidate target back
to its source over the evolving vault dependency adjacency, so real cycles are
refused without writes while unrelated duplicate IDs, self-edges or invalid
graphs elsewhere in the vault do not block an unrelated valid edge.
`node.edit_body` replaces the description body only when the existing body has
no drawers, blocks, comments, links or relationships; it preserves headline,
planning, property, logbook, clock, link, relationship and attachment metadata,
trailing blank lines and the file's EOF newline style for LF and CRLF files,
normalizes line endings to the file's style, and validates incoming body
regions with the Org parser, rejecting structural drawers (including trailing
whitespace), blocks, comments, directives, file-local sections, headlines or
file metadata, and rechecking all section metadata before/after.
`node.set_property` rejects reserved names (`ID`, `EXP_SCHEMA`, `END`) and the
template definition marker `EXP_TEMPLATE`. It uses the same
managed-property validation as dedicated commands for `EXP_TYPE`,
`EXP_RANK`, `EXP_ENERGY` and `EFFORT`; `EXP_RANK` is 1–64 ASCII alphanumeric
bytes and `EFFORT` is `H:MM` within 16 bytes across CLI, Org edits and RPC.

Successful command results contain `changed`, `files` (each with `path`,
`before_revision`, `after_revision` and `changed`), `actor`
(`shared-rpc-credential`), `actor_label`, single-file `revision`, a
process-local `undo_token` when history was recorded, `journal_retained` when a
cross-file move was journaled, and command-specific fields such as `id`,
`state`, `title` or `rank`. Unchanged requests return `changed: false` and
write no bytes. The service re-reads authoritative files and re-checks every
expected revision under the coordination gate before writing through the
metadata-or-nothing durable writer; stale, duplicate-ID, unsupported or
coordinated-write conflicts return `-32003` with zero bytes written. There is no
optimistic write path, second vault copy or client-side policy.

`command.preview` takes `{"command": "<method>", "params": {...}}` where
`params` contains the command fields and required `expected_revisions` but no
retry envelope. It validates and plans exactly as apply does, never writes or
consumes a retry key, and returns `command`, `changed`, command fields and
`files` with the current `revision`, predicted `after_revision`, `changed` and
exact `hunks`: `before_start`, `before_end`, `after_start`, `after_end`,
`before` and `after`, where replacing each `before` byte range in order with
`after` reconstructs the new file bytes. Diff trace memory and work are bounded
before allocation (large line changes fall back to exact single-hunk byte
spans), so preview memory does not grow with edit distance; previews whose total
hunk bytes exceed 262,144 return `-32602` before cloning hunk content.
Previewing `node.create` without an explicit `id` allocates a preview UUIDv7;
pass that `id` to apply for identical bytes.

`batch.apply` takes the retry envelope and 1–64 `items`, each
`{"method": "<command method>", "params": {...}}`. All item shapes and static
validation run before the batch key is reserved. The service captures the
authoritative vault snapshot once and evaluates items in order against the
evolving in-memory file plans; an item's `expected_revisions` may match the
captured batch base revision or the evolving revision, so several bulk items
on the same file can share one base revision and apply together while writes
re-check the on-disk revision and stop on an external change. Supplied source
revisions are checked before identity resolution so a deleted or moved stale
target is reported as `-32003` with its affected path and stops remaining
items. Base-relative checklist offsets are translated through prior bounded
batch patches, while offsets supplied with the resulting evolving revision are
used directly without translation; an offset overlapping an earlier edit is
rejected as stale/ambiguous instead of toggling the wrong line. Batches mixing
a cross-file move with other items are rejected before writing because their
combined history cannot be represented by one retained move journal. This
preflight conservatively rejects any multi-item batch containing a
`node.set_parent` that names more than one expected file, whose source or
destination is already cross-file, or cannot be resolved in the initial
snapshot (including tasks created earlier in the same batch); a planned move is
also refused before execution as a relocation guard. Single-item cross-file
move batches still use the retained move journal. Items return
`results` with `index`, `method` and `status`: `applied` with `changed` and the
item `result`, `rejected` with `error`, or `skipped` after a stop. A revision
or coordinated-write conflict (`-32003`) stops remaining items (they are
reported `skipped`); non-conflict per-item errors are reported and later items
still run. The top level reports `changed`, `stopped`, `results` and one
`undo_token` covering the applied prefix; the whole batch shares one ledger
receipt so an identical retry replays the result. An uncertain write returns
`-32007` and leaves the key pending.

`history.undo` and `history.redo` accept only the retry envelope and refer to
the service's process-local history of applied actions (default cap 200 entries
and 20 MiB, oldest entries evicted, redo cleared only when an applying command
actually changes bytes). Each entry holds exact before/after bytes and
revisions per affected file. Undo requires every current file's bytes and
revision to equal the recorded after image; redo requires the before image. Any
external change is refused with `-32003` naming the changed paths and zero
bytes written. Before writing, every affected file is preflighted under the
coordination gate for exact bytes/revisions, pending journals, canonical paths
and metadata-safe writer preconditions, so a refusal (for example a metadata
change on one file) writes no other file. Multi-file undo/redo stages all
replacements, publishes a private `write.journal` with before/after images in
the coordination directory before any replacement, commits under the metadata
guard, and removes the journal only after verification; an interruption leaves
the journal for roll-forward recovery on service open or the next write, and
unexpected file content retains the journal with `-32003` instead of applying a
partial restore. Cross-file move history entries are replayed as recorded moves
through the same metadata-guarded move journal and destination-first commit
order: undo creates the inverse move journal (destination-first) and redo
recreates the forward move journal, both return `journal_retained: true`, and
each inverse or repeated move requires explicit acknowledgement before the next
history step or write. History entries mixing a cross-file move with other
files are refused for manual reconciliation. Success reports each file's
`before_revision` and `after_revision`; undo publishes `vault.invalidated`
with `"undo": true, "redo": false` and redo with `"undo": false, "redo": true`
so declarative rules do not retrigger on either replay. A post-write history
lock failure returns uncertain `-32007` and leaves the retry key pending
instead of recording a rejection after bytes changed.
History is not durable across service restarts and is not a vault backup. While
a retained cross-file move journal is pending, every write, undo and redo is
refused with `-32003`; reconcile and acknowledge the journal with the CLI
move-journal commands first.

Limits: request frames and HTTP bodies are 65,536 bytes, JSON-RPC responses
1,048,576 bytes, batches of requests 64 items, batch.apply 64 items, preview
diffs 262,144 bytes and `node.edit_body` 32 KiB. Other text fields are bounded
and validated before key reservation; ranks are 1–64 ASCII alphanumeric bytes,
effort is `H:MM` within 16 bytes, titles are at most 4,096 bytes, tags are at
most 64 unique entries, and expected revision maps name at most eight files.
`system.capabilities` exposes `batch_items`, `body_bytes`, `preview_bytes`,
`history_entries` and `history_bytes`. `-32004` means a retry scope mismatch or
a key reused for different parameters, `-32006` means vault/service state is
unavailable, `-32007` means an attempt is pending or its outcome is uncertain
(inspect the vault and never reuse the key automatically), and `-32602` means
invalid, oversized or unregistered command parameters.

This surface does not add unmanaged-node promotion `node.promote`,
`node.set_key`, `node.set_type`, `node.duplicate`, batch preview, move-journal
acknowledgement RPCs, search or device-local stores; in-file depth edits use
`node.promote_subtree`/`node.demote_subtree` and `node.reorder_subtree`. Cross-file move recovery/acknowledgement and the supported
platform guarantee (macOS metadata-safe replacement) remain those of the CLI
and `VaultMutations`; non-macOS builds do not register `VaultMutations`.

## Errors

Errors have a JSON-RPC envelope containing `error.code`, `error.message`, an
optional `error.data` and `id`. The ID is null when it cannot be determined.
For example:

```json
{"jsonrpc":"2.0","method":"system.ping","id":4}
{"jsonrpc":"2.0","error":{"code":-32001,"message":"authentication required"},"id":4}
```

| Code | Meaning |
| --- | --- |
| `-32700` | Invalid JSON or UTF-8 |
| `-32600` | Invalid request, including an unsupported version or invalid batch size |
| `-32601` | Method not found after authentication |
| `-32602` | Invalid parameters, including malformed change cursors |
| `-32001` | Authentication required or invalid token |
| `-32002` | Request frame exceeds the configured limit; connection closes |
| `-32003` | Revision, identity or coordinated-write conflict |
| `-32004` | Retry scope mismatch or key reused with different parameters |
| `-32005` | Change or pagination cursor requires resynchronization |
| `-32006` | Service state unavailable |
| `-32007` | Mutation in progress or outcome uncertain; never automatically reapply |
| `-32008` | Response limit exceeded; a request may already have executed |
| `-32009` | Node not found by ID or key |
| `-32010` | Ambiguous duplicate node ID or key; matches listed in `error.data.matches` |
| `-32011` | Read-only operation refused (reserved for mutation clients) |
| `-32012` | Unsupported Org syntax (reserved; read diagnostics report syntax findings) |
| `-32013` | Query exceeds byte or term limit |

Registered handlers may return additional structured errors. Clients should
branch on codes rather than message text.
