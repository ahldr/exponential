# Build and CI

- `ci.yml`: Linux formatting, all-target Clippy with warnings denied,
  workspace tests, standalone CLI build without Node, local service example
  build and web checks. `macos-native.yml`: macOS workspace tests split
  around `exponential-daemon`, standalone CLI and local service builds, then
  web checks. Inspect the first failing step; a cache warning alone does not
  identify the failure.
- Target matrix: current hosted targets are Linux x86_64 (`ci.yml`) and macOS
  arm64 (`macos-native.yml`) covering the CLI, local service and bundled web
  assets. Add a macOS helper job here when `MAC-*` resumes and an Android job
  when `AND-*` resumes; neither is a prerequisite for the web checks, and the
  retired egui target is not part of the matrix.
- `../../justfile` defines local recipes. Run `nix develop -c just check`
  from the root, and `nix develop -c just targets-check` for the standalone
  CLI offline build, local service build and web checks. Reproduce lint errors
  with
  `nix develop -c cargo clippy --workspace --all-targets --all-features --locked -- -D warnings`.
- `../../flake.nix` and `../../flake.lock` pin the environment. Keep
  `rust-toolchain.toml` aligned with Rust changes. Run `nix flake check`
  after environment changes. `Cargo.toml` owns workspace membership and
  lints; each crate owns its dependencies. Preserve `Cargo.lock`.
- For platform-only failures check `#[cfg]` on callers, imports and helpers
  before changing tests. Metadata-safe vault writes are macOS-only, so write
  tests are gated on macOS and Linux covers read/refusal paths.
  [Browser test map](../../crates/daemon/web/test-helpers/MAP.md)
  distinguishes the Node suite from real browser evidence.
