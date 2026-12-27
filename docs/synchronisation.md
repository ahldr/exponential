# Synchronisation and recovery

Exponential stores current project state in Org files. Choose Git or Syncthing
for each vault; Exponential does not configure either, commit, push or resolve
merges. Replication is not backup: keep separate, versioned backups and test
restores. Concurrent offline edits and stale saves can overwrite or conflict
even after a replica appeared up to date.

## Set up a vault

1. Put the `.org` files and any other user-owned files needed with them in a
   vault directory. Keep a separate backup before connecting another device.
2. For Git, initialise or clone a private repository containing the vault.
   Commit the intended files, then use your normal fetch, merge and push workflow
   on each device. Review changes and resolve conflicts before committing. A Git
   repository alone does not back up uncommitted changes; protect remote access
   and credentials separately.
3. Alternatively, create a Syncthing folder for the vault, pair the devices,
   share that folder and accept it on each device. Wait for initial
   synchronisation before editing on another device. Configure Syncthing file
   versioning or another independent backup; sync and versioning are not a
   substitute for a separately tested backup.
4. On each device run `exp files --vault PATH` and
   `exp diagnose --vault PATH`; inspect findings, not just the exit code.
   Discovery skips symlinks, `.git` and explicit `--exclude` paths. Repeat
   exclusions on each CLI invocation; they are not replication settings.

Avoid running both replication systems on the same vault unless you have an
independently designed workflow for their interactions. Neither tool
coordinates with Exponential's local writer locks or makes a cross-file move
atomic; other devices can observe partial changes.

## Keep device-local state out of replication

Keep the disposable SQLite index, its sidecars, device settings, credentials,
and Exponential's entire writer coordination directory outside the vault and
outside any synced folder or repository. If other transient files are inside the
vault, exclude them in the chosen tool before sharing or committing: configure
Git ignore rules for untracked files and `.stignore` for Syncthing. Git ignore
rules do not stop tracking files already committed. Check actual tracked and
shared files, and never rely on CLI `--exclude` to protect secrets from sync.

The coordination directory is private, persistent **device-local recovery
state**, not a disposable cache. All cooperating local writers for a vault must
use the same directory; protect it across restarts. It contains advisory locks,
`move.journal` and possibly `move.journal.staging`; journals contain whole-file
before and after images. Do not sync it or delete a pending journal to unblock
writes. CLI read commands use an in-memory index; guarded CLI mutations take
explicit `LOCK_DIR`/`STATE_DIR`; the web preview is read-only unless started
with `--lock-dir`.

## Conflicts and file recovery

1. Stop editors and sync on the affected devices. Preserve all versions,
   conflict copies and any local journal in a protected location outside the
   active vault. Do not discard a conflict copy just because a normal file exists.
2. Run `exp diagnose --vault PATH` (or open the read-only web conflict centre
   at `/conflicts`) and inspect the reported Git markers, Syncthing
   conflict-copy names, duplicate IDs or keys and retained move journals.
   Diagnostics are not a complete proof that replicas agree. Use
   [`conflict-sources` and `conflict-resolve`](../crates/cli/README.md#conflict-resolution)
   to inspect two UTF-8 sources and prepare a separate resolution, or reconcile
   manually. Preserve original bytes, IDs and links; never guess which side wins.
3. Review and place the reconciled files in the vault, diagnose again, and
   reconcile stale replicas before resuming writers and replication. For Git,
   finish the merge using Git; for Syncthing, verify the intended files propagate
   to each device. Keep backups in case a stale device later overwrites them.

To restore after file or device loss, stop writers and replication, preserve
surviving versions, restore the desired Org files from a known-good backup or
replica, and resolve differences before resuming sync. The CLI's index-backed
reads rebuild an in-memory index from discovered files. A separate persistent
index is derived state and may be rebuilt from the files; it is not a history
or a recovery source for lost Org data. Deleting the SQLite index and its
sidecars and rerunning `exp index rebuild --index PATH` restores the same
nodes, ordering, search results, queries and relationships without changing any
vault byte. Device-local settings and undo history may not be restored from Org
files.

## Interrupted cross-file moves

The Org library can journal coordinated moves. The CLI exposes recovery and
reconciliation with the `move-inspect`, `move-recover`, `move-ack` and legacy
adoption commands; the read-only web conflict centre reports pending journals
but does not recover or acknowledge them. If a journal is pending, retain the
coordination directory and both files; do not delete the journal or use an
older implementation to handle it. Stop writers and sync tools, reconcile
stale replicas, then follow
[move journal recovery](../crates/cli/README.md#move-journal-recovery) or
[ADR 0011](adr/0011-retain-move-journals.md).

For an operator using the library, `pending_move` exposes the recorded paths
and exact before/after bytes. `recover_move` rolls forward only supported recorded
file states; an unexpected image, missing file or invalid journal requires manual
preservation and reconciliation. An unpublished staging file can be discarded
by recovery. Even a successful move or recovery retains the journal and blocks
coordinated writes until explicit `acknowledge_move` with the inspected journal
and current revisions. Stop external writers and sync tools, reconcile stale
replicas, and prevent changes to files, directories, symlinks and mounts through
acknowledgement. Keep a separate backup: acknowledgement relinquishes the journal
copy and later stale saves can still lose data. Inspect leftover `.exp-tmp-*`
files before manual cleanup.

Recovery depends on an intact local journal and filesystems honoring required
sync and atomic rename operations; device loss, external changes or unsupported
directory sync can require manual recovery. A journal is neither a distributed
transaction nor a backup. See [ADR 0011](adr/0011-retain-move-journals.md) for
the full acknowledgement and durability constraints.
