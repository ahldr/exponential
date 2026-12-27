# Cloud and remote checkouts

Org files contain all current project state. A cloud or remote checkout can
be inspected and edited with only plain files and text tooling; the standalone
`exp` CLI is optional. This needs no account, hosted service, local daemon,
Emacs, existing database or network access. See
[Org schema v1](org-schema.md) for the file contract and
[the CLI reference](../crates/cli/README.md) for commands and output.

## Plain Org files

- Keep current state in the `.org` files. IDs, workflow states, hierarchy,
  ranks, links, planning dates and logs live in the files; an index, when
  present, is disposable derived state. After copying or restoring files,
  every client rebuilds what it needs by scanning them.
- Preserve existing IDs and `id:` links, unrelated bytes, comments, drawers,
  unsupported syntax and line endings. Assign a new UUIDv7 only when creating
  or promoting managed work. Never rewrite a vault to add IDs or metadata as a
  side effect of reading it.
- Direct edits bypass the CLI's validation, revision checks and move
  journals. Coordinate them with other writers and sync tools, keep the diff
  to intended spans, and run `exp diagnose --vault PATH` when a binary is
  available before committing.
- Git or the chosen replication tool owns history, branches, commits and
  attribution. Exponential never commits, pushes, merges or resolves
  conflicts. Review and commit only intended Org changes, reconcile remote
  edits before starting, and stop sync tools while resolving conflicts. See
  [synchronisation and recovery](synchronisation.md).

When testing commands, use a temporary vault copy. Never point write tests at
a working backlog or personal vault.

## Use the standalone CLI

`exp` operates directly on the files in a vault directory. It needs no
daemon, account, network connection or persistent database. Run `exp --help`
for usage and `exp schema --json` for CLI and shared domain command discovery;
the [CLI reference](../crates/cli/README.md) describes arguments and
per-command rules. For local agents, `exp mcp --vault PATH --lock-dir PATH`
adapts the shared reads and validated mutations over stdio MCP without a
network listener or daemon; it still needs an existing private coordination
directory outside the vault for its retry ledger and coordinated writes, and
rejects format flags.

### Select a vault and files

Vault read commands accept `--vault PATH` (default: the current directory) and
repeatable `--exclude PATH` options. Exclusions are relative paths inside the
vault, apply only to that invocation and are not stored. Discovery skips
symlinks, `.git`, non-Org files and excluded paths; `diagnose` additionally
reports Syncthing conflict-copy filenames without reading non-Org copies.
`--exclude` is not a security boundary; exclude private paths in the
replication tool as well.

CLI mutation commands take the vault path positionally and do not accept
`--exclude`; they scan the whole vault. By contrast, `exp mcp --exclude` hides
excluded paths and IDs from both its read tools and its mutation tools.
`preview` accepts only `--vault` (not `--exclude`) and is read-only. A
read-only checkout can be inspected with the read commands, while mutations require a writable vault and a coordination
directory outside it. `index rebuild` writes only its explicit disposable
index file outside the vault.

### Read-only and offline inspection

`files`, `diagnose`, `validate`, `preview`, `list`, `show`, `search`, `query`,
`summary`, `context`, `views`, `template-validate`, `template-preview`, `schema`
and `version` do not modify the vault. `validate` exits `3` when findings are
present (with the diagnostics report), and `preview` returns exact byte hunks
for one validated edit command without writing. Index-backed reads build an
ephemeral in-memory index from the discovered files for that invocation. No
persistent index, database or cache is created in the vault or checkout, and
read commands work on a read-only vault and with nonexistent `HOME` or XDG
paths. `index rebuild --index PATH` is the explicit exception that writes a
disposable SQLite index at the supplied path outside the vault. Each invocation
rescans the files, so another editor's changes are visible on the next
command, but a command is not a snapshot across files and does not hold writer
locks. Pass `--today YYYY-MM-DD` to `list` and `query` for deterministic date
evaluation.

`files` prints deterministic vault-relative paths. `views` lists valid
portable saved-view definitions from inert `:exp-views:` notes and reports
malformed definitions, duplicate view labels and duplicate IDs including
collisions with non-view vault nodes; it exits `0` with diagnostics in JSON and
never changes files. `diagnose` exits `0` when the scan completes even when
findings are present; inspect `count` and `diagnostics` in JSON and treat
findings as work to resolve. An unreadable or non-UTF-8 Org file fails the scan
with exit code `4`.

### Revision-checked mutations

`capture`, `create-task`, `edit-title`, `set-rank`, `complete`, `reopen`,
`refile`, `move`, `template-instantiate`, `apply` and `batch` validate input
and check complete file revisions before replacing a file; `undo` and `redo`
restore recorded prior/next bytes only when every current revision and byte
image still matches. `apply` and `batch` apply the same validated command
surface as the web RPC commands (`command.preview` equivalents are available
read-only through `preview`). `template-validate` and `template-preview` are
read-only template commands. Mutations preserve unrelated bytes and refuse
stale revisions, pending move journals, ambiguous targets or unsupported edits
without writing. Each requires an existing `LOCK_DIR` outside the vault. Use a
private, persistent, device-local directory that no sync tool replicates, and
use the same directory for every cooperating local writer, including the
`move-*` journal commands. It holds advisory locks, retained move journals with
whole-file images, the private `write.journal` for multi-file history writes,
and the private vault-bound `cli-history.json`/`cli-history.lock` undo/redo
history; protect it and do not delete a pending journal to unblock a write.
Read commands do not need a lock directory.

Inspect a target file's exact current revision with
`exp conflict-sources FILE FILE` and pass the complete quoted token,
including its byte-count suffix. For `move`, obtain both source and
destination tokens; other mutations use the token of the target file. Merge or
refresh the checkout before inspecting, and do not edit between inspection
and writing. For example:

```sh
exp conflict-sources "$VAULT/TODO.org" "$VAULT/TODO.org"
exp edit-title "$VAULT" "$LOCK_DIR" EXP_KEY \
  'REVISION (NNN bytes)' 'New title' --json
```

Follow the [CLI reference](../crates/cli/README.md) for capture and creation
rules, explicit state selection, refiling restrictions, metadata-safe
replacement and move journal handling. A stale revision or pending journal
exits with code `5`; fix the cause, inspect again and retry. Capture of an
identical active inbox item in the same file is a no-op that returns
`created: false`.

A write can succeed before its result is reported. If output fails after a
mutation, the command exits with code `4` and reports the committed path or
paths (and the retained journal for a move) on `stderr`. A `move` failure after
journal publication or a possible replacement also exits with code `4` as an
uncertain outcome rather than a terminal conflict; inspect and reconcile both
files and the retained journal before retrying. Some invalid output descriptors
can be ignored by standard Rust output; if no result arrives, inspect the
affected files even when the exit status is zero.

### Local agent workflow

A local agent can triage, split, complete and undo work through the standalone
CLI and the stdio `exp mcp` adapter using a temporary vault and one shared
private coordination directory. "Claiming" means setting an explicit workflow
state plus actor attribution in the result; results contain `actor`
(`exp-cli`/`mcp-stdio`) and optional self-reported `actor_label` (not
authentication), plus explicit `state`/`previous_state` for transitions. No
assignee, owner, team, member or role field exists, and no hosted agent, team
role or network listener is involved.

MCP covers capture, task creation, title/rank edits, completion/reopening,
same-file refiling and cross-file moves. Use the CLI on the same vault and
coordination directory for triage field edits (`apply`/`batch` for workflow
state, priority, tags and dates), previews, move-journal acknowledgement and
`undo`/`redo`; MCP has no undo tool, but its named mutations and MCP mutation
tools share the vault-bound CLI history and undo restores exact previous bytes
after either adapter. Stale revisions and external edits refuse with conflict
and zero writes. Splitting creates children and reparents them; there is no
delete/duplicate workflow. Cross-file moves retain a move journal and undo
replays through it until acknowledged. History and retry receipts are
device-local convenience rather than a vault backup; replaying an old MCP retry
key after undo returns its recorded receipt without touching files. See the
[CLI reference](../crates/cli/README.md#local-agent-workflow-triage-split-complete-and-undo).

### Concurrent edits, sync and conflicts

Revision checks reduce accidental overwrites but are not distributed
transactions or locks against other machines. A vault scan is not atomic,
revision checks cannot eliminate the final check-to-rename race, and advisory
locks do not cover metadata-only changes. Cooperating local writers, including
direct `exp` mutations and one local service using the same private
coordination directory, serialize complete operations through the shared writer
gate: one writer sees a concurrent stale revision conflict or waits for the
active operation, and pending move or write journals block both sides without
partial bytes. Stop external editors, sync tools and other non-cooperating
writers during mutations, especially cross-file moves and journal recovery or
acknowledgement. Keep separate backups. Do not run Git and Syncthing on the
same vault without a deliberately designed workflow. See
[synchronisation and recovery](synchronisation.md) and
[ADR 0011](adr/0011-retain-move-journals.md).

A cross-file `move` retains a journal even after both files are updated and
blocks subsequent coordinated writes until explicitly acknowledged. Use
`move-inspect` and `move-recover` with the same coordination directory,
reconcile unexpected file states manually, then `move-ack` with the inspected
tokens. Directories created by older writers use the explicit adoption flow.
See [move journal recovery](../crates/cli/README.md#move-journal-recovery).

`diagnose` reports Git conflict markers, Syncthing conflict-copy filenames,
malformed saved-view definitions, duplicate saved-view labels and duplicate IDs
(including view IDs colliding with other vault nodes) or `EXP_KEY`s without
editing files. To prepare a manual
resolution, use `conflict-sources` and `conflict-resolve` to write a separate
destination outside the vault from two inspected UTF-8 sources; the originals
remain unchanged. Stop sync and other writers, review the output, preserve
every source version, place the reconciled file in the vault manually, then
diagnose again. The commands never pick a winner, merge, move, delete or
automatically resolve files. See
[conflict resolution](../crates/cli/README.md#conflict-resolution).

### JSON, exit codes and scripted use

Human output is the default. `--json` (or `--format json`) selects a
single-line UTF-8 JSON envelope on `stdout` with `schema_version: 1`,
`command`, `ok` and either `data` or `error` containing `code`, `exit_code`
and `message` (invalid `validate` results include both the data report and the
`validation_error` error). JSON errors use the process exit status and leave
`stderr` empty when `stdout` is writable; human-mode errors print `exp: <message>` to
`stderr`. `conflict-sources`, `conflict-resolve` and the `move-*` journal
commands are human-only and reject format flags. `mcp` uses stdio JSON-RPC and
also rejects format flags. Place `--json` before the
first positional argument or after the last, or use `--` before a positional
value, as described in the CLI reference.

| Exit | Name | Meaning |
| --- | --- | --- |
| `0` | `ok` | Command succeeded |
| `2` | `usage_error` | Invalid arguments, unknown command or malformed option |
| `3` | `validation_error` | Domain or input validation failed |
| `4` | `io_error` | Vault or filesystem read/write failure |
| `5` | `conflict` | Stale revision or concurrent modification conflict |

Scripts should check both the exit status and JSON `ok` or `error` fields; for
`diagnose`, also check `count` and `diagnostics`. Do not retry an uncertain
mutation without inspecting the affected files first.

### When a local service is needed

Plain files and the standalone CLI need no local service.

The embeddable loopback TCP and HTTP services described in
[crates/daemon/README.md](../crates/daemon/README.md) exist for browser and
API clients. There is no standalone daemon executable, standard service
discovery or hosted backend. An embedding application supplies the address,
token and registered methods, keeps credentials out of the vault, and
authenticates each connection or request. The bundled browser preview
requires the printed token and is read-only by default; on macOS, starting the
web example with `--lock-dir PATH` pointing to a private coordination
directory installs `VaultMutations`, enabling revision-checked title editing and
session undo/redo when capabilities advertise them. `exp mcp` uses only stdio
and a private coordination directory, not the TCP or HTTP service. A browser
frontend therefore needs its local service, while a checkout, script or agent
using plain files, `exp` or `exp mcp` does not.
