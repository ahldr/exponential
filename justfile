set positional-arguments

# List available commands.
default:
    @just --list

alias gui := run

# Open the native backlog preview.
run:
    nix develop -c cargo run --locked -p exponential-gui

# Run exp, e.g. `just cli files --vault "My notes" --exclude archive`.
cli +args:
    nix develop -c cargo run --quiet --locked --bin exp -- "$@"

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
    nix develop -c cargo clippy --workspace --all-targets --locked -- -D warnings

# Run the workspace tests, optionally filtered by name.
test *args:
    nix develop -c cargo test --workspace --locked "$@"

# Run GUI tests headlessly, optionally filtered by name.
test-ui *args:
    nix develop -c cargo test --locked -p exponential-gui "$@"

# Run the workspace checks without modifying source files.
check: fmt-check build lint test
