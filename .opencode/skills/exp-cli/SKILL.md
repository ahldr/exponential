---
name: exp-cli
description: Use Exponential's offline `exp` CLI to inspect, search, validate, or edit an Org vault. Load this skill when asked how to use `exp` or `just cli`, look up tasks by ID or EXP_KEY, preview or apply Org changes, or set up local exp MCP.
---

# Exponential CLI

## Find the right command

Run `just cli --help` from the repository root for current command syntax. The
examples below use the checkout; replace `just cli` with `exp` when using an
installed binary. The CLI does not need a daemon or a pre-existing index.

Use `just cli schema --json` for machine-readable command discovery. Read the
[CLI reference](../../../crates/cli/README.md) for query syntax, JSON responses,
exit codes, recovery procedures, and MCP configuration.

## Inspect an Org vault

Pass `--vault` explicitly to avoid accidentally using the current directory.
Use `files` to find vault-relative Org paths, `diagnose` to inspect findings,
and `validate` to check the vault. Commands that support `--exclude` take
repeatable vault-relative paths. Use `--json` for scripting where supported.

```sh
just cli files --vault "$vault" --json
just cli validate --vault "$vault"
just cli list --vault "$vault"
just cli search 'release notes' --vault "$vault"
just cli query 'state:TODO' --vault "$vault"
just cli show "$task" --vault "$vault" --json
```

Set `task` to an exact Org `ID` or unique `EXP_KEY`. Use `context` for related
work, `summary` for an overview, and `views` to discover views. If asked to
build a disposable index, use `index rebuild --vault "$vault" --index "$index"`
with the SQLite path outside the vault.

## Make a revision-checked edit

Write only when the user requests it. For practice or testing, copy the vault
or backlog to a temporary directory. For real writes, use the existing shared
coordination directory for that vault: it must be private, durable, local,
outside the vault, and the same one used by other CLI, web, and MCP writers.
Do not make up a second directory to bypass a lock or journal.

1. Use `show` to confirm the target and its source file. Resolve ambiguity
   before writing. For `capture` or `create-task`, select an existing
   vault-relative file from `files` instead.
2. Read the full revision token with
   `just cli conflict-sources "$vault/$file" "$vault/$file"`, where `file` is
   the vault-relative path. Copy the value after `revision: `, including
   `(<count> bytes)`. Pass it as one quoted argument, not just the hash.
3. Use a dedicated command for a simple edit, or use `preview` to review
   exact hunks before running `apply` with the same method and JSON parameters.
4. Inspect the result. If the revision is stale, reread the file and recheck
   the requested change before replanning. If the outcome is uncertain or the
   result is missing, inspect the files and any journals before retrying.

```sh
just cli edit-title "$vault" "$lock_dir" "$task" "$revision" 'New title' --json
just cli preview --vault "$vault" --json "$method" "$params_json"
just cli apply "$vault" "$lock_dir" "$method" "$params_json" --json
```

`capture` creates an unmanaged headline; `create-task` creates a managed task
with an ID and requires an active workflow state. `complete` and `reopen`
require `--at "YYYY-MM-DD HH:MM"` in local time; pass a state if the file has
multiple eligible states. Replacements currently require macOS.

Find validated method names and payload shapes in the
[daemon reference](../../../crates/daemon/README.md#validated-commands-preview-batch-and-history).
`preview` is read-only and does not accept `--exclude`. A `batch` takes
`{"method": ..., "params": ...}` items and can partially apply, so inspect
every item result rather than assuming a nonzero exit means no changes.
Use `undo` and `redo` with the same vault and coordination directory for
supported CLI history entries.

## Handle specialized workflows

- Templates: use `template-validate` and `template-preview` before
  `template-instantiate`. Definitions are inert; never execute Org source
  blocks or file-local code.
- Moves: use `refile` within one file and `move` across files. The latter
  takes both file revisions and retains a journal even on success. Run
  `move-inspect` on the same coordination directory and follow the CLI
  reference before recovery or acknowledgement.
- Sync conflicts: `conflict-resolve` prepares a separate destination; follow
  the CLI reference rather than overwriting either original.
- Git: `git-links` finds local links; `copy-branch` suggests a name without
  creating a branch.
- MCP: `just cli mcp --vault "$vault" --lock-dir "$lock_dir"` serves over
  stdio. Do not start a second server that owns the same retry ledger.
