# Exponential

A single-user, local-first project manager for personal projects and everyday
life. Keep your work in plain Org files and operate on it with the offline
`exp` CLI.

**Status:** The core and CLI are the product focus
([ADR 0020](docs/adr/0020-cli-first-core.md)). The local daemon and web UI
have been removed; add another client only after the core and CLI contract is
settled. The native egui and Neovim prototypes remain retired.

## Start here

```sh
just cli --help       # Run the offline CLI
just cli files        # List Org files in the current vault
just check            # Format, build, lint and test the workspace
```

Each recipe uses the pinned Nix shell. Run `just` to list recipes, or use
`nix develop -c just <recipe>`.

`exp` inspects vaults (`files`, `diagnose`, `validate`, `list`, `show`,
`search`, `query`, `summary`, `context`, `views`), captures and creates tasks,
edits titles and ranks, previews, applies and batches validated edits, undoes
and redoes local history, instantiates inert Org templates, resolves conflicts,
moves subtrees within or across files, completes and reopens tasks, inspects
local Git links and branch names, and serves local MCP over stdio. It works
offline without a daemon, account, network listener or persistent database.

See [the CLI reference](crates/cli/README.md) for commands, JSON output, exit
codes, conflict recovery and MCP. For cloud or remote checkouts see
[cloud and remote checkouts](docs/cloud-checkouts.md); for Git or Syncthing
replication see [synchronisation and recovery](docs/synchronisation.md).
For local agents, load the [OpenCode `exp-cli` skill](.opencode/skills/exp-cli/SKILL.md).

## Workspace

| Crate | Responsibility |
|---|---|
| [core](crates/core/MAP.md) | Domain rules, workflow, dependencies, queries and dates |
| [org](crates/org/MAP.md) | Org parsing, byte-preserving edits, writes and recovery |
| [index](crates/index/MAP.md) | Disposable SQLite index, search, views and rescan |
| [commands](crates/commands/MAP.md) | Shared validated previews, batches and execution |
| [retry](crates/retry/MAP.md) | Durable uncertain-write ledger |
| [cli](crates/cli/MAP.md) | Offline CLI and MCP adapter |

`TODO.org` is the authoritative backlog. Use a temporary copy for write tests;
never point write commands at the working backlog or a personal vault.

## Development checks

```sh
nix develop -c cargo fmt --all -- --check
nix develop -c cargo build --workspace --locked
nix develop -c cargo clippy --workspace --all-targets --all-features --locked -- -D warnings
nix develop -c cargo test --workspace --locked
nix develop -c just cli-standalone-check
```

`just check` runs formatting, build, Clippy and workspace tests. GitHub Actions
runs the same checks on Ubuntu; macOS-gated filesystem tests run in the macOS
workflow. See [AGENTS.md](AGENTS.md) for contribution rules.

The Org-roam interoperability test is opt-in because Emacs and Org-roam are
not in the development shell:

```sh
roam_emacs=$(nix build --no-link --print-out-paths --impure --expr 'let f = builtins.getFlake (toString ./.); p = f.inputs.nixpkgs.legacyPackages.${builtins.currentSystem}; in p.emacsPackages.emacsWithPackages (e: [ e.org-roam ])')
nix develop --offline -c env PATH="$roam_emacs/bin:$PATH" cargo test --offline -p exponential-org --test org_roam --locked -- --ignored
```

The separate [org-roam.nvim compatibility test](docs/org-roam-nvim.md) uses
the pinned Neovim, plugins and Org parser against an isolated temporary vault.

## Design decisions

| ADR | Status | Summary |
| --- | --- | --- |
| [0001](docs/adr/0001-local-first-single-user.md) | Accepted | Single-user, local-first files |
| [0002](docs/adr/0002-org-mode-as-source-of-truth.md) | Accepted | Org files own current state; revision-checked edits and a disposable SQLite index |
| [0003](docs/adr/0003-rust-workspace.md) | Accepted | Shared Rust domain core and separate Org and index crates |
| [0004](docs/adr/0004-immediate-mode-gui.md) | Superseded | Prototype egui; superseded by [0015](docs/adr/0015-web-first-local-frontend.md) |
| [0005](docs/adr/0005-command-driven-interaction.md) | Accepted | Command-driven interaction and shared named commands |
| [0006](docs/adr/0006-external-synchronisation.md) | Accepted | Git or Syncthing replication, writer coordination and conflict detection |
| [0007](docs/adr/0007-agent-interfaces.md) | Accepted | Offline CLI and validated agent interfaces |
| [0008](docs/adr/0008-org-roam-interoperability.md) | Accepted | Org Agenda and Org-roam interoperability |
| [0009](docs/adr/0009-progressive-org-schema.md) | Accepted | Native Org schema with stable identities for managed nodes |
| [0010](docs/adr/0010-cross-file-move-recovery.md) | Superseded | Move journal; superseded by [0011](docs/adr/0011-retain-move-journals.md) |
| [0011](docs/adr/0011-retain-move-journals.md) | Accepted | Retain cross-file move journals until explicit acknowledgement |
| [0012](docs/adr/0012-fence-uncertain-rpc-retries.md) | Proposed | Record retry intent and never replay uncertain Org writes |
| [0013](docs/adr/0013-neovim-motion-daemon.md) | Superseded | Embedded Neovim daemon; superseded by [0015](docs/adr/0015-web-first-local-frontend.md) |
| [0014](docs/adr/0014-guard-cross-file-metadata.md) | Proposed | Keep metadata-safe replacement mandatory in cross-file move recovery |
| [0015](docs/adr/0015-web-first-local-frontend.md) | Superseded | Web-first client; superseded by [0020](docs/adr/0020-cli-first-core.md) |
| [0016](docs/adr/0016-shared-validated-command-execution.md) | Accepted | Shared validated command planning, previews, batches and history |
| [0017](docs/adr/0017-local-web-launch-token.md) | Superseded | Local web launch token; superseded by [0020](docs/adr/0020-cli-first-core.md) |
| [0018](docs/adr/0018-native-android-client.md) | Superseded | Native Android client direction; superseded by [0020](docs/adr/0020-cli-first-core.md) |
| [0019](docs/adr/0019-solidjs-web-frontend.md) | Superseded | SolidJS web renderer; superseded by [0020](docs/adr/0020-cli-first-core.md) |
| [0020](docs/adr/0020-cli-first-core.md) | Accepted | Focus on core and offline CLI; remove daemon and web UI |
