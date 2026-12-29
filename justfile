set positional-arguments

# List available commands.
default:
    @just --list

# Run exp, e.g. `just cli files --vault "My notes" --exclude archive`.
cli +args:
    nix develop -c cargo run --quiet --locked --bin exp -- "$@"

# Open the local web workspace in the browser, e.g. `just web ~/notes`.
web vault=".":
    nix develop -c cargo run --quiet --locked -p exponential-daemon --example web -- --vault "$1" --open

# List Org files in a vault (defaults to this repository).
files vault=".":
    nix develop -c cargo run --quiet --locked --bin exp -- files --vault "$1"

# Build all workspace crates.
build:
    nix develop -c cargo build --workspace --locked

# Apply Rust formatting.
fmt:
    nix develop -c cargo fmt --all

# Verify Rust formatting without changing files.
fmt-check:
    nix develop -c cargo fmt --all -- --check

# Run Clippy on every target.
lint:
    nix develop -c cargo clippy --workspace --all-targets --all-features --locked -- -D warnings

# Run the workspace tests, optionally filtered by name.
test *args:
    nix develop -c cargo test --workspace --locked "$@"

# Check browser scripts and run deterministic web tests (Chrome visual tests skip if unavailable).
web-check:
    nix develop -c sh -eu -c '\
      find crates/daemon/web -name node_modules -prune -o -type f \( -name "*.js" -o -name "*.mjs" \) -print0 | xargs -0 -n1 node --check; \
      export EXP_WEB_BUILD="$PWD/target/web-check"; \
      node crates/daemon/web/build-web.mjs "$EXP_WEB_BUILD" app client visual; \
      node --test crates/daemon/web/*.test.js crates/daemon/web/*.test.mjs'

# Verify the served release web app offline, storage and network boundaries in headless Chrome.
web-offline-check *args:
    nix develop -c sh -eu -c 'cargo build --release --locked -p exponential-daemon --example web && node crates/daemon/web/offline_browser.mjs "$@"' _ {{args}}

# Build the standalone CLI offline with Node removed from PATH.
cli-standalone-check:
    nix develop -c sh -eu -c '\
      target=$(mktemp -d "${TMPDIR:-/tmp}/exp-cli-standalone.XXXXXX"); \
      trap "rm -rf \"$target\"" EXIT HUP INT TERM; \
      clean_path=; \
      old_ifs=$IFS; \
      IFS=:; \
      for dir in $PATH; do \
        if [ -x "$dir/node" ] || [ -x "$dir/npm" ] || [ -x "$dir/npx" ]; then continue; fi; \
        clean_path=${clean_path:+$clean_path:}$dir; \
      done; \
      IFS=$old_ifs; \
      PATH=$clean_path; \
      export PATH; \
      for tool in node npm npx; do \
        if command -v "$tool" >/dev/null 2>&1; then \
          echo "refusing to build standalone CLI with $tool on PATH" >&2; \
          exit 1; \
        fi; \
      done; \
      CARGO_TARGET_DIR="$target" cargo build --offline --locked -p exponential-cli --bin exp'

# Build the local web service example with the embedded web bundle.
service-check:
    nix develop -c cargo build --locked -p exponential-daemon --example web

# Build and test the CLI, local service and bundled web assets.
targets-check: cli-standalone-check service-check web-check

# Run the workspace checks without modifying source files.
check: fmt-check build lint test web-check
