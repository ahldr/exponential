# Exponential

A single-user, local-first project manager for personal projects and everyday life.
Keep your work in plain Org files. Plan it on a board, edit it in
Emacs, or give an agent the same files and commands.

**Status:** The web-first local frontend is the implementation path
([ADR 0015](docs/adr/0015-web-first-local-frontend.md)); the existing egui
macOS preview is a retired prototype kept for reference. The `exp` CLI
inspects Org vaults (`files`, `diagnose`, `list`, `show`, `search`, `query`,
`summary`, `context`, `views`), captures inbox tasks, creates managed tasks,
edits titles and ranks, validates the vault (`validate`), rebuilds a disposable
SQLite index outside it (`index rebuild`), previews, applies and batches every
validated web edit command (`preview`, `apply`, `batch`), undoes and redoes
local edits (`undo`, `redo`), validates, previews and instantiates inert Org
templates, moves subtrees within or between files, and completes or reopens
tasks with explicit revision checks, prepares separate conflict resolutions,
manages retained move journals, derives read-only local Git links and
branch-name suggestions (`git-links`, `copy-branch`), and serves local MCP over
stdio (`mcp`). The bundled browser frontend implements the S1 daily workspace
over paged RPCs: deep-link routes for tasks by ID or unique key, the five
built-in views, detail and peek, global search, in-view filters, device-local
display overrides and saved views, diagnostics, explicit
stale/disconnect/reload states, and revision-checked inline title editing when
the service advertises editing capabilities. A snapshot fallback remains when
a service does not advertise the paged reads. Other S2 mutation editing is
tracked by `WEB-14`, with `RPC-6` and the shared key engine in `VIM-12`.

## Roadmap

The order below is a product direction, not a release schedule. Work in
independent areas can proceed in parallel when its prerequisites are met.
[TODO.org](TODO.org) is the authoritative backlog for task status,
dependencies and platform requirements.

1. **Finish the offline core.** Complete CLI capture, creation and moves;
   add validation, preview, batch and undo; dogfood those operations on a
   temporary backlog copy. Preserve the existing Org-file and recovery
   guarantees.
2. **Build the web-first local frontend.** Complete S0–S2 in the
   [web frontend design guide](docs/frontend-design.md): bundled shell, paged
   reads, keyboard engine and command palette, safe capture and editing with
   drafts, previews, batch, undo and browser acceptance checks. The egui and
   Neovim prototype is retired.
3. **Connect local automation and agents.** Complete retry-safe, attributable
   mutations and coordinated writes, then expose the shared commands through
   MCP and verify agent workflows. Keep the CLI usable without the service.
4. **Build personal planning.** Add agenda and review views, milestones,
   goals, capacity planning, reminders and related-note navigation in the web
   frontend.
5. **Extend to optional surfaces.** Add a thin macOS helper after the web
   MVP, evaluate the Android path and offline client after device evidence,
   and add the optional installable PWA shell.
6. **Package and prove recovery.** Ship supported clients with installation
   guidance, platform checks and a fresh-device restore from Org files.
   Evaluate optional semantic search separately against representative data.

## Start here

```sh
just web       # Open the local web workspace in the browser
just web PATH  # Open the local web workspace for a vault path
just run       # Open the retired macOS backlog prototype
just test-ui   # Run prototype GUI tests headlessly
just test-ui-snapshots  # Compare prototype screenshots on Linux
just test-ui-system     # Drive the prototype window on virtual Linux X11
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

For local agents, `exp mcp --vault PATH --lock-dir PATH` serves the shared
queries and validated mutations over stdio MCP without a network listener or
daemon; see [the CLI reference](crates/cli/README.md#local-mcp-adapter).

`exp git-links --vault PATH --repo PATH` derives read-only local Git branch,
tag and commit links by exact `EXP_KEY` or native `ID` without network access,
writing Git history or changing Org bytes. It reports ambiguous, unknown and
missing targets, and can persist a disposable versioned cache outside the
vault and resolved repository tree/Git directories with `--cache PATH`. `exp copy-branch --vault PATH ID_OR_KEY`
prints a conventional `<key>-<slug>` branch name for a task; see the
[Git link reference](crates/cli/README.md#local-git-links-and-branch-names).

The embeddable local TCP and browser preview services are described in the
[JSON-RPC reference](crates/daemon/README.md). Run `just web [vault]` to start
the browser preview with `--open`, which launches the loopback URL with the
generated access token as a one-shot `token` query parameter
([ADR 0017](docs/adr/0017-local-web-launch-token.md)). The shell reads it on
startup, replaces the URL with `history.replaceState` while preserving the
route, other query parameters and hash, verifies the token is gone, and only
then fills the password field and auto-connects; if stripping fails it does not
populate the field or auto-connect and falls back to a stripped reload or
manual entry. The token is not placed in browser storage, DOM attributes, API URLs or
service-worker cache, and the service does not log it. The initial launch URL
exists briefly before deferred scripts run, is passed to the browser opener's
process arguments, and may remain in browser session or restore internals, so
treat it as sensitive and do not share it. Reloading after stripping,
restarting the service, or using a stale cached shell requires updating or
reloading and re-entering the token manually. The printed base URL and token
also remain usable for manual entry. Web view CSV and Markdown export lives
under the view header **More → Export** menu, is browser-local, confirmed with
a protected-vault warning and documented in
[web view export](docs/web-export.md); the reading-surface fixture evidence is
recorded in [web reading](docs/web-reading.md), and nested Peek return context
is documented in [web Peek return](docs/web-peek-return.md). The browser preview also serves a
read-only conflict centre at `/conflicts` fed by `diagnostics.list` for Git
conflict markers, sync conflict copies, duplicate IDs/keys, schema/malformed
findings and retained move journals with locations and recovery guidance; it
never resolves or rewrites files, as documented in
[web conflict centre](docs/web-conflicts.md). The bundled browser frontend is
the S1 daily workspace for the web-first direction
([ADR 0015](docs/adr/0015-web-first-local-frontend.md)). It connects through
`system.capabilities` and serves routes, built-in views, detail/peek, search,
filters, display options, device-local saved views, diagnostics and the
read-only conflict centre from `view.query`, `node.detail`, `search.query` and
`diagnostics.list` rather than full snapshots; it fails closed to a labelled
snapshot fallback with a named message when a service lacks those reads.
Navigation, search, filtering, saved views, theme/density changes and
diagnostics send no mutation RPCs and write no vault bytes; paged title editing
is the only write and only when the service advertises the editing capability.
The paged workspace and legacy snapshot fallback
provide the IME-safe inline DOM title editor on list rows, board cards, peek
and detail when the service advertises title-editing capability
(`editing: true` with `node.edit_title` and `mutations.retry_scope`): `e` opens
the editor, Enter or Mod-Enter submits through the shared command dispatcher
(`/dispatcher.js`), Esc restores the authoritative title and keeps a local
draft, and composition, dead keys, AltGraph and text-editing keys never trigger
commands or commit early. `command.preview` runs before `node.edit_title` with
the captured view/detail file revision and a fresh retry key, pending state
suppresses duplicate sends with a delayed `Saving…` label, confirmed
file-revision feedback is shown only after the authoritative `view.query`,
`node.detail`/peek or snapshot refresh confirms it (paged surfaces render it
in the visible polite `#title-feedback` status banner), selection, Peek
close/open controls and `popstate` route changes are locked while editing
(blocked `popstate` restores the prior URL), Esc cannot cancel a pending
write, stale edits keep text and offer
Reload latest and Copy mine, and stale or lost-reply outcomes preserve the
draft without automatic replay or a second vault state. Read-only services
(`editing: false`), read-only snapshots and unmanaged nodes without an Org ID
refuse title edits without preview/mutation RPCs or writes; other paged
mutations remain disabled.
Drafts are device-local per vault in both paged and fallback title editors,
stored in versioned browser storage with required base revisions, a default
seven-day expiry and a 300 ms debounce; the sidebar
**Drafts** section appears only when non-empty, recovers current-revision edits
across reload/restart, and offers Compare, Discard and Copy text for drafts
based on older, missing or unverifiable revisions without ever auto-applying
them. Corrupt stored draft envelopes are reported and left untouched on read
until a later save replaces them; unavailable or throwing storage and rejected
writes surface a status notice and fall back to session memory until a later
save succeeds. Other tabs reassert dirty drafts before refreshing the list.
Only draft records are persisted; tokens and vault snapshots never enter
browser storage. See
[web command feedback](docs/web-feedback.md) and
[web device-local drafts](docs/web-drafts.md). Applied web mutations also have
session-local undo/redo with `Mod+Z`, `Mod+Shift+Z` and Windows/Linux `Ctrl+Y`
through the RPC-6 `history.undo`/`history.redo` methods; the topbar Undo/Redo
buttons and `:undo`/`:redo` share the same named commands, the browser keeps
only in-memory labels/revisions/byte sizes while exact before/after bytes stay
in the daemon history, new mutations clear redo, external edits or multi-file
revision mismatches refuse with named paths and zero writes, delete eviction
warns in `#history-feedback`, and `Ctrl+R` remains browser reload. See
[web session undo and redo](docs/web-history.md). Other field UI remains
separate tickets. Keyboard shortcuts have a device-local editor with
per-context binding conflict diagnostics and resolution, command search over
generated shortcut help, validated JSON import/export, and keyboard-only
confirmation/preview dialogs; saved remaps live in vault-keyed browser storage
only and are never written to Org, as documented in
[web keyboard shortcuts](docs/web-keymap.md). An optional PWA shell adds a local web manifest,
bundled original icons and a versioned static-only service worker that caches
the shell assets but never vault data, API responses, search results or the
session token; it prompts an explicit reload on asset-version changes and
shows a local-service unavailable state with CLI guidance when offline. The
standalone `exp` CLI remains the offline editor. Embedded services can also
register the bounded read methods
`system.capabilities`, `view.query`, `node.detail`, `search.query` and
`diagnostics.list` through `VaultViews`; reads revalidate vault content on each
request, reuse a bounded in-memory derived snapshot while unchanged, and never
write vault or coordination files. On macOS, `VaultMutations` exposes
validated core/Org commands, exact byte previews, stop-on-stale batch apply,
bounded retries and process-local undo/redo. Complete CLI and service mutations
share one operation-scoped writer gate in the private coordination directory;
concurrent cooperating writers serialize or fail on stale revisions, while
pending move and write journals block both paths with exact bytes preserved.
Deterministic performance fixtures and the opt-in baseline harness are
documented in [web performance](docs/web-performance.md).

Run `exp diagnose --vault PATH` to report Org diagnostics, malformed saved-view
definitions and duplicate identities (including saved-view ID collisions),
Git conflict markers, and Syncthing conflict copies without changing files.
Non-Org conflict copies are reported by filename without reading them.
For manual conflict resolution, see [the CLI reference](crates/cli/README.md#conflict-resolution).
For replication setup and recovery limitations, see
[synchronisation and recovery](docs/synchronisation.md).

For working with plain Org files in a cloud or remote checkout, and for using
the standalone CLI without a local service, see
[cloud and remote checkouts](docs/cloud-checkouts.md).

The index library provides filesystem reconciliation and a watcher for external
saves, renames, deletions and checkout changes. Watcher events trigger content
verification; reported watcher errors and overflow also trigger a full scan.
Callers must poll or wait on the watcher and request a full rescan after a
disconnection or suspected silently missed events. `exp index rebuild --index
PATH` rebuilds a disposable SQLite index outside the vault, and `exp validate`,
`exp preview`, `exp apply`, `exp batch`, `exp undo` and `exp redo` provide the
offline validation, byte-diff, edit-parity and history loop without a daemon;
see [the CLI reference](crates/cli/README.md#validation-index-rebuild-preview-batch-and-undo).

## Retired macOS GUI prototype

The egui preview in `crates/gui` is a retired prototype
([ADR 0015](docs/adr/0015-web-first-local-frontend.md)). It remains documented
for historical reference and its automated checks, not as the frontend target.
The web-first frontend is served by the local service on loopback.

`just run` builds the prototype with a snapshot of `TODO.org`. Run it again
after changing the backlog to refresh the snapshot. To inspect an Org vault
instead, run `nix develop -c cargo run -p exponential-gui -- --vault PATH`.
The preview reads the vault without modifying it.

Click a tab, press `Space` + `1`–`5` (`1` Inbox, `2` Backlog, `3` Outline, `4`
List, `5` Board), or use `gt`/`gT` to cycle views. Inbox shows `INBOX` tasks;
the other views exclude archived headlines. Backlog groups tasks by top-level
heading, Outline includes file-level notes when present (using the relative path
when a file has no title), plus headline notes and other headlines, List shows
tasks, and Board groups tasks by workflow state. When a `#+TODO` sequence
introduces a custom keyword, reorders standard keywords or changes which
keywords are terminal, Board shows the declared keywords as columns, including
empty states. Across multiple files, Board reads workflows in vault path order
and adds each keyword the first time it appears. Scroll sideways when the
columns exceed the window width.

Scroll with a mouse or trackpad to browse without changing selection.
Click a row or card to select it in place. Desktop Vim motions are driven by an
embedded, memory-only headless Neovim daemon when `nvim` is on `PATH` (with an
automatic built-in fallback, selectable via `--vim-backend=auto|nvim|builtin` or
`EXPONENTIAL_VIM_BACKEND`). Bare `1`–`9` act as Vim counts (`5j`, `12G`), `j`/`k`
and arrows move vertically, `gg`/`G`, `Ctrl-d`/`Ctrl-u` and `H`/`M`/`L` jump
within views, and `h`/`l` navigate Board columns and Outline hierarchy.
Scrolling occurs only when needed to reveal a new keyboard target. The preview
supports navigation only.
It bundles IBM Plex Sans for proportional text and IBM Plex Mono for metadata;
the font assets are licensed under the SIL Open Font License.

The mode indicator starts at Normal alongside the active motion engine badge
(`NVIM` or `BUILTIN`) and any pending key sequence. `v` enters Visual
navigation (`o` flips the anchor), `/` and `?` open live incremental title
search (narrowing visible items and highlighting matches as you type, with
`Up`/`Down` or `Ctrl-j`/`Ctrl-k` to step through matches before pressing Enter,
`n`/`N` to cycle matches, and Escape to clear the filter), `:` opens commands
(`inbox`, `backlog`, `outline`, `list`, `board`); type part of a command name
and press Tab to complete a match; press Tab again to cycle matches. `:map x j`
remaps a single key for the current session at the start of a navigation
command, including after a count (`2x` moves down twice). A sequence such as
`gg` uses its original keys after the first keystroke. `:unmap x` removes the
mapping. Unmap a key before assigning it again. Keys `1`–`9` start or extend
counts, and `0` extends an existing count. The key reference shows current
bindings and supports arrow-key and Page Up / Page Down scrolling. `i` opens
an unsaved scratch draft. Pressing Escape from Insert enters Draft Normal mode
for Vim text motions on the draft; a second Escape returns to Normal and
discards the draft.
Enter submits search or commands; Escape while typing search cancels and
restores the prior selection. Visual mode selects an inclusive range in the
current view; move with Vim motions or click an endpoint. Press `v` or Escape to
cancel it. Changing views also cancels the range and active search filter.
Persistent editing is not implemented. Shortcuts are suppressed while typing or
composing text.

Further Vim features work on both engines: relative line numbers (`Space n` or
`:set rnu`/`:set nornu`), `zz`/`zt`/`zb` scroll alignment, `{`/`}` and `[[`/`]]`
section jumps, marks (`ma`, `'a`) with `Ctrl-o`/`Ctrl-i` jump history, `*`/`#`
word search with highlighting, `yy`/`Y`/Visual `y` copying titles to the
clipboard (`Space y` copies the task ID), Which-Key hints for pending prefixes,
`:42`/`:$` line jumps, `:noh`, `:marks`, `:reg`, `:q` and a key reference on
`Space ?`, `g?`, `F1` or `:help`. Macros (`qa`…`q`, `@a`) and draft Visual mode, text
objects and `.` repeat need the Neovim backend. The built-in engine covers the
navigation subset and is the fallback for browser builds and machines without
`nvim`.

### Automated GUI checks

`just test-ui` runs the GUI unit and integration tests and exercises the real
egui view with keyboard and mouse events against fixed Org fixtures. It needs
no display or GPU and also runs in `just test`.

On Linux, `just test-ui-snapshots` compares fixed-size backlog, board and
live-search screenshots using the pinned Nix shell's Mesa software Vulkan
driver. `just test-ui-system` launches the GUI executable against a temporary
vault on an Xvfb display. The system check uses US QWERTY keys to read a task
ID from the clipboard, navigate to the next task and exit with `:q`. It also
checks that the vault file stays byte-for-byte unchanged. GitHub Actions runs
both checks on pushes to `master` and pull requests.

For an intended visual change, review `*.new.png` and `*.diff.png` under
`crates/gui/tests/snapshots/` or download them from the failed CI run. Run
`UPDATE_SNAPSHOTS=1 just test-ui-snapshots` on Linux to refresh the expected
PNGs, then rerun the comparison and commit the reviewed baselines. These
checks cover routine preview changes. Native macOS IME and VoiceOver still
need platform acceptance checks.

In an interactive `nix develop` shell, run `cargo build --workspace --locked`.
See [AGENTS.md](AGENTS.md) for development checks.

The Org-roam interoperability test requires Emacs with Org-roam. Build it from
the pinned nixpkgs, then run the test offline:

```sh
roam_emacs=$(nix build --no-link --print-out-paths --impure --expr 'let f = builtins.getFlake (toString ./.); p = f.inputs.nixpkgs.legacyPackages.${builtins.currentSystem}; in p.emacsPackages.emacsWithPackages (e: [ e.org-roam ])')
nix develop --offline -c env PATH="$roam_emacs/bin:$PATH" cargo test --offline -p exponential-org --test org_roam --locked -- --ignored
```

The test uses a temporary HOME, vault and a fresh Org-roam database for each
stage. It is ignored in the normal workspace suite because Emacs and Org-roam
are not part of the development shell.

The separate [org-roam.nvim compatibility test](docs/org-roam-nvim.md) uses
the pinned Neovim, plugins and Org parser against an isolated temporary vault.

[TODO.org](TODO.org) is the entire project backlog and the first project using
[Org schema v1](docs/org-schema.md). Open it in Org mode or read it as text.
Use a temporary copy when testing the CLI.

## Design decisions

| ADR | Status | Summary |
| --- | --- | --- |
| [0001](docs/adr/0001-local-first-single-user.md) | Accepted | Single-user, offline native clients; locally served browser and API |
| [0002](docs/adr/0002-org-mode-as-source-of-truth.md) | Accepted | Org files own current state; revision-checked edits and a disposable SQLite index |
| [0003](docs/adr/0003-rust-workspace.md) | Accepted | Shared Rust domain core, separate Org and index crates, and platform adapters |
| [0004](docs/adr/0004-immediate-mode-gui.md) | Superseded | Prototype egui on macOS and web; superseded by [0015](docs/adr/0015-web-first-local-frontend.md) |
| [0005](docs/adr/0005-command-driven-interaction.md) | Accepted | Modal desktop navigation and shared named commands for equivalent inputs; web key map amended by 0015 |
| [0006](docs/adr/0006-external-synchronisation.md) | Accepted | Git or Syncthing replication, local writer coordination and conflict detection |
| [0007](docs/adr/0007-agent-interfaces.md) | Accepted | Offline CLI, authenticated local APIs and validated declarative automation |
| [0008](docs/adr/0008-org-roam-interoperability.md) | Accepted | Interoperate with Org Agenda and Org-roam using native IDs, links and planning |
| [0009](docs/adr/0009-progressive-org-schema.md) | Accepted | Native Org schema with lightweight capture and stable identities for managed nodes |
| [0011](docs/adr/0011-retain-move-journals.md) | Accepted | Retain cross-file move journals until explicit reconciliation and acknowledgement |
| [0012](docs/adr/0012-fence-uncertain-rpc-retries.md) | Proposed | Record local retry intent and never replay uncertain Org writes |
| [0013](docs/adr/0013-neovim-motion-daemon.md) | Superseded | Drive desktop Vim motions via a hardened embedded Neovim daemon with built-in fallback; superseded by [0015](docs/adr/0015-web-first-local-frontend.md) |
| [0014](docs/adr/0014-guard-cross-file-metadata.md) | Proposed | Keep metadata-safe replacement mandatory in cross-file move recovery |
| [0015](docs/adr/0015-web-first-local-frontend.md) | Accepted | Web-first local frontend; retire egui/Neovim prototype; shell, storage, security, platform timing and key-map amendments |
| [0016](docs/adr/0016-shared-validated-command-execution.md) | Accepted | Shared validated command planning, previews, batches and history for CLI and RPC |
| [0017](docs/adr/0017-local-web-launch-token.md) | Proposed | One-shot local web launch URL token for `--open`/`just web`, stripped before connect with fail-closed fallback |
