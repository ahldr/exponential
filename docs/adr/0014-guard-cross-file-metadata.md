# 0014. Guard file metadata throughout cross-file moves

**Status:** Proposed. Extends [0011](0011-retain-move-journals.md).

## Context

The CLI's single-file mutations use metadata-safe replacements. The existing
cross-file journal records file contents and paths. Its v2 replay can replace a
file while preserving only its permission bits. A move initiated by the CLI
needs the same metadata guarantees if it is interrupted and later replayed.

## Decision

Stage and inspect both replacements under the local writer gate before
publishing a metadata-guarded move journal. Apply the same guard before each
rename. Record the guard requirement in the `EXPMOVE3` format marker. Replay
of a v3 journal stages and validates the outstanding replacements from the
current file metadata before proceeding. A refused replay retains the journal.

Retain the destination-first write order and explicit acknowledgement from
ADR 0011. Keep v1 and v2 readable with their existing replay policy. A writer
that predates v3 cannot replay a v3 journal.

## Alternatives

An initial metadata check alone would let recovery replace files without the
guard. Changing the meaning of v2 would let earlier readers replay new moves
with the old policy. An additional flag outside the journal could be lost
independently of the recovery data.

## Consequences

New CLI moves require the platform's metadata-safe replacement support, which
is currently available on macOS. Preparing both replacements can temporarily
occupy additional disk space. External editors and sync tools must stay quiet
through the move. Advisory locks cannot prevent non-cooperating writers from
changing files between inspection and replacement.
