# 0013. Use an embedded Neovim daemon for desktop Vim motions

**Status:** Superseded by [0015](0015-web-first-local-frontend.md)

## Context

[ADR 0005](0005-command-driven-interaction.md) makes modal Vim navigation and
shared named commands central to the desktop client. Implementing a full Vim
engine by hand in Rust duplicates decades of subtle motion semantics: counts,
multi-key prefixes, operator-pending states, visual anchor flipping, regex
search history, marks, jumps and modal text editing inside draft fields.

At the same time, [ADR 0001](0001-local-first-single-user.md),
[ADR 0003](0003-rust-workspace.md), [ADR 0004](0004-immediate-mode-gui.md) and
[ADR 0007](0007-agent-interfaces.md) impose strict boundaries:

- `exponential-core` remains pure and independent of GUI or subprocesses.
- Vault `.org` files are untrusted data and must never execute embedded code or
  rely on an executable plugin runtime.
- Org files remain the sole source of truth; Neovim must never read or write
  vault paths directly.
- Non-desktop targets (browser/WASM, Android) and environments without `nvim`
  installed must continue working offline with the same command semantics.
- Input methods (IME) retain first refusal during composition; typed prose must
  never trigger Normal mode commands.

### Technical investigation summary

Empirical measurements against headless Neovim (`nvim --embed --headless
--clean -u NONE -i NONE --noplugin -n`, v0.12.7 on Apple Silicon macOS):

- **Startup latency:** 21.5 ms median warm, 32.6 ms coldest.
- **Per-keystroke RPC latency:** 0.225 ms median, 0.300 ms p95, 0.359 ms max
  over 220 mixed keystrokes (within ~2% of a 60 Hz frame budget).
- **Memory footprint:** 10.1–11.2 MiB RSS with a 2,000-line shadow buffer and
  attached UI events (`ext_linegrid`, `ext_cmdline`, `ext_messages`), with zero
  child processes spawned.
- **Lifecycle safety:** Sending `<C-\><C-n>` followed by `qa!` exits with status
  0 in ~1.2 ms even while Neovim is waiting for a second key; closing stdin
  terminates Neovim within <1 ms with zero orphans if the GUI exits abruptly.

Four protocol constraints were verified empirically and govern the design:

1. `nvim_feedkeys(..., "tx", false)` terminates incomplete key sequences at the
   end of each call and breaks incremental `5`+`j` or `g`+`g` input.
2. Calling non-fast RPC methods (`nvim_exec_lua`, `nvim_command`) while
   `nvim_get_mode().blocking == true` (after `5`, `g`, `f`, `r`, `ci`, etc.)
   deadlocks a synchronous caller.
3. Pipelining `nvim_input` and `nvim_get_mode` in one pipe write lets Neovim
   answer both fast calls before pumping the main loop. Waiting for
   `nvim_input`'s reply before calling `nvim_get_mode` is deterministic.
4. Literal `<` must be escaped to `<lt>` before passing to `nvim_input`.

## Decision

Drive desktop Vim motions through an embedded headless Neovim subprocess
(`nvim --embed --headless`) behind a GUI-local `MotionController` abstraction
in `crates/gui`, paired with a deterministic pure-Rust built-in engine for
fallback, WASM/browser targets and fast headless UI tests.

1. **Zero-dependency MessagePack-RPC transport.** Implement a safe
   (`#![forbid(unsafe_code)]`) minimal MessagePack and MsgPack-RPC codec in
   `crates/gui/src/vim/` over `std::process::Command` pipes with dedicated
   stdout reader and stderr drain threads and bounded RPC timeouts. This avoids
   adding async runtimes or external RPC crates to `crates/gui`.
2. **Hardened, memory-only Neovim session.** Spawn Neovim with
   `--embed --headless --clean -u NONE -i NONE --noplugin -n`, disable
   modelines, exrc, swap/undo/backup/shada files, external `shell`/`*prg`
   commands, and block escape vectors (`:`, `!`, `q:`, `q/`, `q?`, `<C-r>=`,
   `<C-f>`, `<C-o>`, `<C-\><C-o>`, `CmdlineEnter`, and Lua process/IO
   APIs). Neovim operates exclusively on in-memory `buftype=nofile` scratch
   buffers:
   - `nav_buf` projects the active `EvaluatedView` (one sanitized line per
     selectable item) plus layout metadata for Kanban board columns (`h`/`l`)
     and outline hierarchy (`h`/`l`).
   - `text_buf` backs modal draft editing (`Insert` via `egui::TextEdit` for
     OS IME safety, transitioning on `Esc` to `DraftNormal` so Neovim executes
     word/operator motions on the draft before a second `Esc` returns to app
     `Normal`).
3. **Sequential RPC barrier.** Process each keystroke with sequential
   `nvim_input` -> `nvim_get_mode` -> (if `!blocking`) `_G._exp.read_state()`,
   draining `redraw` notifications for `msg_showcmd` while blocking. Handle `:`
   commands and `/` search entry in the `egui` mode bar for full IME and
   AccessKit compatibility, syncing submitted searches into Neovim's `/`
   register so `n`/`N` run natively in Neovim.
4. **Backend selection and graceful fallback.** Default desktop launches to
   `--vim-backend=auto` (`EXPONENTIAL_VIM_BACKEND=auto|nvim|builtin`): try
   Neovim first, fall back to the built-in engine if `nvim` is absent or
   disconnects at runtime, and preserve selection, visual anchor and search
   state across fallback. `--vim-backend=nvim` requires Neovim explicitly;
   `--vim-backend=builtin` disables subprocess spawning.
5. **Resolve the `1`–`9` count conflict.** Reserve bare `1`–`9` in Normal and
   Visual modes for Vim numeric counts (`5j`, `12G`, `2l`), matching ADR 0005.
   Move view switching to `<Space>1`–`<Space>9` (Space leader), `gt`/`gT`
   (next/previous view), `:inbox`..`:board` commands and tab clicks.

## Alternatives and consequences

- **Pure-Rust Vim engine only:** Avoids subprocess management and guarantees
  identical behavior across every platform, but requires maintaining our own
  text-object, mark, jump, regex and operator-pending parser as editing grows.
  Keeping the built-in engine as a first-class fallback gives us browser/offline
  resilience without forcing us to reimplement full Vim text editing by hand.
- **Third-party `rmpv` / `nvim-rs` crates:** Would pull an async runtime and
  several crates into `crates/gui` for only a handful of Neovim RPC calls. A
  small safe codec keeps `Cargo.lock` unchanged and compiles fast offline.
- **Loading user `init.lua` or editing real `.org` files in Neovim:** Violates
  [ADR 0002](0002-org-mode-as-source-of-truth.md) and
  [ADR 0007](0007-agent-interfaces.md) by bypassing revision-checked span edits
  and allowing arbitrary code execution. Declarative remapping remains a
  separate task (`VIM-5`).
- **Consequences:** Desktop machines with `nvim` installed immediately get
  native Vim motions, counts, marks, jumps, regex search and modal draft
  editing at ~0.23 ms/keystroke and ~11 MiB RAM. CI environments without `nvim`
  still run the full workspace suite against the built-in engine, while
  Neovim-backed contract and security tests run whenever `nvim` is available.
  Native macOS IME and accessibility behavior still require target-platform
  verification (`GUI-3`, `VIM-6`, `VIM-7`).
