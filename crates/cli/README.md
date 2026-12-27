# `exp` CLI

Standalone, offline CLI for inspecting and validating Exponential Org vaults,
rebuilding a disposable SQLite index, capturing inbox tasks, creating tasks,
previewing and applying every validated web edit command in batches, editing
titles and ranks, completing or reopening tasks, instantiating inert Org
templates, moving subtrees within or between files, undoing and redoing local
edits, preparing separate conflict resolutions, and serving local MCP over
stdio. For plain-file and standalone use in a cloud, remote or read-only
checkout, see [cloud and remote checkouts](../../docs/cloud-checkouts.md).

## Commands

```sh
exp files [--vault PATH] [--exclude PATH]... [--json | --format human|json]
exp diagnose [--vault PATH] [--exclude PATH]... [--json | --format human|json]
exp validate [--vault PATH] [--exclude PATH]... [--json | --format human|json]
exp index rebuild [--vault PATH] [--exclude PATH]... --index PATH [--json | --format human|json]
exp index-rebuild [--vault PATH] [--exclude PATH]... --index PATH [--json | --format human|json]
exp conflict-sources LEFT RIGHT
exp conflict-resolve LEFT LEFT_REV RIGHT RIGHT_REV RESOLUTION DEST
exp preview [--vault PATH] [--json | --format human|json] METHOD [PARAMS_JSON]
exp apply [--json | --format human|json] VAULT LOCK_DIR METHOD PARAMS_JSON [--json | --format human|json]
exp batch [--json | --format human|json] VAULT LOCK_DIR ITEMS_JSON [--json | --format human|json]
exp undo [--json | --format human|json] VAULT LOCK_DIR [--json | --format human|json]
exp redo [--json | --format human|json] VAULT LOCK_DIR [--json | --format human|json]
exp capture VAULT LOCK_DIR FILE REVISION TITLE [--json | --format human|json]
exp edit-title VAULT LOCK_DIR ID_OR_KEY REVISION TITLE [--json | --format human|json]
exp create-task VAULT LOCK_DIR FILE REVISION STATE TITLE [--json | --format human|json]
exp set-rank VAULT LOCK_DIR ID_OR_KEY REVISION RANK [--json | --format human|json]
exp complete VAULT LOCK_DIR ID_OR_KEY REVISION [STATE] --at "YYYY-MM-DD HH:MM" [--json | --format human|json]
exp reopen VAULT LOCK_DIR ID_OR_KEY REVISION [STATE] --at "YYYY-MM-DD HH:MM" [--json | --format human|json]
exp refile VAULT LOCK_DIR ID_OR_KEY REVISION PARENT_ID_OR_KEY [--json | --format human|json]
exp move VAULT LOCK_DIR ID_OR_KEY SOURCE_REV PARENT_ID_OR_KEY DEST_REV [--json | --format human|json]
exp move-inspect STATE_DIR
exp move-legacy-inspect STATE_DIR
exp move-adopt STATE_DIR JOURNAL_REV SOURCE DEST --confirm
exp move-recover STATE_DIR
exp move-ack STATE_DIR JOURNAL_REV SOURCE_REV DEST_REV
exp list [--vault PATH] [--exclude PATH]... [--today YYYY-MM-DD] [--json | --format human|json]
exp show <ID_OR_KEY> [--vault PATH] [--exclude PATH]... [--json | --format human|json]
exp search <TEXT> [--vault PATH] [--exclude PATH]... [--json | --format human|json]
exp query <QUERY> [--vault PATH] [--exclude PATH]... [--today YYYY-MM-DD] [--json | --format human|json]
exp summary [<PROJECT_ID_OR_KEY>] [--vault PATH] [--exclude PATH]... [--json | --format human|json]
exp context <ID_OR_KEY> [--vault PATH] [--exclude PATH]... [--json | --format human|json]
exp views [--vault PATH] [--exclude PATH]... [--json | --format human|json]
exp git-links [--vault PATH] [--exclude PATH]... [--repo PATH] [--cache PATH] [--task ID_OR_KEY] [--max-commits N] [--refresh] [--json | --format human|json]
exp copy-branch [--vault PATH] [--exclude PATH]... [--repo PATH] [--slug SLUG] [--json | --format human|json] <ID_OR_KEY>
exp mcp [--vault PATH] [--exclude PATH]... --lock-dir PATH
exp schema [--json | --format human|json]
exp version [--json | --format human|json]
exp --version [--json | --format human|json]
exp --help
```

Except for the human-only conflict and move-journal commands, `--json` is shorthand for `--format
json` and may appear before or after the subcommand. For mutations, place it
before the first positional argument or after the last; use `--` before the
first positional argument if its value is `--json` or `--format`. Index-backed
read commands build an in-memory index over discovered `.org` files without
modifying the vault or writing an index file.

### Single-file mutations

`capture` appends an anonymous `* INBOX TITLE` headline to an existing Org file
whose workflow declares active `INBOX`, or `* TODO TITLE` when the file uses
Org's default workflow or declares active `TODO`. It validates the title through
the shared Core command, checks the complete file revision, and uses the same
metadata-safe coordinated write as other mutations. `FILE` must be a discovered
vault-relative Org path. Repeating an identical active capture in the same file
is a no-op that returns `created: false`, preserves the existing revision and
skips the durable replacement. Unsupported workflow declarations,
stale revisions, pending move journals and unsafe file metadata fail without
writing. Capture does not assign an ID; edit, move, complete and reopen are not
implemented by this command.

`create-task` creates one managed top-level task at the end of an existing
vault-relative `.org` file. Pass its exact current revision, an active workflow
state declared by that file (or `TODO` for the default workflow), and a
nonempty single-line title. The command assigns a UUIDv7 `ID`, writes
`:EXP_TYPE: task`, and validates creation through the shared domain command.
It preserves existing bytes and EOF line-ending style, and refuses UTF-8 BOMs,
lone CRs, and `# Local Variables:` footers. It does not create files, infer a
state, or place the task under an existing parent. Stale revisions and pending
move journals exit with code 5; invalid paths, states and titles exit with
code 3.

`template-validate`, `template-preview` and `template-instantiate` operate on
inert template definitions in vault-root `templates.org` as specified in
[Org schema v1](../../docs/org-schema.md#inert-org-templates). Definitions are
`EXP_TYPE: note` top-level headlines with `ID`, optional `EXP_KEY`,
`EXP_TEMPLATE: task|project|note` and one example-block payload subtree; they
and their payloads are never indexed as tasks or notes. `template-validate`
checks the whole file, or one exact `ID`/`EXP_KEY` selector, and lists
definitions, node/link counts and payload byte sizes. `template-preview`
validates the template, destination file and destination workflow and returns
candidate fresh UUIDv7 IDs, internal `id:` link rewrites, exact inserted bytes
and the append edit plus before/after revisions without writing.
`template-instantiate` is a coordinated mutation with the same positional
`VAULT LOCK_DIR` convention as `create-task`: it requires the destination's
current revision, appends one top-level subtree at EOF, allocates fresh UUIDv7
IDs for every copied node, strips the validation-only payload `#+TODO:`
preamble, rewrites payload-local `id:` links in active content including
non-literal blocks while preserving literal blocks, rejects external or
unresolved ID links, file metadata directives in the payload body,
`EXP_KEY`/`EXP_PARENT` in payloads, malformed layouts, stale revisions and
ambiguous selectors with zero writes, and never changes `templates.org`. Task
templates accept an optional declared active `[STATE]` override; project and note templates reject it. Payload keywords and
headline interpretation must match the destination workflow, and existing
destination bytes, line-ending style and formatting are preserved except for
the appended bytes. JSON reports include `created`, `rewritten_links`,
`edit` (`byte_start`, `byte_end`, `removed`, `inserted`, `line`),
`before_revision`, `after_revision`, `before_bytes` and `after_bytes`;
committed `template-instantiate` reports also include `actor: "exp-cli"` and
`actor_label: null` (MCP replaces these with `mcp-stdio` and its self-reported
`actor_label`), while read-only
`template-preview` reports carry no actor attribution.

`edit-title` changes a headline title. The title must be a nonempty, trimmed
single line without NUL and must not be interpreted as another headline field
or a `COMMENT` subtree. `set-rank` sets its nonempty ASCII
alphanumeric `EXP_RANK`. A no-op edit-title or set-rank skips the durable
replacement, preserves file identity and returns the current revision. `complete` moves an active workflow-bearing headline
into a terminal state declared by its file's workflow, and `reopen` moves a
terminal workflow-bearing headline back into an active state declared by its
file's workflow.

For `complete` and `reopen`, `[STATE]` is optional when the file's workflow
unambiguously declares a single candidate state (one terminal state for
`complete`, or one active state for `reopen`, such as the default `TODO | DONE`
workflow or a custom `#+TODO: OPEN | SHIPPED` workflow). When a workflow
declares multiple terminal states (for example `DONE` and `CANCELLED` or custom
terminal keywords) or multiple active states, omitting `[STATE]` fails with
exit code `3` (`validation_error`) instead of guessing; pass the desired
declared keyword explicitly. Unsupported or ambiguous workflow declarations
(such as multiple `#+TODO` lines, `#+SEQ_TODO`, `#+TYP_TODO`, or duplicate
keywords), workflows with no eligible target state, nodes without a recognized
workflow state (including file nodes and plain notes), already-terminal targets
for `complete`, already-active targets for `reopen`, unknown states, and
wrong-polarity states all fail with exit code `3` without writing.

`complete` and `reopen` require the explicit `--at "YYYY-MM-DD HH:MM"` local
wall-clock time and share the validated commands plan with the RPC adapter.
Ordinary completion replaces the headline workflow keyword, adds
`CLOSED: [YYYY-MM-DD Day HH:MM]` (after existing planning fields when present,
or as the planning line) only when absent, prepends one
`- State "<new>" from "<old>" [<stamp>]` entry to `:LOGBOOK:` (creating the
drawer after properties when absent), and preserves unrelated bytes,
fast-selection keys, logging suffixes, planning lines, drawers, existing log
entries and body text. Reopen replaces the keyword, removes the `CLOSED`
planning token and prepends the reopen `LOGBOOK` state entry; it does not touch
repeaters or children. Completing/reopening a repeating task (a `SCHEDULED` or
`DEADLINE` timestamp carrying a repeater) or a habit (`STYLE: habit`) is
unsupported by the current shared lifecycle policy and fails without writing.
Shared edge/structure rejection remains exit code `5` (`conflict`) where it
matches the daemon command error mapping and validation failures use exit code
`3`.

`refile` appends an existing headline and its descendants as the destination
headline's last child. Both headlines must have unique IDs and be in the same
file. The command adjusts headline depth and preserves IDs, links and unrelated
bytes. It refuses to move a subtree when inherited tags (including `ARCHIVE`),
`EXP_ENERGY` or the attachment directory differ at the old and new parent,
even if a local property would mask the difference. It rejects `EXP_PARENT`,
unknown or ambiguous properties in the participating sections, and unsupported
directives or file-local settings instead of guessing at inheritance.

`move` appends a subtree as the last child of a headline in another file. Both
headlines need unique IDs. Obtain and pass the complete revision of each file.
The move preserves IDs and `id:` links, adjusts headline depth and carries over
supported inherited tags, energy and attachment settings. It checks workflow
compatibility, including note titles that a destination workflow would parse as
tasks. It refuses conflict copies, file-local settings, unsupported directives
and `EXP_PARENT` in the moved subtree. Moves refuse to replace an implicit
attachment store with an inherited explicit directory. Moves between directories
require an explicit absolute attachment directory for any moved attachment links.
Relative file and fuzzy links resolve in the destination context.

A successful move reports the source and destination paths and their new
revisions. The JSON result has `id`, `source_path`, `source_revision`,
`destination_path`, `destination_revision` and `journal_retained`. The journal
blocks subsequent writes until explicit acknowledgement, even when both files
were updated successfully. Run `move-inspect` using the same `LOCK_DIR` to
inspect a move after success or a write error. See [move journal recovery](#move-journal-recovery).
Pre-write rejections such as stale revisions, pending move journals and
validation errors remain terminal conflicts or errors without partial moves.
Once the move journal is published or a file replacement may have started, any
later failure (including conflict, stale revision, symlink, metadata, path or
I/O errors) is an uncertain outcome and exits with code 4. Inspect and reconcile
both files and the retained journal with `move-inspect` and `move-recover`,
then acknowledge explicitly before starting a new mutation; do not treat such a
failure as proof that nothing was written.

Single-file mutations validate through shared domain commands and preserve
unrelated source bytes. Mutations that select an existing node resolve an exact
ID or `EXP_KEY` across the entire discovered vault and require a unique ID.
Inspect the target file and obtain its complete revision token with
`conflict-sources FILE FILE`, then pass that token as one quoted argument. The
result includes the new token (and `previous_state` and `state` for `complete`
and `reopen`), `actor: "exp-cli"` and `actor_label: null`; MCP replaces those
attribution fields with `mcp-stdio` and its self-reported `actor_label`. Stale
revisions and pending move journals exit with code 5; ambiguous targets and
unsupported edits fail without writing.
If reporting the result fails after the write, the command exits with code 4
and reports the committed path and revision on stderr. Inspect before retrying.
Some invalid stdout descriptors may be silently ignored by Rust's standard
output. If no result arrives, inspect the file even if the exit code is zero.

On macOS, replacements refuse files with extended attributes, ACL entries,
file flags or multiple hard links, and refuse a staged file with these features
or different ownership, group or mode. Creation time is preserved. An
inspection or creation-time preservation failure also refuses the write. The
durable writer syncs the staged file, the replaced file's required directory
ancestors before replacement and the parent directory after replacement;
a failure after replacement is an uncertain outcome, not proof that nothing
was written. Metadata-safe replacements are not yet available on other
platforms; they fail without replacing the file. Identical-content edits do not
replace it.

`LOCK_DIR` must already exist outside the vault and be private (owner-only,
no group or world permission bits). Every cooperating writer for the vault must
use the same local, private, durable directory, including writers performing or
recovering cross-file moves, the local web service and MCP; choosing another
directory bypasses coordination and journal checks. A direct CLI mutation or
move-journal command acquires the same exclusive writer gate as the service and
holds it from vault read through planning, commit and journal handling, so
cooperating CLI and service writes serialize instead of interleaving. A stale
revision still exits with code 5 and writes nothing. A pending move journal or
conflicting `write.journal` is checked under the writer gate before node
resolution or planning and blocks with exit code 5; a matching vault-bound
`write.journal` is rolled forward before planning. Cross-file `move` and the
move-journal commands keep the canonical coordination directory as the
operational identity for locks, write journals, transactions and recovery while
retaining an absolute, unresolved supplied path solely for move-journal
ancestor syncing, preserving chained-symlink ancestors required by the
durability contract. Lock files with multiple hard links are refused
without locking. Direct CLI mutations do not open the retry ledger, so they can
share the coordination directory with one active service/MCP ledger owner while
waiting on the writer gate; do not run two ledger-owning servers on the same
directory. Do not sync this directory.
The vault scan is not an atomic snapshot. Stop external writers and sync tools
during mutations, including metadata changes: neither the content revision nor
advisory locks prevent metadata-only changes, and checks cannot eliminate the
final check-to-rename race. Keep backups.

### Validation, index rebuild, preview, batch and undo

`validate` scans discovered Org files the same way as `diagnose`, adds
structural validation of vault-root `templates.org` when present, deduplicates
and deterministically sorts findings, and changes no bytes. Human output is
`valid` or one `path:line: message` line per finding. Valid JSON is the normal
success envelope with `valid`, `count` and `diagnostics`; invalid JSON uses
`ok: false` with `error.code: "validation_error"`, exit code `3`, and the same
`data` report so callers can inspect every finding. Exit code `0` means valid;
existing `diagnose` continues to exit `0` even with findings.

`exp index rebuild` (alias `exp index-rebuild`) builds a fresh disposable
SQLite/FTS index at `--index PATH` from discovered `.org` files, honoring
`--exclude`. The index path and its parent must be outside the vault and must
not be a symlink or directory; an existing regular index file (including a
corrupt one) is replaced only after the temporary database is rebuilt, reopened
and verified and its bytes are synced. Publication keeps a hard-link backup of
the previous target until the parent directory is synced; a sync failure
restores the previous index (or removes a new target) and returns an I/O error
so a failed rebuild does not report success after replacing the target.
Backup cleanup after a successful publication is best-effort: if removing the
backup fails, the rebuild still succeeds and reports the leftover path in
`backup_leftover` (JSON) and a warning line (human). Rebuilding recovers a
missing or corrupt index without changing any vault byte. Deleting the index
file and its SQLite sidecars loses only derived state: read commands still
rebuild from the Org files, saved-view definitions remain in the vault, and a
fresh rebuild reproduces the same nodes, order, search results, queries and
links from the unchanged vault.
JSON reports `vault`, `excludes`, resolved `index`, `files` and `nodes` (plus
`backup_leftover` only when cleanup fails). Read commands still build their
in-memory index per invocation; the rebuilt file is the same derived library
index without a persistent watcher or default cache.

`preview`, `apply` and `batch` use the shared validated command planner and
executor in `exponential-commands` that also backs the daemon's RPC command
surface, so offline edits produce the same accepted parameters, revision
checks, Org byte patches, conflict rules and exact hunks. Supported `METHOD`
values (also listed by `exp schema`) are `node.edit_title`, `node.create`,
`inbox.capture`, `node.set_workflow_state`, `node.complete`, `node.reopen`,
`node.set_rank`, `node.set_parent`, `node.promote_subtree`,
`node.demote_subtree`, `node.reorder_subtree`, `node.set_priority`, `node.set_tags`,
`node.set_scheduled`, `node.set_deadline`, `node.set_effort`,
`node.set_energy`, `node.set_property`, `node.edit_body`,
`node.toggle_checklist`, `relationship.add`, `relationship.remove`,
`node.archive`, `node.unarchive` and `node.delete`. `PARAMS_JSON` is the same
JSON object documented for the RPC methods in the
[daemon reference](../daemon/README.md#validated-commands-preview-batch-and-history),
including `expected_revisions` (or `expected_revision` for `node.edit_title`)
and without retry-envelope fields. `node.create` without an explicit canonical
UUIDv7 `id` allocates a fresh one per planning call; pass that `id` to apply
for identical bytes.

`exp preview` is read-only and accepts only `--vault PATH` (not `--exclude`,
which is rejected as a usage error and omitted from schema discovery): it
validates and plans one command against a fresh full-vault snapshot, creates no
coordination files and writes no bytes. JSON returns
`command`, `changed`, command-specific fields and `files` with `path`,
`revision`, `after_revision`, `changed` and exact `hunks` (`before_start`,
`before_end`, `after_start`, `after_end`, `before`, `after`); replacing each
`before` byte range in order with `after` reconstructs the new file exactly.
Preview output is bounded to 262,144 hunk bytes. Human output prints the
command, each file revision transition and prefixed before/after blocks.

`exp apply VAULT LOCK_DIR METHOD PARAMS_JSON` applies one command with the
complete expected revisions, using the same metadata-guarded durable writer,
cross-file move journal and stale-revision checks as the other CLI mutations
and daemon commands. It never accepts or replays retry keys. JSON mirrors RPC
apply results: `changed`, `files` with before/after revisions, single-file
`revision`, `actor: "exp-cli"`, `actor_label: null`, command fields, optional
`undo_token` and `journal_retained`. Stale revisions or pending journals exit
`5`; validation and unknown or malformed parameters exit `3`; metadata or I/O
failures exit `4` without replacing files; post-write I/O or output failure is
reported as uncertain with committed paths/revisions and must be inspected.
No-op commands return `changed: false`, write nothing and do not clear redo.

`exp batch VAULT LOCK_DIR ITEMS_JSON` accepts a JSON array of
`{"method": ..., "params": ...}` items, or an object with only an `items`
array. `ITEMS_JSON` may also be `@PATH` to read a regular file or `-` for
stdin; input is capped at 1 MiB and 1–64 items. All item shapes, methods and
static parameter validation run before any write or history change. Batches
capture one snapshot and evaluate items in order against evolving in-memory
file plans; item `expected_revisions` may match the captured base revision or
the evolving revision. Base-relative checklist offsets translate through prior
edits and reject overlaps. Batches mixing a (possibly unresolved) cross-file
move with other items are refused before writing. Each item result reports
`index`, `method`, `status` and either `applied` (`changed`, `result`),
`rejected` (`error` with `code`, `exit_code`, `message`) or `skipped`
(`reason` after a revision conflict). Conflicts stop remaining items; other
per-item errors are reported and later independent items still run. All
applied changes share one `undo_token`. The command exits `5` if a conflict
stopped the batch, otherwise `4` if an I/O-class rejection occurred, otherwise
`3` if any non-conflict rejection occurred, otherwise `0`; the structured batch
report is still printed on these domain failures. An uncertain write exits `4`
with an error envelope and records the applied prefix in history when possible;
the error names the confirmed `committed prefix` and the current item's
`affected item paths` (including first-item uncertainty where the committed
prefix is empty). A post-write in-memory snapshot refresh failure records the
committed item plus prior prefix and returns an uncertain `io_error` naming
both path sets instead of an ordinary error. Single-item batches preserve the
cross-file move journal behavior.

`exp undo` and `exp redo` use a vault-bound history file `cli-history.json`
(with `cli-history.lock`, both created with `0600` permissions on Unix) in
`LOCK_DIR`, outside the vault. History documents use internal schema version
`2`; older pre-release history documents are rejected rather than migrated.
History is keyed by the lossless encoded bytes of the canonical vault path, so
vault paths that are not UTF-8 still work. Existing history files and the lock
must be regular private files: symlinks, directories and group/world-accessible
permissions are refused before reading or writing instead of being trusted.
Every mutating command (`apply`, `batch`, `undo`, `redo` and the named
mutations) first detects a pending `write.journal`, recovers it under the
coordinator, opens history and reconciles any interrupted undo/redo step to the
matching stack side, even when the new command is a no-op. All of these
commands use the same private coordination-directory validation, exclusive
writer gate and coordinated move-sync path as the other mutations, holding the
writer guard from snapshot loading and planning through commit and history
updates. Named mutations
(`capture`, `create-task`, `edit-title`, `set-rank`, `complete`, `reopen`,
`refile`, `move` and `template-instantiate`) also open and validate history
before writing, so corrupt or foreign history refuses before any bytes change;
`apply` and `batch` record one entry with exact before/after UTF-8 bytes and
revisions per affected file plus an optional cross-file move pair. History
keeps at most 200 entries and 20 MiB (oldest entries evicted), clears redo only
when bytes change and no-ops retain redo. Loading validates schema version 2
and vault binding, non-empty file lists, canonical unique `undo-N` tokens, a
`next_token` ahead of every existing token, non-duplicated relative paths,
byte/revision consistency, valid move pairs, and the 200-entry/20 MiB bounds;
corrupt JSON, duplicate tokens/paths, empty entries, revision mismatches and
over-limit files are refused without writing. Cross-file move recording re-reads
both files and verifies their revisions equal the revisions returned by the
move; a mismatch or any inconsistent record is refused instead of persisting
corrupt history.
Undo requires every current file revision and exact bytes to equal the recorded
after image; redo requires the before image. Any external edit is refused with
exit `5` naming every changed path and writes zero bytes. Pending
`write.journal` recovery and history reconciliation happen before any mutating
command opens/records history or plans its edit, so a later no-op or new
mutation cannot strand a stale undo/redo entry. If a crash interrupted a
multi-file undo or redo after the vault replacement but before
`finish_undo`/`finish_redo`, recovery reconciles the completed step to the
matching stack side. Regular undo/redo
preflights all files and uses the coordinator's multi-file write journal and
metadata guard; cross-file moves replay through the move journal and return
`journal_retained: true`, so the move journal must be acknowledged with
`move-*` before the next write or history step. The history file is
device-local convenience only, not authoritative state or a vault backup;
deleting it or `LOCK_DIR` loses undo/redo without affecting Org files.

Rule JSON schema, validation, previews and rule execution are not implemented
here: no device-local rule JSON schema exists yet, so they are deferred to
`RULE-2`/`RULE-3`. CLI-5 exposes the shared validated edit commands that later
rule actions can use; it does not claim rule parity.

### Read commands

- `files`: list discovered vault-relative `.org` files in deterministic order.
- `diagnose`: report malformed Org metadata, malformed saved-view definitions,
  Git conflict-marker lines, Syncthing conflict-copy filenames, duplicate
  saved-view labels and duplicate IDs (including saved-view IDs colliding with
  other vault nodes) or `EXP_KEY`s across discovered Org files. All matching
  conflict-copy filenames are reported, including non-Org files, whose
  contents are not read. The scan skips `.git`, excluded paths and symlinks.
  Findings are printed in deterministic order; JSON includes vault-relative
  paths, one-based lines and byte spans. A filename-only finding has
  `line: null` and an empty span at byte zero. An unreadable or non-UTF-8 Org
  file stops the command with an I/O error. Exit code `0` means the scan
  completed, even when findings are present; inspect `count` or `diagnostics`
  in JSON to distinguish a clean scan. This command does not resolve or modify
  conflicts.

### Conflict resolution

Run `exp conflict-sources LEFT RIGHT` with two UTF-8 files to display their
contents and revision tokens. This also works when both sides are in one file:
pass the same path twice and resolve its markers manually. Prepare the desired
bytes in a separate file, then run:

```sh
exp conflict-resolve LEFT 'LEFT_REV' RIGHT 'RIGHT_REV' RESOLUTION DEST
```

Replace each quoted revision with the complete corresponding token from the
display. `DEST` must not exist; place it outside the vault so it does not
introduce duplicate identities. The command creates it from `RESOLUTION` without
changing either source. It checks both source revisions again before publishing;
a stale revision exits with code 5 and requires a fresh inspection. Publication
requires hard-link support in the destination directory. The check cannot prevent
an unrelated editor or sync tool changing a source immediately afterward.

Review the result, stop synchronization or other writers, and manually retain
the original files outside the active vault before placing the chosen resolution
in the vault. Then run `exp diagnose` again. The command does not move, delete,
merge, or automatically resolve the original sources.

### Move journal recovery

The move-journal commands operate on an existing, persistent, private
(owner-only) coordination directory outside the synced vault. Use the same
directory as the writer that created the journal. It contains private copies of entire Org files;
protect it and retain it across process restarts. These commands do not configure
a directory for other writers. Pass the `LOCK_DIR` used for `move` as `STATE_DIR`.
Before publishing a new move, the current writer establishes a durable
`move-coordinator` marker; these commands reject directories without a valid
marker before creating locks or removing staging files. They also preserve the
supplied path's symlink components for the required ancestor syncs. A pending
journal made by an older writer may lack a marker. Adopt such a directory
explicitly as described below. A marker identifies an established directory,
not an authorization boundary; keep the directory private.

#### Adopt a legacy directory

Stop older implementations, external writers and synchronization tools. Back up
the entire coordination directory and both involved files. Independently verify
that `STATE_DIR` is the original private, device-local coordination directory,
outside the synced vault; the marker and journal cannot prove its ownership.
Run `exp move-legacy-inspect STATE_DIR` and review the recorded paths, exact
images and complete journal revision. This command requires an existing regular
`move-gate.lock` and a valid published journal, and creates no files.
Then explicitly confirm the exact revision and both complete recorded paths:

```sh
exp move-adopt STATE_DIR 'JOURNAL_REV' 'SOURCE' 'DEST' --confirm
```

Adoption checks the journal and paths again under the existing writer gate and
atomically publishes the marker. It does not replay or acknowledge the move, or
delete or alter the journal, staging file or Org files. Retrying after an
interruption is safe when the same journal remains. Keep writers, sync tools,
directory paths, symlinks and mounts stable through adoption. For v1 journals,
keep older implementations stopped; recovery upgrades the journal to v2 and
requires a fresh inspection before acknowledgement. Do not roll back while v2
is pending. Filesystems must support hard links and the required directory syncs.
If there is only an unpublished staging file, a missing gate, a corrupt journal
or an invalid marker, adoption refuses it; preserve the evidence and reconcile
manually using the library recovery workflow where applicable.

`exp move-inspect STATE_DIR` displays the journal revision, both paths, current
file revisions, and the exact before and after images as hexadecimal bytes. It
acquires a coordination lock and may create lock files in the state directory.
The journal revision identifies its exact stored bytes; recovery may upgrade a
legacy journal, requiring a fresh inspection before acknowledgement.
`exp move-recover STATE_DIR` rolls an interrupted move forward only if both files
match recorded images; it retains the journal even after success. An unexpected
image is a conflict: preserve the files and journal and reconcile manually.
If only an unpublished staging file exists, recovery removes it and reports
that no published journal was recovered. When upgrading a v1 journal, recovery
also discards any unpublished staging file before publishing the v2 journal.
Inspect and preserve it separately first if needed. Journals from `exp move`
use v3. Recovery checks metadata again before replacing either file and can
only perform those replacements on macOS. Keep the current writer available
until a pending v3 move has been reconciled and acknowledged.

After inspecting and reconciling, stop external editors, sync tools and other
writers; prevent changes to files, directories, symlinks and mounts throughout
acknowledgement. Inspect again and pass the three complete quoted revision tokens:

```sh
exp move-ack STATE_DIR 'JOURNAL_REV' 'SOURCE_REV' 'DEST_REV'
```

Acknowledgement checks the inspected journal and both file revisions under the
writer gate and removes the journal only after the required syncs and checks.
It relinquishes the journal's recovery copy; keep a separate backup when later
stale saves are possible. A stale token fails with exit code 5. A directory-sync
failure after removal is reported even though the journal may already be absent.
The application never acknowledges automatically. See [ADR 0011](../../docs/adr/0011-retain-move-journals.md).

### Other read commands
- `list`: list indexed nodes with key/ID, workflow state, kind, title and location.
- `show <ID_OR_KEY>`: inspect a single node by exact `ID` or `EXP_KEY`. Missing
  and duplicate/ambiguous matches fail with exit code `3` (`validation_error`),
  listing every matching location.
- `search <TEXT>`: full-text search across indexed titles, bodies, tags and keys.
- `query <QUERY>`: evaluate the shared declarative query language (`kind:`,
  `state:`, `tag:`, `priority:`, `scheduled:`, `deadline:`, `closed:`,
  `archived:`, `terminal:`, `group:`, `sort:` and free-text terms). Pass
  `--today YYYY-MM-DD` for deterministic relative date evaluation (defaults to
  the current UTC date).
- `summary [<PROJECT_ID_OR_KEY>]`: summarize node counts by kind and workflow
  state (open, terminal, total) plus project and epic breakdowns.
- `context <ID_OR_KEY>`: retrieve a node with its nearest-first ancestor chain,
  direct children, outgoing links and backlinks. Goals include goal nodes in
  that chain and uniquely resolved goal targets of `Contributes to` on the node
  or its ancestors, deduplicated in encounter order. Blockers are the node's
  direct `Depends on` links except those uniquely resolved to delivered work;
  statuses are `open`, `cancelled`, `unknown` (no workflow state), `missing` or
  `ambiguous`. A terminal `CANCELLED` prerequisite remains a blocker.
  Unresolved goal links remain in the corresponding outgoing links when they
  belong to the selected node; no goal is guessed for an ambiguous ID.
  Recent activity includes timestamped `- State` lines in the selected node's
  `LOGBOOK` and its parsed clocks, newest local date and time first. Date-only
  entries sort before timed entries on the same day. Unsupported or undated
  log entries and descendants' activity are not included.

  Context output is bounded: each collection contains at most 20 entries and
  each text field at most 512 Unicode scalar values, including paths and IDs.
  The JSON `truncated` flag and a human-readable notice indicate any limit was
  applied. Truncated identifiers and paths are display-only; use `show` or
  inspect the source for their complete values. Lists retain their ordinary
  deterministic order, except recent activity is sorted newest first.
- `views`: list valid portable saved-view definitions from inert Org notes
  tagged `:exp-views:` without interpreting vault text as code. Output is
  sorted by path and source position and includes canonical query and display
  fields; malformed definitions and malformed property drawers are reported
  with path, line and byte span, and duplicate labels or IDs (including view
  IDs colliding with non-view vault nodes) are diagnosed and excluded. Reading
  never writes vault bytes or allocates IDs. See the saved view note format in
  [Org schema v1](../../docs/org-schema.md#saved-view-notes).

## Local Git links and branch names

`exp git-links` reads local branches, tags and commits from the vault
directory or an explicit `--repo PATH` using local read-only `git` commands
(`rev-parse`, `symbolic-ref`, `for-each-ref`, `worktree` and `log`). `--repo`
accepts a worktree root, a subdirectory of a worktree, a linked worktree, a
bare repository or the repository's `.git` directory. Git runs
with a minimal cleared environment (only the invoking `PATH` is retained):
inherited `GIT_DIR`, `GIT_WORK_TREE`, `GIT_COMMON_DIR`, `GIT_INDEX_FILE`,
`GIT_OBJECT_DIRECTORY`, `GIT_CONFIG_*` and similar variables cannot redirect
the repository. It also sets `GIT_TERMINAL_PROMPT=0`, `GIT_ALLOW_PROTOCOL=""`,
`GIT_NO_LAZY_FETCH=1`, `GIT_CONFIG_NOSYSTEM=1`, disables optional locks and
disables auto maintenance/gc, so it never contacts a network or hosted
service, never fetches, and never modifies Git refs, history, the index or Org
files. Remote-tracking refs (`refs/remotes/*`) are ignored; only
`refs/heads/*`, `refs/tags/*` and `HEAD` are inspected. A missing `git`
executable fails with exit code `4` (`io_error`), and a directory that is not a
local repository fails with exit code `3` (`validation_error`). Empty
repositories and detached `HEAD` are valid: they report `head.unborn` or
`head.detached` and still scan reachable commits for a detached `HEAD`.

Matching is exact and case-sensitive against vault `EXP_KEY` and native `ID`
values at ASCII alphanumeric or hyphen segment boundaries. Branch, tag and
commit subjects and commit bodies are scanned as data; magic words are parsed
only from commit messages with a bounded tokenizer. Closing words (`fix`,
`fixes`, `fixed`, `fixing`, `close`, `closes`, `closed`, `closing`, `resolve`,
`resolves`, `resolved`, `resolving`, `complete`, `completes`, `completed`,
`completing`, `implement`, `implements`, `implemented`, `implementing`) mark
`closing`; non-closing words (`ref`, `refs`, `references`, `part of`,
`contributes to`, `contribute to`, `toward`, `towards`) mark `contributing`;
`relates to` and `related to` mark `relation`. `skip`/`ignore` exclude that
token from the commit even if another clause mentions it. Without a magic word
before a token, `intent` is `null`. A token matching more than one vault node
produces no link and an `ambiguous_target` diagnostic listing bounded matches;
a key-shaped token absent from the vault produces `unknown_target`. Common
non-task uppercase tokens such as `UTF-8` also match the key-shaped pattern and
appear as `unknown_target`; treat diagnostics as advisory. Non-UTF-8 ref or
commit text is decoded lossily for display and matching, and reported in
`scan.non_utf8_refs`/`scan.non_utf8_commits`. Control characters in commit
subjects, including the subjects shown on branch and tag links, are replaced
with spaces; in commit bodies, line breaks are preserved as `\n` and other
control characters become spaces before bounded scanning and caching, so
commit text cannot inject terminal/control output or expand the cache with JSON
escapes.

`--task ID_OR_KEY` adds a `lookup` block with status `matched`, `ambiguous` or
`missing` and limits `links` to one selected node. Unknown selectors and
duplicate selectors return exit code `0` with `missing_target` or
`ambiguous_target` diagnostics rather than failing the command.

Limits: at most 2,000 refs, 500 commits by default (configurable with
`--max-commits N`, `1`–`2000`), 512 subject characters, 8,192 message bytes per
commit, 16 MiB local `git log` output, 500 links, 500 diagnostics, 50 matches
per ambiguity diagnostic, 200 token occurrences per text and 96 bytes per
candidate token. Ref listing requests one entry beyond the 2,000-ref bound;
exceeding it keeps the first 2,000 refs in deterministic order, sets
`scan.refs_truncated` and `scan.truncated`, and prints the truncation notice in
human output. Commit scanning and history traversal use only those retained
refs plus `HEAD`, so refs beyond the bound contribute neither branch/tag links
nor commit links and later moves of hidden refs cannot stale a cache built
from the retained subset. Commit limits similarly set
`scan.history_truncated` and `scan.truncated`; output caps set
`scan.truncated`. The JSON report contains `repository`, optional `lookup`,
`cache`, `count`, `links` and `diagnostics` plus `scan` counters; each link
carries `kind` (`branch`, `tag`, `commit`), `reference`, full and short commit
SHAs, timestamp, subject, matched `token`, optional `intent`,
`confidence: "exact"` and the target path, line, ID, key and title. Human
output lists links as `kind reference short_commit -> key title (path:line)`
and diagnostics with indented match lines.

`--cache PATH` optionally persists a disposable JSON cache outside the vault
and the resolved repository (symlink, directory, non-regular-file and
containment checks reject unsafe paths with exit code `3`). Containment is
checked against the canonical vault root and against the actual Git worktree
top-level, git directory, common git directory and all worktrees reported for
the repository, including subdirectory `--repo` paths, vaults nested inside a
parent Git repository, bare repositories and linked worktrees. The file has
`schema_version: 1`, `kind: "git-link-cache"`, the canonical `repo` path, a
fingerprint over the scanned refs, `HEAD`, truncation flag and commit limit,
and the bounded scanned `commits` plus truncation/non-UTF-8 counters. Missing,
corrupt, wrong-version or stale caches
(or `--refresh`) rebuild from local Git and replace the file; matching caches
report `cache.mode: "hit"`. The same 16 MiB bound is enforced on both read and
write: if the encoded cache would exceed it, no cache is written and the
report uses `cache.mode: "omitted"` with `reason: "oversize"` while the current
command still succeeds from the fresh scan. The cache is derived and never
authoritative: links are always recomputed against current Org files, deleting
the file loses nothing, and it must not be copied into the vault, Git or
another machine. Without `--cache`, `cache.mode` is `"disabled"` and no file
is written.

`exp copy-branch ID_OR_KEY` resolves one unique vault node and prints a
conventional `<EXP_KEY>-<slug>` branch name (falling back to the node `ID`
when no `EXP_KEY` exists). The default slug lowercases ASCII title words and
joins them with hyphens, bounded to 48 bytes; `--slug SLUG` accepts a trimmed
1–64 byte ASCII alphanumeric, `.`, `_` or `-` component without `..` or
`@{`. It prints only the branch name in human output and a structured report
in JSON. Unknown or ambiguous selectors, unsafe keys/slugs and invalid branch
names fail with exit code `3` (`validation_error`). Pass `--repo PATH` to check
local branches read-only: an existing exact `refs/heads/<branch>` fails with
exit code `5` (`conflict`) and lists the conflicting name; nested branches
that merely share the prefix (for example `refs/heads/<branch>/sub`) are not
reported as conflicts. The command never
creates, checks out or deletes branches and never modifies the clipboard,
vault or repository; callers copy or apply the printed name themselves. Both
commands are also exposed to local agents as the read-only MCP tools
`git_links` and `copy_branch`; MCP `git_links` scans without a persistent
cache.

## Local MCP adapter

`exp mcp` serves the Model Context Protocol over stdin/stdout as one
newline-delimited JSON-RPC 2.0 message per frame. It opens no network listener
and needs no daemon, account or hosted backend. `--vault` defaults to the
current directory and is resolved to its canonical path at startup, so a
symlinked vault path is accepted for reads, `file_revision` and mutations
consistently. `--exclude` applies to discovery, read tools, and MCP mutation
tools. Excluded paths cannot be mutated or used as template destinations, and
excluded files' IDs do not participate in selector resolution. For `capture`,
`create_task` and `template_instantiate`, excluded destinations are rejected
before reserving a retry key or acquiring coordination locks; `template_preview`
and `template_instantiate` reject excluded destinations identically. CLI
mutation commands do not accept `--exclude` and still scan the whole vault.
`--lock-dir` is required and must already be an existing private coordination
directory outside the vault, with the same exclusive ownership and permission
rules as other coordinated writers. `mcp` rejects `--json` and `--format`. The
process exits on end of input; startup and transport failures use the CLI exit
codes above.

The adapter implements `initialize` (supporting protocol versions `2025-11-25`,
`2025-06-18`, `2025-03-26` and `2024-11-05`), `notifications/initialized`,
`notifications/cancelled`, `ping`, `tools/list` and `tools/call`. Batch arrays
are rejected. Request frames are limited to 65,536 bytes and responses to
1,048,576 bytes. An oversized request returns error `-32002`; a result that
cannot fit is replaced by error `-32008` for the same request ID and may
already have executed. The server does not retry requests or send
notifications.

`tools/list` exposes the read-only tools `files`, `diagnose`, `file_revision`,
`list`, `show`, `search`, `query`, `summary`, `context`, `git_links`,
`copy_branch`, `template_validate` and `template_preview`, the `retry_scope`
tool, and the mutation tools `capture`, `create_task`, `edit_title`,
`set_rank`, `complete`, `reopen`, `refile`, `move` and
`template_instantiate`. Read tools share the CLI's query, index, Org
diagnostic, bounded context, local Git link and branch-name semantics. Vault
text is returned as data and is never evaluated or executed. Successful tool results
contain `content` text and matching `structuredContent`; execution failures
set `isError: true` with `structuredContent.error` containing `code`, `message`
and `exit_code`. Malformed JSON-RPC, unknown tools and invalid tool parameters
(including invalid read or mutation argument shapes, bounds, dates, selectors,
paths, revisions, titles and states) return JSON-RPC errors (`-32700`,
`-32600`, `-32601`, `-32602`) before executing a tool or reserving a retry key.

Mutation tools call the same validated domain and Org operations as the
corresponding CLI commands, use coordinated writes with `--lock-dir`, and
require an explicit file path or node selector (`ID` or `EXP_KEY`) plus
complete `expected_revision` tokens from `file_revision` (both
`source_revision` and `destination_revision` for `move`). MCP mutations honor
the server's `--exclude` options: excluded paths cannot be targeted, excluded
IDs do not participate in selector resolution, and `template_instantiate`
matches `template_preview` for excluded destinations. CLI positional mutation
commands still scan the whole vault because they do not accept `--exclude`.
Successful mutation results include `actor: "mcp-stdio"` and the optional
self-reported `actor_label`; this attribution is not authentication.

Call `retry_scope` to obtain the scope bound to the coordination ledger, then
supply it with a fresh unique `retry_key` and the original parameters for each
mutation. A scope mismatch, or reuse of a key with different parameters, returns
`retry_conflict` without writing. Repeating the identical scope, key and
parameters returns the recorded terminal success or error result without
touching Org files, including after a server restart or later external file
edits. An interrupted or unconfirmed mutation remains pending and returns
`uncertain_outcome`; inspect and reconcile the vault before submitting a new
intent with a new key. Parameter validation happens before a key is reserved.
A `move` that fails after its journal publication or after a replacement may
have occurred leaves its key pending and returns `uncertain_outcome`; only
pre-write rejections such as stale revisions or pending move journals are
recorded as terminal `conflict` results. The ledger (`rpc-retries.sqlite`)
lives only in the coordination directory, holds private request data and
receipts, and must stay local and private. Do not restore an old copy, and do
not share a coordination directory with another active server.

Mutation limitations match the CLI: metadata-safe replacement is currently
macOS-only, and `move` retains a move journal that blocks later writes until
reconciled and acknowledged with the CLI `move-*` commands using the same
coordination directory. `template_validate` and `template_preview` are
read-only tools; `template_instantiate` uses the same shared template
validation and retry-scoped coordinated write as the CLI and accepts an
optional declared active `state` for task templates. This adapter does not
expose conflict resolution, move-journal recovery, archive/delete, batch
previews, undo, batches or change feeds.
When a mutation outcome is uncertain, stop and inspect files before retrying.

### Local agent workflow: triage, split, complete and undo

Local agents use the same validated CLI commands and MCP tools on a temporary
vault and one private coordination directory. "Claiming" work means setting an
explicit workflow state and recording actor attribution in the result; no
assignee, owner, team, member or role model exists. Actor labels are
self-reported attribution, not authentication, and no hosted agent, network
listener or per-action approval is added.

- Triage uses `exp capture`/`exp create-task` or CLI `apply`/`batch` with
  `inbox.capture`, `node.create`, `node.set_workflow_state`,
  `node.set_priority`, `node.set_tags`, `node.set_scheduled` and
  `node.set_deadline`. MCP exposes `capture`, `create_task`, `edit_title`,
  `set_rank`, `complete` and `reopen`, but not generic field edits or
  `apply`/`batch`.
- Split creates child tasks and reparents them with `exp refile`/`node.set_parent`
  within a file, or `exp move`/MCP `move` across files. MCP `refile` and `move`
  reparent tasks after `create_task`; CLI batches cannot mix task creation with
  a potentially cross-file parent move. Cross-file moves retain a move journal
  that must be acknowledged with the CLI `move-*` commands. Splitting does not
  delete or duplicate an original task because no delete/duplicate workflow is
  required here.
- Complete and reopen use `exp complete`/`exp reopen`, `node.complete`/
  `node.reopen`, or MCP `complete`/`reopen`. Pass an explicit declared `STATE`
  when the workflow has multiple candidate states and always pass the explicit
  local completion time (`--at "YYYY-MM-DD HH:MM"` or MCP `completed_at`);
  omission of time refuses without writing. Ordinary completion writes `CLOSED`
  and one `LOGBOOK` state entry; reopen removes `CLOSED` and prepends its
  `LOGBOOK` entry; repeaters and habits remain refused by shared policy. JSON
  mutation results include explicit `state`/`previous_state` where applicable
  and the actor fields above; no assignment or team fields are returned or
  written to Org.
- Undo and redo use `exp undo`/`exp redo`. MCP has no undo/redo tool, but named
  CLI mutations and MCP mutation tools record into the same vault-bound
  `cli-history.json` in the shared coordination directory, so CLI undo restores
  exact previous bytes after either adapter. External edits, stale revisions
  and pending journals refuse undo with exit code 5 and zero writes. Cross-file
  move undo/redo replays through the move journal and returns
  `journal_retained: true` until acknowledged. History is device-local
  convenience, not a vault backup; deleting the coordination directory loses
  it. MCP retry receipts are separate from undo: replaying an old retry key
  returns its recorded result without touching files, so use fresh keys after
  undo.

## Output formats

- `human` (default): concise terminal output on `stdout` (`exp files` prints
  one vault-relative path per line); errors print `exp: <message>` to `stderr`.
- `json`: single-line UTF-8 JSON envelope on `stdout` for both successes and
  errors, leaving `stderr` empty when `stdout` is writable. `mcp` uses the
  stdio JSON-RPC protocol above instead of these output formats.

### JSON envelope (`schema_version: 1`)

Success:

```json
{"schema_version":1,"command":"files","ok":true,"data":{"vault":".","excludes":[],"files":["TODO.org"]}}
```

Error:

```json
{"schema_version":1,"command":"files","ok":false,"error":{"code":"io_error","exit_code":4,"message":"vault missing is not a directory"}}
```

`command` is `null` when an error occurs before a valid subcommand is parsed.
Invalid `validate` results additionally include the same `data` report with
`ok: false` and `error.code: "validation_error"`. On non-zero domain exits for
`batch` (per-item conflicts or rejections), the batch report remains a normal
success envelope so every per-item result is available; inspect the exit code
and item statuses. `undo`/`redo`/`apply` failure envelopes use the CLI error
codes above; a committed change with failed history persistence or output is
reported as uncertain (`io_error`, exit `4`) and must be inspected before
retrying.

## Exit codes

| Code | Name | Meaning |
| --- | --- | --- |
| `0` | `ok` | Command succeeded |
| `2` | `usage_error` | Invalid arguments, unknown command or malformed option |
| `3` | `validation_error` | Domain or input validation failed |
| `4` | `io_error` | Vault or filesystem read/write failure |
| `5` | `conflict` | Stale revision or concurrent modification conflict |

## Schema discovery

Run `exp schema` or `exp schema --json` to inspect CLI commands, flags, output
formats, documented exit codes and the shared named domain commands from
`exponential-core`.
