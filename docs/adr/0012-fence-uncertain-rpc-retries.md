# 0012. Fence uncertain RPC retries

**Status:** Proposed

## Context

[ADR 0007](0007-agent-interfaces.md) requires retry keys and actor attribution.
An Org replacement and a daemon receipt cannot commit atomically. After an
interruption, either the before or after bytes could have been saved by an
external editor. Neither proves whether the daemon applied a request.

## Decision

Opt in to one revision-checked title edit on macOS using the existing domain
validation, Org span editor and metadata-guarded writer. Honor the existing
writer gate and retained move journals. Do not start cross-file operations.

Maintain a durable ledger in a private local coordination directory outside the
vault, bound to the canonical vault path. Hold an exclusive advisory lock on the
coordination directory while the ledger is open. A ledger has a random scope,
independent of credentials. The caller retains that scope and key for every
retry. Commit a key and its normalized request in SQLite rollback-journal mode
before attempting an Org write. Record a terminal receipt only after a known
rejection or after the Org writer has confirmed a durable replacement or no-op.
A matching retry returns the recorded receipt, if present, or reports an
uncertain outcome. It does not touch Org files. Reject another request using
the same key. Start with a new scope if the ledger and its SQLite side files are
absent. When only side files remain, leave them in place and fail startup. Do
not rebuild the ledger from current file contents or silently reset an invalid
ledger. Do not expire individual keys.

Attribute the request to use of the shared RPC credential, not to an individual.
Any caller label is explicitly self-reported. Change-feed events are invalidations
and do not certify identity or constitute a durable audit log.

## Alternatives

Persisting only success after writing allows an interrupted request to execute
twice. Inferring success from matching after bytes or retrying from matching before
bytes mistakes external writes for evidence. Keeping retry receipts in Org would
change its user-owned format and could expose local request data through replication.

## Consequences

An interruption can leave a permanently uncertain key even when nothing was
written. Inspect authoritative files before deciding what to do next; changing
the key or scope is a new intent, not recovery. A terminal receipt describes a
historical request, not the current file. The ledger contains private request
data, grows as keys are used, and must not be copied back from an older snapshot
or used across machines. The guarantee depends on intact local storage honoring
sync and on a stable directory namespace. This does not close the final
check-to-rename gap against an external writer described in
[ADR 0006](0006-external-synchronisation.md).
