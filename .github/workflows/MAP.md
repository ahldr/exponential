# Build and CI

- `ci.yml`: Linux formatting, all-target Clippy with warnings denied,
  workspace tests and web checks. `macos-native.yml`: macOS workspace
  tests split around `exponential-daemon`, then web checks. Inspect the
  first failing step; a cache warning alone does not identify the failure.
- `../../justfile` defines local recipes. Run `nix develop -c just check`
  from the root. Reproduce lint errors with
  `nix develop -c cargo clippy --workspace --all-targets --all-features --locked -- -D warnings`.
- `../../flake.nix` and `../../flake.lock` pin the environment. Keep
  `rust-toolchain.toml` aligned with Rust changes. Run `nix flake check`
  after environment changes. `Cargo.toml` owns workspace membership and
  lints; each crate owns its dependencies. Preserve `Cargo.lock`.
- For platform-only failures check `#[cfg]` on callers, imports and helpers
  before changing tests. [Browser test map](../../crates/daemon/web/test-helpers/MAP.md)
  distinguishes the Node suite from real browser evidence.
