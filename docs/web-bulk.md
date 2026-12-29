# Web bulk selection, preview and apply

`crates/daemon/web/bulk.js` owns the shared bulk action definitions,
validation helpers, exact preview composition and per-item receipt mapping.
`app.mjs` renders the selection toolbar, context menu and keyboard-accessible
bulk dialog and dispatches writes through the shared feedback dispatcher
([web command feedback](web-feedback.md)) and session history
([web session undo and redo](web-history.md)). Nothing is written until the
entire selection has an exact read-only preview and the user explicitly
applies it.

## Selection semantics

- Selection is a set of stable Org node IDs scoped to the current paged view
  query and temporary filter. The active row cursor (`selectedKey`) stays
  independent from checked membership (`selectedKeys` and `selectionMeta`).
- The selection toolbar appears for a non-empty paged selection and shows the
  checked count separately from the result count (`N checked · M results`,
  plus loaded count when paged results are partial). Range selection spans
  visible rows in display order; `Shift+click` selects the visible range,
  `Mod+click` toggles one row without clearing the rest, plain checkbox clicks
  toggle, and row activation preserves checked membership.
- Right-click on an unselected row replaces the selection with that row,
  makes it active and opens the single-item context menu for count 1.
  Right-click on a checked row keeps the full selection, names the selected
  count in the menu heading and offers bulk actions. `Shift+F10` and the
  `ContextMenu` key open the same keyboard menu with arrow/Home/End
  navigation, Enter/Space activation, Esc dismissal and focus restoration.
  The menu is anchored to the invoked row using CSS anchor positioning with a
  fixed fallback, chooses `below`/`above` and `start`/`end` placement from the
  row and menu bounding boxes to flip/clamp inside the viewport, and clears
  its anchor marker and layer when dismissed. Choosing a menu action restores
  row focus and pops the picker layer before opening its modal so cancelling or
  confirming leaves no stale `engine.topLayer()` behind. The same menu also
  lists the active task's VIM-11 **Duplicate task below**, **Copy task text**
  and **Delete task or subtree…** actions after the bulk/clear-selection
  entries, sharing explicit target keys and disabled reasons without a second
  context-menu system.
- Toolbar buttons, palette commands (`bulk.setStatus`, `bulk.setPriority`,
  `bulk.setTags`, `bulk.setScheduled`, `bulk.setDeadline`, `bulk.setEffort`,
  `bulk.setEnergy`, `bulk.archive`, `bulk.delete`) and context menu items all
  invoke the same named commands and shared validation. Disabled actions keep
  a readable reason in their title, accessible name, visible toolbar reason
  and palette/context disabled text.
- `Mod+A` names its scope. At or below 200 results it selects all current
  query/filter matches, including already loaded pages; above 200 it opens a
  confirmation naming the count, view, query and filter before resolving any
  IDs. It resolves remaining pages with `view.query` cursors at one
  `snapshot_revision` and one file revision set before selecting any IDs. If
  any page fails, changes revision or changes total, the app does not guess:
  it explicitly offers only the loaded subset with its count. Hidden archived
  tasks outside the current query and pages outside the failure scope are not
  selected. Collapsed groups keep their selected IDs and actions include
  them; collapsing/expanding does not prune selection.
- Changing view/query/filter or grouping/sort clears selection with a notice,
  closes/invalidates any open preview, context menu or selection dialog, and
  pops the corresponding engine layer. This is centralized across the filter
  input, `:query`, display changes and `handleRoute` (including same-path
  filter changes and popstate), so stale previews cannot survive a query
  change. Background reload prunes only IDs confirmed absent (when the view
  result set is complete) or unmanaged; selections that span unloaded pages
  keep their IDs, order and recorded file revisions from the refreshed
  snapshot/scope, including Peek return reconciliation. Collapsed groups keep
  selected IDs. Navigation and scrolling stay usable while a bulk write is
  pending.
- `batch.apply` accepts 1–64 items per request. Selections above 64 (for
  example selecting all 201 results) remain visible and inspectable, while
  bulk actions stay disabled with the named limit reason. Unmanaged items,
  items without Org IDs, file-level rows, missing file revisions, stale views,
  disconnected/read-only services, missing registered methods, missing retry
  scope, active editors and pending board moves, structure edits, title/field
  saves, captures, lifecycle, history or bulk writes are also disabled with
  explicit wait reasons.

## Exact preview and apply

RPC-6 registers `command.preview`, `batch.apply` and history but does not
supply a batch preview method. For a selected action the browser freezes the
ordered target IDs, titles, source paths and expected revisions, then calls
`command.preview` once per selected item with no retry envelope. Previews are
read-only and write zero bytes. The dialog shows:

- checked/result scope, frozen view revision, changed/unchanged/refused counts
  and affected file count;
- expandable per-target status and every affected file with current revision,
  exact byte hunks rendered as `-` before and `+` after lines with empty sides
  skipped, and a predicted after revision only for single-item file changes;
  when multiple items touch one file the combined predicted revision is
  suppressed and each item's predicted revision is listed instead;
- warnings, preview-refused items, destructive/archive visibility changes and
  for more than 20 delete/archive items an identity summary with count, sample
  titles/IDs and files plus an explicit confirmation checkbox.

Apply is disabled with a reason when any preview item is refused, when every
item is unchanged, when the preview is stale, when identity confirmation is
missing, or when the action is otherwise unsupported. Apply sends one
`batch.apply` request through the shared dispatcher with all items, the shared
frozen revisions, a fresh retry key and actor label; no optimistic row or
vault change is shown. The pending control and affected rows carry
`data-pending`/`aria-busy` without layout shift, duplicate submits suppress,
and Esc cannot cancel an in-flight batch. Pending/applying dialogs focus the
live heading (`tabindex="-1"`), resolving selection dialogs keep focus on the
enabled Cancel control, and disabled focus targets fall back to a live
control instead of `body`. Every terminal phase (confirmed, stale, failed,
uncertain, retry conflict, refresh failure) clears pending row attributes.
Scrim or pointer cancellation on bulk and selection modals pops its modal
layer, while Esc uses the escape path without leaking layers. The dispatcher
refreshes the current `view.query` (and peek detail when open) before
confirming, preserving selection for unresolved items, cross-page selected
IDs, active-ID focus or neighbor fallback and scroll.

## Receipts, stale refusal, stopped batches and history

- Each `batch.apply` result is mapped to explicit per-item receipts:
  `applied` (changed or unchanged), `rejected` with code/message,
  `unattempted` for server `skipped` entries after a stop or missing receipts,
  and `unknown` when the top-level outcome is uncertain. The result dialog
  keeps the preview details and summaries distinguish applied, rejected, not
  attempted and unknown items; a blanket success is never shown.
- A stale preview (`-32003`) or stale batch with zero applied items keeps the
  entire selection and the last preview visible, marks the view stale, offers
  Reload latest and Cancel, and writes nothing. Reload re-previews the same
  action and choice against fresh bytes; it never silently rebases.
- A stopped batch with an applied prefix keeps receipts for the applied
  prefix, records one history entry covering only those applied files, removes
  applied IDs from selection and retains rejected/unattempted IDs selected for
  an explicit new preview. The successful prefix is never replayed; a stale
  stop marks the view stale so Reload is required before another mutation.
- An uncertain/lost response or `-32006`/`-32007`/`-32008` keeps all targets
  selected, shows unknown receipts and the exact §2.9 uncertain copy, blocks
  resubmit through the dispatcher and stale gate, clears pending row
  attributes, and sends zero automatic retries on timers or reconnect.
  Explicit Reload reconciles before any new intentional action. Status alerts
  render once per dialog with unique ids, including on stale/uncertain result
  receipts.
- History records one entry per applied batch with combined per-file
  before/after revisions and the daemon `undo_token`. Undo/redo use the
  existing `history.undo`/`history.redo` exact-byte paths and require unchanged
  current revisions; a stopped batch's applied prefix can be undone after
  Reload. Delete batches carry the delete flag so eviction or oversized
  history limits show the persistent non-undoable warning. Browser storage
  never receives vault bytes or tokens.

## Capability gating and safety

Bulk actions are enabled only on paged views when `system.capabilities`
advertises `editing: true`, `mutations.retry_scope`, `command.preview`,
`batch.apply` and the action's shared command method, and a retry scope has
been fetched. Read-only S1 services keep selection available but disable every
bulk action with a reason and send zero `command.preview`, `batch.apply`,
`history.*` or retry-scope RPCs. The snapshot fallback is read-only for bulk
actions. All previews and applies reuse the existing S1 filters, grouping,
display state, paging cursors and view refresh paths; no new server method or
batch preview endpoint is required.

## Verification

```sh
node --check crates/daemon/web/bulk.js
node --test crates/daemon/web/web-bulk.test.js
nix develop -c cargo test -p exponential-cli --test web_coordination web_bulk --locked
```

`web-bulk.test.js` drives `createApp` with a deterministic DOM, fake clock and
a temporary in-memory Org command server supporting `command.preview`,
`batch.apply`, history and paginated reads. It covers toolbar/palette/context
parity, checked/result counts, priority/state/tags/scheduled/deadline/effort/
energy previews before any write, archive/delete previews and undo, oversized
and real evicted delete warnings, read-only zero-RPC refusals, refused
previews with disabled apply, 201-result Mod-A confirmation and loaded-subset
fallback, cross-page and collapsed-group selection, cross-page stale Reload
preservation with refreshed expected revisions, multi-file batch apply and
combined history undo, external change stale refusal preserving
selection/preview and Reload latest re-preview, interrupted stop-on-stale
receipts with unresolved selection and applied-prefix undo without replay,
uncertain unknown receipts with zero auto retry, >20 delete identity
confirmation, IME/keyboard/Esc/accessibility, context-menu layer closure and
row-anchored geometry edge flipping, modal scrim layer cleanup, pending-row
duplicate suppression and terminal cleanup with no optimistic writes, live
focus during resolving/applying, structure/title/capture pending reasons, and
`:query`/same-path/popstate/display invalidation. Unit coverage checks
multi-item file preview revision qualification and empty hunk side rendering. The Rust `web_coordination` tests
`web_bulk_preview_apply_receipts_undo_archive_delete_preserve_exact_bytes` and
`web_bulk_stopped_batch_reports_receipts_and_undo_restores_applied_prefix`
drive temporary vaults with CRLF, Unicode, drawers and unsupported Org blocks
through preview, batch apply, exact byte changes, receipts, stop-on-stale and
undo/redo.

## Limitations

- Bulk actions cover workflow state, priority, labels, scheduled/deadline
  dates, effort, energy, archive and delete. Project/move, rank, complete/
  reopen, tag add/remove deltas, body/checklist and other single-item command
  surfaces remain outside this ticket; some single-item command methods stay
  API-only until later web tickets.
- A single `batch.apply` request is limited to 64 items by RPC-6. Larger
  selections can be inspected but bulk apply is disabled with an explicit
  reason rather than splitting into replayable chunks.
- Preview is composed from per-item `command.preview` calls at one frozen
  revision; it is not an atomic server-side batch preview. A concurrent edit
  between preview and apply is refused by `batch.apply` and handled as stale,
  never silently rebased. Combined multi-item file previews suppress a single
  predicted after revision and list per-item predicted revisions; they do not
  claim one combined resulting revision.
- Status choices come from observed node keywords, file `active_states` and
  default workflow names; custom terminal-only workflow states not otherwise
  present may need the raw state to appear first, and the shared command still
  validates the exact workflow on preview/apply.
- DOM tests prove structure, copy, request ordering, IME/dead-key/AltGraph
  suppression and state transitions with synthetic events. Real-browser native
  IME locales, screen-reader announcements, pointer context-menu positioning
  and cross-browser behavior remain manual platform verification.
