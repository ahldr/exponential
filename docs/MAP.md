# Which contract to read

Use the heading or method name to open one section. `TODO.org` owns status.
The [README decision index](../README.md) links ADRs; check status and
superseding decisions before relying on an older document.

| Topic | Start here |
|---|---|
| Node types, IDs, queries, views, dependencies, templates | [Org schema](org-schema.md): “Nodes and identity”, “Core query semantics”, “Relationships”, “Inert Org templates” |
| External changes and recovery | [Synchronisation](synchronisation.md), ADRs 0006, 0011 and 0014 |
| Offline commands and MCP | [CLI reference](../crates/cli/README.md), ADRs 0007 and 0016 |
| Auth, change feed, retries, errors | [RPC reference](../crates/daemon/README.md), ADRs 0012 (proposed), 0015 and 0017 |
| Visual behavior and acceptance | [Frontend design](frontend-design.md): §1.6 milestones, §2.7 keys, §2.9 review, §3.6 budgets, §3.9 verification |
| Web renderer, build and test harness | [ADR 0019](adr/0019-solidjs-web-frontend.md), [SolidJS migration notes](solidjs-migration.md) |
| Timing and fixtures | [Web performance](web-performance.md), [index benchmark](index-benchmark.md) |
| Offline, network and browser storage | [Web offline](web-offline.md), `just web-offline-check`, `crates/daemon/web/offline_browser.mjs` |
| Platform direction | ADR 0015 for desktop, 0018 for Android. The native desktop and Neovim prototype decisions are historical. |
| Keyboard acceptance evidence | [Web keyboard verification](web-keyboard-verification.md), [web browser verification](web-browser-verification.md) |

For one interaction open `web-<topic>.md`: `board`, `browser-verification`,
`bulk`, `capture`, `completion`, `conflicts`, `drafts`, `export`, `feedback`,
`history`, `keyboard-verification`, `keymap`, `peek-return`, `reading`,
`structure` or `tree`. The files
under `design/research/` are background, not the starting point for
implementation.
