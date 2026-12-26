# Web performance fixtures and baseline harness

**Task:** WEB-8

**Reference run:** 2026-12-26, release build, warm filesystem cache, based on
master `130895f` with the WEB-7 bounded read RPCs integrated.

**Reference machine:** Apple M1, 16 GB RAM, macOS 27.3 (26C62), arm64.

**Toolchain:** pinned Nix shell, rustc 1.99.1 (58cf8f9c3 2026-10-13), Node
v26.13.1, headless Chromium-family browser 159.0.8154.113 detected locally via
the standard macOS application path. The browser is optional tooling, not a
repository dependency.

**Host load note:** the shared host carried load averages of roughly 8–20 from
parallel worktrees during the integrated runs. The numbers below are the actual
observed p95/baseline values from the two final runs, not quiet-machine target
numbers; earlier runs at higher load measured higher RPC and index timings.

The harness checks the performance budgets in
[the web frontend design guide](frontend-design.md#36-performance-offline-and-rollout-budgets)
and research `05` §4.2. Budgets that depend on tickets not yet implemented are
reported as `SKIP` with the concrete reason instead of being approximated or
passed silently. A measured budget failure prints `FAIL` and makes the harness
exit non-zero.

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

- **Shell transfer:** GET `/`, `/app.js` and `/app.css` from the local service;
  gzip size uses default compression. No fonts are bundled yet, so the budget
  covers HTML+JS+CSS only. Static asset text is also scanned for remote
  `http://`/`https://` references.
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
- **Mutation:** `node.edit_title` over the 10k one-file fixture with a private
  temporary coordination directory, 20 samples. The measured round trip
  includes HTTP, validation, ledger handling, atomic write and fsync. The
  non-fsync budget cannot be separated through the current write API.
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

## Known performance gap: per-request index rebuild in WEB-7 read RPCs

The registered `view.query`, `node.detail` and `search.query` handlers call
`ReadVault::open` / `ReadVault::from_parts`
(`crates/daemon/src/browser/model.rs`), which reads the vault and builds a
fresh in-memory SQLite/FTS index for every request. On the 10k one-file fixture
that adds roughly a full cold-index build to every read, so all three RPC
budgets fail in the integrated baseline:

- `view.query` page 50: 171.11 ms p95 vs ≤ 100 ms.
- `node.detail`: 182.33 ms p95 vs ≤ 20 ms.
- `search.query` page 50 (`query` contract): 236.02 ms p95 vs ≤ 150 ms.

This behavior was observed after WEB-7 integrated on master `130895f`. WEB-8
only measures and records it; it does not change RPC semantics or add a cache
architecture. Reusing or caching the read index (and revalidating revisions)
needs a separate performance ticket before these read RPCs can meet the
frontend budgets. The harness keeps reporting these as `FAIL` until fixed.

## Baseline results

Final integrated runs:

- Full browser run: **9 pass, 3 fail, 18 unavailable, 20 info**, about 25 s,
  host load averages 8.32 / 15.53 / 14.07.
- `--no-browser` run: **6 pass, 3 fail, 21 unavailable, 13 info**, about 21 s,
  host load averages 9.87 / 16.42 / 14.33.

Both runs exit non-zero because the three WEB-7 read RPC budgets fail. Earlier
integrated runs under higher load also measured cold index one-file 252.26 ms
and 1,000-file 1368.42 ms over budget, plus RPC p95 up to 376.09 ms
(`view.query`), 296.45 ms (`node.detail`) and 270.50 ms (`search.query`),
showing the load sensitivity of this shared host.

### Passed budgets

Full browser run values (the `--no-browser` run passed the same non-browser
rows):

| Check | Baseline | Budget | Notes |
| --- | ---: | ---: | --- |
| Shell transfer compressed | 5.42 KB | ≤ 500 KB | `/` 660 B, `/app.js` 4,276 B, `/app.css` 618 B gzipped; 19,910 B raw |
| Shell remote asset references | 0 | 0 | no `http://`/`https://` in bundled assets |
| Cold index, one file | 126.40 ms | ≤ 250 ms | 10,000 nodes, 3 runs, 119.64–126.40 ms (`--no-browser`: 140.57 ms, 116.58–140.57 ms) |
| Cold index, 1,000 files | 789.99 ms | ≤ 1,000 ms | 10,000 nodes, 3 runs, 758.37–789.99 ms (`--no-browser`: 794.97 ms, 764.25–794.97 ms) |
| Mutation title including atomic write | 117.04 ms | ≤ 150 ms | 20 samples, 76.83–121.31 ms (`--no-browser`: 85.56 ms, 76.45–86.95 ms) |
| Browser FCP | 28.00 ms | ≤ 300 ms | 5 warm shell loads, 16–28 ms, loopback |
| Browser shell interactive | 57.80 ms | ≤ 1,000 ms | token input focus plus frame after load |
| Browser non-loopback requests | 0 | 0 | 4 observed requests, all loopback |
| Service idle CPU | 0.00% | < 1% | 3.01 s wall, 0.00 s CPU delta |

### Failed budgets

Full browser run values; `--no-browser` measured the same failures:

| Check | Baseline | Budget | Notes |
| --- | ---: | ---: | --- |
| `view.query` page 50 | 171.11 ms | ≤ 100 ms | 20 samples, 167.48–177.62 ms; per-request index rebuild |
| `node.detail` | 182.33 ms | ≤ 20 ms | 20 samples, 177.30–194.12 ms; per-request index rebuild |
| `search.query` page 50 | 236.02 ms | ≤ 150 ms | 20 samples, 188.80–310.40 ms; per-request index rebuild |

### Informational measurements

| Measurement | Baseline | Notes |
| --- | ---: | --- |
| Mixed index build | 7.31 ms | 248 nodes, 3 runs |
| RPC `system.ping` p95 | 0.27 ms | 30 warm loopback requests |
| Full snapshot on mixed fixture p95 | 34.16 ms | 24 files, 248 nodes; 7 samples; diagnostic only |
| Unchanged `known_revision` snapshot p95 | 1.67 ms | mixed fixture |
| Full snapshot on 10k fixture | error `-32008` in 1,317.34 ms | response exceeds 1 MiB limit |
| Service child startup | 63.33 ms | spawn to `READY`; `--no-browser`: 29.83 ms |
| Service RSS after failed 10k snapshot | 248.02 MB | `--no-browser`: 220.98 MB; allocator-dependent diagnostic |
| Service RSS after mixed snapshot | 11.34 MB | `--no-browser`: 11.22 MB; diagnostic |
| Browser shell resource timing | 18,284 B decoded | JS+CSS; 18,884 B transfer |
| Mixed browser connect | 22.10 ms | click Connect through snapshot render |
| Mixed browser view switch | 80.40 ms | tab click through two frames; 215 rows rendered |
| Mixed browser pointer selection | 31.80 ms | diagnostic, not keyboard budget |
| Mixed browser JS heap | 2.37 MB | 3,160 DOM nodes |

### Unavailable checks recorded as `SKIP`

- `command.preview` and `undo.apply` are not registered (`-32601`); preview and
  undo budgets wait on RPC-6.
- Preview/undo stale refusal and mutation pending UI are not wired in the
  current preview; pending UI belongs to WEB-14.
- First-result timing for `search.query` is recorded unavailable because the
  single-paged RPC returns the complete first page; first-result ≤ 100 ms
  cannot be separated from complete-page ≤ 150 ms without streaming.
- The 10k fixture cannot connect through the bundled snapshot-only browser
  preview because `vault.snapshot` returns `-32008` (`response too large`) even
  though the WEB-7 paged read RPCs are registered. The S1 browser workspace
  consuming those paged RPCs is pending WEB-13. Therefore 10k view switch,
  keyboard selection/focus, scroll frame and mounted row budgets, palette
  open/keystroke, in-view filter, global search UI and 10k tab heap are recorded
  unavailable pending WEB-13.
- The current preview has no virtualization or keyboard navigation; the mixed
  diagnostics show all 215 rows mounted after a view switch and no selection
  movement on `j`. These do not satisfy the 1,000-row budget conditions.
- Resident service RSS for a 10k view and full cold-process usability on 10k
  cannot be measured until the S1 workspace is measured; the transient RSS
  after the failed snapshot request (about 61–248 MB across local runs) is not
  a serving baseline.
- Mutation latency excluding fsync and browser IME/touch/native checks are not
  measurable with this harness.

## Limitations

The baseline is a single-machine reference run on a synthetic fixture, not a
claim about every real vault. The host was loaded by parallel worktrees during
these runs, so timing rows vary between runs; the integrated RPC failures are
large, repeat across runs, and trace to per-request read-index rebuilds rather
than measurement noise. The bundled browser preview still uses full
`vault.snapshot` and fails `-32008` on 10k until the S1 workspace consumes the
paged reads. Re-run the harness after the read-index performance follow-up and
WEB-13 land; the browser probe already measures shell paint/network, connection,
view switch and keyboard selection behavior when the loaded view supports them.
