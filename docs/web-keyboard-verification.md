# Web keyboard-only end-to-end verification

**Task:** VIM-6 real-browser keyboard acceptance for capture, find, edit, move,
complete/reopen, undo/redo and stale conflict handling on the canonical web
key map.

## Reproduce

The opt-in script runs the served release build against a temporary vault and
private `0700` coordination directory (`--lock-dir`, macOS `VaultMutations`),
launches headless Google Chrome with a fresh ephemeral profile, drives it only
through CDP `Input.dispatchKeyEvent` (no mouse, pointer, touch or wheel input),
asserts every result and prints one JSON report. It never uses a personal vault
or host browser profile and never prints or persists the session token. Cleanup
runs before report serialization on both success and error paths, confirms
process exit and vault/coordination/profile/root removal, and fails the run when
cleanup is unconfirmed. SIGINT/SIGTERM handlers clean detached server/Chrome
process groups and the temporary root before exiting 130/143.

```sh
nix develop -c cargo build --release --locked -p exponential-daemon --example web
nix develop -c node crates/daemon/web/keyboard_browser.mjs
```

`keyboard_browser.mjs` accepts `--binary PATH` (default
`target/release/examples/web`, or `EXP_WEB_BINARY`) and `--chrome PATH` (or
`CHROME_PATH`; default
`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`). It exits zero
only when all assertions pass. The script requires macOS because this acceptance
run uses real `VaultMutations` writes through `--lock-dir`.

## Recorded run: 2026-12-29

- **Browser:** Google Chrome `159.0.8154.113` at
  `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`, revision
  `@d5259508ce2741a8a95a777bc5322901f84ffbf2`, CDP protocol `1.3`, JS
  `15.9.128.73`, launched headless (`--headless=new`), 1440×900 viewport,
  ephemeral profile.
- **Host:** macOS 27.3 build 26C62 Apple M1 (`arm64`), pinned Nix shell,
  Node `v24.22.3`, `rustc 1.99.1 (58cf8f9c3 2026-10-13) (built from a source
  tarball)`.
- **Served build:** `target/release/examples/web --vault <temp> --lock-dir
  <0700 temp>`; the server reported `Editing: revision-checked title edits
  enabled`, and the script verified the lock directory mode was `0700`.
- **Input:** CDP `Input.dispatchKeyEvent` only — 205 `keyDown`, 2
  `rawKeyDown` (Mod+A select-all commands), 207 `keyUp`, zero pointer/mouse/
  touch/wheel events, US English layout tag `en-US`.
- **Cleanup:** confirmed in the report only after the Chrome process and
  loopback server exited and the filesystem paths were gone: `browserClosed:
  true`, `browserCloseError: null`, `serverClosed: true`, `profileRemoved:
  true`, `vaultRemoved: true`, `lockRemoved: true`, `tempRootRemoved: true`,
  `ok: true`, `errors: []`. A separate failing-binary run verified cleanup runs
  and reports the same truthful booleans on the error path (exit 1, `ok:
  false`, cleanup `ok: true`, zero remaining temp roots).
- **Signals:** separate SIGINT and SIGTERM runs of the script while server and
  Chrome were active exited `130` and `143`, left zero
  `exp-web-keyboard-browser-*` temp roots and zero processes matching the
  detached temp vault/profile paths.
- **Result:** script exited `0`, `ok: true`, 63 assertions passed, zero
  failed assertions. No non-loopback page requests were observed and the raw
  session token was absent from the report and error paths.

### Fixture (exact initial bytes)

`inbox.org` is CRLF with comments, Unicode and a project heading; `work.org`
is LF with a comment, Unicode and an inert `#+BEGIN_SRC` block. Both files are
created in a fresh temporary vault.

```text
inbox.org:
#+TODO: INBOX TODO NEXT ACTIVE WAITING | DONE CANCELLED\r\n
#+FILETAGS: :inbox:\r\n
# keep inbox bytes café ☕ — CRLF\r\n
* INBOX Seed inbox :seed:\r\n
:PROPERTIES:\r\n
:ID: task-seed\r\n
:END:\r\n
* TODO Project launch\r\n
:PROPERTIES:\r\n
:ID: project-launch\r\n
:EXP_TYPE: project\r\n
:END:\r\n

work.org:
#+TITLE: Work\n
#+TODO: TODO NEXT ACTIVE WAITING | DONE CANCELLED\n
# keep work bytes — Unicode ✓\n
* TODO Work task :ops:\n
:PROPERTIES:\n
:ID: task-work\n
:END:\n
#+BEGIN_SRC txt\n
literal <keep> & bytes\n
#+END_SRC\n
```

The initial revision tokens are `inbox.org` =
`4f911efdfd7914e9eaa7b5c7085ecf5496f64a13e2f463405f46ea3ac7dc56bc (266 bytes)`
and `work.org` =
`3e544b9b635d003047e96c584181cc75438793ba2b2c1f0aab7e7447f167685b (204 bytes)`.
Revisions use the shared `FileRevision` form `sha256 (bytes)`.

### Keyboard-only sequence

Recorded semantic sequence from the run:

```text
j
c → type “Keyboard acceptance task” → Tab → Tab → Enter → Tab → h → Mod+Enter
/ → type “Keyboard acceptance” → Enter → Tab ×3 → Enter
e → Mod+A → type “Keyboard acceptance renamed” → Mod+Enter
m p → ArrowDown → Enter
x → Mod+Z → Mod+Shift+Z → x
external edit inbox.org → wait for stale → e (refused) → m p (refused) → x (refused)
:reload Enter
e → Mod+A → type “Keyboard acceptance retried” → Mod+Enter
m p → ArrowDown → Esc (cancel)
Esc (close detail back to search hit)
```

No pointer, mouse or touch input was dispatched. The only DOM focus call was
the setup focus on the connection-gate token field; the token was typed with
keyboard events and the task journey began with `j` on `/outline`.

### Exact bytes, revisions and intended-span checks

Captured UUIDv7 in this run:
`1ea3e1c3-a201-7773-abac-2feeb747465c`.

| Stage | `inbox.org` bytes | `inbox.org` revision | `work.org` |
| --- | --- | --- | --- |
| initial | 266 | `4f911efdfd7914e9eaa7b5c7085ecf5496f64a13e2f463405f46ea3ac7dc56bc (266 bytes)` | unchanged |
| capture | 386 | `4efced1d25232c100df7e3b6676f76e465238cdeb7325e7180213d14a5c58ec4 (386 bytes)` | unchanged |
| search + detail open (read-only) | 386 | same bytes/revision | unchanged |
| title edit | 389 | `7969288d36e9818b78c433d08268e8efce886c794b97d84c6263412bf7a1b57f (389 bytes)` | unchanged |
| move to project | 390 | `503656d7c9b8b32e176ca841bddc7a4519096c73bc572b18e6258c89a9a6d1e5 (390 bytes)` | unchanged |
| complete | 502 | `e3a8181398b3ff712efb4a3429b9f84483da7a832839fbb6d35268c5255b12b8 (502 bytes)` | unchanged |
| undo complete | 390 | `503656d7c9b8b32e176ca841bddc7a4519096c73bc572b18e6258c89a9a6d1e5 (390 bytes)` | unchanged |
| redo complete | 502 | `e3a8181398b3ff712efb4a3429b9f84483da7a832839fbb6d35268c5255b12b8 (502 bytes)` | unchanged |
| reopen | 534 | `fa834847bdd0212120896684f3b9c58744d7deb11c2d663fe1892724241496af (534 bytes)` | unchanged |
| external edit appended | 565 | `31a87a7a7b99707644d2f0486b55a8c5a354911a15e4e6e947f78c8e493379fc (565 bytes)` | unchanged |
| explicit retry title | 565 | `91ea08113c1a31cbaf396571071ee68778353e79be8cac301f7818fa8eb51c6e (565 bytes)` | unchanged |
| picker cancel / final | 565 | `91ea08113c1a31cbaf396571071ee68778353e79be8cac301f7818fa8eb51c6e (565 bytes)` | unchanged |

At every stage `work.org` remained byte-identical to its 204-byte initial
revision `3e544b9b635d003047e96c584181cc75438793ba2b2c1f0aab7e7447f167685b (204 bytes)`, the vault contained only `inbox.org`
and `work.org`, and `:ID: 1ea3e1c3-a201-7773-abac-2feeb747465c`,
`:ID: project-launch` and `:ID: task-seed` were preserved. Exact intended
changes:

- **Capture** appended only:

  ```text
  * INBOX [#A] Keyboard acceptance task\r\n
  :PROPERTIES:\r\n
  :ID: 1ea3e1c3-a201-7773-abac-2feeb747465c\r\n
  :EXP_TYPE: task\r\n
  :END:\r\n
  ```

- **Title edit** changed only `Keyboard acceptance task` →
  `Keyboard acceptance renamed` in the captured headline.
- **Move** changed only the captured headline level `* INBOX …` →
  `** INBOX …` under `* TODO Project launch`.
- **Complete** changed the keyword to `DONE`, inserted
  `CLOSED: [2026-12-29 Tue 23:17]\r\n`, and inserted only this LOGBOOK entry:

  ```text
  :LOGBOOK:\r\n
  - State "DONE"       from "INBOX"      [2026-12-29 Tue 23:17]\r\n
  :END:\r\n
  ```

- **Undo** (`Mod+Z`) restored `inbox.org` byte-for-byte to the 390-byte move
  revision `503656d7c9b8b32e176ca841bddc7a4519096c73bc572b18e6258c89a9a6d1e5 (390 bytes)`; **Redo**
  (`Mod+Shift+Z`) restored the 502-byte completed revision
  `e3a8181398b3ff712efb4a3429b9f84483da7a832839fbb6d35268c5255b12b8 (502 bytes)`.
- **Reopen** removed the `CLOSED` planning line, changed `DONE` → `INBOX`, and
  prepended only the new state-log entry:

  ```text
  - State "INBOX"      from "DONE"       [2026-12-29 Tue 23:17]\r\n
  - State "DONE"       from "INBOX"      [2026-12-29 Tue 23:17]\r\n
  ```

- **External edit** appended exactly `# external edit café ☕ ✓\r\n`
  (565 bytes before retry). The explicit retry then changed only
  `Keyboard acceptance renamed` → `Keyboard acceptance retried` and preserved
  the external comment byte-for-byte.

### Focus restoration (activeElement)

| Path | Observed active element | Result |
| --- | --- | --- |
| initial keyboard navigation | `BUTTON.exp-row-open` row `task-seed`, route `/outline` | not body |
| composer open | `INPUT#composer-title` (`New task. Title focused.`) | not body |
| after capture | `BUTTON.exp-row-open` row `task-seed` | invoking row restored |
| search open (`/`) | `INPUT#search-input`, route `/search` | not body |
| search result activation | `BUTTON.exp-search-hit-open` `data-hit-id=aa68d8c3-…`, then detail open | keyboard Tab traversal focuses hit |
| detail open | `H1.exp-detail-title` “Keyboard acceptance task” | heading focused, not body |
| title edit open / save | `INPUT#edit-title` → `H1.exp-detail-title` “Keyboard acceptance renamed” | editor save restores heading |
| move picker open / move | first `BUTTON.exp-structure-option` “Move under Seed inbox”; after move `H1.exp-detail-title` | ArrowDown selects “Move under Project launch”; Enter applies; heading restored |
| completion / reopen | `H1.exp-detail-title` with toast “Completed … / Reopened …” and Undo action | toast does not steal focus; not body |
| undo / redo | `H1.exp-detail-title`; undo announcement `Undid Complete task.`, redo `Redid Complete task.` | toast dismissed on undo; focus preserved |
| stale detected and stale attempts | `H1.exp-detail-title`; announcements `The view is stale; reload before changing the vault.` | focus preserved, not body |
| explicit Reload | `H2#view-title` “Keyboard acceptance renamed”, route detail, stale hidden, status Connected | durable heading, not body |
| explicit retry save | `H1.exp-detail-title` “Keyboard acceptance retried” | not body |
| picker cancel | `BUTTON#detail-state-trigger` (`detail-state-trigger`) | durable detail trigger, zero bytes |
| detail close (`Esc`) | `BUTTON.exp-search-hit-open` with `data-hit-id=aa68d8c3-…`, route `/search?q=Keyboard%20acceptance` | hit trigger restored, not body |

### Stale conflict handling

After the reopened 534-byte state, the temp `inbox.org` was externally appended
with `# external edit café ☕ ✓\r\n` (565 bytes). The 3-second background
revision probe issued only `view.query` and showed the stale banner
`The vault state or local date changed. Reload to show current data; the views
below may be stale.` with status `Connected — vault changed`, without stealing
focus.

- Keyboard attempts `e`, `m p` and `x` were refused locally: all three
  announced `The view is stale; reload before changing the vault.`, issued
  **zero** RPCs (`attemptRpcCount: 0`), opened no editor or picker and left the
  565-byte external file byte-identical.
- Explicit Reload was keyboard `:` → type `reload` → `Enter` (palette showed
  `:reload`). It issued only reads:
  `system.ping`, `mutations.retry_scope`, `diagnostics.list`, `node.detail`,
  `view.query`. No automatic preview, apply or history call occurred
  (`autoRetryObserved: false`), and external bytes stayed intact.
- Explicit retry `e` → `Mod+A` → `Keyboard acceptance retried` →
  `Mod+Enter` issued `command.preview` then `node.edit_title` with
  `expected_revision` equal to the external 565-byte revision
  `31a87a7a7b99707644d2f0486b55a8c5a354911a15e4e6e947f78c8e493379fc (565 bytes)`,
  then refreshed `node.detail` / `view.query` and wrote only the intended title
  span.

### Shared-command paths (no bypass)

The observed mutation/preview RPC sequence on the loopback `/api` endpoint was
exactly:

```text
command.preview:node.create
node.create
command.preview:node.edit_title
node.edit_title
command.preview:node.set_parent
node.set_parent
command.preview:node.complete
node.complete
history.undo
history.redo
command.preview:node.reopen
node.reopen
command.preview:node.edit_title
node.edit_title
```

- Every non-history apply was immediately preceded by `command.preview` for the
  same command; previews carried only `command` and `params` (no `retry_scope`,
  `retry_key` or `actor_label`). History undo/redo intentionally have no
  preview and used the shared `history.undo` / `history.redo` methods.
- Every apply carried a non-empty `retry_scope`, non-empty `retry_key` and
  expected `actor_label`: `browser-capture` for `node.create` and
  `browser-preview` for `node.edit_title`, `node.set_parent`, `node.complete`,
  `node.reopen`, `history.undo` and `history.redo`.
- Previews and applies carried exact prior file revisions:
  `node.create` → initial 266-byte revision; `node.edit_title` → capture
  386-byte revision; `node.set_parent` → title-edit 389-byte revision;
  `node.complete` → move 390-byte revision; `node.reopen` → completed 502-byte
  revision; retry `node.edit_title` → external 565-byte revision.
- No unknown or direct mutation methods were observed, no `inbox.capture` was
  used for the managed create, no non-loopback page requests occurred, and all
  task operations went through the canonical keyboard command path with exact
  applied results matching the shared validation/preview pipeline.

## App gaps corrected by this ticket

The real-browser run exposed and fixed three gaps in the shared web shell:
detail routes now refresh the cached paged snapshot revision after a reloaded
detail read (`fetchRevisionProbe`), preventing a detail-route self-write from
being marked stale by the 3-second revision probe; opening a detail route now
focuses the detail heading when focus would otherwise fall to `body`, and
`Esc` on a detail surface without a detail layer dispatches `detail.close`;
closing a detail opened from search restores focus to its matching search hit
(`data-hit-id`) and falls back to the search input when the hit is gone.

Regression coverage lives in `crates/daemon/web/vim.test.js` (detail-surface
Esc/`detail.close`) and `crates/daemon/web/web-workspace.test.js` (search-hit
detail heading/Esc focus restore, detail reload snapshot revision refresh and
search hit `data-hit-id`).

## Checks run

- `nix develop -c node --check crates/daemon/web/keyboard_browser.mjs`
- `nix develop -c node --test crates/daemon/web/keyboard_browser.test.mjs` —
  7 passed: CDP command timeout/pending clear, socket close pending clear,
  WebSocket open timeout, truthful `terminateChild` failure and real detached
  child exit, confirmed cleanup removal, and truthful cleanup failure reporting.
- `nix develop -c node crates/daemon/web/keyboard_browser.mjs` — exit 0,
  `ok: true`, 63 assertions passed.
- Error-path cleanup check with a failing fake web binary — exit 1, report
  included `cleanup.ok: true` with all process/path booleans confirmed and zero
  remaining temp roots.
- Signal cleanup check — SIGINT exit 130 and SIGTERM exit 143, zero remaining
  temp roots, zero leftover detached server/Chrome processes.
- `nix develop -c just web-check` — 568 tests passed, 0 failed, 0 skipped.
- `nix develop -c just check` — formatting, build, Clippy, workspace tests and
  web-check passed (rerun after one unrelated flaky CLI stdout-failure test).
- `git diff --check` — clean.

## Supported-browser evidence and unverified checks

**Verified:** real headless Google Chrome 159.0.8154.113 on macOS 27.3 arm64
via CDP 1.3 against the served release web example with a temporary vault,
`0700` coordination directory and synthetic US-English keyboard events only.

**Unverified (not run, not claimed as passing):**

- Safari/WebKit browsers on macOS or iOS.
- Firefox/Gecko browsers.
- Chromium on Linux or Windows and mobile browsers.
- Physical keyboard hardware, non-US keyboard layouts, native key repeat and
  browser/OS dead keys.
- Real OS IME composition/input sources (Japanese, Chinese, Korean, SCIM,
  AltGr); only synthetic US-English key events were exercised.
- macOS VoiceOver and other screen readers.
- Native browser/OS accelerator interception (tab/window shortcuts, native zoom
  menu, browser chrome).
- Touch, pointer drag, mobile soft keyboards and coarse-pointer interaction;
  this run forbids pointer input.
- Native file pickers, native permission prompts, OS clipboard and native
  browser session restore.
