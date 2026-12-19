# Expontential

A single-user, local-first project manager for personal projects and everyday life.
Keep your work in plain Org files. Plan it on a keyboard-driven board, edit it in
Emacs, or give an agent the same files and commands.

**Status:** Repository scaffold. The `exp` binary reports its version. The other
crates define workspace boundaries. No vault operations or clients ship yet.

## Start here

```sh
nix develop -c cargo run --locked --bin exp -- --version
```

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
