# Exponential

A single-user, local-first project manager for personal projects and everyday life.
Keep your work in plain Org files. Plan it on a board, edit it in
Emacs, or give an agent the same files and commands.

**Status:** The macOS preview shows the project backlog. The `exp` CLI
inspects Org vaults (`files`, `diagnose`, `list`, `show`, `search`, `query`, `summary`,
`context`). The CLI can also prepare a separate conflict resolution; the preview
is read-only.

## Start here

```sh
just run       # Open the macOS backlog preview
just test-ui   # Run GUI tests headlessly
just check     # Check formatting, build, lint and test the workspace
```

Run `just` to list all recipes. Each recipe uses the pinned Nix environment.
If you only have Nix installed, use `nix develop -c just run`.

List `.org` files in the current directory tree, or select a vault explicitly:

```sh
just files
just files ~/Documents/projects
just cli files --vault ~/Documents/projects --exclude archive --exclude private.org
just cli files --vault ~/Documents/projects --json
just cli schema --json
```

Paths are printed relative to the vault in deterministic order. Discovery does
not follow symlinks, never traverses `.git`, and skips the specified relative
file or directory paths. The command does not create an index or modify files.
If `--vault` is omitted, the current directory is the vault. Pass `--json` or
`--format json` for structured JSON output and run `exp schema` for CLI and
domain command discovery. See [the CLI reference](crates/cli/README.md) for the
JSON envelope and exit codes.

The embeddable local TCP and browser preview services are described in the
[JSON-RPC reference](crates/daemon/README.md).

Run `exp diagnose --vault PATH` to report Org diagnostics, Git conflict
markers, Syncthing conflict copies and duplicate identities without changing
files. Non-Org conflict copies are reported by filename without reading them.
For manual conflict resolution, see [the CLI reference](crates/cli/README.md#conflict-resolution).

The index library provides filesystem reconciliation and a watcher for external
saves, renames, deletions and checkout changes. Watcher events trigger content
verification; reported watcher errors and overflow also trigger a full scan.
Callers must poll or wait on the watcher and request a full rescan after a
disconnection or suspected silently missed events. The CLI currently rebuilds
its read-only index rather than running a persistent watcher.

## macOS GUI preview

`just run` builds the preview with a snapshot of `TODO.org`. Run it again
after changing the backlog to refresh the snapshot. To inspect an Org vault
instead, run `nix develop -c cargo run -p exponential-gui -- --vault PATH`.
The preview reads the vault without modifying it.

Click a tab or press `1` (Inbox), `2` (Backlog), `3` (Outline), `4` (List)
or `5` (Board). Inbox shows `INBOX` tasks; the other views exclude archived
headlines. Backlog groups tasks by top-level heading, Outline includes file-level
notes when present (using the relative path when a file has no title), plus
headline notes and other headlines, List shows tasks, and Board groups tasks
by workflow state.

Scroll with a mouse or trackpad to browse without changing selection.
Click a row or card to select it in place. `j`/`k` and the up/down arrows
move the selection, scrolling only when needed to reveal the new target.
The preview supports navigation only.

In an interactive `nix develop` shell, run `cargo build --workspace --locked`.
See [AGENTS.md](AGENTS.md) for development checks.

[TODO.org](TODO.org) is the entire project backlog and the first project using
[Org schema v1](docs/org-schema.md). Open it in Org mode or read it as text.
Use a temporary copy when testing the CLI.

## Design decisions

| ADR | Decision |
| --- | --- |
| [0001](docs/adr/0001-local-first-single-user.md) | Single user, offline operation, local web frontend |
| [0002](docs/adr/0002-org-mode-as-source-of-truth.md) | Org stores current state; SQLite is disposable |
| [0003](docs/adr/0003-rust-workspace.md) | One Rust core, separate adapters |
| [0004](docs/adr/0004-immediate-mode-gui.md) | Prototype egui on macOS and web; test Android separately |
| [0005](docs/adr/0005-command-driven-interaction.md) | Named commands and Vim-first desktop navigation |
| [0006](docs/adr/0006-external-synchronisation.md) | Git or Syncthing replicates files |
| [0007](docs/adr/0007-agent-interfaces.md) | Standalone CLI, local TCP, MCP and declarative rules |
| [0008](docs/adr/0008-org-roam-interoperability.md) | Interoperate with Org Agenda and Org-roam through files |
| [0009](docs/adr/0009-progressive-org-schema.md) | Keep capture lightweight and give managed nodes stable identities |
