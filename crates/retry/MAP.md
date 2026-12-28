# Retry ledger

`src/lib.rs` contains the complete persistence boundary. `RetryLedger::open`
locks the private coordination directory and checks vault identity, scope
and SQLite side files. `claim` reserves the normalized request before a
write. Only `Claim::New` permits execution.

- `Pending`: outcome uncertain; never infer success from vault bytes.
- `Finished(T)`: return the recorded outcome without executing again.
- `DifferentRequest`: reject key reuse. `finish` records a known outcome.

`rpc-retries.sqlite` is recovery evidence, unlike the disposable search
index. Inspect caller policy in [daemon mutations](../daemon/src/mutation/MAP.md)
or [MCP](../cli/src/mcp/MAP.md). ADR 0012 is proposed; check its current status.

Run `nix develop -c cargo test --locked -p exponential-retry`. `src/tests.rs`
covers exclusive ownership, restart, pending receipts and orphan side files.
