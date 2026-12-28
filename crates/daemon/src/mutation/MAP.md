# macOS mutation adapter

Most code lives one level up in `../mutation.rs`. Start at
`VaultMutations::register`. Follow only the relevant path:

- `validate_envelope`, `reserve`, `finish_attempt` handle actor and
  [retry](../../../retry/MAP.md) state. `recover_for_attempt` checks recovery.
- `edit_title` / `apply_title` handle the title-specific path. `preview`,
  `apply_command` and `batch_apply` use the [shared planner](../../../commands/MAP.md).
  Check `record_uncertain_batch_history` before changing partial failures.
- `history_step` and `apply_history_step` drive session undo/redo.
  `history.rs` holds bounded entries. CLI history persists separately.
- For a missing notification inspect `../changes.rs::publish` and
  `../vault_changes.rs`. Events invalidate reads; they do not prove a write.

Run `nix develop -c cargo test --locked -p exponential-daemon --lib mutation`
on macOS for `tests.rs`. Integration targets: `commands`, `changes_retry`,
`web_journey`. Stale inputs write zero bytes. An uncertain result must not
be converted to a new attempt.
