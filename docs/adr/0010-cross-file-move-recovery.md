# 0010. Recover cross-file moves with a local journal

**Status:** Superseded by [0011](0011-retain-move-journals.md)

## Context

A cross-file move updates two independent Org files. Atomic replacement of each
file does not make the pair atomic. Removing the source first can lose the
subtree; inserting the destination first can temporarily duplicate it. External
editors and file replication do not participate in Exponential's local locks.

## Decision

For coordinated cross-file refiles, keep one durable journal in the existing
private, device-local coordination directory. It records both canonical paths
and the exact before and after bytes. Publish and sync the journal before
replacing either file. Replace and sync the destination before replacing and
syncing the source. Remove and sync the journal only after both replacements.
The staging file and journal have owner-only permissions on Unix.
Check both resulting files again before removing the journal; retain it if
either file has changed or cannot be read.

Serialize cooperating writes through a shared gate. A pending journal or staging
file blocks new writes until explicit recovery. Recovery discards an unpublished
staging file, or rolls a published journal forward only when both current files
exactly match a recorded before or after image. An unexpected image, missing
file, invalid journal or unsupported filesystem is reported without choosing a
winner. Recovery is repeatable. Readers do not initiate recovery or write files.

The coordination directory must persist across process restarts and remain
outside the synced vault. It contains private copies of whole files while a move
is pending. Callers must use the same directory for all local writers, invoke
recovery before further writes, and protect and retain the directory until a
pending move is resolved. A conflict requires manual preservation and
reconciliation of the files and journal; do not delete the journal as an
automatic conflict resolution.

## Alternatives

Removing the source first risks loss. Inserting the destination first without a
journal leaves no reliable way to distinguish a partial move from independent
edits. A synced journal exposes private recovery data and cannot impose a
transaction on Git or Syncthing. A database-only transaction cannot make Org
file replacements atomic.

## Consequences

Recovery requires an intact local journal and operating-system support for
syncing directories. The durability guarantee depends on the filesystem and
storage honoring file and directory sync and atomic same-directory rename.
Unexpected changes are conflicts, not automatically merged. Other devices can
observe a partial move before synchronization settles. Non-cooperating editors
can still race between the final revision check and rename, as described in ADR
0006. An external editor can also change either file after its last check and
before journal removal; local locks cannot close this cross-file race. Loss of
the journal, external edits, or device loss can require manual
reconciliation; this is not a distributed transaction or a backup. Interrupted
atomic file staging can leave `.exp-tmp-*` files for manual cleanup after their
contents have been inspected.
