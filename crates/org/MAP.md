# Org: authoritative bytes

Paths below are in `src/`. Start with the smallest boundary that failed.

- Wrong headline or node range: `outline.rs::parse`, `section.rs` for
  properties/planning/checkboxes, `regions.rs` for drawers, literal blocks
  and file-local variables. `text.rs` handles source text.
- Wrong meaning of syntax: `workflow.rs`, `links.rs`, `roam.rs`, `attach.rs`.
  `diagnostics.rs::diagnose` reports identity and source problems.
- Special documents: `views.rs::parse_saved_views`, `template.rs` for
  inert definitions and instantiation. See [schema](../../docs/org-schema.md).
- Wrong proposed bytes: [edit map](src/edit/MAP.md). Correct preview but
  wrong persistence: `atomic.rs` (`FileRevision`, `WriteCoordinator`,
  metadata guards, batch recovery). Two-file moves: `move_recovery.rs`
  (`pending_move_snapshot`, `recover_move_status`, `acknowledge_move`).

Never infer success from current bytes or acknowledge journals on read.
See ADRs 0011 and 0014 before touching recovery. Keep expected bytes
independent of the parser and use only temporary vaults.

Run `nix develop -c cargo test --locked -p exponential-org --test parse`.
Substitute `edit`, `structure`, `atomic_write`, `cross_file_moves`,
`org_roam` or `saved_views` for the relevant integration suite.
