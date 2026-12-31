# 0017. Allow a one-shot local launch URL token for the web preview

**Status:** Superseded by [0020](0020-cli-first-core.md). Amended
[0015](0015-web-first-local-frontend.md) D-08 and its token provisioning
section. This changes an accepted security boundary and was reviewed and
merged before adoption.

## Context

ADR 0015 keeps the per-instance bearer token out of URLs, query strings,
history, browser storage, DOM attributes, logs and service-worker caches. The
local browser preview currently asks the user to copy the printed token into
the connection gate.

For the single-user local preview, `just web [vault]` should open the browser
directly from the example service's `--open` option. Passing the generated
token in the initial loopback navigation URL removes that copy step, but puts a
credential in a URL for a short window. It must not become persistent
authentication, a shareable deep link, or a query credential for `/api`, and
failure to remove it must not silently continue with the token still present.

## Decision

Allow a narrowly scoped one-shot launch token only for the local web example
and its browser launch path.

- **Launch contract.** After `WebServer::bind` succeeds and the
  OS-random per-instance token is generated, `--open` (used by `just web`)
  constructs `http://127.0.0.1:<port>/?token=<percent-encoded-token>` and
  invokes `open` on macOS or `xdg-open` on Linux. The token is encoded as a
  query value, including `+`, `/` and `=`. If the opener fails, the service
  prints a warning with the base URL, omits the token URL, keeps running and
  leaves the printed base URL/token usable for manual entry. The example stays
  alive with closed or non-terminal stdin until Ctrl-C; on a TTY, Enter stops
  it.
- **Shell consumption.** On startup the shell reads only a `token` query
  parameter from the page URL, percent-decodes its value without translating
  `+` to a space, and replaces the current history entry with
  `history.replaceState` removing `token` while preserving the path, other
  query parameters and hash. It verifies that the location no longer contains
  the token, and only then assigns the value to the password field through the
  `value` property and auto-connects once using the normal connection flow;
  invalid tokens show the normal connection error and manual retry.
- **Fail closed.** If `history.replaceState` is missing, throws, or appears to
  leave the token in place, the shell does not auto-connect with that token.
  It attempts `location.replace` on the stripped URL so the page reloads
  without the parameter and requires manual entry. If neither history nor
  location replacement is available, it disables auto-connect, uses the
  stripped URL for routing and last-route persistence, and strips `token` from
  routes written to or read from browser history/storage. A root URL with a
  preserved query/hash carries them through the last-route redirect.
- **Token boundary after launch.** Once stripped, the token remains page
  memory only. It must not enter `localStorage`/`sessionStorage`, drafts, DOM
  attributes, API URLs, referrer headers, telemetry, logs, notifications,
  service-worker caches or synced files. `/api` continues to reject every query
  string with HTTP 400 and accepts the token only in the bearer header. Asset
  responses retain `Cache-Control: no-store`, `Referrer-Policy: no-referrer`,
  the strict CSP and exact Host/Origin checks. The server never logs request
  URLs or tokens.
- **Manual provisioning remains supported.** The printed loopback URL and
  token still work without `--open`/with `--open` failure, and manual entry or
  retry after a bad launch token uses the connection gate.

## Alternatives

- **Keep manual copy/paste only.** Rejected as the default launch path because
  it was the reported friction; retained as the fallback.
- **Put the token in a URL fragment (`#token=...`).** Fragments are not sent
  to the server, but they remain in the URL/history and conflict with existing
  route/anchor state; the explicit query parameter with immediate replacement
  is simpler and tested end to end.
- **Persistent token URL, cookie, localStorage, keychain or service-worker
  cache.** Rejected: persistent bearer credentials expand exposure, conflict
  with ADR 0015 storage/CSP boundaries and are unnecessary for a per-run local
  service.
- **Accept a token query parameter on `/api` or the change feed.** Rejected:
  URL query credentials leak through logs, referrers and history and bypass the
  exact-origin/header contract. The exception is only the initial static-shell
  navigation, not an API or change-feed credential.
- **Disable auto-connect on any strip failure only.** Insufficient by itself:
  a token-bearing route could still reach history or last-route storage. The
  decision also sanitizes routing and persistence and prefers a stripped
  reload.

## Consequences and residual risks

- The launch URL exists in the initial navigation before deferred scripts run.
  It can be visible briefly in the address bar/UI, browser session or restore
  internals, crash diagnostics, or local process inspection. `open`/`xdg-open`
  receives the full URL in its process arguments, visible to local process
  listings while launching. Treat the launch URL as sensitive and never share
  it; this is acceptable only for a single-user loopback service.
- `history.replaceState` replaces the current history entry before any RPC,
  but browser internals, session restore, crash restoration or backups are not
  guaranteed to erase the original URL. This decision limits application
  exposure; it does not promise forensic erasure.
- A stale cached service-worker shell from a pre-0017 build may not contain
  the stripping code until the shell updates and reloads; the token can remain
  in the URL with that stale shell. Reload/update the shell before relying on
  launch URLs; manual entry remains safe.
- Reloading after a successful strip, restoring a session without the launch
  parameter, or restarting the service requires entering the token again.
  Auto-connect is one-shot per launch navigation.
- All existing ADR 0015 restrictions remain for `/api`, the change feed, TCP,
  persistent URLs, deep links, storage, logs and service-worker caches. ADR
  0015 D-08 and its token provisioning wording are amended only for this
  one-shot local launch path.
