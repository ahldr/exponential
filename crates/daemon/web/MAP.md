# Web client: look up a feature, not the whole app

The browser client is one Vite-built bundle: `browser.mjs` is the sole
auto-start entry, and it passes `createApp(options)` from `app.mjs` the document,
window, fetch and PWA controller. `app.mjs` wraps the existing imperative views
in a Solid `createRoot` and owns idempotent `dispose()`, listener/timer/channel
cleanup, connection epochs and late-read rejection. Plain JavaScript modules
remain the pure models and DOM helpers; new UI uses plain JavaScript JSX
compiled by Vite and `vite-plugin-solid`. `index.html` loads `/boot.js`
synchronously before `/app.css` and the single deferred `/app.js`; `/sw.js` is
the separate worker with `/pwa-policy.js` as its only `importScripts`
dependency.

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
| Lifecycle, launch, reload, stale state | `createApp`, `mountApp`, `listen`, `dispose`, `consumeLaunchToken`, `connectPaged`, `installDataSource`, `checkConnection`, `refreshSnapshot`, `reloadCurrentRoute` | `workspace.js` for `capabilitiesSupportPaged`, `createDataSource`, `isMissingMethod` |
| Routes, views, search | `handleRoute`, `handleSnapshotRoute`, `renderPagedView`, `runSearch` | `workspace.js` for `createDataSource` (`readView`, `readDetail`, `search`, `can`, `dispose`), `parseRoute`, `buildViewQueryParams`, `buildSearchParams` |
| Selection, board, structure | `refreshPagedSelectionDom`, `executeBoardMovePlan`, `executeStructureCommand`, `buildTreeInfo` | `views.js`, `workspace.js` |
| Keys, help, palette | `setupKeyEngine`, `executeCommand`, `renderPalette` | `commands.js`, `keys.js`, `palette.js`, `help.js`, `remap.js` |
| Detail and Peek | `renderDetailView`, `openPeekForNode`, `restorePeekReturn` | `surfaces.js`, `fields.js`, `dates.js` |
| Title, state, completion | `executeEditTitle`, `executeWorkflowStateChange`, `performLifecycle` | `dispatcher.js` for confirmation and retry |
| Capture and drafts | `submitComposer`, `recoverDraft`, `handleDraftStorageEvent` | `composer.js`, `drafts.js` |
| Bulk, delete, undo | `runBulkPreview`, `applyBulkDialog`, `performDeleteSubtree`, `executeHistoryStep` | `bulk.js`, `history.js` |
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
