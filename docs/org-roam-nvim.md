# org-roam.nvim compatibility

The independent test uses chipsenkbeil/org-roam.nvim's database loader with
nvim-orgmode and the tree-sitter Org parser. It checks IDs, alias lookup,
outgoing links and backlinks before and after a revision-checked cross-file
move, container-file extraction and inlining. At each stage it saves, deletes
and rebuilds the plugin's own cache from the Org files and repeats the checks.
The fixture includes nested nodes and a reference in a third file.

The versions pinned by `flake.lock` at the time of this test are Neovim
0.13.0, org-roam.nvim 0.2.0-unstable-2026-08-18, nvim-orgmode 0.7.5-1 and
tree-sitter-org 2.0.4. Provision them once, then run the test offline:

```sh
roam_pkg() {
  nix build --no-link --print-out-paths --impure --expr \
    "let f = builtins.getFlake (toString ./.); p = f.inputs.nixpkgs.legacyPackages.\${builtins.currentSystem}; in p.$1"
}
nvim=$(roam_pkg neovim-unwrapped)
roam=$(roam_pkg vimPlugins.org-roam-nvim)
orgmode=$(roam_pkg vimPlugins.orgmode)
parser=$(roam_pkg tree-sitter-grammars.tree-sitter-org)
nix develop --offline -c env PATH="$nvim/bin:$PATH" \
  ROAM_NVIM_PLUGIN="$roam" ROAM_NVIM_ORGMODE="$orgmode" \
  ROAM_NVIM_PARSER="$parser/parser" \
  cargo test --offline -p exponential-org --test org_roam_nvim --locked -- --ignored
```

Run from the repository root. Provisioning can access the network; the test
itself does not. Neovim runs without user initialization or ShaDa, with
isolated HOME, XDG paths, temporary directory, vault and cache. The test uses
the plugin's database API directly, not its interactive setup, which creates
a daily-notes directory. It does not test the UI, live refresh after external
changes, duplicate IDs, custom workflows, or other plugin versions.

The plugin's node implementation identifies TODO state, priority, scheduled
and deadline as unsupported cached node properties; this test makes no claim
about those fields. Its main branch requires Neovim 0.11+ and nvim-orgmode
0.7+; other releases have different requirements. See the
[upstream project](https://github.com/chipsenkbeil/org-roam.nvim).
