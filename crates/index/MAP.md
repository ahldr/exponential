# Index: derived state

Start at `src/lib.rs::Index`. Delete only a temporary test index to prove
rebuild parity. Never recover an authoritative ID or ordering from SQLite.

- Schema and ingestion: `src/schema.rs::initialize`, `src/ingest.rs::index_file`,
  `src/timestamp.rs` for planning and CLOSED timestamps.
- Wrong nodes, references or backlinks: `src/query.rs`. Wrong query results:
  `src/eval.rs::run` uses [core query semantics](../core/MAP.md).
- Wrong built-in membership, grouping or order: `src/views.rs::evaluate_view`
  and `board_category`. `src/views/source.rs` loads files or parses supplied
  snapshots. Compare `exp query` against the same temporary fixture.
- Stale files: `src/watch.rs::VaultWatcher` signals changes; `src/sync.rs`
  reconciles disk state. `src/hash.rs` handles content hashes.
- Performance: `src/fixtures.rs`, `examples/agenda_bench.rs` and
  [benchmark protocol](../../docs/index-benchmark.md).

Run `nix develop -c cargo test --locked -p exponential-index --test query`.
Other targets: `index`, `sync`, `roam`, `templates`. For CLI publication
and clean reload see `../cli/tests/reopen_index.rs`.
