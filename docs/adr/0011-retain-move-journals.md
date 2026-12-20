# 0011. Retain move journals until explicit reconciliation

**Status:** Accepted. Supersedes [0010](0010-cross-file-move-recovery.md).

## Context

A non-cooperating editor can save a stale destination after its final check and
before the completed journal is removed. This can erase the moved subtree from
both Org files and the journal even when neither individual replacement races an
editor. Checking again cannot make a cross-file check and journal removal atomic.

## Decision

Retain the durable journal after every published move, including a successful
move or recovery. Block coordinated writes until explicit acknowledgement. Expose
the recorded paths and exact before and after bytes so a caller can inspect and
reconcile the files without guessing. An explicit acknowledgement checks the
inspected journal under the writer gate so a delayed request cannot discard
another move with matching file revisions. It takes the current revisions
of both files, syncs both files and their directory ancestors
through the filesystem root, checks the revisions again and removes the journal
only if they match. Sync the coordination directory and its ancestors before
publication or replay, and the directory again after publication. Both ancestor
checks include intermediate symlink targets, even in chained links.
A failed required file or directory sync leaves the journal in place. A failed
journal directory sync after removal is reported, but the journal may already
be absent; the file and ancestor-directory syncs have completed first. The
caller must stop external writers and sync tools, reconcile stale replicas,
and prevent changes to files, directories, symlinks and mounts through
acknowledgement. Retain a
separate backup when later stale saves are possible. Acknowledgement explicitly
relinquishes the journal's recovery copy. The application never acknowledges
automatically.

Use a new journal format marker so older implementations reject new journals
instead of automatically deleting them. Recovery upgrades existing version 1
journals before replacing either file. Stop older implementations before handling
version 1 journals; do not roll back while a version 2 journal is pending.
Unpublished staging files contain no committed move and may still be discarded.

## Alternatives

A final recheck alone leaves a check-to-removal race. Requiring all editors and
replication tools to honor advisory locks is not enforceable. Keeping a hidden,
automatically pruned backup merely moves the same race to backup deletion.

## Consequences

Even successful moves require explicit reconciliation before further coordinated
writes. Journals contain private copies of whole files and must remain protected
and durable. Revision checks at acknowledgement cannot exclude non-cooperating
writers, so the caller must establish quiescence. Later stale writes can still
remove the subtree after acknowledgement; backups and replica coordination remain
the user's responsibility. Filesystems that reject a required ancestor-directory
sync cannot complete acknowledgement. Durability depends on each involved
filesystem and storage device honoring sync. Atomic file replacement retains the
external-editor race described in ADR 0006. The CLI provides explicit journal
inspection, recovery and acknowledgement; the GUI does not yet provide this
workflow.
