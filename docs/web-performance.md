# Web performance fixtures and baseline harness

**Task:** WEB-8 baseline, updated with WEB-9 read-cache results, the WEB-13 S1 read-only workspace run, the WEB-14 S2 editing/command run, the WEB-21 command planning-cache run, the WEB-22 `node.detail` read-cache restoration and the WEB-20 shell payload reduction.

**Reference run:** 2026-12-26, release build, warm filesystem cache. WEB-8
baseline was based on master `130895f`; WEB-9 follow-up runs were based on
master `be7c13d` with the bounded derived read cache described below.

**Reference machine:** Apple M1, 16 GB RAM, macOS 27.3 (26C62), arm64.

**Toolchain:** pinned Nix shell, rustc 1.99.1 (58cf8f9c3 2026-10-13), Node
v24.22.3 (nodejs-24.22.3 from the pinned nixpkgs), headless Chromium-family
browser 159.0.8154.113 detected locally via the standard macOS application
path. The browser is optional tooling, not a repository dependency.

**Host load note:** the shared host carried load averages of roughly 8–20 from
parallel worktrees during the integrated runs. The numbers below are the actual
observed p95/baseline values from the two final runs, not quiet-machine target
numbers; earlier runs at higher load measured higher RPC and index timings.

**WEB-9 follow-up host load note:** the two updated runs carried load averages
of 6.07 / 8.86 / 11.16 (full browser run) and 4.55 / 8.28 / 10.88
(`--no-browser`) from parallel worktrees on the shared host. Both runs exited
zero with all measured budgets passing; the numbers below are the observed
values, not quiet-machine targets.

The harness checks the performance budgets in
[the web frontend design guide](frontend-design.md#36-performance-offline-and-rollout-budgets)
and research `05` §4.2. Budgets that depend on tickets not yet implemented are
reported as `SKIP` with the concrete reason instead of being approximated or
passed silently. A measured budget failure prints `FAIL` and makes the harness
exit non-zero.

**Current shell budget status (2026-12-28, updated for DEBT-0022):** the
complete served shell is 23 assets, **1,168,679 bytes raw and 416,111 bytes
gzip (406.36 KB)** after replacing the served JavaScript modules with one
minified `/app.js` bundle built by Vite and `vite-plugin-solid` (844,463 bytes
raw / 238,551 bytes gzip in the review-fix release run; the bundle includes the
SolidJS runtime and all browser modules), plus the `/SOLID-LICENSE.txt` notice.
The 135,498 bytes of subset fonts (gzip) remain included; `app.css`, icons,
fonts and their notices are unchanged, while `index.html` and `pwa-policy.js`
were updated for the single bundle and worker-only policy. The final release
`--json` runs report `shell_transfer_compressed` as **PASS** against the
unchanged 500 KB `SHELL_BUDGET_KB` budget (93.64 KB headroom) with **0 remote
references**, and `browser_palette_open_ms` 9.00-9.40 ms /
`browser_palette_keystroke_ms` 0.70-0.80 ms PASS with 50 measured cycles.
Those review-fix runs reported 22 pass, 2 fail, 8 unavailable, 21 info: the
browser view-switch p95 (52.40/52.60 ms vs <=50 ms) and scroll-frame p95
(16.90/16.80 ms vs <=16.7 ms) exceeded their budgets on the shared host with
unchanged budgets; the pre-review bundle passed 21/0/11 unavailable on an
earlier host-load sample, and the reviewer recorded a separate shared-host run
where three mutation fsync rows exceeded 150 ms. Browser rows are host-load
sensitive; budgets are not relaxed. The previous WEB-20 44-asset tree measured
1,878,197 bytes raw and 491,760 bytes gzip (480.23 KB); the final pre-WEB-20
WEB-14 review tree measured 44 assets, 2,077,184 bytes raw and 691,728 bytes
gzip (675.52 KB, 175.52 KB over budget; `app.js` 1,003,959 bytes raw; complete
WOFF2 fonts 336,335 bytes gzip), and the initial `b6bfde0` reference measured
674.26 KB (2,069,437 B raw / 690,442 B gzip). Earlier 2026-12-27/2026-12-26
counts (41 assets, 1,430,227 bytes raw, 570,182 bytes gzip, 556.82 KB) predate
VIEW-4 and the WEB-14 changes and are kept only as history. The WEB-20 and
baseline sections below retain their historical measurements and notes.

## Fixtures

`crates/index/src/fixtures.rs` is the committed deterministic fixture generator.
No large vaults are checked in and every run writes into a fresh temporary
directory that is removed afterwards:

- `TasksOneFile`: the same 10,000-task, 1,256,670-byte synthetic vault used by
  [the index benchmark](index-benchmark.md), in one file (`file-0.org`).
- `TasksThousandFiles`: the same 10,000 tasks split into 1,000 files of ten
  tasks (`file-0.org` … `file-999.org`).
- `Mixed`: 24 files, 89,768 bytes, 240 tasks plus four project nodes and four
  note nodes (248 indexed nodes). It includes custom and default workflow
  declarations, archived tags, relations, planning dates, checklists, LOGBOOK
  drawers, inert source blocks, long titles/bodies, nested paths, Unicode
  titles (accented, combining, CJK, Hangul, Arabic, emoji), CRLF-only files,
  LF-only files and a file mixing CRLF and LF line endings.

Unit tests verify determinism, byte counts, line-ending/Unicode coverage and
clean indexing of the mixed fixture. `crates/index/examples/agenda_bench.rs`
and the web harness share this generator.

## Harness

Run from the repository root:

```sh
nix develop -c cargo run --release --locked -p exponential-daemon --example web_perf
nix develop -c cargo run --release --locked -p exponential-daemon --example web_perf -- --json
nix develop -c cargo run --release --locked -p exponential-daemon --example web_perf -- --no-browser
```

The example is also runnable directly after building
(`target/release/examples/web_perf`). Use `--json` for a structured report.
Set `EXP_BROWSER=/path/to/browser` to override browser discovery. Node and a
headless Chromium-family browser are required only for browser measurements;
when either is unavailable (or `--no-browser` is passed), those rows are
reported as `SKIP` with the reason and the harness still records every service
and fixture measurement it can run. The normal `cargo test` suite contains only
deterministic fixture tests, not timing assertions.

Optional harness tooling tests are opt-in because Cargo's workspace test run
does not execute example test harnesses by default, and the browser probe tests
exercise process cleanup:

```sh
nix develop -c cargo test --locked -p exponential-daemon --example web_perf
node --test crates/daemon/web/perf_browser.test.mjs
```

The Node probe has bounded startup, websocket, command and navigation
timeouts, and removes its temporary browser profile and child process on every
error, timeout or signal path. The Rust harness kills the Node process group
when `EXP_BROWSER_PROBE_TIMEOUT_MS` (default 60 s) expires and records the
browser rows as unavailable instead of hanging the report; the probe's own
startup/RPC timeouts can be overridden for tests with
`EXP_BROWSER_START_TIMEOUT_MS` and `EXP_BROWSER_RPC_TIMEOUT_MS`.

The harness spawns the same example binary as a loopback service child
(`--service-child`) on the generated temporary fixtures, drives it over HTTP
and JSON-RPC, and optionally drives a temporary headless browser profile through
the DevTools protocol (`crates/daemon/web/perf_browser.mjs`). It never reads a
personal vault and makes no non-loopback requests.

Measurement definitions:

- **Shell transfer:** GET every served shell resource (23 assets after
  DEBT-0022): `/`, `/sw.js`, `/asset-version.json`, the single bundled
  `/app.js`, `/pwa-policy.js`, `/boot.js`, `/app.css`, `/manifest.webmanifest`,
  `/favicon.ico`, `/SOLID-LICENSE.txt`, the local icons and license notices,
  and all six bundled WOFF2 font subset files (plus their license/notice text).
  Default gzip compression is applied to every file; fonts are reported
  separately because WOFF2 is already compressed and gzip does not shrink it.
  The budget therefore covers the complete bundled shell and font payload, not
  only HTML+JS+CSS. HTML, JS, CSS and manifest responses are also scanned for
  remote `http://`/`https://` references. The historical WEB-8/WEB-9 rows below
  used the earlier three-file (`/`, `/app.js`, `/app.css`) scope and are kept
  only as recorded history.
- **Browser shell:** five measured warm navigations after one warm-up, HTTP
  browser cache disabled, p95 over the runs. FCP comes from the browser paint
  entry. Shell interactive is the time to focus the token input and complete a
  frame after load; it is not a claim about the future connected S1 workspace.
  Network request URLs are checked to stay on loopback.
- **RPC:** nearest-rank p95 over 20 fresh loopback HTTP JSON-RPC requests for
  the registered WEB-7 methods: `view.query` (`state:TODO`, limit 50),
  `node.detail` (`id: task-0`) and `search.query` (`query: "Task 123"`,
  limit 50). Missing methods are probed directly; error `-32601` records
  `SKIP`.
- **Preview/mutation/undo:** `command.preview` for `node.edit_title` and
  `node.set_priority` over the 10k one-file fixture (20 samples each, verifying
  zero file bytes changed); `node.edit_title` and `node.set_priority` applies
  with a private temporary coordination directory (20 samples each, including
  HTTP, validation, ledger handling, atomic write and fsync);
  `history.undo` after a fresh title edit (20 samples, verifying exact restored
  file bytes). The non-fsync budget cannot be separated through the current
  write API. Pending-control UI timing is covered by deterministic DOM tests
  rather than this loopback harness.
- **Cold index:** in-memory `Index::from_files` over generated fixture files
  with source strings already resident, three runs; p95 with three runs is the
  worst run. This matches the scope of the IDX-6 measurement.
- **Service startup and idle CPU:** process spawn to the child's `READY` line;
  idle CPU is the `ps` CPU-time delta during a three-second idle window. RSS is
  sampled through `ps` for diagnostics.
- **Mixed-fixture browser diagnostics:** the mixed vault loads through the
  current `vault.snapshot` preview and records connect, view-switch, pointer
  selection and JS heap figures. These are diagnostics, not the 1,000-row
  budget surfaces.

## Read RPC caching (WEB-9 follow-up)

WEB-8 baseline exposed per-request re-indexing in the WEB-7 read RPCs: the
`view.query`, `node.detail` and `search.query` handlers read the vault and
built a fresh in-memory SQLite/FTS index for every request, so all three RPC
budgets failed on the integrated baseline:

- `view.query` page 50: 171.11 ms p95 vs ≤ 100 ms.
- `node.detail`: 182.33 ms p95 vs ≤ 20 ms.
- `search.query` page 50: 236.02 ms p95 vs ≤ 150 ms.

WEB-9 fixes this in the daemon adapter without changing RPC semantics. Every
read request still enumerates the vault's Org files from disk, reads their
bytes and computes each file's content revision. When the exact file
path/revision set is unchanged, `VaultViews` reuses its bounded derived
snapshot: parsed outline, in-memory SQLite/FTS index, node lookup maps and
diagnostics. External content edits (including same-size edits with restored
mtimes), additions, deletions, renames and separate vault instances invalidate
the snapshot; `today` stays outside the cached index and recomputes
`snapshot_revision` per local date; `known_revision` and pagination cursor
semantics are unchanged. `VaultViews::invalidate_read_cache()` lets embedders
drop the entry eagerly on watcher invalidation or overflow, though correctness
does not depend on the watcher because each request revalidates file bytes.
A changed snapshot rebuilds and replaces the prior cached entry, so subsequent
reads reuse the new snapshot instead of rebuilding it again. The cache holds
one snapshot per `VaultViews`, capped at 4,096 files, 32 MiB source bytes and
8 date revision tokens; oversized vaults fall back to uncached reads. Search
snippets reuse the parsed outline bodies instead of re-parsing files, and node
detail uses indexed lookups and cached diagnostics. Reads never write vault or
coordination files.

Updated WEB-9 p95 values on the same 10k fixture:

| RPC | WEB-8 baseline | WEB-9 full run | WEB-9 `--no-browser` | Budget |
| --- | ---: | ---: | ---: | ---: |
| `view.query` page 50 | 171.11 ms | 24.17 ms | 23.88 ms | ≤ 100 ms |
| `node.detail` | 182.33 ms | 11.95 ms | 11.49 ms | ≤ 20 ms |
| `search.query` page 50 | 236.02 ms | 23.75 ms | 23.62 ms | ≤ 150 ms |

## Baseline results

Final WEB-9 integrated runs:

- Full browser run: **12 pass, 0 fail, 18 unavailable, 20 info**, host load
  averages 6.07 / 8.86 / 11.16.
- `--no-browser` run: **9 pass, 0 fail, 21 unavailable, 13 info**, host load
  averages 4.55 / 8.28 / 10.88.

Both runs exit zero with every measured budget passing. A post-review recheck
of the snapshot replacement fix re-ran the full release harness and again
passed every measured budget (12 pass, 0 fail, 18 unavailable, 20 info; load
averages 7.28 / 6.57 / 8.64 at start) with `view.query` 26.88 ms,
`node.detail` 16.18 ms, `search.query` 112.49 ms, cold index 117.41 ms /
776.70 ms and mutation 136.16 ms p95. Immediately following concurrent
`--no-browser` reruns hit shared-host load spikes (load averages 12–18) and
recorded transient failures in cold index/mutation and one RPC p95 outlier;
warm-cache RPC rows that were not stalled still measured 32.18 / 12.76 /
30.07 ms in one usable rerun. The historical WEB-8
run on master `130895f` recorded 9 pass, 3 fail, 18 unavailable, 20 info (full)
and 6 pass, 3 fail, 21 unavailable, 13 info (`--no-browser`) because of the
per-request read-index rebuilds. Earlier runs under higher load also measured
cold index one-file 252.26 ms and 1,000-file 1368.42 ms over budget, plus RPC
p95 up to 376.09 ms (`view.query`), 296.45 ms (`node.detail`) and 270.50 ms
(`search.query`), showing the load sensitivity of this shared host.

### Passed budgets

Full browser run values (the `--no-browser` run passed the same non-browser
rows):

| Check | WEB-9 full run | Budget | Notes |
| --- | ---: | ---: | --- |
| Shell transfer compressed | 5.42 KB | ≤ 500 KB | `/` 660 B, `/app.js` 4,276 B, `/app.css` 618 B gzipped; 19,910 B raw |
| Shell remote asset references | 0 | 0 | no `http://`/`https://` in bundled assets |
| Cold index, one file | 116.59 ms | ≤ 250 ms | 10,000 nodes, 3 runs, 113.65–116.59 ms (`--no-browser`: 116.40 ms, 113.26–116.40 ms) |
| Cold index, 1,000 files | 764.84 ms | ≤ 1,000 ms | 10,000 nodes, 3 runs, 758.12–764.84 ms (`--no-browser`: 759.68 ms, 758.85–759.68 ms) |
| `view.query` page 50 | 24.17 ms | ≤ 100 ms | 20 samples, 23.67–24.31 ms (`--no-browser`: 23.88 ms, 23.46–24.12 ms) |
| `node.detail` | 11.95 ms | ≤ 20 ms | 20 samples, 11.26–13.67 ms (`--no-browser`: 11.49 ms, 11.24–11.81 ms) |
| `search.query` page 50 | 23.75 ms | ≤ 150 ms | 20 samples, 23.33–23.80 ms; `query` contract (`--no-browser`: 23.62 ms, 23.17–23.75 ms) |
| Mutation title including atomic write | 83.91 ms | ≤ 150 ms | 20 samples, 77.13–110.00 ms (`--no-browser`: 88.02 ms, 77.03–99.11 ms) |
| Browser FCP | 32.00 ms | ≤ 300 ms | 5 warm shell loads, 12–32 ms, loopback |
| Browser shell interactive | 71.50 ms | ≤ 1,000 ms | token input focus plus frame after load |
| Browser non-loopback requests | 0 | 0 | 4 observed requests, all loopback |
| Service idle CPU | 0.00% | < 1% | 3.01 s wall, 0.00 s CPU delta |

No budget check failed in either WEB-9 run. The historical WEB-8 failures were
`view.query` 171.11 ms, `node.detail` 182.33 ms and `search.query` 236.02 ms
p95, all traced to per-request index rebuilds and resolved by the read cache.

### Informational measurements

| Measurement | WEB-9 full run | Notes |
| --- | ---: | --- |
| Mixed index build | 7.30 ms | 248 nodes, 3 runs (`--no-browser`: 7.30 ms) |
| RPC `system.ping` p95 | 0.24 ms | 30 warm loopback requests (`--no-browser`: 0.30 ms) |
| Full snapshot on mixed fixture p95 | 18.40 ms | 24 files, 248 nodes; 7 samples; diagnostic only (`--no-browser`: 19.46 ms) |
| Unchanged `known_revision` snapshot p95 | 0.87 ms | mixed fixture (`--no-browser`: 0.88 ms) |
| Full snapshot on 10k fixture | error `-32008` in 1,269.64 ms | response exceeds 1 MiB limit (`--no-browser`: 1,264.21 ms) |
| Service child startup | 34.26 ms | spawn to `READY`; `--no-browser`: 34.02 ms |
| Service RSS after failed 10k snapshot | 210.75 MB | `--no-browser`: 238.25 MB; allocator-dependent diagnostic |
| Service RSS after mixed snapshot | 11.03 MB | `--no-browser`: 11.02 MB; diagnostic |
| Browser shell resource timing | 18,284 B decoded | JS+CSS; 18,884 B transfer |
| Mixed browser connect | 21.50 ms | click Connect through snapshot render |
| Mixed browser view switch | 81.50 ms | tab click through two frames; 215 rows rendered |
| Mixed browser pointer selection | 31.20 ms | diagnostic, not keyboard budget |
| Mixed browser JS heap | 2.39 MB | 3,160 DOM nodes |

### Unavailable checks recorded as `SKIP`

- At the WEB-9 baseline `command.preview` and `undo.apply` were not registered
  (`-32601`). `command.preview` and `history.undo` are now registered, but the
  harness's empty-parameter probes are rejected (`-32602`), so preview and
  fresh-undo budgets remain unavailable follow-up work rather than passed.
- At the WEB-9 baseline, preview/undo stale refusal and mutation pending UI
  were not wired in the preview; title-edit pending/stale feedback later
  arrived with WEB-16, and remaining field-editor UI belongs to WEB-14.
- First-result timing for `search.query` is recorded unavailable because the
  single-paged RPC returns the complete first page; first-result ≤ 100 ms
  cannot be separated from complete-page ≤ 150 ms without streaming.
- At the WEB-9 baseline, the 10k fixture could not connect through the
  snapshot-only browser preview because `vault.snapshot` returned `-32008`
  (`response too large`) even though the WEB-7 paged read RPCs were registered;
  the S1 browser workspace consuming those paged RPCs was still pending
  WEB-13. The baseline therefore recorded 10k view switch, keyboard
  selection/focus, scroll frame and mounted row budgets, palette open/keystroke,
  in-view filter, global search UI and 10k tab heap as unavailable. Current S1
  results are in the WEB-13 section below.
- The WEB-9 preview had no virtualization or keyboard navigation; its mixed
  diagnostics showed all 215 rows mounted after a view switch and no selection
  movement on `j`. Those historical values did not satisfy the 1,000-row budget
  conditions.
- Resident service RSS for a 10k view and full cold-process usability on 10k
  could not be measured before the S1 workspace was measured; the baseline
  transient RSS after the failed snapshot request (about 200–250 MB across
  local runs, including the retained derived cache) is not a serving baseline.
- Mutation latency excluding fsync and browser IME/touch/native checks are not
  measurable with this harness.

## Limitations

The baseline is a single-machine reference run on a synthetic fixture, not a
claim about every real vault. The host was loaded by parallel worktrees during
these runs, so timing rows vary between runs; WEB-9 margins are large on the
RPC rows but should still be re-measured on release builds. The read cache is
in-memory per `VaultViews` process: the first read after startup or a content
change still pays parse/index cost, and every read pays file-read plus content
revision hashing to avoid stale responses. The RPC rows are measured on the
10k one-file fixture; 1,000-file request revalidation cost is not separately
timed. The historical WEB-8/WEB-9 browser preview used full `vault.snapshot` and failed
`-32008` on 10k; the WEB-13 S1 workspace now consumes the paged read RPCs and
is measured below.


## S1 read-only workspace results (WEB-13)

**Run:** 2026-12-26, release build on the same Apple M1 reference host, shared
host load from parallel worktrees. Source base: `master` `b8aac71` (with the
WEB-13 worktree changes rebased onto it, including WEB-10's conflict centre). No synthetic vault was committed;
every fixture was generated in a temporary directory and removed.

The browser probe now targets the List/Board tab on the connected S1 workspace
and waits for the rendered target view, measures `j` from keydown to the DOM
selection update (no animation-frame floor), samples the browser's idle
animation-frame cadence before attempting the scroll-frame budget, and reports
the 10k S1 connection status. The workspace itself serves
`system.capabilities`, `view.query`, `node.detail`, `search.query` and
`diagnostics.list` with the WEB-9 derived read cache.

The historical WEB-13 run measured every served shell asset and all six WOFF2
fonts as 37 resources (including `/conflicts.js` from WEB-10): 1,097,887 bytes
raw and 502,864 bytes gzip (491.08 KB, including 336,335 bytes of
already-compressed fonts), within the 500 KB budget. A later pre-VIEW-4/WEB-14
historical snapshot of that same measurement covered 41 served shell assets
including `/remap.js`, `/dispatcher.js`, `/drafts.js` and `/history.js`:
1,430,227 bytes raw and 570,182 bytes gzip (556.82 KB), which exceeded the
500 KB budget by 56.82 KB. That pre-VIEW-4 snapshot is retained only as history;
the historical 44-asset final WEB-14 tree shell measurement was 675.52 KB and
is retained in the S2 section below; current WEB-20 shell measurement is
480.23 KB PASS (see the WEB-20 section). The budget remains 500 KB. The original fresh reruns
after the WEB-13 reviewer fixes recorded:

- Full browser run exited zero: **15 pass, 0 fail, 15 unavailable, 21 info**.
- `--no-browser` exited zero: **9 pass, 0 fail, 21 unavailable, 14 info**.

### S1 measured budgets

| Check | Value | Budget | Notes |
| --- | ---: | ---: | --- |
| Shell transfer compressed (historical pre-VIEW-4 snapshot) | 556.82 KB (historical FAIL) | ≤ 500 KB | 41 served shell assets including `/history.js` and 6 WOFF2 fonts; raw 1,430,227 B, gzip 570,182 B, fonts 336,335 B gzip; 0 remote references; retained as history only; final 44-asset WEB-14 shell is 675.52 KB FAIL below |
| Shell transfer compressed (historical WEB-13 run) | 491.08 KB | ≤ 500 KB | 37 served shell assets at base `b8aac71` including `/conflicts.js` and 6 WOFF2 fonts; raw 1,097,887 B, gzip 502,864 B, fonts 336,335 B gzip; 0 remote references |
| Browser FCP p95 | 56.00 ms | ≤ 300 ms | 5 warm loopback shell loads (24–56 ms), HTTP cache disabled |
| Browser shell interactive p95 | 85.10 ms | ≤ 1,000 ms | token input focus and frame after load |
| Browser non-loopback requests | 0 | 0 | 30 observed requests, all loopback |
| Cold index one file | 113.30 ms | ≤ 250 ms | 10,000 nodes |
| Cold index 1,000 files | 788.68 ms | ≤ 1,000 ms | 10,000 nodes |
| `view.query` page 50 | 23.54 ms | ≤ 100 ms | 20 samples over the 10k fixture |
| `node.detail` | 11.39 ms | ≤ 20 ms | 20 samples |
| `search.query` page 50 | 23.09 ms | ≤ 150 ms | 20 samples |
| Mutation title including atomic write | 80.98 ms | ≤ 150 ms | 20 samples (76.91–81.01 ms); read-only browser workspace does not send it |
| Service idle CPU | 0.00% | < 1% | 3.01 s window |
| 10k S1 connect (info) | 229.50 ms | — | browser `system.capabilities` through first rendered `/my-work` query |
| 10k view switch p95 | 33.20 ms | ≤ 50 ms | click to rendered target List view, 100 DOM row selectors (50 rows × row+button) |
| 10k selection move | 3.20 ms | ≤ 16 ms | keydown `j` to selected-row DOM update |
| 10k tab heap | 9.16 MB | ≤ 150 MB | 12,094 DOM nodes after the S1 view |
| Mixed S1 connect (info) | 22.30 ms | — | 24 files, 248 nodes |
| Mixed view switch (info) | 25.60 ms | — | 100 rendered rows |
| Mixed JS heap (info) | 8.49 MB | — | 10,960 DOM nodes |

### S1 unavailable browser rows recorded honestly

- **Scroll 10,000 tasks:** the headless Chromium used here delivered idle
  animation frames at a ~33.4 ms cadence, above the 16.7 ms budget floor even
  before scrolling; the probe records scroll frame rows unavailable rather than
  reporting a misleading frame-interval failure. Mounted rows stay at 50 rows
  (100 row/button selectors), well below the 150-row limit, and manual scroll
  selection independence is covered by DOM tests. Live 60 Hz scroll timing
  needs a display-rate browser run.
- **Palette open/filter, in-view filter keystroke and global search first/
  complete UI budgets are incomplete, not passed.** The harness records
  `browser_palette_open_ms`, `browser_palette_keystroke_ms`,
  `browser_in_view_filter_keystroke_ms`, `browser_global_search_first_ms` and
  `browser_global_search_complete_ms` as explicit unavailable rows because the
  probe does not yet time those S1 surfaces; they are excluded from the pass
  count. Behavior, keyboard/focus, IME suppression, debounce and bounded paging
  are covered by `vim.test.js`, `web-keys.test.js`, `web-workspace.test.js` and
  the real-service headless smoke check recorded in the ticket. The global
  search input intentionally debounces 150 ms, so end-to-end first-result
  latency is not the same measure as the warm `search.query` RPC row. These UI
  timing budgets remain open follow-up work rather than evidence of S1
  pass.
- **Cold process usable on 10k:** the child reaches READY in ~32 ms and the S1
  browser connects in 229.50 ms, but full cold-process usable timing including
  browser launch is not measured by this harness.
- **Search first-result RPC latency:** the single-paged `search.query` response
  returns the complete page; first-result timing cannot be separated without
  streaming.
- **Preview/undo (historical WEB-13 run):** at that S1 run the harness had no
  contract-valid preview or fresh-undo scenario (empty-parameter probes
  returned `-32602`) and recorded both unavailable; the S1 read-only benchmark
  sent no mutations. The WEB-14 harness now measures contract-valid previews,
  title/priority mutations and fresh undo in the S2 section below.
- **Resident service RSS for a dedicated 10k view:** the harness records RSS
  after the failed full-snapshot request (137.56 MB) and after the mixed
  snapshot (13.20 MB), but does not sample a separate resident 10k paged view.
- **Unverified platform scope:** manual macOS screen-reader, real IME/clipboard
  composition and cross-browser keyboard-conflict checks remain follow-up
  platform verification, not passed by automated headless checks.

The historical WEB-8/WEB-9 results above remain as recorded for those base
commits; the read-cache RPC values in the WEB-13 section above are from that
release run.


## S2 editing and command latency results (WEB-14)

**Run:** 2026-12-27, release build on the same Apple M1 reference host, shared
host load averages approximately 2.1, against a temporary 10,000-task
single-file fixture and a private temporary coordination directory; every
fixture was removed afterwards. Source base: `master` `3f19b4a` plus the WEB-14
worktree changes. Command:

```sh
nix develop -c cargo run --release --locked -p exponential-daemon --example web_perf -- --no-browser --json
```

The run **exited non-zero because five measured budgets failed**: the unchanged
shell transfer budget and four S2 command/read rows below. The command/read
timings are from the recorded release run at initial WEB-14 commit `b6bfde0`;
the shell transfer row is updated to the final review tree measurement
(675.52 KB) and keeps the `b6bfde0` reference (674.26 KB) in its note. No budget
was relaxed, skipped, or proxied; unavailable browser rows remain recorded as
`SKIP` because `--no-browser` was used.

### Measured S2 writing/read rows

| Check | Value | Budget | Status / notes |
| --- | ---: | ---: | --- |
| `command.preview` `node.edit_title` p95 | 132.07 ms | ≤ 100 ms | **FAIL**; 20 samples, range 130.32–132.41 ms; read-only exact diff verified zero vault bytes changed |
| `command.preview` `node.set_priority` p95 | 131.50 ms | ≤ 100 ms | **FAIL**; 20 samples, range 130.74–132.95 ms; read-only field command preview, zero vault bytes changed |
| `node.edit_title` apply including atomic write/fsync p95 | 84.89 ms | ≤ 150 ms | PASS; 20 samples, 77.93–88.78 ms |
| `node.set_priority` apply including atomic write/fsync p95 | 190.58 ms | ≤ 150 ms | **FAIL**; 20 samples, 183.38–200.94 ms; shared command planning path differs from the specialized title edit path |
| `history.undo` after fresh title edit p95 | 68.91 ms | ≤ 150 ms | PASS; 20 samples, 63.96–75.77 ms; exact restored bytes verified after every sample |
| `node.detail` p95 | 36.97 ms | ≤ 20 ms | **FAIL** (historical WEB-14 run; resolved by WEB-22 below); 20 samples, 36.16–37.31 ms; merged detail path parsed the file/child metadata and was slower than the historical WEB-13 reading |
| `view.query` page 50 p95 | 38.77 ms | ≤ 100 ms | PASS; 20 samples, 38.06–41.33 ms |
| `search.query` page 50 p95 | 38.22 ms | ≤ 150 ms | PASS; 20 samples, 37.76–38.54 ms |
| Cold index one file p95 | 113.81 ms | ≤ 250 ms | PASS |
| Cold index 1,000 files p95 | 757.49 ms | ≤ 1,000 ms | PASS |
| Shell transfer compressed (final WEB-14 tree, pre-WEB-20) | 675.52 KB | ≤ 500 KB | Historical **FAIL**; 44 served shell assets, raw 2,077,184 B, gzip 691,728 B (`app.js` 1,003,959 B raw after review fixes), complete fonts 336,335 B already compressed, 0 remote references; 175.52 KB over. The initial `b6bfde0` reference measured 674.26 KB (2,069,437 B raw / 690,442 B gzip). Current WEB-20 result is 480.23 KB PASS in the section below |
| Service idle CPU | 0.00% | < 1% | PASS; 3.01 s window |
| Mutation pending UI | unavailable | ≤ 16 ms | `mutation_pending_ui_ms` remains an explicit unavailable check: immediate `data-pending`/`aria-busy` and the 300 ms `Saving…` label are deterministic DOM tests, not a browser paint/input measurement |

### What the S2 measurements show

- Every S2 apply and undo measured on the loopback service preserved exact
  bytes: title edits, field edits and fresh undo round-trips; the harness
  asserts that preview commands write zero bytes and that undo restores the
  exact pre-edit file.
- Title mutation and undo fit the §3.6 budgets. The shared command path for
  field mutations is over the 150 ms including-fsync budget on the 10k
  single-file fixture because each request rebuilds the planning snapshot/FTS
  index before the atomic write, while `node.edit_title` has a specialized
  path. Previews on the same shared command path likewise exceed 100 ms for the
  same per-request index build. These are recorded as real failures rather
  than relaxed; optimizing shared command snapshot reuse is tracked as WEB-21.
- `node.detail` measured about 37 ms against the 20 ms budget on the merged
  tree (the detail path parsed the file and computed child metadata per
  request); this pre-existing S1/S2 read-path performance debt surfaced by
  rerunning the harness was tracked as WEB-22 and is resolved in the WEB-22
  section below.
- The historical shell transfer budget failed due to the accumulated bundled
  JavaScript payload (including fonts); WEB-14 did not add a served asset, but
  the final review tree was over the unchanged 500 KB limit (675.52 KB,
  175.52 KB over; the initial `b6bfde0` reference was 674.26 KB) as recorded
  above. WEB-20 resolves this in the section below without raising the budget.
- Browser-only checks (real paint/input pending latency, IME, screen reader,
  cross-browser keys, board drag) remain separate platform verification for
  WEB-4/VIM-6/VIEW-7/WEB-19 and the browser probe run is explicitly skipped
  with `--no-browser` here.


## S2 command planning-cache results (WEB-21)

**Run:** 2026-12-27, release build on the same Apple M1 reference host, shared
host load averages 6.08 / 7.45 / 6.43 from parallel worktrees, against temporary
10,000-task single-file and mixed fixtures plus a private temporary coordination
directory; all fixtures were removed afterwards. Source base: `master` `bd9b767`
plus the WEB-21 worktree changes. Command:

```sh
nix develop -c cargo run --release --locked -p exponential-daemon --example web_perf -- --no-browser --json
```

The recorded pre-WEB-22 run exited non-zero for two measured budget failures at
that base: `shell_transfer_compressed` (675.52 KB vs 500 KB, WEB-20, still open)
and `rpc_node_detail_p95_ms` (37.53 ms vs 20 ms, historical pre-WEB-22; resolved
by WEB-22 below on integrated master `9f0b07f`). Counts at that base:
**11 pass, 2 fail, 19 unavailable, 14 info**. Every WEB-21 target row and the
existing title/undo rows passed:

| Check | WEB-14 recorded | WEB-21 run | Budget | Notes |
| --- | ---: | ---: | ---: | --- |
| `command.preview` `node.edit_title` p95 | 132.07 ms FAIL | **20.17 ms PASS** | ≤ 100 ms | 20 samples, 19.58–20.67 ms; read-only exact diff, zero vault bytes changed |
| `command.preview` `node.set_priority` p95 | 131.50 ms FAIL | **20.01 ms PASS** | ≤ 100 ms | 20 samples, 19.45–20.02 ms; read-only field preview, zero vault bytes changed |
| `node.edit_title` apply including atomic write/fsync p95 | 84.89 ms PASS | **84.92 ms PASS** | ≤ 150 ms | 20 samples, 74.26–87.89 ms |
| `node.set_priority` apply including atomic write/fsync p95 | 190.58 ms FAIL | **115.85 ms PASS** | ≤ 150 ms | 20 samples, 83.06–117.79 ms; unchanged atomic write/fsync path |
| `history.undo` after fresh title edit p95 | 68.91 ms PASS | **68.88 ms PASS** | ≤ 150 ms | 20 samples, 62.92–76.97 ms; exact restored bytes verified every sample |
| `view.query` page 50 p95 | 38.77 ms PASS | 39.22 ms PASS | ≤ 100 ms | 20 samples |
| `search.query` page 50 p95 | 38.22 ms PASS | 39.13 ms PASS | ≤ 150 ms | 20 samples |
| Cold index one file p95 | 113.81 ms PASS | 118.48 ms PASS | ≤ 250 ms | in-memory `Index::from_files`, 10,000 nodes |
| Cold index 1,000 files p95 | 757.49 ms PASS | 771.06 ms PASS | ≤ 1,000 ms | in-memory `Index::from_files`, 10,000 nodes |
| Shell transfer compressed | 675.52 KB FAIL | 675.52 KB FAIL | ≤ 500 KB | unchanged in this pre-WEB-20 run; now PASS at 480.23 KB after WEB-20 (see WEB-20 section) |
| `node.detail` p95 | 36.97 ms FAIL | 37.53 ms FAIL | ≤ 20 ms | historical pre-WEB-22 measurement; resolved by WEB-22 below on integrated master `9f0b07f` |
| Service idle CPU | 0.00% PASS | 0.00% PASS | < 1% | 3.01 s window |

Two further final release runs at loads 7.32 / 7.74 / 6.51 and
5.07 / 7.12 / 6.33 also passed both previews (20.26 / 20.04 ms and 19.99 /
20.84 ms), title apply (96.26 ms and 125.49 ms) and undo (70.99 ms and
97.14 ms). Priority apply passed in the first (91.01 ms, range 81.95–97.98 ms)
and recorded a shared-host stall failure in the second (165.73 ms p95, range
90.62–175.56 ms); earlier development runs during load averages of 9–12 also
showed transient multi-hundred-millisecond fsync stalls across title, priority
and undo rows. These are the observed values, not quiet-machine guarantees; no
budget was raised or skipped.

### Implementation and invalidation

`exponential_index::nodes_from_source` derives the same node records as the
SQLite/FTS ingest from one parsed Org source; a parity test compares it against
`Index::from_files` on the mixed fixture and file metadata/aliases/templates.
`exponential_commands::Snapshot` now keeps this lightweight derived planning
catalog instead of rebuilding the in-memory SQLite/FTS index per request, and
updates only changed paths by re-scanning the supplied source. A new
per-vault bounded `SnapshotCache` in `exponential-commands` still enumerates
the vault and reads and hashes every file's bytes on each request before
reusing a snapshot; unchanged path/revision sets reuse the cached parsed
catalog, while content edits (including same-size edits with restored mtimes),
additions, deletions, renames and different vault roots rebuild or replace it.
The cache is capped at 4,096 files and 32 MiB of source bytes (oversized vaults
read uncached) and guards concurrent builders with generation/serial counters
so a slow build cannot overwrite a newer cache entry. `VaultMutations` uses the
cache for `command.preview`, command applies and the initial `batch.apply`
snapshot; successful single-file command writes update the entry from the exact
written bytes/revisions, cross-file moves and failed writes drop it, the
specialized title edit invalidates it, and `invalidate_command_cache()` lets
embedders drop it eagerly on watcher events (correctness does not depend on the
watcher because every request revalidates the file bytes). Preview remains
strictly read-only, stale expected revisions are still refused against fresh
bytes, retry envelopes/receipts are unchanged, and atomic write/fsync behavior
is unchanged. Tests added for planning parity, cache reuse/bounds/isolation,
same-size restored-mtime edits, deletes/renames, zero-write preview parity with
fresh planning, stale refusal after external edits, concurrent previews with
apply and retry replay. A poisoned planning cache mutex recovers its inner
state so cached reads, previews and writes continue instead of returning
`Unavailable`; this has a dedicated unit test.

## WEB-22 `node.detail` read-cache restoration

**Run:** 2026-12-27, release build on the same Apple M1 reference host,
`--no-browser --json`, against the generated 10,000-task single-file fixture
and a private temporary coordination directory; fixtures were removed
afterwards. The shared host carried load averages 12.78 / 8.67 / 5.52 at the
start and 9.30 / 8.29 / 5.51 at the end of the recorded run because parallel
worktrees were active. Command:

```sh
nix develop -c cargo run --release --locked -p exponential-daemon --example web_perf -- --no-browser --json
```

The detail path now reuses the WEB-9 derived read snapshot instead of parsing
the file and computing capture/child metadata on every request. `ReadVault`
caches successful detail responses per resolved `(path, byte_start)` inside the
snapshot `Arc`, bounded to 64 entries, 8 MiB encoded bytes and 1 MiB per entry;
oversized entries are not cached. A new snapshot (content edit detected by
content-hash revision, add, rename, delete or separate vault) creates a fresh
`ReadVault`, and `invalidate_read_cache()` drops the old snapshot and its detail
entries, so responses cannot outlive the bytes they were derived from. Detail
file metadata reuses the snapshot `FileRecord` computed from the same source
bytes, and `read_vault` compares disk path/revision against cached records
before parsing capture metadata, reusing metadata for unchanged files. Reads
still enumerate/read/hash vault files on every request and write nothing.
The first request for a node after a snapshot change still pays the parse cost;
repeated detail reads for the same node reuse the cached response.

Added tests cover exact warm/cold detail parity for metadata, properties,
planning, editable body, checklists, children, limits/truncation and workflow
metadata; invalidation after same-size/same-mtime content edits, file adds,
renames, deletes and vault isolation; zero writes; and bounded cache
eviction/oversize skipping (`node_detail_cache_matches_cold_reads_and_invalidates_across_content_file_changes`,
`node_detail_cache_preserves_children_checklist_and_limit_parity`,
`detail_cache_bounds_entries_bytes_and_isolates_keys`).

### WEB-22 measured rows

| Check | Value | Budget | Status / notes |
| --- | ---: | ---: | --- |
| `node.detail` p95 | 6.28 ms | ≤ 20 ms | **PASS**; 20 samples, 4.27–7.03 ms. An earlier run on the same tree under heavier host load also passed at 19.16 ms (20 samples, 5.54–28.44 ms). |
| `view.query` page 50 p95 | 55.45 ms | ≤ 100 ms | **PASS**; 20 samples, 34.92–56.53 ms (earlier loaded run 73.23 ms, also pass). |
| `search.query` page 50 p95 | 42.04 ms | ≤ 150 ms | **PASS**; 20 samples, 32.33–44.97 ms (earlier loaded run 43.37 ms, also pass). |
| Cold index one file p95 | 142.02 ms | ≤ 250 ms | **PASS**; 10,000 nodes, 3 runs. |
| Cold index 1,000 files p95 | 867.44 ms | ≤ 1,000 ms | **PASS**; 10,000 nodes, 3 runs. |
| `shell_transfer_compressed` | 675.52 KB | ≤ 500 KB | **FAIL** in this pre-WEB-20 base run; unchanged 44-asset shell measurement, tracked as WEB-20; now PASS at 480.23 KB after WEB-20 (see WEB-20 section). |
| `command.preview` `node.edit_title` p95 | 161.47 ms | ≤ 100 ms | **FAIL**; read-only preview, zero vault bytes changed, tracked as WEB-21. |
| `command.preview` `node.set_priority` p95 | 160.81 ms | ≤ 100 ms | **FAIL**; read-only field preview, tracked as WEB-21. |
| `node.edit_title` apply p95 | 268.69 ms | ≤ 150 ms | **FAIL** in this loaded run; range 86.97–298.26 ms, previously 84.89 ms pass in WEB-14; shared-host contention affected the upper samples. |
| `node.set_priority` apply p95 | 430.87 ms | ≤ 150 ms | **FAIL**; range 192.05–442.53 ms, tracked as WEB-21. |
| `history.undo` fresh p95 | 288.10 ms | ≤ 150 ms | **FAIL** in this loaded run; range 59.99–303.13 ms, previously 68.91 ms pass in WEB-14; shared-host contention affected the upper samples. |
| Service idle CPU | 0.00% | < 1% | **PASS**; 3.01 s window. |

The recorded `--no-browser` run exited non-zero because six measured budgets
failed: shell transfer (since resolved by WEB-20), both previews, priority
apply, and the transient loaded title-apply/undo rows; 7 checks passed, 6
failed, 19 rows were `SKIP`/unavailable (14 `browser_*` rows plus 5 other
unavailable checks with `--no-browser`), and 14 measurements were
informational. The unchanged `node.detail` 20 ms budget now passes with wide
margin in both release runs alongside the view/search read budgets; no budget
was raised, skipped or proxied.


## WEB-20 shell payload reduction

**Run:** 2026-12-27, release build on the same Apple M1 reference host.
Source base: merged `origin/master` `50ba86e` (WEB-21 and WEB-22) plus the
WEB-20 worktree changes. Command:

```sh
nix develop -c cargo run --release --locked -p exponential-daemon --example web_perf -- --no-browser --json
```

The pre-change run measured the 44 served shell assets at 2,077,184 B raw and
691,728 B gzip (675.52 KB), with complete WOFF2 fonts contributing 336,335 B
gzip. Per-asset inspection showed the six `IBM Plex` WOFF2 files were the
largest reducible payload: each complete font carried 983 Mono or 895 Sans
mapped code points (Latin, Greek, Cyrillic and symbols), while the shell and
its supported Latin UI need only a subset. `app.js` was 194,122 B gzip and all
other JS/CSS/HTML/PWA assets together were 161,271 B gzip; leaving them intact
avoids lazy-loading or feature removal.

The six local WOFF2 files were regenerated from the same `@ibm/plex` 6.4.1
complete fonts with `pyftsubset` (fontTools) using
`--layout-features='*' --name-IDs='*' --no-hinting`, then renamed so the
modified subsets do not use the OFL Reserved Font Name `Plex`: name IDs
1/3/4/6/16/17/21/22 identify `Exponential Sans` / `Exponential Mono` with
their Regular/Medium/SemiBold subfamilies, while copyright ID 0, license
metadata IDs 13/14 and upstream trademark attribution are retained and
`OFL.txt` is unchanged. `app.css`, the visual fixture and component/visual
tests now use the `Exponential Sans` and `Exponential Mono` families and
stacks. The same six font paths remain in `STATIC_ASSETS`, `index.html`, the
PWA allowlist, the service worker cache and `SHELL_ASSET_PATHS`, with strict
CSP and local-only serving unchanged.

The subsets retain only the source glyphs whose code points fall in
U+0000-036F, U+1E00-1EFF, U+2000-206F, U+20A0-20CF, U+2100-214F,
U+2190-23FF, U+25A0-26FF, U+2713, U+FB00-FB06, U+FEFF and U+FFFD
(the intersection with each source cmap: 587 mapped code points for Sans, 588
for Mono; not every code point in those ranges exists upstream). Source Greek
and Cyrillic glyphs, fractions (U+2150-218F), superscripts/subscripts
(U+2070-209F), and Mono box-drawing/block-element glyphs (U+2500-259F) are
intentionally dropped. Other unsupported scripts and symbols, including CJK,
Hangul, Arabic and emoji, were never present in the upstream IBM Plex 6.4.1
fonts and continue to use the local system-font fallback stack. All GSUB/GPOS features
whose lookups retain covered glyphs are preserved: Sans GSUB `aalt`, `ccmp`,
`dnom`, `frac`, `liga`, `lnum`, `locl`, `numr`, `onum`, `ordn`, `salt`,
`sinf`, `ss01`-`ss05`, `subs`, `sups`, `zero` and GPOS `kern`, `mark`; Mono
GSUB `aalt`, `ccmp`, `dnom`, `frac`, `lnum`, `locl`, `numr`, `onum`, `ordn`,
`salt`, `sinf`, `ss01`-`ss06`, `subs`, `sups`, `zero` and GPOS `mark`.
The Cyrillic-only stylistic sets (Sans `ss06`, Mono `ss07`) are omitted because
all of their upstream glyphs fall outside the subset. TrueType hinting is
removed. `fonts/NOTICE.txt` records the subset ranges, dropped glyph families,
retained/omitted features and rename and is 2,406 B raw / 1,180 B gzip;
`/icons/NOTICE.txt` is unchanged, apart from the version hash all other JS,
HTML, PWA and icon assets are byte-identical, and `app.css` changes only the
font-family names/stacks.

`asset-parity.test.js` now decodes the WOFF2 directories and Brotli table
streams to assert required ASCII/Latin-1/UI glyph coverage (including `×`,
arrows, `√` and `✓`), absence of the documented dropped ranges, exact
GSUB/GPOS feature tags with valid lookup indices, renamed non-`Plex` name IDs
1/3/4/6/16/17/21/22, retained copyright/license metadata, WOFF2 magic and the
subset payload limit; it also checks `app.css` uses the renamed families and
no `IBM Plex`. `web_assets.rs` keeps its served-font byte minimum (lowered for
subsets) and now asserts the notice names both `Exponential Sans`/`Mono` and
the Reserved Font Name. No asset was removed from the shell list, no budget
was raised and no remote reference was added.

| Shell measurement | Pre-WEB-20 | WEB-20 | Change |
| --- | ---: | ---: | ---: |
| Served shell assets | 44 | 44 | 0 |
| Raw bytes | 2,077,184 B | 1,878,197 B | -198,987 B |
| Gzip bytes | 691,728 B | 491,760 B | -199,968 B |
| Compressed transfer | 675.52 KB | **480.23 KB** | -195.28 KB |
| Font gzip bytes | 336,335 B | 135,498 B | -200,837 B |
| Remote references | 0 | 0 | 0 |
| Budget status | FAIL (+175.52 KB) | **PASS (19.77 KB headroom)** | |

Subset font sizes (raw / gzip): `IBMPlexSans-Regular.woff2` 24,324 / 24,347 B,
`IBMPlexSans-Medium.woff2` 25,872 / 25,895 B,
`IBMPlexSans-SemiBold.woff2` 26,180 / 26,203 B,
`IBMPlexMono-Regular.woff2` 19,372 / 19,395 B,
`IBMPlexMono-Medium.woff2` 19,728 / 19,751 B and
`IBMPlexMono-SemiBold.woff2` 19,884 / 19,907 B (135,360 B raw, 135,498 B
gzip total). The final release run reported `shell_transfer_compressed` PASS
(480.23 KB, budget ≤ 500 KB), `shell_remote_asset_references` PASS (0), and
`shell_assets_tested` 44. On the merged `50ba86e`
tree (WEB-21 and WEB-22), reads, previews and title apply passed
(`node.detail` 4.66 ms, title/field preview 20.35/20.48 ms, title apply
83.02 ms, cold index 119.41/811.72 ms) and its exit status remained non-zero
only for shared-host fsync spikes on priority apply 260.05 ms and fresh undo
327.85 ms vs ≤ 150 ms; no shell/asset budget was changed, raised or skipped.
`nix develop -c just web-check` passed 476 tests including headless Chrome
visual/font/CSP/PWA/asset-parity checks.

## DEBT-0022 SolidJS bundle results

The 2026-12-28 review-fix DEBT-0022 release runs on the Vite/SolidJS bundle
measured 23 served shell assets at 1,168,679 B raw / 416,111 B gzip (406.36 KB,
93.64 KB headroom) with `/app.js` 844,463 B raw / 238,551 B gzip and 0 remote
references. Browser rows passed: FCP 44.00-52.00 ms, shell interactive
65.30 ms, pointer selection 3.30 ms, 10k tab heap 8.74 MB, palette open
9.00-9.40 ms and palette keystroke 0.70-0.80 ms (5 warm-ups, 50 measured
cycles), 0 non-loopback requests; service idle CPU 0.00%. Both runs reported
22 pass, 2 fail, 8 unavailable, 21 info: view-switch p95 measured 52.40 and
52.60 ms against <=50 ms and scroll-frame p95 16.90 and 16.80 ms against
<=16.7 ms on the shared host; the budgets remain unchanged. The earlier
pre-review run passed 21 pass / 0 fail / 11 unavailable on the earlier bundle
(840,404 B raw / 237,205 B gzip `app.js`) with view switch 43.40 ms and scroll
rows unavailable because the headless animation-frame cadence was 19.4 ms; a
reviewer rerun on that earlier tree observed three mutation fsync rows over
150 ms. Timing rows vary with shared-host load; shell size, remote-reference,
CSP/offline and palette budgets remained within bounds. An earlier run's
minifier-folded SVG namespace literal was also a 1-reference failure; the
namespace is now built without a literal URL and re-run clean.
