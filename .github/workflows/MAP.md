# Build and CI

- `ci.yml`: Linux formatting, all-target Clippy with warnings denied,
  workspace tests and standalone CLI build without Node.
  `macos-native.yml`: macOS workspace tests and standalone CLI build. Inspect
  the first failing step; a cache warning alone does not identify the failure.
- Target matrix: current hosted targets are Linux x86_64 (`ci.yml`) and macOS
  arm64 (`macos-native.yml`) covering the CLI and workspace crates. Add other
  platform jobs only when a new accepted ADR requires them.
- `../../justfile` defines local recipes. Run `nix develop -c just check`
  from the root, and `nix develop -c just targets-check` for the standalone
  CLI offline build. Reproduce lint errors with
  `nix develop -c cargo clippy --workspace --all-targets --all-features --locked -- -D warnings`.
- `../../flake.nix` and `../../flake.lock` pin the environment. Keep
  `rust-toolchain.toml` aligned with Rust changes. Run `nix flake check`
  after environment changes. `Cargo.toml` owns workspace membership and
  lints; each crate owns its dependencies. Preserve `Cargo.lock`.
- For platform-only failures check `#[cfg]` on callers, imports and helpers
  before changing tests. Metadata-safe vault writes are macOS-only, so write
  tests are gated on macOS and Linux covers read/refusal paths.
