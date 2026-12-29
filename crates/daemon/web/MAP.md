# Web client: look up a feature, not the whole app

The browser client is one Vite-built bundle: `browser.mjs` is the sole
auto-start entry, and it passes `createApp(options)` from `app.mjs` the document,
window, fetch and PWA controller. `index.html` is a minimal static document with
the SVG sprite and `#app-root`; it loads `/boot.js` synchronously before
`/app.css` and the single deferred `/app.js`; `/sw.js` is the separate worker
with `/pwa-policy.js` as its only `importScripts` dependency.

`ui/shell.jsx` renders the Solid root, topbar, sidebar, connection gate,
banners, toast, live regions, `TitleEditPanel`/`TitleInput`, and the overlay
hosts `#palette-root` and `#modal-root`. `ui/overlays.jsx` owns the command
palette and help dialog, and `ui/keymap.jsx` owns the keymap/import/export
dialogs inside `#modal-root`; `app.mjs` drives them through `ui/model.js`
signals (`palette`, `help`, `keymap`) while retaining the keyboard engine and
command handlers. `ui/selection.jsx` owns the Solid selection toolbar and
context menu (mounted into the route shell selection host and a `#context-menu`
body host); `ui/composer.jsx` owns the capture composer dialog; `ui/dialogs.jsx`
owns the bulk preview/result, selection confirmation, structure picker and
subtree delete confirmation dialogs inside `#modal-root`, driven by the
`dialog` signal. Shared history/pending feedback banners and toasts stay owned
by `ui/shell.jsx` from `ui/model.js` signals. `ui/globals.js` preserves jsdom
document/window globals around signal-driven DOM updates. `ui/inline-title.jsx`
owns the shared single-input title control and its legacy mount
(`createInlineTitleMount`); `app.mjs` moves that input between the panel slot
and the inline wrapper while keeping one route and selection owner.
Connection/PWA chrome is rendered from signals; `pwa.js` publishes
`subscribe()` chrome snapshots while retaining `exp:pwa-service-state`.
`legacy-hosts.js` builds the temporary route skeleton (including the selection
toolbar host) and drafts sidebar inside Solid-rendered `data-legacy-host` hosts;
remaining legacy display/save-view/complete-confirm modals stay in `#modal-root`
alongside the Solid dialog and keymap hosts until their slices migrate them.
`app.mjs` owns idempotent `dispose()`, listener/timer/channel cleanup,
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
| Selection toolbar, context menu | `renderSelectionToolbar`, `openContextMenuForNode`, `positionContextMenu`, `handleContextMenuItem` | `ui/selection.jsx` |
| Capture composer and drafts | `submitComposer`, `recoverDraft`, `handleDraftStorageEvent`, `composerViewModel`, `renderComposerModal` | `composer.js`, `drafts.js`, `ui/composer.jsx` |
| Bulk, selection, structure and delete dialogs | `runBulkPreview`, `applyBulkDialog`, `performDeleteSubtree`, `openStructurePicker`, `bulkDialogViewModel`, `selectionDialogViewModel`, `structurePickerViewModel`, `deleteConfirmViewModel`, `renderMigratedDialog` | `bulk.js`, `history.js`, `ui/dialogs.jsx` |
| Routes, views, search | `handleRoute`, `handleSnapshotRoute`, `renderPagedView`, `runSearch` | `workspace.js` for `createDataSource` (`readView`, `readDetail`, `search`, `can`, `dispose`), `parseRoute`, `buildViewQueryParams`, `buildSearchParams` |
| Selection, board, structure | `refreshPagedSelectionDom`, `executeBoardMovePlan`, `executeStructureCommand`, `buildTreeInfo` | `views.js`, `workspace.js` |
| Keys, help, palette | `setupKeyEngine`, `executeCommand`, `renderPalette`, `renderKeymapModal` | `commands.js`, `keys.js`, `palette.js`, `help.js`, `remap.js`, `ui/overlays.jsx`, `ui/keymap.jsx` |
| Detail and Peek | `renderDetailView`, `openPeekForNode`, `restorePeekReturn` | `surfaces.js`, `fields.js`, `dates.js` |
| Title, state, completion | `executeEditTitle`, `executeWorkflowStateChange`, `performLifecycle` | `dispatcher.js` for confirmation and retry |
| Bulk, delete, undo | `runBulkPreview`, `applyBulkDialog`, `performDeleteSubtree`, `executeHistoryStep` | `bulk.js`, `history.js`, `ui/dialogs.jsx` |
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
