# Offline, network and browser-storage verification

**Task:** WEB-5. **Date:** 2026-12-29. **Host:** macOS 27.3 (26C62), arm64.

This verifies the served release web example with internet access blocked at
the browser level, a temporary vault and an ephemeral headless Chrome profile.
It covers the WEB-5 acceptance checks from
[the web frontend design guide](frontend-design.md#36-performance-offline-and-rollout-budgets):
zero non-loopback requests, no remote assets or fonts, no second vault replica
or vault snapshot in browser storage, no tokens in storage or the
service-worker cache, and an explicit service-unavailable state when the local
service is stopped.

## Repeatable command

```sh
nix develop -c just web-offline-check
# equivalent direct command:
nix develop -c cargo build --release --locked -p exponential-daemon --example web
nix develop -c node crates/daemon/web/offline_browser.mjs
```

`offline_browser.mjs` creates a temporary vault (`inbox.org` and `work.org`
fixtures), a private `0700` coordination directory, and an ephemeral Chrome
profile; it removes them on success, error and `--keep-temp` is only for
diagnosis. It starts the release `web` example with `--vault` and `--lock-dir`,
parses the printed loopback URL and token, and launches
`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome` with:

```text
--headless=new --disable-gpu --no-first-run --no-default-browser-check
--disable-background-networking --disable-component-update --disable-sync
--disable-extensions --disable-component-extensions-with-background-pages
--disable-default-apps --disable-domain-reliability --no-pings
--host-resolver-rules="MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost"
--remote-debugging-port=0 --user-data-dir=<ephemeral-profile>
```

Host networking is not changed. The browser cannot resolve non-loopback names
and background networking flags are on. Chrome, Rust, Node and the test fixture
remain local; no personal vault is read.

When Chrome is unavailable the script prints
`{"available":false,"reason":"Chromium-family browser unavailable..."}` and
exits `77` instead of silently passing. `offline_browser.test.mjs` locks that
explicit skip behavior, the `--help` usage, and redaction of the launch token
from startup failure output, startup timeout output and navigation timeout
errors. The script creates the temporary vault/profile inside its cleanup
scope and fails if a non-`--keep-temp` run leaves the directory behind. The
script is not part of `just check`; run `just web-offline-check` when a
Chromium-family browser is present.

## Recorded release run

**Available browser:** Google Chrome `159.0.8154.113` (product
`Chrome/159.0.8154.113`, revision `@d5259508ce2741a8a95a777bc5322901f84ffbf2`,
JS `15.9.128.73`; headless user agent `HeadlessChrome/159.0.0.0`), path
`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`.

**Toolchain:** pinned Nix shell, Node `v24.22.3`, release
`target/release/examples/web` built from the worktree sources; asset version
`b7c62604feeaf7544524b7485555375aeaaa07b5d9ab7d9da5e4c4bc95499ab7`.

**Fixture:** temporary vault with `inbox.org` and `work.org` containing task
title `Offline proof task`, ID `web5-offline-task`, key `WEB5-OFFLINE`, body
sentinel `SecretBodySentinel-6d0a7f` and search term `findme`. Vault file
SHA-256 before and after the run (and after the offline shell load):

- `inbox.org`: `2ddd711b25c2b5e50692f2abba05d826fb71ab3aea488d28242eef5e02670fad`
- `work.org`: `16e0474b2314d3120b2c9ad4916e818002e3d6430ec231ef229f4d09866bc4c7`

The release run executed via `nix develop -c just web-offline-check` completed
in 1,953 ms with cleanup `temp_profile_removed: true`. It launched through the one-shot root URL `/?token=[redacted]`; the
shell replaced history to `/my-work` and later `/search?q=findme` with no
token remaining in the URL, `history.state`, DOM attributes/outer HTML, browser
cookies or storage. Only that single initial navigation request carried the
token; all other requests were token-free.

### Real browser flow exercised

All interaction used headless Chrome CDP input (`Input.dispatchMouseEvent`,
`Input.dispatchKeyEvent`, `Input.insertText`) against the served Solid/JS
bundle:

1. **List:** `/my-work` rendered 1 row with `WEB5-OFFLINE` and
   `Offline proof task`; the target row had `data-id="web5-offline-task"`.
2. **Detail:** row open + Enter navigated to `/tasks/web5-offline-task` and
   rendered `.exp-detail` with title and `findme` body text present.
3. **Search:** `#search-trigger` → `/search`, typed `findme`; search returned
   `Open Offline proof task` with `data: /search?q=findme`.
4. **Draft:** opened `#new-task`, typed
   `DraftKeepLocalSentinel-2c91 — do not submit`, observed device draft
   persistence, clicked close, then **Save draft**. The sidebar showed the
   capture draft for `inbox.org` with `Draft saved locally`; no capture or
   mutation was submitted.

CSP violations, page errors and unhandled rejections in `window.__expAudit`
were `[]` after the online flow and again after the offline shell load.

### Served assets, headers and remote-reference audit

The script fetched all 23 served shell resources: the 21-entry
`STATIC_ASSETS` allowlist (including `/`, `/boot.js`, `/app.js`, `/app.css`,
`/manifest.webmanifest`, `/favicon.ico`, `/pwa-policy.js`,
`/SOLID-LICENSE.txt`, local fonts/notices and local icons) plus `/sw.js` and
`/asset-version.json`. Every response was HTTP 200 with:

- `Cache-Control: no-store`
- strict CSP:
  `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; manifest-src 'self'; worker-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`
  (no `unsafe-inline`/`unsafe-eval`)
- `Referrer-Policy: no-referrer`
- `X-Content-Type-Options: nosniff`
- `Cross-Origin-Resource-Policy: same-origin`
- `Service-Worker-Allowed: /` on `/sw.js` with the served asset-version
  prelude and single local `importScripts("/pwa-policy.js")`

API probes to `/api`, `/api?token=probe` and `/api/unknown` also returned
`no-store` and `nosniff`. HTML references are root-relative (`/boot.js`,
`/app.js`, `/app.css`, `/manifest.webmanifest`, `/icons/icon.svg`,
`/favicon.ico`); there are no inline styles/scripts or event handlers. All
`app.css` `url(...)` references are local `/fonts/*.woff2` files from the
allowlist; all four manifest icons are local `/icons/*` entries; active fonts
observed in the browser network log were the local WOFF2 files only. Scanning
served HTML/CSS/JS/manifest/SW/version JSON found **0** `http://`, `https://`,
`ws://`, `wss://`, `ftp://` or protocol-relative remote references.

### Network log proof

CDP `Network` was enabled on the page session and the service-worker target,
with browser-level `Target.setAutoAttach` pausing the service worker until
`Network.enable` completed (so install/cache fetches were captured too). The
run asserted `autoAttachError === null`, the `/sw.js` service-worker target was
auto-attached with `waitingForDebugger: true`, and its 22 install requests
covered all 21 `STATIC_ASSETS` entries (plus the duplicated `/pwa-policy.js`
import/cache request).

- **64 total requests** across targets `page` and `service_worker`:
  50 before stopping the service and 14 after stopping it. The online count
  varies by one between runs (an earlier recorded run observed 65 total / 51
  online / 14 offline) because one duplicate shell/favicon request varies with
  service-worker timing; the offline count and loopback-only result do not.
- **0 non-loopback requests**, **0 WebSocket requests**, **0 online network
  failures**. Every request URL was on the exact loopback origin
  `http://127.0.0.1:<ephemeral>` (25 unique request paths in both runs, all local shell,
  font, icon, `/api`, `/asset-version.json`, `/?token=[redacted]`, or
  `/tasks/web5-offline-task`).
- After stopping the release service (port confirmed closed), navigating to
  `/tasks/web5-offline-task` was served from the service-worker cache:
  document response `200 text/html`, `fromServiceWorker: true`,
  `fromDiskCache: true`, `encodedDataLength: 0`. The 14 offline requests were
  loopback-only; the only failures were 2 `net::ERR_CONNECTION_REFUSED` for
  `/asset-version.json` probes, as expected with the local service stopped.
- The service-worker install cached exactly the 21 shell allowlist entries
  under one versioned cache
  `exponential-shell-b7c62604feeaf7544524b7485555375aeaaa07b5d9ab7d9da5e4c4bc95499ab7`;
  no `/api`, `/asset-version.json`, `/sw.js`, `.org` path, token, vault title,
  vault body or draft content appeared in Cache Storage.

### Browser storage audit after the flow

Audited in-page and through CDP (`Network.getAllCookies`) after the
list/detail/search/draft flow:

- **localStorage:** 4 keys (510 total characters):
  - `exponential.web.active-vault` — vault ID pointer only.
  - `exponential.web.drafts.<vault>` — explicit capture draft envelope
    (`exponential.web.drafts` schema v1) containing the typed draft text,
    destination `inbox.org`, the base file revision and a future `expires_at`;
    no vault title/body sentinel and no token.
  - `exponential.web.search-recents.<vault>` — `["findme"]`, the user-typed
    search term only (allowed device-local recents).
  - `exponential.web.last-route.<vault>` — `"/search"`, route preference only
    (allowed device-local UI state).
  - All power-of-two allowed device-local key forms (preferences, keymap,
    saved views, display overrides, capture prefs, sidebar state) are
    classified separately in the script; only the four above existed after
    this flow. No vault snapshot, task title, body text, token or offline
    queue key was present.
- **sessionStorage:** `{}` (empty).
- **IndexedDB:** `indexedDB.databases()` = `[]`.
- **Cache Storage:** one cache with 21 entries, all exact local shell assets,
  all status 200 / GET, with 0 hits for token, vault title/body sentinel or
  draft sentinel.
- **OPFS:** `navigator.storage.getDirectory()` walk = `[]` (no entries).
- **Service workers:** one registration, scope `http://127.0.0.1:<port>/`,
  script `/sw.js`, `active: "activated"`, no waiting/installing worker,
  `registration.sync.getTags()` = `[]`, controller active on the page.
- **Cookies:** `document.cookie` empty and CDP `Network.getAllCookies` count
  `0`.
- **Storage estimate:** `usageDetails.caches` = 3,350,272 B,
  `serviceWorkerRegistrations` = 6,669 B; no IndexedDB/OPFS/localStorage bulk
  vault copy. No token appeared in any storage value, cache entry,
  `history.state` or the live DOM.

### Stopped-service offline shell state

With the local release service stopped and port closed, the service worker
served the shell for `/tasks/web5-offline-task`. After boot the UI showed:

- `#service-unavailable` with `role="alert"`,
  `data-state="service-unavailable"` and text: “Local service unavailable.
  The browser shell is cached, but vault data is not; start the local service
  and choose Retry. The exp CLI remains available offline.” plus a `Retry`
  button.
- `#status` = `Local service unavailable`; connection pill and app shell
  `data-state`/`data-connection` = `offline`; connection gate hidden; New task
  disabled with reason `Local service unavailable; start the service and
  retry`.
- **No cached vault data:** `Offline proof task`,
  `SecretBodySentinel-6d0a7f` and the draft sentinel were absent from the
  rendered DOM; `#view` text was exactly `""`, drafts section
  `hidden: true`, composer closed; New task was disabled with title
  `Local service unavailable; start the service and retry`.
- **No offline write queue:** a full browser-storage snapshot (localStorage,
  sessionStorage, cookies, IndexedDB, OPFS, service-worker registrations and
  sync tags, plus Cache Storage entry URLs/methods/status/sizes/SHA-256
  contents) was compared before and after the offline navigation. It was
  identical: 21 cache entries before and after with identical cache snapshot
  SHA-256 `cb452f3d9902198f44fe5d3f49f335037d3a2023d3ef96449be8eb8fffe5675b`
  and storage snapshot SHA-256
  `d625e34108b3b81313a7107e5448031991aa555d8d3bdf7cdaa78c422b106fd0`
  in this recorded run (hashes include the ephemeral loopback port);
  OPFS entries `0`, sync tags `[]`; service worker still controlled the page;
  no pending mutation/composer state existed.
- Vault file SHA-256 values were unchanged after the offline shell load.

## Limits and unverified targets

- Only local macOS arm64 with headless Google Chrome `159.0.8154.113` was
  exercised. Linux CI, Safari/WebKit, Firefox/Gecko and installed GUI PWA
  behavior were not run.
- Internet blocking uses browser-level `--host-resolver-rules` and disabled
  background networking; host networking itself was not altered. The CDP
  network log covers the page and service-worker targets; Chrome-internal
  processes outside those targets are not captured, though their background
  networking is disabled and non-loopback DNS is blocked.
- This is headless CDP verification, not manual GUI input, native IME,
  clipboard, VoiceOver/screen-reader or OS-level network-namespace testing.
- The script uses `--lock-dir` to enable editing capabilities for the draft
  composer flow; no vault write was submitted and exact fixture hashes stayed
  unchanged. Device-local drafts/recents/last-route are explicitly allowed
  local state, not a vault replica or offline queue.
