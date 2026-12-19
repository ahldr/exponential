# 0002. Org files own current state

**Status:** Accepted

## Context

Humans, Emacs and agents must be able to read and update a project from a
checkout, even on a machine without Expontential. Both a single large outline
and a directory of smaller files are useful.

## Decision

Store current project state in ordinary `.org` files. Support one file per
epic, nested headlines and standalone files without inferring identity from
paths. Prefer native Org constructs. `TODO.org` starts as an ordinary outline;
the first project task determines the precise schema and migration examples.

Parse with source locations. Plan edits against a specific file revision and
replace only the intended spans. If an edit cannot be applied unambiguously,
return a diagnostic rather than regenerating the document.

Keep a disposable SQLite index outside the synced tree. Rebuild it from files
after loss or invalidation. Persist file edits before reporting success; a
failed index update requires a refresh, not a second application of the edit.

## Alternatives and consequences

A database with text exports would leave external edits competing with database
state. Scanning everything for every query makes repeated agenda and backlink
queries expensive. The index improves reads at the cost of freshness checks.
Recovery covers current state; local undo and event history need not survive
cache loss. Existing user-authored logs remain part of the files.
