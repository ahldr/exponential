# 0020. Focus on the core and CLI before client services

**Status:** Accepted. User decision. Supersedes
[0015](0015-web-first-local-frontend.md),
[0017](0017-local-web-launch-token.md),
[0018](0018-native-android-client.md) and
[0019](0019-solidjs-web-frontend.md), and amends
[0016](0016-shared-validated-command-execution.md) by removing the daemon
adapter.

## Context

The browser shell and local daemon grew to roughly half the repository while
the product still needed core workflow, Org editing, indexing and CLI
behavior settled first. The user judged the growing client stack
overcomplicated and directed that the UI and daemon be deleted so the core
and offline CLI can be made right before adding another client surface.

## Decision

Delete `crates/daemon` (the local service and web UI), the daemon-only
coordination test, and their build, CI and documentation surfaces. Keep the
workspace focused on:

- `crates/core`: domain rules, validation and query semantics;
- `crates/org`: Org parsing, byte-preserving edits and recovery;
- `crates/index`: disposable SQLite search, views and reconciliation;
- `crates/commands`: shared validated command planning and execution;
- `crates/retry`: durable uncertain-write ledger;
- `crates/cli`: the primary user and agent interface, including offline
  commands and stdio MCP.

The CLI must remain usable without a daemon, account, network listener or
persistent database. Shared command contracts stay adapter-neutral so a
future client can be added only after the core and CLI are stable.

## Alternatives

- **Keep the daemon and UI behind a feature flag:** rejected because the
  code, tests, docs and build tooling would still dominate maintenance and
  hide core/CLI gaps.
- **Rewrite the web client smaller first:** rejected because it repeats the
  premature-client mistake before the core contract is settled.
- **Keep the Android/macOS client directions active:** deferred; platform
  decisions depend on a stable core and CLI contract.

## Consequences

- The workspace has six crates and no Node/web build dependency.
- `just check` covers formatting, build, Clippy and workspace tests.
- Web-only ADRs and guides are removed or superseded; historical decisions
  remain in Git.
- Future client work must start from an explicit new ADR after core and CLI
  acceptance gates pass.
