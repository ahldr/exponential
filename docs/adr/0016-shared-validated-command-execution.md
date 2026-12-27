# 0016. Share validated command execution across adapters

**Status:** Accepted

## Context

RPC-6 added validated command specifications, previews, batch planning and
coordinated execution inside the daemon. CLI-5 needs offline parity for the
same web edit commands and declarative rule actions without duplicating Org
policy or creating a second write path.

## Decision

Add the `exponential-commands` workspace crate between the foundation crates
and the CLI/daemon adapters. It owns command parameter specs and bounds,
snapshot loading, expected-revision and evolving-batch planning, exact byte
hunks, edits through `exponential-org`, and execution through
`WriteCoordinator`. It returns adapter-neutral errors and application outcomes;
the daemon maps them to JSON-RPC codes and retry envelopes, while the CLI maps
them to its exit codes and persistent local history. `exponential-core` still
owns domain rules and `exponential-org` still owns source edits and
coordination. The CLI history file lives only in the coordination directory
and models the same before/after images and limits as the daemon's
process-local history.

## Alternatives and consequences

Duplicating the planner in the CLI would drift from RPC byte diffs, bounds and
conflict behavior; calling the daemon from the CLI would break offline use.
Moving command planning into `core` would violate its filesystem-free
boundary, and moving it into `org` would create an index dependency cycle.
Adapters must map shared errors consistently and keep transport-only concerns
(retry keys, JSON-RPC feeds, process lifetimes) outside the shared crate. The
CLI history remains device-local convenience rather than durable authoritative
state, and retained cross-file move journals still require explicit CLI
acknowledgement in both paths.
