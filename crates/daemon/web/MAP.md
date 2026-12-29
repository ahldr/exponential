# Web client: look up a feature, not the whole app

The browser client is one Vite-built bundle: `browser.mjs` is the sole
auto-start entry, and it passes `createApp(options)` from `app.mjs` the document,
window, fetch and PWA controller. `index.html` is a minimal static document with
the SVG sprite and `#app-root`; it loads `/boot.js` synchronously before
`/app.css` and the single deferred `/app.js`; `/sw.js` is the separate worker
with `/pwa-policy.js` as its only `importScripts` dependency.

`ui/shell.jsx` renders the Solid root, topbar, sidebar, connection gate,
banners, toast, live regions, `#view` and `TitleEditPanel`/`TitleInput`, and the
overlay hosts `#palette-root` and `#modal-root` over `ui/model.js` signals
(`ui/globals.js` preserves jsdom document/window globals around signal-driven
DOM updates). `#view` is owned per surface: `ui/workspace.jsx` mounts the Solid
list/outline/search views (`ui/list-view.jsx`, `ui/list-window.js`,
`ui/search-view.jsx`, `ui/states.jsx`) while unmigrated board and secondary
routes render into `[data-legacy-view-host]`. List rows key managed entries by
vault + Org ID and unmanaged entries by path + revision + byte offset, window
rows to a bounded mount count, and reuse the shared `TitleInput`;
`ui/inline-title.jsx` owns the single-input title control and its legacy mount
(`createInlineTitleMount`). `app.mjs` moves that input between the panel slot
and the inline wrapper while keeping one route and selection owner.
`ui/overlays.jsx` owns the command palette and help dialog, and `ui/keymap.jsx`
owns the keymap/import/export dialogs inside `#modal-root`; `app.mjs` drives
them through `ui/model.js` signals (`palette`, `help`, `keymap`) while retaining
the keyboard engine and command handlers. `ui/selection.jsx` owns the selection
toolbar and context menu, mounted into the route shell's selection host and
the `#context-menu` body host. `ui/composer.jsx` owns the capture composer;
`ui/dialogs.jsx` hosts it along with the bulk picker/preview/receipts, selection
confirmation, structure picker and subtree delete confirmation in `#modal-root`,
driven by the `dialog` signal. `ui/task-surface.jsx` owns the shared
Solid task detail/Peek surface: title, properties, field and body editors,
notes/checklists, relations, activity, diagnostics, lifecycle controls and Peek
header/layer markup, mounted through `ui/surface-mount.jsx` into
`[data-legacy-view-host]` for detail and `#peek-region` for Peek; `app.mjs`
builds plain surface descriptors and publishes revision/feedback/pending state
through the `detail`/`peek` signals while `surfaces.js` retains only shared
toast/banner/state/announce helpers. Connection/PWA chrome is rendered from
signals; `pwa.js` publishes `subscribe()` chrome snapshots while retaining
`exp:pwa-service-state`. `legacy-hosts.js` builds the temporary route skeleton,
including the selection toolbar host, and drafts sidebar. Legacy display,
save-view and complete-confirm modals remain alongside the Solid dialog and
keymap hosts in `#modal-root`. `app.mjs` owns idempotent `dispose()`,
listener/timer/channel cleanup including detail/Peek and selection roots,
connection epochs and late-read rejection. Plain JavaScript modules remain the
pure models and DOM helpers; new UI uses plain JavaScript JSX compiled by Vite
and `vite-plugin-solid`.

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
| Shell chrome, navigation, shared title control | `publishShell`, `publishBanners`, `publishTitleModels`, `bindUiActions`, `handleShellNavigation`, `handlePwaChrome`, `buildInlineTitleEditor` | `ui/shell.jsx`, `ui/model.js`, `ui/inline-title.jsx`, `ui/primitives.jsx`, `legacy-hosts.js`, `pwa.js` |
| Routes, views, search | `handleRoute`, `handleSnapshotRoute`, `renderPagedView`, `publishPagedListView`, `publishSnapshotListView`, `renderSearchView`, `runSearch` | `ui/workspace.jsx`, `ui/list-view.jsx`, `ui/list-window.js`, `ui/search-view.jsx`, `workspace.js` for `createDataSource` (`readView`, `readDetail`, `search`, `can`, `dispose`), `parseRoute`, `buildViewQueryParams`, `buildSearchParams` |
| Selection, board, structure | `refreshPagedSelectionDom`, `startRowDragSession`, `executeBoardMovePlan`, `executeStructureCommand`, `buildTreeInfo` | `views.js`, `workspace.js` |
| Selection toolbar, context menu | `renderSelectionToolbar`, `openContextMenuForNode`, `positionContextMenu`, `handleContextMenuItem` | `ui/selection.jsx` |
| Capture composer and drafts | `submitComposer`, `recoverDraft`, `handleDraftStorageEvent`, `composerViewModel`, `renderComposerModal` | `composer.js`, `drafts.js`, `ui/composer.jsx` |
| Bulk, selection, structure and delete dialogs | `runBulkPreview`, `applyBulkDialog`, `performDeleteSubtree`, `openStructurePicker`, `bulkDialogViewModel`, `selectionDialogViewModel`, `structurePickerViewModel`, `deleteConfirmViewModel`, `renderMigratedDialog`, `executeHistoryStep` | `bulk.js`, `history.js`, `ui/dialogs.jsx` |
| Keys, help, palette | `setupKeyEngine`, `executeCommand`, `renderPalette`, `renderKeymapModal` | `commands.js`, `keys.js`, `palette.js`, `help.js`, `remap.js`, `ui/overlays.jsx`, `ui/keymap.jsx` |
| Detail and Peek | `renderDetailView`, `buildDetailSurfaceModel`, `buildPeekSurfaceModel`, `renderPagedPeek`, `openPeekForNode`, `restorePeekReturn`, `publishSurfaceModels` | `ui/task-surface.jsx`, `ui/surface-mount.jsx`, `fields.js`, `dates.js`, `drafts.js` |
| Title, state, completion | `executeEditTitle`, `executeWorkflowStateChange`, `performLifecycle` | `dispatcher.js` for confirmation and retry |
| Conflicts, export, offline | `renderConflictsRoute`, `renderConnectionChrome` | `conflicts.js`, `export.js`, `pwa.js`, `sw.js`, `pwa-policy.js` |

`dom.js` gathers primitives; `safe-dom.js` handles safe elements and paths,
`signals.js` renders status/priority glyphs, `controls.js` builds controls.
Check `app.css` by selector. For shell or bundle changes check
`../src/web.rs`, `../build.rs`, `index.html`, `sw.js`, `pwa-policy.js`,
`asset-parity.test.js`, `../tests/web_assets.rs`,
`../examples/web_perf/main.rs` and `test-fixtures/visual.mjs` together. The
worker-only `/pwa-policy.js` and `/SOLID-LICENSE.txt` are served separately
from the bundled JavaScript.

[UI test selection](test-helpers/MAP.md) · [RPC reads](../src/browser/MAP.md) ·
[RPC writes](../src/mutation/MAP.md) · [interaction contracts](../../../docs/MAP.md)
