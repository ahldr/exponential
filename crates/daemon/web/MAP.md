# Web client: look up a feature, not the whole app

The current client uses plain JS. `index.html` orders scripts, `boot.js`
applies preferences and `app.js::createApp` wires injected browser services.
Find the symbol below in `app.js`, then read only its calls and matching
model. Example: `rg -n 'function (openPalette|renderPalette)\(' crates/daemon/web/app.js`.

| Feature | Search in `app.js` | Smaller module first |
|---|---|---|
| Launch, reload, stale state | `consumeLaunchToken`, `connectPaged`, `installDataSource`, `checkConnection`, `refreshSnapshot` | `workspace.js` for `capabilitiesSupportPaged`, `createDataSource`, `isMissingMethod` |
| Routes, views, search | `handleRoute`, `renderPagedView`, `runSearch` | `workspace.js` for `createDataSource` (`readView`, `readDetail`, `search`, `can`, `dispose`), `parseRoute`, `buildViewQueryParams`, `buildSearchParams` |
| Selection, board, structure | `refreshPagedSelectionDom`, `executeBoardMovePlan`, `executeStructureCommand`, `buildTreeInfo` | `views.js`, `workspace.js` |
| Keys, help, palette | `setupKeyEngine`, `executeCommand`, `renderPalette` | `commands.js`, `keys.js`, `palette.js`, `help.js`, `remap.js` |
| Detail and Peek | `renderDetailView`, `openPeekForNode`, `restorePeekReturn` | `surfaces.js`, `fields.js`, `dates.js` |
| Title, state, completion | `executeEditTitle`, `executeWorkflowStateChange`, `performLifecycle` | `dispatcher.js` for confirmation and retry |
| Capture and drafts | `submitComposer`, `recoverDraft`, `handleDraftStorageEvent` | `composer.js`, `drafts.js` |
| Bulk, delete, undo | `runBulkPreview`, `applyBulkDialog`, `performDeleteSubtree`, `executeHistoryStep` | `bulk.js`, `history.js` |
| Conflicts, export, offline | `renderConflictsRoute`, `renderConnectionChrome` | `conflicts.js`, `export.js`, `pwa.js`, `sw.js`, `pwa-policy.js` |

`dom.js` gathers primitives; `safe-dom.js` handles safe elements and paths,
`signals.js` renders status/priority glyphs, `controls.js` builds controls.
Check `app.css` by selector. For script changes check `../src/web.rs`,
`index.html`, `sw.js` and `asset-parity.test.js` together.

[UI test selection](test-helpers/MAP.md) · [RPC reads](../src/browser/MAP.md) ·
[RPC writes](../src/mutation/MAP.md) · [interaction contracts](../../../docs/MAP.md)
