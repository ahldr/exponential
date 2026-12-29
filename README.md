# Exponential

A single-user, local-first project manager for personal projects and everyday life.
Keep your work in plain Org files. Plan it on a board, edit it in
Emacs, or give an agent the same files and commands.

**Status:** The web-first local frontend is the only desktop frontend
([ADR 0015](docs/adr/0015-web-first-local-frontend.md)); the retired native
egui prototype has been removed. The `exp` CLI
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
stale/disconnect/reload states, revision-checked inline title editing, detail
and Peek field editing (priority, tags, scheduled/deadline dates, effort,
energy, body notes and checklist toggles), capture/New task with managed and
unmanaged paths, paged multi-selection with exact read-only per-item previews
before `batch.apply` for field, state, archive and delete actions, and session
undo/redo when the service advertises those capabilities (see
[web bulk selection](docs/web-bulk.md)). A snapshot fallback remains when a
service does not advertise the paged reads. `RPC-6` and the shared key engine
in `VIM-12` are complete; other S2 mutation editing is tracked by `WEB-14`.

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
   drafts, previews, batch, undo and browser acceptance checks. The native
   egui and Neovim prototype has been removed.
3. **Connect local automation and agents.** Complete retry-safe, attributable
   mutations and coordinated writes, then expose the shared commands through
   MCP and verify agent workflows. Keep the CLI usable without the service.
4. **Build personal planning.** Add agenda and review views, milestones,
   goals, capacity planning, reminders and related-note navigation in the web
   frontend.
5. **Extend to optional surfaces.** Add a thin macOS helper after the web
   MVP, add the native Android client
   ([ADR 0018](docs/adr/0018-native-android-client.md)) after the web MVP and
   device prerequisites, and add the optional installable PWA shell.
6. **Package and prove recovery.** Ship supported clients with installation
   guidance, platform checks and a fresh-device restore from Org files.
   Evaluate optional semantic search separately against representative data.

## Start here

```sh
just web       # Open the local web workspace in the browser
just web PATH  # Open the local web workspace for a vault path
just web-check # Build the web bundles, check scripts and run web tests
just check     # Check formatting, build, lint, tests and web assets
```

`just web-check` compiles `crates/daemon/web` with the pinned Vite/SolidJS
toolchain into `target/web-check` and runs the jsdom/`node:test` suites;
`cargo build` rebuilds the embedded `/app.js` through `crates/daemon/build.rs`
in the Nix shell. The standalone `exp` CLI binary build does not need Node.

Run `just` to list all recipes. Each recipe uses the pinned Nix environment.
If you only have Nix installed, use `nix develop -c just <recipe>`, for example
`nix develop -c just web`.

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
JSON envelope and exit codes, or the repo-local
[OpenCode `exp-cli` skill](.opencode/skills/exp-cli/SKILL.md) for common workflows.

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
is documented in [web Peek return](docs/web-peek-return.md). The served-build
browser verification protocol and recorded Chrome/macOS results are in
[web browser verification](docs/web-browser-verification.md); the keyboard-only
capture/find/edit/move/complete/reopen/undo acceptance run, focus and stale
evidence, and exact-byte RPC sequence are in
[web keyboard verification](docs/web-keyboard-verification.md). Real macOS
VoiceOver, native OS IME, physical keyboards and non-Chromium browser checks
remain unverified. The
browser preview also serves a read-only conflict centre at `/conflicts` fed by
`diagnostics.list` for Git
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
diagnostics send no mutation RPCs and write no vault bytes; paged title/field
editing, capture/New task, task complete/reopen, in-file structure edits
(promote/demote depth, sibling reorder and same-file subtree moves), paged
bulk field/state/archive/delete actions (exact preview then `batch.apply`, at
most 64 items per request) and their session undo/redo are the vault writes,
enabled only when the service advertises editing and the corresponding methods
(plus lifecycle methods for complete/reopen, preview/batch methods for bulk
and history for undo/redo).
The paged workspace and legacy snapshot fallback
provide the IME-safe inline Solid title editor on list rows, board cards, peek
and detail when the service advertises title-editing capability
(`editing: true` with `node.edit_title` and `mutations.retry_scope`): `e` opens
the editor, Enter or Mod-Enter submits through the shared command dispatcher
(`dispatcher.js`, bundled into `/app.js`), Esc restores the authoritative title and keeps a local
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
refuse title and field edits without preview/mutation RPCs or writes; other
paged mutations remain disabled unless their advertised capability is enabled.
Detail and Peek are Solid surfaces sharing `ui/task-surface.jsx`; they also
expose editable controls for priority, local tags (with
inherited tags locked and their origin shown), scheduled/deadline dates,
effort, energy, body notes and checklist toggles, each wired to its shared
RPC-6 command (`node.set_priority`, `node.set_tags`, `node.set_scheduled`,
`node.set_deadline`, `node.set_effort`, `node.set_energy`, `node.edit_body`,
`node.toggle_checklist`) through the same revision-checked preview/apply
dispatcher. Unsupported values, missing command capabilities, file-level
nodes and unsupported body structures stay disabled with explicit reasons;
stale/uncertain drafts are retained with explicit Reload and no automatic
replay; confirmed edits refresh detail/Peek/list while preserving focus,
selection and scroll and record session history. See
[web command feedback](docs/web-feedback.md).
Drafts are device-local per vault in paged and fallback title editors and for
paged detail/Peek field editors,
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
browser storage. The capture/new task composer (`c`, sidebar **New task** and
palette **New task**) uses the device-local `capture.inbox_file` destination
(default existing `inbox.org`), shows the destination and resulting keyword
before submit, keeps State/Priority folded until requested, sends unmanaged
`inbox.capture` appends without ID or drawer and managed `node.create` creates
with a fresh UUIDv7 ID (optional priority), reads bounded `vault.files`
workflow metadata in paged mode (never a full snapshot), uses the shared
dispatcher and device-local capture drafts with explicit Resume draft, and
refuses read-only services with zero writes. Relative `m o`/`m O`/`Shift+O`/
`Mod+Shift+O` commands open the same managed composer to create siblings
above/below at the same depth/parent or a last-child sub-task using shared
`node.create` placement/anchor metadata, custom active workflow states, exact
surrounding bytes and CRLF/LF preservation, file-node top-level fallback,
history/undo toast, selection/focus refresh and relative draft resume; see
[web capture](docs/web-capture.md). See
[web command feedback](docs/web-feedback.md) and
[web device-local drafts](docs/web-drafts.md). Applied web mutations also have
session-local undo/redo with `Mod+Z`, `Mod+Shift+Z` and Windows/Linux `Ctrl+Y`
through the RPC-6 `history.undo`/`history.redo` methods; the topbar Undo/Redo
buttons and `:undo`/`:redo` share the same named commands, the browser keeps
only in-memory labels/revisions/byte sizes while exact before/after bytes stay
in the daemon history, new mutations clear redo, external edits or multi-file
revision mismatches refuse with named paths and zero writes, delete eviction
warns in `#history-feedback`, and `Ctrl+R` remains browser reload. See
[web session undo and redo](docs/web-history.md). Task detail and Peek also
complete or reopen managed tasks with `x` or the explicit Complete/Reopen
commands through the shared preview/apply dispatcher, explicit local
completion time and CLOSED/LOGBOOK metadata, custom `#+TODO` workflow
resolution, parent confirmation without completing children, repeater/habit
refusal and undoable history/toast, as documented in
[web complete and reopen](docs/web-completion.md). In-file structure edits use
shared validated commands for promote/demote depth, sibling reorder and
same-file subtree moves with preview, exact byte preservation, stale/read-only
refusals and session undo; device-local folding persists per view, keyboard,
palette and drag/drop share the same named commands, and cross-file moves stay
in VIM-13, as documented in [web structure edits](docs/web-structure.md).
Subtree deletion (`dd`/`Backspace`, preview confirmation) and structural
duplication (`Alt+P`, fresh UUIDv7 IDs for every copied node, rewritten internal
id links) use shared `node.delete_subtree`/`node.duplicate_subtree` commands
with CLI/RPC parity, undo history and separate `y` text copy, as documented in
[web subtree delete and duplicate](docs/web-tree.md). Paged selection and bulk
preview/apply contracts are documented in [web bulk selection](docs/web-bulk.md).
Board cards move between workflow columns and manual rank slots through
keyboard, palette and cancellable pointer drag sharing one previewed target,
equal-rank column normalization, empty/custom workflow columns,
filtered-neighbor constraints, stale/read-only/unmanaged refusals,
focus-preserving refresh and undoable history; VIEW-2 owns advanced column
configuration, as documented in
[web board moves](docs/web-board.md). Detail and Peek field editors cover
priority, labels, dates, effort, energy, body notes and checklist toggles with
preview/apply, stale refusal and device-local drafts; see
[web command feedback](docs/web-feedback.md). Keyboard shortcuts have a device-local editor with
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
documented in [web performance](docs/web-performance.md). Offline, network and
browser-storage verification against the served release build is documented in
[web offline](docs/web-offline.md) and reproducible with `just
web-offline-check` (headless Chrome CDP with an ephemeral profile and
loopback-only network blocking).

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
| [0010](docs/adr/0010-cross-file-move-recovery.md) | Superseded | Recover cross-file moves with a local journal; superseded by [0011](docs/adr/0011-retain-move-journals.md) |
| [0011](docs/adr/0011-retain-move-journals.md) | Accepted | Retain cross-file move journals until explicit reconciliation and acknowledgement |
| [0012](docs/adr/0012-fence-uncertain-rpc-retries.md) | Proposed | Record local retry intent and never replay uncertain Org writes |
| [0013](docs/adr/0013-neovim-motion-daemon.md) | Superseded | Drive desktop Vim motions via a hardened embedded Neovim daemon with built-in fallback; superseded by [0015](docs/adr/0015-web-first-local-frontend.md) |
| [0014](docs/adr/0014-guard-cross-file-metadata.md) | Proposed | Keep metadata-safe replacement mandatory in cross-file move recovery |
| [0015](docs/adr/0015-web-first-local-frontend.md) | Accepted | Web-first local frontend; retire egui/Neovim prototype; shell, storage, security and key map; Android timing amended by 0018, renderer by 0019 |
| [0016](docs/adr/0016-shared-validated-command-execution.md) | Accepted | Shared validated command planning, previews, batches and history for CLI and RPC |
| [0017](docs/adr/0017-local-web-launch-token.md) | Accepted | One-shot local web launch URL token for `--open`/`just web`, stripped before connect with fail-closed fallback |
| [0018](docs/adr/0018-native-android-client.md) | Accepted | Native Kotlin/Compose Android phone client using local Org files and shared core contracts, after web MVP and device prerequisites; mobile web best-effort only |
| [0019](docs/adr/0019-solidjs-web-frontend.md) | Accepted | Adopt SolidJS directly for the local web UI with a pinned Vite build and jsdom tests; retain existing service and vault contracts |
