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
    nix develop -c sh -c 'find crates/daemon/web -type f \( -name "*.js" -o -name "*.mjs" \) -print0 | xargs -0 -n1 node --check'
    nix develop -c sh -c 'node --test crates/daemon/web/*.test.js crates/daemon/web/*.test.mjs'

# Run the workspace checks without modifying source files.
check: fmt-check build lint test web-check
