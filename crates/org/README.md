# Org outline parsing and editing

`exponential_org::parse(&str)` reads the source-backed subset used by
[Org schema v1](../../docs/org-schema.md). It borrows the original UTF-8 input;
`Text::span()` addresses bytes in that input, not characters or a normalized
copy. Headline line spans exclude the newline; section, subtree and drawer spans
retain original line endings and whitespace.

- Recognizes column-one headlines, physical nesting (including skipped
  levels), trailing tags, `[#A]`–`[#C]` priorities, and progress cookies. Titles
  retain inline markup and cookies. Column-one `#+TITLE`, `#+FILETAGS`, and
  `#+TODO` are file-level declarations, even after the first headline.
- Recognizes the default TODO/DONE workflow or one `#+TODO` sequence, including
  fast keys and logging suffixes. Multiple or malformed declarations and
  `#+SEQ_TODO`/`#+TYP_TODO` use no guessed workflow.
- Reads a leading file property drawer and a headline property drawer
  immediately after the heading or its planning line. Property names, raw
  values and duplicate entries remain available in source order. Planning
  timestamps, clock intervals, and elapsed values are source text; no dates,
  repeaters, time zones or durations are evaluated. `LOGBOOK` history remains
  available as source; clocks inside it are exposed separately.
- Recognizes local checkbox markers and single-line bracketed `id:` links.
  A relationship requires a schema label at column one and exactly one `id:`
  link. Other links do not become relationships.

Named and dynamic blocks, unknown drawers, and a conventional
`# Local Variables:` footer are opaque. An unclosed block or drawer hides the
rest of the document rather than exposing uncertain headings or metadata.
Invalid fields remain in source; parse success does not imply valid Org or a
valid schema. `diagnose(&[("path.org", source)])` reports malformed and
ambiguous schema data with byte spans into the supplied source and the supplied
path. It checks recognized managed properties, workflow declarations, malformed
`#+FILETAGS` directives, unclosed blocks/drawers, and duplicate IDs and keys
across the supplied documents.
Diagnostics are observations only; they do not repair input. Locations are
UTF-8 byte ranges (including original CRLF offsets). The checker does not
interpret or diagnose opaque block/drawer content, validate full Org markup,
or resolve relationships. There is no full Org markup or list parser,
`COMMENT` subtree or
archive filtering, arbitrary Emacs-local syntax, include expansion, code
evaluation, cross-file ID resolution, inheritance, or full schema validation.

## In-memory edits

`edit(current, expected, target, change)` returns patched UTF-8 text. Pass the
exact snapshot used to select the target as `expected`; any byte difference
from `current` returns `EditError::StaleRevision` before target resolution.
Use a case-sensitive local ID, the first star's byte offset in that snapshot,
or `EditTarget::File` for file properties. Checkbox and log line offsets
refer to the first byte of the physical line, including indentation. Duplicate
IDs in the document cannot be bypassed by selecting a headline by offset.
Callers must resolve vault-wide duplicates and recheck the revision at the
filesystem write boundary. This API neither reads nor writes files.

One call makes one edit:

- Replace a nonempty headline title (including any inline markup in the
  selected title span), set a declared/default keyword or priority, or set or
  clear the trailing tag group. Supply tags in Org form, e.g. `:rust:work:`.
  State changes do not generate timestamps, log notes, or progress updates.
- Set a planning timestamp on the first body line, adding a field or line if
  needed. The parser recognizes active timestamps and ranges for `SCHEDULED`
  and `DEADLINE`, and one inactive timestamp for `CLOSED`. Calendar rules and
  repeater semantics are not evaluated.
- Set a local property value in the canonical drawer, creating the entry or
  drawer if missing. Names match case-insensitively. Identity (`ID`), the
  schema version (`EXP_SCHEMA`), and the drawer delimiter (`END`) cannot be
  edited; duplicate and additive variants of the selected name are refused.
- Set a recognized checklist marker in the selected headline's own body.
  Checklist text, other markers and progress cookies stay untouched.
- Prepend a `- ` log note or `CLOCK:` record in the local `LOGBOOK`, creating
  the drawer after planning and properties if absent. Replace the payload of
  an existing visible, same-kind line in that drawer. Org's explicit
  multiline history-note syntax is not editable. Clock timestamps and elapsed
  values remain source text. Clocks outside `LOGBOOK` are read-only.

The editor does not reserialize the document. Bytes outside the changed span
are preserved, including mixed LF/CRLF, indentation, unknown drawers and
opaque content. Inserted lines use the neighboring newline style. Deleting
fields (other than clearing tags), assigning IDs, and interpreting Emacs-local
syntax are out of scope. The editor refuses unsupported or ambiguous targets,
malformed or misplaced property drawers, unclosed regions, merge markers, a
leading BOM, lone CR line endings, and unsupported schema declarations.
Headline field edits also require an unambiguous workflow, and edits to a
recognized `COMMENT` subtree are refused.

## Folding and structural edits

`fold_visibility(doc, state_for)` computes visible/hidden headline indices and
disjoint hidden byte spans for `FoldState::{Folded, Children, Expanded}`
without modifying source bytes. `FoldState::cycle` advances
`Folded -> Children -> Expanded -> Folded`.

Structural operations use the same revision check, opaque-region safety, and
duplicate-ID checks as `edit`:

- `promote_subtree` and `demote_subtree` shift `*` prefixes for a headline and
  its descendants while leaving opaque `* ` lines and all other bytes intact.
  Promotion fails at level 1.
- `refile_subtree` moves a subtree under a destination headline or top-level
  (`EditTarget::File`), adjusting depth and boundary newlines while rejecting
  self/descendant targets. It requires equal inherited tags, `EXP_ENERGY` and
  attachment directory at the old and new parent. It rejects `EXP_PARENT`,
  unknown or ambiguous properties in participating sections, and unsupported
  file configuration instead of attempting to preserve unknown inheritance.
  `refile_subtree_to` moves a subtree to another
  document, rejects ID collisions, incompatible or unsupported workflows, and
  malformed `#+FILETAGS`, preserves `ID`, `id:` links, and `ROAM_ALIASES`, and
  materializes missing inherited tags, `EXP_ENERGY`, and attachment `:DIR:`
  (when any moved node has `attachment:` links relying on an ancestor or file
  `:DIR:` / `:ATTACH_DIR:`).
- `extract_subtree` moves a subtree into a new schema-v1 document using either
  `ExtractKind::Headline` (keeps the node on a `*` headline with `EXP_PARENT`,
  materializing inherited tags, `EXP_ENERGY`, and attachment `:DIR:` on the
  headline) or `ExtractKind::ContainerFile` (moves ID, type, tags, and missing
  inherited tags/`EXP_ENERGY`/attachment `:DIR:` into file metadata and
  promotes children; refuses headlines with a workflow keyword, priority, or
  planning line). Both carry over a declared `#+TODO:` line.
- `inline_subtree` reinserts a standalone or container file at the target depth,
  checks workflow compatibility and `#+FILETAGS` validity, drops `EXP_PARENT`
  only when it matches the inline parent's nearest ID, materializes file-level
  `#+FILETAGS`, `EXP_ENERGY`, and needed attachment `:DIR:` onto standalone
  top-level headlines when absent at the destination, and strips tags,
  `EXP_ENERGY`, and unshadowed `:DIR:` / `:ATTACH_DIR:` that are redundantly
  inherited from the destination.

Cross-file edits operate on in-memory text without file paths, so materialized
relative `:DIR:` values preserve the source value verbatim.

## Coordinated atomic file writes

`read_revision(path)` reads raw file bytes together with a `FileRevision`
(SHA-256 digest and byte length), refusing symlinks and non-regular files.
`WriteCoordinator::new(lock_dir)` serializes local writers using advisory
OS-level file locks stored outside the synced vault in `lock_dir`. Each lock
file is keyed by the SHA-256 hash of the target's canonical parent directory
and file name and is kept in place to avoid unlink races.

- `write_checked(path, expected, contents)` acquires the lock, re-reads the
  target, rejects detected edits or deletions with `WriteError::StaleRevision`
  and symlinks with `WriteError::SymlinkRefused`, and otherwise writes to a
  unique `.exp-tmp-*` file in the same directory, preserves file permissions,
  calls `sync_all()`, atomically renames over the target, and best-effort syncs
  the parent directory on Unix. Failed writes remove their temporary file.
  Identical contents return the current revision without rewriting the file.

- `write_checked_with_metadata_guard` and
  `write_durable_with_metadata_guard` are the fail-closed replacement paths;
  the CLI uses the durable variant, which also requires a canonical parent and
  syncs required ancestor directories before replacement and the parent after
  replacement. On macOS both refuse source or staged files with extended
  attributes, ACL entries, flags or multiple hard links, and refuse differing
  ownership, group or mode, and preserve creation time. They fail on metadata
  inspection or creation-time preservation errors. On other platforms they
  refuse replacements; identical contents remain a no-op. Stop external
  writers, including metadata changes, through replacement: these checks are
  not atomic with the final rename. The older `write_checked` and v1/v2
  journal replay use the original replacement policy.

`lock_writer()` acquires exclusive coordinated-writer ownership for a complete
read-plan-write operation and returns a `WriterGuard`. While the guard is held,
other cooperating writers wait on the same `move-gate.lock`. The locked write,
batch, recovery, move and replay methods require that guard and reuse the held
ownership without acquiring the gate again, so daemon and web-service
operations stay serialized from snapshot read through commit, journal
publication and history update. A guard from another coordination directory is
rejected. Keep the guard for the whole operation and drop it before recording
out-of-band completion state. `ensure_no_pending_move_locked` checks retained
move journals and write transactions under that guard before planning.
Lock files must have exactly one hard link; gate and target lock files with
multiple links are rejected before any exclusive lock attempt, preventing a
shared inode from deadlocking the writer against itself. The coordinator's
lock directory is the operational identity for locks, write journals,
transactions and recovery; `with_move_sync_dir` separately supplies an absolute
unresolved path used only to sync move-journal ancestors, so relative paths or
changed working directories cannot bypass the validated coordination state.
Write-journal ancestor syncing resolves relative paths and intermediate symlink
targets before syncing.

All cooperating writers must use the same persistent lock directory. The
caller prepares edits from the snapshot before submitting them. The
revision is checked again after temporary-file sync, just
before replacement. External editors do not honor these locks: an external
change between that final check and the rename can still be overwritten.
Single-file replacement cannot make cross-file edits atomic.

`write_batch_durable_with_metadata_guard` takes explicitly constructed batch
writes on a coordinator bound with `with_vault_root` (the selected canonical
vault). Under the coordinator gate it validates every target before staging
(canonical paths strictly inside the bound vault, no duplicates, expected
revisions, metadata-safe staging), publishes a private `write.journal`
containing exact before/after images, commits all staged replacements, syncs
every resulting file and required directory ancestors, verifies the results and
removes the journal. A preflight failure writes no target; post-publication or
sync failures retain the journal. `recover_pending_batch_write` validates
journal targets and duplicates before staging, rolls forward only when every
target matches its recorded before or after image, syncs all resulting files
and directory ancestors (including images already committed before an
interruption) before removing the journal, and preserves invalid or conflicting
journals for inspection. An unbound coordinator never recovers or writes a
journal. `WriteError::PendingTransaction` reports a retained journal.
`replay_recorded_move` replays exact recorded before/after images between two
files as a destination-first metadata-guarded v3 move journal, retains the
journal for explicit acknowledgement and rejects pending journals or stale
metadata without writing.

## Recoverable cross-file refiles

`WriteCoordinator::move_subtree_checked` takes the paths, expected revisions
and edit targets of two existing files. It validates and plans the refile, then
persists a journal and installs the destination before removing the source.
The journal contains exact before and after bytes for both files. The coordination
directory must already exist, persist across restarts, be private and stay outside
the synced vault. Use the same directory for every cooperating local writer.
Before publication or replay, the coordinator syncs the journal directory
and its ancestors through the root, including intermediate symlink targets.
Before staging a new journal it also creates and syncs a versioned
`move-coordinator` marker and its directory ancestors. `validate_move_directory`
checks that marker without creating files. The marker is not an authorization
boundary. Existing unmarked journals remain compatible with the original library
recovery API. `inspect_move_for_adoption` reads a valid journal without creating
files and requires an existing regular writer gate. `adopt_move_directory`
checks its exact revision and recorded source and destination paths before and
under that gate, then publishes the marker without replaying, acknowledging or
deleting anything. The caller must independently verify the directory and
quiesce writers and path changes. Marker publication uses a synced,
unique temporary file and a no-replace hard link, requiring hard-link support.
Interrupted staging may leave an unreferenced `.exp-tmp-*` file for manual
inspection and cleanup.

Successful moves and recovery retain the journal and block coordinated writes.
`recover_move` returns `true` while a published journal remains or after it
discards an unpublished staging file; it returns `false` when nothing is pending.
`recover_move_status` distinguishes these three outcomes. The
`recover_established_move` and `acknowledge_established_move` variants require
the marker both before acquiring the writer gate and under the gate.
`acknowledge_established_move` also checks the inspected journal revision under
the gate, so a format upgrade invalidates an earlier inspection.
It only applies journaled changes when both files match expected states.
Missing, changed or ambiguous files and corrupt journals are reported without
discarding the journal.

Use `pending_move` to inspect the recorded paths and exact before/after bytes.
`pending_move_snapshot` also returns a revision of the exact stored journal.
Before calling `acknowledge_move`, stop external editors and sync tools, reconcile
both files and stale replicas, and prevent file, directory, symlink and mount
changes through acknowledgement. Retain a separate backup if later stale saves
are possible. Pass the `MoveJournal` from `pending_move` and the inspected
current file revisions to `acknowledge_move`. It rejects a different journal
under the writer lock, even if both current revisions match. It then
syncs both files and their directory ancestors through the filesystem root,
including resolved symlink targets, rechecks the revisions, then removes the
journal and unblocks writes. If a required file or directory cannot be synced,
the journal remains in place. Some filesystems reject directory sync, including
for an ancestor outside the vault; acknowledgement then cannot complete. If
syncing the journal directory fails after removal, the call reports an error but
the journal may already be absent; both files and their directories were synced
first. This explicit action relinquishes
that recovery copy. Revision checks do not lock out external editors, so
quiescence through acknowledgement is essential.
Recovery never runs as a side effect of reading. The CLI exposes explicit
inspection, recovery and acknowledgement; the read-only web conflict centre
reports pending journals without recovering or acknowledging them.

`move_subtree_checked_with_metadata_guard` stages both metadata-checked
replacements before publishing an `EXPMOVE3` journal and returns the two new
revisions. It requires canonical paths and rechecks metadata before committing
each staged replacement. Recovery recognizes the v3 marker and applies the same
guard to any outstanding replacement. Current support for metadata-safe
replacement is macOS only. See [ADR 0014](../../docs/adr/0014-guard-cross-file-metadata.md).

The original `move_subtree_checked` continues to write `EXPMOVE2` journals.
Stop older implementations before recovering an existing `EXPMOVE1` journal.
Recovery upgrades it to v2 before changing either file. Keep a writer that
understands the pending journal format available until acknowledgement.

On Unix, journal and directory sync failures are errors; on other platforms,
cross-file moves are refused. Durability requires a filesystem that honors
sync and atomic same-directory rename. A non-cooperating editor can still race
a file replacement. Other devices may see an intermediate duplicate, and loss
of the device-local journal can require manual recovery. See
[ADR 0011](../../docs/adr/0011-retain-move-journals.md).
