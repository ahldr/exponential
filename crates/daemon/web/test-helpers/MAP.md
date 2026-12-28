# Browser test selection

Paths are relative to `crates/daemon/web`. Run one file from the repo root:
`nix develop -c node --test crates/daemon/web/web-keys.test.js`.
Then run `nix develop -c just web-check` for all JS syntax and test checks.

- New interaction test: copy the **import pattern** in `web-keys.test.js`.
  `test-helpers/dom.js` exports `createDocument`, `domEvent`, `createClock`,
  `memoryStorage`, `settle`. `test-helpers/rpc.js` exports `makeSnapshot`,
  `makeNode`, `createMockServer`, `createGate` and `createGatedClient`.
  Use `options.handlers` for scenario-specific RPC replies. Inspect
  `web-title-editor.test.js` for delayed writes. Avoid copying a fake DOM.
- Pure behavior: `workspace.test.js`, `vim.test.js`, `dispatcher.test.js`,
  `fields.test.js`, `drafts.test.js`, `history.test.js` or `composer.test.js`.
- Real UI in the harness: `web-<feature>.test.js` where feature is `workspace`,
  `keys`, `tree`, `board`, `structure`, `bulk`, `capture`, `complete`,
  `title-editor`, `fields`, `feedback`, `drafts` or `history`. Assert visible
  state, focus, selected IDs and emitted mutations. Avoid call-order assertions.
- Real persistence: `../tests/web_journey.rs` with `web_journey_driver.js`.
  Check temporary-vault bytes here, not in the RPC fake.
- Geometry and CSP: `visual.test.js`, `test-fixtures/visual.js`, `CHROME_PATH`.
  Performance: `perf_browser.mjs` and [release harness](../../../../docs/web-performance.md).
  A skipped browser check provides no evidence for native input or VoiceOver.
