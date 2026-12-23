#!/usr/bin/env bash
set -euo pipefail

cargo_args=(--locked -p exponential-gui --bin exponential-gui)
cargo build "${cargo_args[@]}"

work_dir=$(mktemp -d)
app_pid=''
cleanup() {
    local status=$?
    if [[ -n "$app_pid" ]]; then
        kill "$app_pid" 2>/dev/null || true
        wait "$app_pid" 2>/dev/null || true
    fi
    if (( status != 0 )) && [[ -f "$work_dir/app.log" ]]; then
        cat "$work_dir/app.log" >&2
    fi
    rm -rf -- "$work_dir"
}
trap cleanup EXIT

fixture="$(dirname -- "$0")/fixtures/backlog.org"
mkdir -- "$work_dir/fixture-vault" "$work_dir/runtime"
chmod 700 "$work_dir/runtime"
cp -- "$fixture" "$work_dir/fixture-vault/backlog.org"
export XDG_RUNTIME_DIR="$work_dir/runtime"
unset WAYLAND_DISPLAY WAYLAND_SOCKET
setxkbmap -layout us

cargo run --quiet "${cargo_args[@]}" -- --vault "$work_dir/fixture-vault" --vim-backend builtin \
    >"$work_dir/app.log" 2>&1 &
app_pid=$!
window=$(timeout 15s xdotool search --sync --onlyvisible --name '^Exponential.*fixture-vault$') || {
    echo 'Exponential did not open the fixture vault window' >&2
    exit 1
}
timeout 5s xdotool windowfocus --sync "$window"

expect_clipboard() {
    local expected=$1 actual='' deadline=$((SECONDS + 5))
    shift
    while (( SECONDS < deadline )); do
        xdotool key "$@"
        actual=$(timeout 1s xclip -selection clipboard -out 2>/dev/null) || actual=''
        if [[ "$actual" == "$expected" ]]; then
            return 0
        fi
        sleep 0.1
    done
    printf 'Expected %s on the clipboard, got %s\n' "$expected" "$actual" >&2
    return 1
}

expect_clipboard task-first space y
xdotool key j
expect_clipboard task-active space y
xdotool key colon
expect_clipboard q ctrl+a q ctrl+a ctrl+c
xdotool key Return
timeout 10s tail --pid="$app_pid" -f /dev/null || {
    echo 'Exponential did not exit after :q' >&2
    exit 1
}
wait "$app_pid"
app_pid=''
cmp -- "$fixture" "$work_dir/fixture-vault/backlog.org"
