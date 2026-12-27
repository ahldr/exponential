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

# Run GUI tests headlessly, optionally filtered by name.
test-ui *args:
    nix develop -c cargo test --locked -p exponential-gui "$@"

# Compare UI screenshots with the Linux software renderer.
test-ui-snapshots:
    nix develop .#ui -c cargo test --locked -p exponential-gui --features ui-snapshots --lib visual_snapshots

# Drive the GUI executable on a virtual Linux display.
test-ui-system:
    nix develop .#ui -c xvfb-run -a -s '-screen 0 1280x900x24' bash crates/gui/tests/native_smoke.sh

# Run the workspace checks without modifying source files.
check: fmt-check build lint test
