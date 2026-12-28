# Browser read RPCs

`../browser.rs::VaultViews::register` connects methods to these handlers.
For a stale result start at `read_vault_at`, `invalidate_read_cache` and
`model.rs` (`ReadVault`, `DetailCache`, cursor encoding).

| Method | File | Check first |
|---|---|---|
| `system.capabilities` | `capabilities.rs` | Advertised methods and limits |
| `view.query` | `view_query.rs` | Parameters, grouping, summaries; membership comes from [index views](../../../index/MAP.md) |
| `node.detail` | `node_detail.rs` | Selector, inherited tags, workflow and children |
| `search.query` | `search_query.rs`, `search_snippets.rs` | Scope, ranking bands, Unicode match ranges |
| `diagnostics.list` | `diagnostics_list.rs` | Conflict copies, malformed identities and retained journals |
| `vault.snapshot` | `../browser.rs::snapshot` | Compatibility projection and revision |

Keep reads side-effect free. Compare raw RPC results in `../../tests/web_read.rs`
and `web_conflicts.rs` before debugging [browser rendering](../../web/MAP.md).
For latency use `../../examples/web_perf/main.rs::measure_rpc_surfaces`.
