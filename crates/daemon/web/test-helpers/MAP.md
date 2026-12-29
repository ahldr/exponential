# Browser test selection

Paths are relative to `crates/daemon/web`. Browser UI tests use a fresh jsdom
instance parsed from the real `index.html` against a loopback URL, with the
Vite-built CommonJS test client (`client.cjs`) loaded from `EXP_WEB_BUILD`.
`index.html` now carries only the sprite and `#app-root`; `createApp` mounts the
single Solid shell, route chrome (including the Solid selection toolbar),
drafts sidebar, `#view` workspace/secondary/detail/state surfaces, `#peek-region`
with the Solid Peek surface, the `#context-menu` root and Solid modal hosts
before the controller binds focus and menu DOM nodes. Tests never execute shell
scripts or fetch resources. Build the client and run one file from the
repository root:

```sh
nix develop -c sh -c 'export EXP_WEB_BUILD="$PWD/target/web-check"; node crates/daemon/web/build-web.mjs "$EXP_WEB_BUILD" app client visual; node --test crates/daemon/web/web-keys.test.js'
```

Then run `nix develop -c just web-check` for JS syntax checks, all three Vite
builds and every test file. Pure models (`workspace.test.js`, `composer.test.js`,
`dispatcher.test.js`, `drafts.test.js`, `export.test.js`, `fields.test.js`,
`history.test.js`) and static asset/perf-browser checks stay on `node:test`.
DOM suites use `test-helpers/test.js`, which registers `closeDocuments()` in
`afterEach`, and `test-helpers/client.js`, which wraps `createApp` in
`withBrowserGlobals`, installs app cleanup on the document and restores the
original global descriptors.

- New interaction test: copy the **import pattern** in `web-keys.test.js`.
  `test-helpers/dom.js` exports `createDocument`, `configureWindow`, `click`,
  `fire`, `press`, `allElements`, `allText`, `byClass`, `byTag`, `createClock`,
  `memoryStorage`, `settle`, `onDocumentClose`, `closeDocuments` and
  `withBrowserGlobals`. `test-helpers/rpc.js` exports `makeSnapshot`, `makeNode`,
  `makeFileRecord`, `createMockServer`, `createGate` and `createGatedClient`.
  Use `options.handlers` for scenario-specific RPC replies. Inspect
  `web-title-editor.test.js` for delayed writes. Do not add fake DOMs or custom
  selector parsers; use jsdom and stub only unavailable browser APIs or
  scenario geometry.
- Real UI in the harness: `web-<feature>.test.js` where feature is `workspace`,
  `list-solid`, `keys`, `tree`, `board`, `structure`, `bulk`, `capture`,
  `complete`, `title-editor`, `fields`, `feedback`, `drafts`, `history`, `shell`,
  `secondary-solid`, `clipboard` or `lifecycle`.
  `test-fixtures/list-fixture.jsx` renders the
  Solid `ListView` for the visual fixture's list/reading pages;
  `test-fixtures/board-fixture.jsx` renders the Solid `BoardView` for the
  visual fixture's board page; `test-fixtures/task-fixture.jsx` renders the
  Solid detail/Peek surfaces for the visual fixture's detail and Peek pages;
  `test-fixtures/visual-chrome-fixture.jsx` renders the visual fixture's Solid
  tabs, filter bar, command palette, banner, toast and empty state.
  Assert visible state, focus, selected IDs and emitted mutations. Avoid
  call-order assertions; dispose apps before closing windows and keep repeated
  mounts/idempotent disposal covered in `app-lifecycle.test.js`.
- Real persistence: `../tests/web_journey.rs` with `web_journey_driver.js`.
  Cargo passes the same `client.cjs` test build from `OUT_DIR` as
  `EXP_WEB_BUILD`; check temporary-vault bytes here, not in the RPC fake.
- Geometry and CSP: `visual.test.js`, `test-fixtures/visual.mjs` (compiled to
  `$EXP_WEB_BUILD/visual.js`), `CHROME_PATH`. Performance:
  `perf_browser.mjs` and [release harness](../../../../docs/web-performance.md).
  Served-build browser verification: `browser_verify.mjs` and
  [web browser verification](../../../../docs/web-browser-verification.md).
  A skipped browser check provides no evidence for native input or VoiceOver.
