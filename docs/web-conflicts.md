# Read-only web conflict centre

The bundled web shell exposes a read-only conflict centre route at `/conflicts`
(the sidebar **Conflicts** item). It lists diagnostics returned by the existing
`diagnostics.list` JSON-RPC method and never resolves, deletes, rewrites or
moves vault or coordination files.

## Entry points and assets

- Route `/conflicts` is a bundled shell navigation route served by `WebServer`
  for `GET` only; it is also listed in the PWA shell-navigation policy.
- The sidebar **Conflicts** link shows one deduped attention count badge when
  the latest report has findings. The badge is hidden for zero findings and is
  not repeated per category or per location.
- `crates/daemon/web/conflicts.js` is packed into the single `/app.js` bundle
  and owns pure normalization, status, summary and error-copy models.
  `crates/daemon/web/ui/conflicts.jsx` renders the route as Solid text-only
  markup from the `workspaceView` conflicts model; diagnostics are never
  written or resolved by the component.
- The route is loaded without a daemon-side page render; after connecting, the
  shell calls `diagnostics.list` once and refreshes it on explicit Refresh,
  Reload, or the existing background connection poll while the route is open
  and the snapshot revision is unchanged.

## Data source and capability fallback

The route uses the existing `diagnostics.list` contract without adding server
methods or parameters: `vault`, `coordination_checked`, `count` and
`diagnostics` (`kind`, `scope`, `path`, `line`, `byte_start`, `byte_end`,
`message`, `guidance`). Nothing in the route writes to the vault, coordination
directory, browser storage or URL.

Every diagnostic is shown as text with its category, kind, path and line
(`path:line` when a line exists) and UTF-8 byte range (`bytes start–end`), plus
the server's read-only guidance. Duplicate IDs and duplicate `EXP_KEY` values
keep every location reported by the server; exact duplicate records are
deduped before counting and display. Findings are grouped deterministically:

1. Git conflict markers
2. Sync conflict copies (`syncthing_conflict_copy`)
3. Duplicate identities (`duplicate_id`, `duplicate_key`)
4. Schema and workflow declarations
5. Malformed Org
6. Encoding and unreadable paths (including invalid UTF-8 files and paths)
7. Move journals and coordination paths
8. Other diagnostics from a newer service (unknown kinds are shown as plain
   text rather than dropped)

The summary states the deduped finding count, category count, any difference
from the server-reported count, malformed records ignored, and whether a
coordination directory was checked. When no coordination directory is
configured the page says pending move journals were not checked rather than
implying a clean result. Guidance for retained move journals points to the
local CLI `move-inspect` workflow and says not to delete or retry over the
journal.

The UI maps existing service failures to explicit states:

- `-32601` (method not found): "Diagnostics are not available from this
  service" with `exp diagnose` CLI guidance and Retry (capability fallback for
  older or restricted services).
- `-32008` (response limit exceeded): "Diagnostics response is too large" with
  `exp diagnose` CLI guidance and Retry.
- `-32006` / other RPC errors: error state naming the message and Retry.
- Network failure: disconnected state; the last loaded report remains visible
  labelled stale/disconnected and the shell marks its snapshot stale.
- Stale vault revision: existing stale banner and explicit Reload are
  preserved; diagnostics are not silently replaced until Reload.
- Failed diagnostics refresh after a loaded report: the last report remains
  visible with one stale warning banner and Retry instead of a blank page.

## Read-only and safety invariants

- The route issues only read RPCs (`system.ping`, `system.commands`,
  `vault.snapshot`, `diagnostics.list`, and `mutations.retry_scope` only when
  the snapshot itself reports editing). It sends no write/preview/undo/batch
  commands.
- Diagnostic rows contain no resolve, delete, rewrite, move, open-source or
  acknowledgement controls. Only Refresh/Retry appear, and the existing shell
  Reload control remains the explicit way to refresh stale vault data.
- The edit panel is hidden, exports are disabled with a named read-only reason,
  and selection/mutation/edit/layout commands are refused with an announced
  read-only reason while the route is active.
- Paths, messages and guidance are rendered as text nodes only; no markup,
  inline styles, event attributes or links are derived from diagnostic text.
  The route never opens a vault file or external URL and never executes Org
  content.
- The session token stays in the existing password field/in-memory request
  header path and is never included in the route URL, labels, badges or
  diagnostics text.
- Attention indicators are deduped: one sidebar badge from the deduped report,
  one route state chip, one category count per non-empty group, and at most one
  route-level stale warning when the shared shell stale banner does not already
  cover the condition.

## States, accessibility and keyboard navigation

The route renders explicit idle/not-loaded (before a diagnostics request is
made, without error or disconnected copy), loading (`aria-busy="true"`),
ready, empty, error, stale and disconnected states, and always shows the
read-only explanation. Empty states distinguish a checked coordination
directory from an unchecked one and rebuild when coordination or guidance
metadata changes. The summary is a polite status region; count/failure changes
are also announced through the shell live regions.

Rows are focusable list items with roving `tabindex` (`0` for the active row,
`-1` otherwise) and `aria-current`/`data-active` state. Focus or pointer click
selects a row. Navigation uses the existing key engine and named motion
commands while the route is active:

- `j`/`ArrowDown` and `k`/`ArrowUp` move by one (with counts).
- `gg`/`Home`/`Shift+H` move to the first finding and `Shift+G`/`End`/`Shift+L`
  move to the last; counts follow workspace semantics (`Ngg`/`NG` target
  finding N, clamped to the report bounds), and `Shift+M` moves to
  `floor(length / 2)`.
- `PageDown`/`PageUp` and macOS `Ctrl+D`/`Ctrl+U` move by five rows.
- Horizontal motions are no-ops; selection, edit and other mutation bindings
  are disabled with read-only reasons instead of acting on hidden snapshot
  rows.

Row traversal handles real iterable `HTMLCollection` children as well as test
arrays. The row receiving focus is restored after a report refresh when it
still exists; otherwise selection falls back to the first finding.

## Verification

```sh
node --check crates/daemon/web/conflicts.js
node --test crates/daemon/web/conflicts.test.js
node --test crates/daemon/web/app.test.js
node --test crates/daemon/web/components.test.js
node --test crates/daemon/web/pwa.test.js
cargo test --locked -p exponential-daemon --test web_conflicts
cargo test --locked -p exponential-daemon --test web_assets
```

`conflicts.test.js` covers normalization, all diagnostic categories, ordering,
dedupe, malformed/unknown records, every UI state, safe text-only rendering,
selection/update behavior and absence of RPC/storage/write behavior.
`app.test.js` covers route wiring, keyboard navigation, capability fallback,
loading/stale/disconnected transitions, zero write commands and deduped
attention badges. `web_conflicts.rs` creates temporary vaults with Git conflict
markers, a Syncthing conflict copy (Org and non-Org), duplicate ID/`EXP_KEY`
locations, malformed Org, invalid UTF-8, a zero-byte Org file, a coordination
move journal and unreadable files where the platform permits, then verifies
the `/conflicts` route and `/conflicts.js` asset headers, diagnostics output,
error responses and byte-for-byte unchanged vault/coordination snapshots.

## Limitations

- The route is read-only by design; resolving conflicts, editing files,
  inspecting journal contents or acknowledging moves remains a manual editor
  or CLI workflow. It never writes a resolution or acknowledgement.
- Real-browser screen-reader announcements, full SPA route transitions without
  a page reload, and browser-specific shortcut behavior remain platform checks;
  the Node DOM harness proves DOM structure and state transitions only.
- The route uses the existing polling cadence and explicit Reload; it does not
  start a separate watcher or auto-apply a changed vault.
