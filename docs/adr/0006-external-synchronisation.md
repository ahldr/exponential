# 0006. Delegate replication to Git or Syncthing

**Status:** Accepted

## Context

Files can change through Emacs, an agent, a Git checkout or another device.
One user can still make concurrent edits. A filesystem watcher cannot guarantee
that a cached revision is current.

## Decision

Let the user choose a replication tool per vault. Keep databases, device
settings, credentials and transient files out of replication. Watch for
changes, reconcile on startup and resume, and support a full rescan after
missed events. Resolve stable IDs again after moves.

Coordinate local writers. Recheck the source revision before replacing a file;
on mismatch, reload and surface the conflict. Use same-directory atomic
replacement where supported. Recognize Git conflict markers, Syncthing conflict
copies and duplicate IDs. Preserve both sides and diagnose ambiguous targets
instead of choosing a winner. Never automatically commit, push or resolve a merge.

## Alternatives and consequences

Built-in replication would require a second conflict model. External replication
keeps deployment small but allows delays and conflicting edits. Atomic rename
does not lock out external editors or make cross-file moves atomic. Multi-file
edits require explicit recovery for partial completion.
