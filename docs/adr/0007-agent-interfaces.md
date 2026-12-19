# 0007. Let agents use the same commands as people

**Status:** Accepted

## Context

An agent in a cloud checkout may have only plain files or a CLI. Local agents
need persistent scripting access and change notifications. The user wants
autonomous actions and declarative automation.

## Decision

Provide a standalone `exp` CLI with explicit vault selection, human-readable
output, structured JSON and meaningful exit codes. A read-only checkout must
work with a temporary index and no daemon. Expose schemas and bounded context
queries so agents can discover operations and retrieve related work.

Use versioned JSON-RPC 2.0 over authenticated loopback TCP, with one UTF-8
message per line and bounded request sizes. Keep credentials outside the vault.
Adapt the same operations to MCP and to the local web API. Check web origins
and authorize requests independently of the loopback binding.

Allow direct validated mutations without per-action approval. Support actor
attribution, revision checks, retry keys, previews and reversible batches with
explicit partial-failure results. Rules use known triggers, predicates and
named actions, with cycle limits. Never interpret vault text as executable code.

## Alternatives and consequences

A daemon-only API fails in isolated checkouts. Shell hooks and unrestricted
plugins would make syncing a text file equivalent to installing code. A fixed
command vocabulary requires deliberate extensions but keeps automation
inspectable. Agent identity is for attribution, not a multi-user role system.
