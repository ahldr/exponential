# Validated edits shared across adapters

Find public exports, bounds and `CommandError` / `ApplyError` in `src/lib.rs`.
Follow one command through these `src/` files:

1. `spec.rs`: `COMMAND_METHODS`, `Spec`, `parse_spec_map`. `validate.rs`
   checks paths, revisions and field inputs.
2. `vault.rs`: `Snapshot`, `locate`, `precheck_expected`. `cache.rs`
   owns bounded reuse; `parent_graph.rs` checks refile relationships.
3. `plan.rs`: `plan_in_snapshot` builds `FilePlan` values using [Org edits](../org/src/edit/MAP.md).
   `preview.rs` renders the plan; `diff.rs::hunks` computes byte changes.
4. `execute.rs::execute` uses the coordinated writer. `batch_history.rs`
   prepares evolving batch items, translates offsets and replays history.

Keep CLI exit codes in the adapter. A rejected write and an uncertain outcome
are distinct. See [ADR 0016](../../docs/adr/0016-shared-validated-command-execution.md).

Run `nix develop -c cargo test --locked -p exponential-commands`.
For byte parity, run `--test commands` under `exponential-cli`; check
macOS-gated cases on macOS.
