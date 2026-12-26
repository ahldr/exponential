# Local services

## Browser preview

Run `nix develop -c cargo run --locked -p exponential-daemon --example web --
--vault PATH` (without `--vault`, the current directory is used). Open the
printed numeric loopback URL and enter the printed web access token. The bundled
page is the S1 read-only daily workspace. On connect it performs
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
innerHTML or executable code. Press Enter in the terminal to stop it. The token is displayed in the terminal, not written to the vault or included
in the URL. Do not share it. The page keeps it in the password field until
closed or cleared; it is not saved in browser storage. Assets are bundled in the
daemon binary with a strict no-store CSP and no remote resources. The shell
loads local IBM Plex Sans/Mono WOFF2 fonts (weights 400/500/600 from
`@ibm/plex` 6.4.1, under the bundled SIL Open Font License and notice in
`/fonts/`), applies dark/light and comfortable/dense preference tokens before
first paint from device-local preferences, and exposes reusable CSP-safe DOM
primitives split by responsibility (`safe-dom`, `dates`, `signals`, `controls`,
`views`, `surfaces`, with `/dom.js` as the combined facade) for task rows, board
columns, detail/peek, pickers, command palette, toasts, banners and state
surfaces. `workspace.js` holds the pure route, query-parameter, filter, display,
focus-grouping, detail/peek, snippet-range and saved-view helpers. Row selection
uses native focusable buttons with `peek-current`/`checked`/`visual` row states;
tab strips use roving tabindex with arrow keys; the responsive sidebar drawer
manages scrim, focus trap, Escape close, focus restore and per-vault
device-local collapsed preference. In paged mode the view header wires Filter,
Display, List/Board, Search, Save view and Peek controls; the in-view filter
sends shared `view.query` requests and keeps the temporary filter in the URL;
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
under `/icons/` describe the standalone shell, and `/pwa-policy.js`, `/pwa.js`
and `/sw.js` implement registration and a static-only service worker. The
worker allowlist is exact and local: it caches only the bundled shell HTML,
JavaScript, CSS, WOFF2 fonts, manifest and icons in a cache named for the
server's content-derived `/asset-version.json` version. It never intercepts or
caches `/api`, `/asset-version.json`, `/sw.js`, vault content, search results,
preferences, drafts or auth material, never queues writes, and never creates a
second vault database. Online shell navigations use the cached versioned shell
until the user accepts the new-version Reload prompt; the new worker waits,
activates on that explicit reload, and removes old shell caches. `/sw.js` is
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
`:query`, `:reload`, `:undo`, `:redo`, `:map` and `:unmap` through the shared
parser and named commands, and invalid lines announce an inline error without
fuzzy-matching a command. The built-in Inbox task queue maps to the Triage
scope (`s` schedules, `1`/`2`/`3` triage commands, `h` snoozes, `a` archives);
a notification-Inbox view uses the separate Inbox scope (`u`, `Alt+U`, `h`
snooze and `Backspace` dismissal) with no Triage commands leaking across.
On board cards, task focus adds `h` reminder and `Shift+M` milestone actions
while `x` stays row selection; task detail and Peek use the full task scope
where `x` completes/reopens and disabled reasons are announced. Palette and
Help trap focus, make background content inert while open, and restore focus to
the active item or opener; the palette footer hint group is focusable but not
an activation target, so Enter on it never runs a command. Commands whose
pickers or mutations are not implemented yet remain visible with an explicit
disabled reason rather than writing to the vault. The key-engine API validates
JSON keymap export/import with file/context errors; its user-facing file-pick
dialog remains follow-up work. Remaps are device-local and never written to
Org. Native input, IME composition, dead keys, AltGraph and browser-reserved
chords are never intercepted as shortcuts. Cancelled dirty title edits keep a
recoverable draft in page memory for the session and announce that scope
honestly; they are not persisted to browser storage or the vault.

The S1 workspace is always read-only: no create, edit, archive, delete, drag,
undo or saved-view vault write is sent, even when the service advertises
mutation methods or a `--lock-dir` coordination directory. The capability gate
only enables read views; every mutation command stays disabled with a readable
read-only or unavailable reason. The legacy snapshot-only fallback used when a
service lacks paged reads keeps the earlier revision-checked `node.edit_title`
preview path (including `--lock-dir` title edits) for compatibility with
snapshot-only embedders; it is not used by the bundled service. The ledger and
pending move journals still apply as described below. Other mutations,
previews, undo and unmanaged nodes without IDs are not available from
the bundled S1 workspace yet (WEB-14).

The view header also exposes explicit **CSV** (`#export-csv`) and **Markdown**
(`#export-markdown`) export buttons for the displayed view or current selection,
backed by the browser-local `export.js` module and named commands
`view.exportCsv`/`view.exportMarkdown` (plus `:export csv`,
`:export markdown`/`:export md`). Each export asks for confirmation with a
warning that exports leave the protected vault, generates deterministic
UTF-8/RFC 4180 CSV with formula-prefix neutralisation or escaped inert Markdown,
and starts one explicit download. Export sends no RPC, writes no vault or
coordination bytes, never includes the token or device-local state, and bounds
rows/bytes/cell size. Columns, escaping, Markdown layout, limits and remaining
limitations are documented in [`docs/web-export.md`](../../docs/web-export.md).

The read-only conflict centre at `/conflicts` (sidebar **Conflicts**, bundled
asset `/conflicts.js`) renders `diagnostics.list` findings with path:line and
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
data and re-enables Reload. In the legacy snapshot fallback, a stale title edit
returns conflict `-32003` without overwriting the file and a disconnected save
is reported as uncertain without auto-retry.

Browser asset checks can be run with `node --check` on each script under
`crates/daemon/web/` (`app.js`, `boot.js`, `safe-dom.js`, `dates.js`,
`signals.js`, `controls.js`, `views.js`, `surfaces.js`, `conflicts.js`,
`workspace.js`, `dom.js`, `export.js`, `pwa-policy.js`, `pwa.js`, `sw.js`) and
`node --test` on `crates/daemon/web/app.test.js`,
`crates/daemon/web/conflicts.test.js`, `crates/daemon/web/export.test.js`,
`crates/daemon/web/components.test.js`, `crates/daemon/web/pwa.test.js`,
`crates/daemon/web/workspace.test.js`, `crates/daemon/web/web-workspace.test.js`
and `crates/daemon/web/visual.test.js`. The export tests cover strict CSV
round-trips, formula-injection payloads, Markdown escaping/inert bodies, limits,
displayed/selection ordering and the explicit download adapter; see
[`docs/web-export.md`](../../docs/web-export.md). The conflict-centre tests
cover diagnostics normalization/rendering, all states, safe text-only output
and zero write commands; see [`docs/web-conflicts.md`](../../docs/web-conflicts.md).
The Node rules/component/workspace tests drive `createApp`, `workspace.js` and
the DOM primitives with minimal DOM/fetch harnesses, checking shell states, S1
paged routes/views/detail/peek/search/filter/display/saved
views/diagnostics/stale/disconnect/fallback/empty/error states, zero mutation
calls, keyboard/focus behavior, DOM safety, design tokens, contrast and
geometry. `pwa.test.js` inspects the service worker cache allowlist and
contents, fetch interception for API, version, worker, cross-origin and
navigation requests, cache rotation, asset-version update prompts,
waiting-worker activation and the offline "local service unavailable" Retry
flow. The visual suite requires a
local Chrome/Chromium binary (set `CHROME_PATH` if it is not in a standard
location); it uses headless Chrome DevTools Protocol and a local fixture server
to capture deterministic screenshots and measure geometry at desktop, dense,
light, compact, mobile and 2x DPR viewports. `cargo test -p exponential-daemon
--test web_assets --locked` verifies the served shell, CSP headers, WOFF2
fonts/license/notice and route boundaries. `cargo test -p exponential-daemon
--test web_s1 --locked` drives the S1 shell routes, assets and paged RPC
sequence (capabilities, built-in/custom-workflow views, pagination, detail/key
ambiguity, search, diagnostics, stale cursor) against a temporary vault and
asserts zero bytes changed.

Key-engine checks also run with `node --check` on
`crates/daemon/web/commands.js`, `keys.js`, `palette.js` and `help.js`, and
`node --test` on `crates/daemon/web/vim.test.js` and
`crates/daemon/web/web-keys.test.js`. Those tests cover key modes, sequences,
counts, remap conflicts, IME suppression, palette, help, disabled reasons and
focus restoration with a minimal DOM/fetch harness; real browser shortcut
conflicts, native screen-reader behavior and live IME/clipboard input remain
platform verification items.

`WebServer` is also embeddable. `WebToken::generate()` creates a fresh
operating-system-random credential for each server instance, independent of
the TCP credential. The embedding application must transfer it to the user
over a trusted local channel and keep it out of logs and the vault. Each API
request requires that token in a bearer authorization header, an exact Origin
matching the server's numeric loopback address and port, and JSON content.
All requests require the exact Host, including the port. No CORS access is
granted. A query string on `/api` is refused with HTTP 400, so bearer tokens are
never accepted from URLs. Rejected requests drain their bounded request body
before the connection closes, avoiding reset races on strict TCP stacks.
Registered methods have the same authority as on TCP: only register handlers
that the browser should be allowed to invoke. The body limit is 65,536 bytes,
with a ten-second body-read timeout. HTTP headers and connection counts do not
yet have application-configured limits; do not expose this service through a
proxy or to untrusted local users.

The HTTP API accepts one JSON-RPC 2.0 request or batch per `POST /api`; notifications
return HTTP 204. JSON responses, notifications and error statuses carry
`Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. Authentication
is per request, so `auth.authenticate` is not available over HTTP. Error
envelopes and method registration otherwise match the TCP protocol below.
return HTTP 204. JSON responses, notifications and error statuses carry
`Cache-Control: no-store` and `X-Content-Type-Options: nosniff`. Authentication
is per request, so `auth.authenticate` is not available over HTTP. Error
envelopes and method registration otherwise match the TCP protocol below.
Assets (`/`, `/app.js`, `/app.css`, `/boot.js`, `/dom.js`, `/workspace.js`,
`/export.js`, `/conflicts.js` and the shell modules, `/commands.js`, `/keys.js`,
`/palette.js`, `/help.js`, `/pwa-policy.js`, `/pwa.js`, `/sw.js`,
`/asset-version.json`, `/manifest.webmanifest`, `/icons/`, `/favicon.ico` and
the local fonts) are bundled in the daemon binary. The egui preview is not bundled or served by this initial
service.

`VaultViews::open(vault, editing)` registers `vault.snapshot` plus the bounded
read methods `system.capabilities`, `view.query`, `node.detail`,
`search.query` and `diagnostics.list` for embedded services. Every read call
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
  `detail_items_max`, `detail_text_chars`). Flags reflect live registered
  methods; `editing` requires both `mutations.retry_scope` and
  `node.edit_title`.
- **`view.query`** — parameters: exactly one of `view` (built-in view id) or
  `query` (shared canonical query string, ≤ 8,192 bytes, nesting ≤ 16);
  optional `group` (`kind`, `state`, `priority`, `none`), `sort` (`title`,
  `state`, `priority`, `deadline` with optional `+`/`-` prefix), `direction`
  (`asc`/`desc`), `today`, `known_revision`, `limit` (`1..=200`, default 50),
  and either `offset` or opaque `cursor`. Returns canonical `query`, `today`,
  `known_revision`/`snapshot_revision`, `total`, `offset`, `limit`,
  `returned`, `has_more`, `next_cursor`, `grouped`, flat `nodes` or `groups`
  (`label`, `total`, page `nodes`), and `files` with full revisions for files
  containing returned nodes. Node summaries include metadata only, never file
  bodies. Named views and ad-hoc queries use the shared index/query engine and
  match `vault.snapshot` and `exp query` membership/order; grouped pages keep
  full group totals and emit empty named groups on the first page. A matching
  `known_revision` returns `{"unchanged": true, ...}`.
- **`node.detail`** — parameters: exactly one of `id` or `key` (trimmed,
  non-empty, ≤ 256 bytes, no control characters). Returns `node` summary,
  `file` (`path`, full `revision`), `location`, `span`
  (`byte_start`/`byte_end` and `subtree_byte_end`), `body` byte/line span
  without body text, effective `tags` and `local_tags`, `properties` with
  line/value spans, `planning`, `checklists`, `relations` (`outgoing` and
  `incoming` with resolution `resolved`/`missing`/`ambiguous` and target
  summaries), sorted `activity` evidence (`state_log`, `clock`, `closed`) with
  `activity_recorded`, file `diagnostics`, and `truncated`. Duplicate IDs or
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
`"jsonrpc":"2.0"`. This is the only supported protocol version. There is no
separate application protocol version or version-negotiation method yet.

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
returns HTTP 413, and a body timeout returns HTTP 408, without a JSON-RPC
envelope. Requests to `/api` with a query string return HTTP 400, malformed
Content-Type returns HTTP 415, and rejected bodies are drained before closing.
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
may register additional methods; there is no RPC method enumeration yet. For
domain command schemas, see `exp schema` and the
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

## Optional retry-keyed title editing

On macOS, an embedder can open `VaultMutations` with an existing canonicalizable
vault directory, a private coordination directory outside the vault (`0700`,
without shared ACLs), and the same `ChangeFeed` used by its readers. `open`
rejects group- or world-accessible mode bits on the directory and ledger
(`0700` and `0600` recommended), requires a regular ledger file, and holds an
exclusive advisory lock on the coordination directory for the ledger's
lifetime; the embedder must still exclude shared ACLs. Use the same coordination
directory as other cooperating writers. The default registry and browser
preview do not install mutations. This slice does not provide previews, durable
undo, multi-file operations or transactional batches.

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
`changed`, `actor` (`shared-rpc-credential`) and `actor_label`. The shared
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
