# 0003. Share a Rust core across adapters

**Status:** Accepted

## Context

A CLI reading a checkout, a desktop board and a mobile app must interpret
the same outline consistently. Parser, database and UI choices can change
independently.

## Decision

Use a Cargo workspace with Rust 2024 and a Nix development shell. Put command
validation, planning and query semantics in `exponential-core`. Keep parsing
and file edits in `exponential-org` and derived storage in `exponential-index`.
The CLI, daemon and web frontend compose the pieces they need. The core cannot
depend on its adapters. Browser builds must not pull in native SQLite or file
watching.
ADR 0016 amends this placement for filesystem- and SQLite-dependent adapter
command planning: pure domain commands and query semantics stay in
`exponential-core`, while shared validated command specs, snapshots, previews,
batches and coordinated execution live in `exponential-commands`.

Start with no third-party dependencies. Evaluate `orgize` against preservation
fixtures before choosing the parser. Prefer `rusqlite` with FTS5, `clap`,
`serde`, `notify`, Tokio and Axum when their respective features land.

## Alternatives and consequences

Separate platform implementations would duplicate recurrence, query and edit
rules. A single binary would couple headless users to the renderer. Separate
crates add manifests but make these dependencies visible. A native Android
shell can call the same Rust logic if touch requirements demand it.
