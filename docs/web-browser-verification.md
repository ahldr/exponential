# Web browser verification

**Task:** WEB-4 browser keyboard parity, clipboard, screen-reader smoke and
browser shortcut-conflict verification on the served build.

The later keyboard-only capture/find/edit/move/complete/reopen/undo acceptance
run with focus restoration, stale reload/retry and shared-command RPC
inspection is recorded in
[web keyboard verification](web-keyboard-verification.md).

## Reproduce

The opt-in verification script launches the served release build against an
ephemeral vault, drives real headless Chrome through the DevTools Protocol,
asserts the results and prints one JSON report. It never uses a personal vault
or browser profile and restores the system clipboard after its clipboard checks.

```sh
nix develop -c cargo build --release --locked -p exponential-daemon --example web
nix develop -c node crates/daemon/web/browser_verify.mjs
```

`browser_verify.mjs` accepts `--binary PATH` (default
`target/release/examples/web`) or `EXP_WEB_BINARY`, and `CHROME_PATH` selects
the Chrome/Chromium executable. Exit status is zero only when every recorded
assertion passes. The deterministic DOM suite also runs in `just web-check`;
new clipboard tests are in `crates/daemon/web/web-clipboard.test.js`.

## Recorded run: 2026-12-29

- **Host:** macOS 27.3 build 26C62, Apple M1 (`arm64`), pinned Nix shell, Node
  v24.22.3.
- **Browser:** Google Chrome 159.0.8154.113, headless (`--headless=new`) via
  CDP protocol 1.3, ephemeral profile.
- **Served build:** `target/release/examples/web --vault <temp> --lock-dir
  <0700 temp>`.
- **Fixture:** six tasks across `work.org` and `inbox.org` (`INBOX` Triage mail,
  `TODO` Plan launch, Pack spare batteries and Check tide tables, `DONE`
  Finished work, plus inbox Quick inbox task) with a private `0700` coordination
  directory. All temporary files and browser state were removed after the run.
- **Result:** script exited 0 with no failed assertions.

### Clipboard allow and deny

| Path | Observed evidence |
| --- | --- |
| Allow | With origin clipboard permissions granted, `y` on focused row `task-mail` announced `Task text copied.` and `navigator.clipboard.readText()` contained `Triage mail`; row focus remained on `task-mail`. |
| Deny + fallback | `Browser.setPermission` set `clipboard-write` to `denied` (read granted); `navigator.clipboard.writeText` rejected with `NotAllowedError`. `y` on row `task-plan` selected a temporary off-screen textarea, ran the selection copy fallback, announced `Clipboard access was denied or unavailable; task text copied using selection fallback.`, and clipboard readback contained `Plan launch`; focus restored to `task-plan`. |
| DOM coverage | `web-clipboard.test.js` covers async allow, promise rejection fallback, unavailable API fallback, fallback failure, focus restoration, temporary textarea cleanup, zero RPC/vault writes and announcement copy. The same helper backs task text, Copy ID/link and draft/capture copy controls. |

The script restored the previous system clipboard content without logging it.

### Canonical key map on the served app

| Check | Result |
| --- | --- |
| `Mod-K` | Palette opened as `role="dialog"` `aria-modal="true"`; focus moved to `#palette-input` (`aria-expanded="true"`); `Esc` closed it and restored focus to the prior row control. |
| `Mod-B` | Toggled list to board: route `/board`, title Board, `layout-board`, 4 columns and 6 cards; toggled back to `/tasks` List with `layout-list`. |
| `Mod-F` | Filter bar became visible and focus moved to `#view-filter-input` (`aria-label="Filter this view"`). |
| `x` on row vs detail | Row `task-batteries`: `x` checked its checkbox (`aria-checked="true"`), showed `1 checked` selection toolbar, kept route `/tasks` and left `work.org` byte-identical; a second `x` unchecked it. Detail `task-tide`: `x` completed it, announced `Completed “Check tide tables”.`, rendered `DONE` with a `Reopen task` control, and changed `work.org` to `* DONE Check tide tables` with `:LOGBOOK:`. |
| `Mod-Z` / `Mod-Shift-Z` | Completing `task-batteries` from Peek announced `Completed “Pack spare batteries”.`; `Mod-Z` announced `Undid Complete task.` and restored exact pre-mutation `work.org` bytes; `Mod-Shift-Z` announced `Redid Complete task.` and restored exact post-completion bytes; stale banner stayed hidden. |
| `Space` peek | On focused row `task-plan`, `Space` opened Peek without changing route `/tasks`; desktop sheet had `role="complementary"` `aria-modal="false"` and focus inside the sheet. Second `Space` closed Peek and restored focus to row `task-plan`. |
| `Ctrl-R` / `Mod-R` risk | CDP `Input.dispatchKeyEvent` for `Ctrl+R` and `Mod+R` reached the page with `defaultPrevented: false`; the app stayed connected on `/tasks`, wrote no bytes and dispatched no undo/redo. Reloading the page (`Page.reload`) cleared the in-memory token and showed the connection gate (`Not connected`, empty token field) because tokens are memory-only. `Ctrl+R`/`Mod+R` remain unbound in the default key map and Help. |
| IME composition suppression | On row `task-plan`, `e` opened `#edit-title` in `EDIT` mode. CDP `Input.imeSetComposition` composed `にほん`: `compositionstart` and `compositionupdate` fired, value became `Plan launchにほん`. `Escape` and `Enter` during composition arrived with `isComposing: true` (keyCode 27/13) and `defaultPrevented: false`; editor stayed open and no save or layer change occurred. After `compositionend`, `Esc` closed the editor, restored row focus, left `work.org` unchanged and issued zero `/api` RPCs. |
| Multi-tab stale | Two connected tabs to the same vault: detail `x` completed `task-plan` in tab A and wrote `* DONE [#B] Plan launch`. Tab B did not auto-reload (`data-completed="false"`), showed the role `alert` banner `The vault changed in another tab. Reload to show current data; the views below may be stale.`, status `Connected — vault changed`. Reload cleared the stale state, restored `Connected` status and showed the row completed. |
| Zoom/reflow | At 720×450 (200% zoom-equivalent viewport for 1440×900), page `scrollWidth` equalled client width 720; `.exp-board` was 688 px wide with `scrollWidth` 1268 and `overflow-x: auto` (board scroll contained inside `.exp-board`); palette measured x=40, y=54, right=680, bottom=369 inside viewport with no horizontal page scroll. At 320×844 page width was 320 with topbar 320 and board 288 px containing its 1143 px scroll; at 32 px root font-size (`body` computed 28px) with 1000×800 viewport page `scrollWidth` equalled client width 1000. |
| Browser-reserved conflicts | Help listed 24 `Browser-reserved conflicts` entries (Mod+W, Mod+T, Mod+N, Mod+Shift+N, Mod+L, Mod+J, Mod+H, Mod+D, Mod+P, Mod+S, Mod+O, Mod+R, F5, F6, F11, F12, Ctrl+Tab, Mod+Tab, Mod+Shift+Tab, Ctrl+Shift+Tab, Alt+ArrowLeft/Right, Tab, Esc) and 7 `Browser fallbacks` (Mod+K, Mod+F, Mod+B, Mod+A, Mod+Z, Mod+Shift+Z, Mod+Enter). Synthetic keyboard events for 16 representative reserved chords all had `defaultPrevented: false` and left the route unchanged. |
| Accessibility DOM smoke | Shell exposed `header[role="banner"]`, `nav[aria-label="Primary"]`, `main`, `#live-polite[role="status"]`, `#live-assertive[role="alert"]` and `#announcer`; the active row was visible and focus stayed on it; desktop Peek exposed `role="complementary"` `aria-modal="false"` with focus inside. |

### Supported-browser evidence and unverified checks

- **Verified:** Chrome 159.0.8154.113 on macOS 27.3 arm64 via headless CDP
  against the served release build, plus deterministic `jsdom` suites in the
  normal `web-check` run.
- **Unverified:** Safari 27.3/WebKit, Firefox/Gecko, Chromium on Linux/Windows,
  mobile browsers and a visible native browser window were not run. The 720×450
  and 32 px checks emulate zoom/reflow through viewport metrics and root font
  size rather than the browser zoom menu.
- **macOS VoiceOver smoke is unverified/missing:** VoiceOver was not launched or
  observed under this task's constraint against OS-level GUI automation, and no
  input-source or Accessibility settings were touched. The live regions,
  landmarks, dialog semantics and focus return above are DOM-level evidence,
  not a screen-reader pass.
- **Real OS IME is unverified/missing:** Japanese/Chinese/Korean and SCIM input
  sources were not switched or exercised. `Input.imeSetComposition` is a
  browser-level synthetic composition; real OS composition, dead keys and
  Option/AltGr behavior remain native-platform checks (dead keys/AltGraph are
  covered by deterministic DOM tests only).
- **Native browser accelerator interception is unverified:** CDP renderer input
  and synthetic events can show the app leaves reserved chords unbound and
  unprevented, but cannot observe Chrome chrome-level interception of shortcuts
  such as Mod+W, Mod+T, Mod+L, Mod+R/F5, Mod+1 or Ctrl+Tab.
- **Clipboard permission UI:** allow/deny used Chrome's CDP
  `Browser.setPermission`/`grantPermissions` rather than clicking a native
  browser permission prompt; the real `navigator.clipboard.writeText`
  allow/reject and selection fallback path were exercised.
- **Follow-up fixed by VIM-6:** mutating from a detail route previously updated
  detail content without refreshing the cached paged snapshot revision, so the
  3-second revision probe marked that detail tab stale even for its own
  completed write. `loadDetailTarget` now refreshes the snapshot revision after
  detail reloads; the regression is covered in `web-workspace.test.js` and the
  real-browser keyboard run in
  [web keyboard verification](web-keyboard-verification.md).
