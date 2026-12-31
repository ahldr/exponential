# 0016. Share validated command execution across adapters

**Status:** Accepted. Amended by [0020](0020-cli-first-core.md): the daemon
adapter is removed; shared validated execution remains for the CLI.

## Context

RPC-6 added validated command specifications, previews, batch planning and
coordinated execution inside the daemon. CLI-5 needs offline parity for the
same validated web edit commands without duplicating Org policy or creating a
second write path. Declarative rule JSON schema, validation, previews and
execution are deferred to RULE-2/RULE-3: no device-local rule JSON schema
exists yet and RULE-2 depends on PLAN-12, while WEB-19 depends on CLI-5. This
decision does not claim rule parity; it provides the shared validated edit
commands that later rule actions can call.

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

### Relation to ADR 0003

ADR 0003 put "command validation, planning and query semantics" in
`exponential-core` and kept the core free of filesystem, SQLite and adapter
dependencies. This decision refines that boundary for filesystem- and
SQLite-dependent command planning: pure domain command values, lifecycle
validation, workflow/entity policy and query semantics remain in
`exponential-core`, while adapter-shared command parameter validation, snapshot
planning, previews and coordinated execution live in `exponential-commands`
because they require `exponential-org` source edits and the
`exponential-index` snapshot index. This is an explicit amendment to ADR
0003's placement of planning for adapter commands; ADR 0003's core purity and
ownership of domain rules remain in force.

## Alternatives and consequences

Duplicating the planner in the CLI would drift from RPC byte diffs, bounds and
conflict behavior; calling the daemon from the CLI would break offline use.
Moving command planning into `core` would violate its filesystem-free
boundary, and moving it into `org` would create an index dependency cycle.
Adapters must map shared errors consistently and keep transport-only concerns
(retry keys, JSON-RPC feeds, process lifetimes) outside the shared crate. The
CLI history remains device-local convenience rather than durable authoritative
state, and retained cross-file move journals still require explicit CLI
acknowledgement in both paths. Rule JSON validation, previews, execution
history, cycle/rate limits and scheduling stay with RULE-2/RULE-3 and are not
implemented by this crate or CLI-5.
