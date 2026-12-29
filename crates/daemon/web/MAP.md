# Web client: look up a feature, not the whole app

The browser client is one Vite-built bundle: `browser.mjs` is the sole
auto-start entry, and it passes `createApp(options)` from `app.mjs` the document,
window, fetch and PWA controller. `index.html` is a minimal static document with
the SVG sprite and `#app-root`; it loads `/boot.js` synchronously before
`/app.css` and the single deferred `/app.js`; `/sw.js` is the separate worker
with `/pwa-policy.js` as its only `importScripts` dependency.

`ui/shell.jsx` renders the single Solid root: topbar, sidebar, connection gate,
banners, toast, live regions, route chrome, `#view`, `#peek-region` with
`PeekSurface`, `TitleEditPanel`/`TitleInput`, the `#palette-root` overlays, the
`#modal-root` hosts and the `#context-menu` root over `ui/model.js` signals
(`ui/globals.js` preserves jsdom document/window globals around signal-driven
DOM updates). `ui/view-chrome.jsx` owns the view header, tabs,
filter/display/layout toolbar, active-filter bar, export overflow menu, mode
indicator and the Solid `SelectionToolbar`; `ui/drafts.jsx` owns the sidebar
drafts list and comparison pane; `ui/view-dialogs.jsx` owns the display-options
and save-view dialogs inside `#modal-root`. `#view` is owned per surface by
`ui/workspace.jsx`: it renders the Solid list/outline/search views
(`ui/list-view.jsx`, `ui/list-window.js`, `ui/search-view.jsx`), the Solid board
(`ui/board-view.jsx`), settings (`ui/settings.jsx`), saved views
(`ui/views.jsx`), the conflicts route (`ui/conflicts.jsx`), the shared
`EmptyState`/`ErrorState` workspace routes (`ui/states.jsx`), and the Solid
detail surface (`ui/task-surface.jsx`) from the `detail` signal. List rows key
managed entries by vault + Org ID and unmanaged entries by path + revision +
byte offset, window rows to a bounded mount count, and reuse the shared
`TitleInput`; board cards use the same row identities, shared
`ui/row-label.js` labels, `InlineTitleEditor` title control and app move plans,
with drag target/pending state rendered through the workspace model instead of
DOM patching. `ui/inline-title.jsx` owns the single-input title control
(`TitleInput`, `InlineTitleEditor`, `TitleEditPanel`); `app.mjs` moves that
input between the panel slot and the active row, card, detail or Peek inline
slot while keeping one route and selection owner. `ui/overlays.jsx` owns the
command palette and help dialog, and `ui/keymap.jsx` owns the
keymap/import/export dialogs inside `#modal-root`; `app.mjs` drives them through
`ui/model.js` signals (`palette`, `help`, `keymap`) while retaining the keyboard
engine and command handlers. `ui/selection.jsx` exports the Solid
`SelectionToolbar` (rendered by route chrome) and `ContextMenu` (rendered by the
shell). `ui/composer.jsx` owns the capture composer; `ui/dialogs.jsx` hosts it
along with the bulk picker/preview/receipts, selection confirmation, structure
picker, subtree delete confirmation and complete-parent confirmation in
`#modal-root`, driven by the `dialog` signal. `ui/task-surface.jsx` owns the
shared Solid task detail/Peek surface: title (including the shared
`InlineTitleEditor`), properties, field and body editors, notes/checklists,
relations, activity, diagnostics, lifecycle controls and Peek header/layer
markup; `app.mjs` builds plain surface descriptors and publishes
revision/feedback/pending state through the `detail`/`peek` signals. Connection
and PWA chrome is rendered from signals; `pwa.js` publishes `subscribe()`
chrome snapshots while retaining `exp:pwa-service-state`. `conflicts.js` is a
pure normalization/model module (no DOM renderer); the conflicts route state is
published through `workspaceView`. `app.mjs` owns idempotent `dispose()`,
listener/timer/channel cleanup, connection epochs and late-read rejection. Pure
models stay in plain JavaScript (`workspace.js`, `fields.js`, `drafts.js`,
`composer.js`, `bulk.js`, `history.js`, `dispatcher.js`, `dates.js`,
`signals.js`, `conflicts.js`, `export.js`, `remap.js`); `signals.js` exposes
state/priority/tag-color normalization and `safe-dom.js` exposes pure safe-path
and safe-URL helpers. UI uses plain JavaScript JSX compiled by Vite and
`vite-plugin-solid`.
`build-web.mjs` builds `app.js` (minified IIFE), `client.cjs` (the CommonJS
test build) and `visual.js` from `test-fixtures/visual.mjs` into the target
directory. `crates/daemon/build.rs` invokes it into Cargo `OUT_DIR`;
`crates/daemon/src/web.rs` embeds that `app.js` at `/app.js`. For local direct
runs:

```sh
nix develop -c sh -c 'export EXP_WEB_BUILD="$PWD/target/web-check"; node crates/daemon/web/build-web.mjs "$EXP_WEB_BUILD" app client visual'
```

Find the symbol below in `app.mjs`, then read only its calls and matching
model. Example: `rg -n 'function (openPalette|renderPalette)\(' crates/daemon/web/app.mjs`.

| Feature | Search in `app.mjs` | Smaller module first |
|---|---|---|
| Lifecycle, launch, reload, stale state | `createApp`, `mountApp`, `listen`, `dispose`, `consumeLaunchToken`, `connectPaged`, `installDataSource`, `checkConnection`, `refreshSnapshot`, `reloadCurrentRoute` | `ui/model.js`, `ui/shell.jsx`, `workspace.js` for `capabilitiesSupportPaged`, `createDataSource`, `isMissingMethod` |
| Shell chrome, navigation, shared title control | `publishShell`, `publishBanners`, `publishTitleModels`, `publishViewChrome`, `publishViewModals`, `renderDrafts`, `bindUiActions`, `handleShellNavigation`, `handlePwaChrome`, `syncInlineTitleEditorDom`, `inlineTitleEditing` | `ui/shell.jsx`, `ui/model.js`, `ui/view-chrome.jsx`, `ui/drafts.jsx`, `ui/view-dialogs.jsx`, `ui/inline-title.jsx`, `ui/primitives.jsx`, `pwa.js` |
| Routes, views, search, settings, conflicts | `handleRoute`, `handleSnapshotRoute`, `renderPagedView`, `publishPagedListView`, `publishSnapshotListView`, `renderSearchView`, `runSearch`, `renderSettingsView`, `renderViewsView`, `renderConflictsRoute` | `ui/workspace.jsx`, `ui/list-view.jsx`, `ui/list-window.js`, `ui/search-view.jsx`, `ui/board-view.jsx`, `ui/settings.jsx`, `ui/views.jsx`, `ui/conflicts.jsx`, `ui/states.jsx`, `workspace.js` for `createDataSource` (`readView`, `readDetail`, `search`, `can`, `dispose`), `parseRoute`, `buildViewQueryParams`, `buildSearchParams`, `conflicts.js` |
| Selection, board, structure | `buildListRowModel`, `publishPagedListView`, `refreshPagedSelectionDom`, `startBoardDragSession`, `startRowDragSession`, `executeBoardMovePlan`, `executeStructureCommand`, `buildTreeInfo` | `ui/board-view.jsx`, `ui/row-label.js`, `workspace.js` |
| Selection toolbar, context menu | `renderSelectionToolbar`, `openContextMenuForNode`, `positionContextMenu`, `handleContextMenuItem` | `ui/selection.jsx` |
| Capture composer and drafts | `submitComposer`, `renderDrafts`, `recoverDraft`, `handleDraftStorageEvent`, `composerViewModel`, `renderComposerModal` | `composer.js`, `drafts.js`, `ui/composer.jsx`, `ui/drafts.jsx` |
| Bulk, selection, structure, delete and completion dialogs | `runBulkPreview`, `applyBulkDialog`, `performDeleteSubtree`, `openStructurePicker`, `bulkDialogViewModel`, `selectionDialogViewModel`, `structurePickerViewModel`, `deleteConfirmViewModel`, `completeConfirmViewModel`, `renderMigratedDialog`, `executeHistoryStep` | `bulk.js`, `history.js`, `ui/dialogs.jsx` |
| Keys, help, palette | `setupKeyEngine`, `executeCommand`, `renderPalette`, `renderKeymapModal` | `commands.js`, `keys.js`, `palette.js`, `help.js`, `remap.js`, `ui/overlays.jsx`, `ui/keymap.jsx` |
| Detail and Peek | `renderDetailView`, `buildDetailSurfaceModel`, `buildPeekSurfaceModel`, `renderPagedPeek`, `openPeekForNode`, `restorePeekReturn`, `publishSurfaceModels` | `ui/task-surface.jsx`, `ui/inline-title.jsx`, `fields.js`, `dates.js`, `drafts.js` |
| Title, state, completion | `executeEditTitle`, `executeWorkflowStateChange`, `performLifecycle` | `dispatcher.js` for confirmation and retry |
| Conflicts, export, offline | `renderConflictsRoute`, `publishViewChrome`, `executeExport`, `renderConnectionChrome` | `ui/conflicts.jsx`, `ui/view-chrome.jsx`, `conflicts.js`, `export.js`, `pwa.js`, `sw.js`, `pwa-policy.js` |

`signals.js` is a pure model module and `safe-dom.js` keeps only pure URL/path
checks; there are no legacy DOM builder modules or hosts. `offline_browser.mjs`
is the repeatable headless Chrome CDP release check (`just web-offline-check`):
it blocks non-loopback resolution, logs page and service-worker requests, scans
served assets/CSP/headers, audits localStorage/IndexedDB/Cache Storage/OPFS/SW
state, and stops the service to verify the cached-shell unavailable state; see
[`docs/web-offline.md`](../../../docs/web-offline.md).
Check `app.css` by selector. For shell or bundle changes check
`../src/web.rs`, `../build.rs`, `index.html`, `sw.js`, `pwa-policy.js`,
`asset-parity.test.js`, `../tests/web_assets.rs`,
`../examples/web_perf/main.rs` and `test-fixtures/visual.mjs` together. The
worker-only `/pwa-policy.js` and `/SOLID-LICENSE.txt` are served separately
from the bundled JavaScript.

[UI test selection](test-helpers/MAP.md) · [RPC reads](../src/browser/MAP.md) ·
[RPC writes](../src/mutation/MAP.md) · [interaction contracts](../../../docs/MAP.md)

`browser_verify.mjs` is the opt-in served-release headless Chrome CDP check for
the canonical key map, clipboard allow/deny fallback, synthetic composition,
multi-tab stale propagation, zoom/reflow and reserved shortcuts; run it with
the built release web example as documented in
[web browser verification](../../../docs/web-browser-verification.md).
`keyboard_browser.mjs` is the opt-in keyboard-only served-release acceptance
script for capture, find, edit, move, complete/reopen, undo/redo, focus
restoration, stale reload/retry and shared-command RPC inspection using CDP
`Input.dispatchKeyEvent` only; run it with the same release build as documented
in [web keyboard verification](../../../docs/web-keyboard-verification.md).
