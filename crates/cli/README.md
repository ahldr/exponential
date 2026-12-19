# `exp` CLI

Standalone, offline CLI for inspecting Exponential Org vaults.

## Commands

```sh
exp files [--vault PATH] [--exclude PATH]... [--json | --format human|json]
exp list [--vault PATH] [--exclude PATH]... [--today YYYY-MM-DD] [--json | --format human|json]
exp show <ID_OR_KEY> [--vault PATH] [--exclude PATH]... [--json | --format human|json]
exp search <TEXT> [--vault PATH] [--exclude PATH]... [--json | --format human|json]
exp query <QUERY> [--vault PATH] [--exclude PATH]... [--today YYYY-MM-DD] [--json | --format human|json]
exp summary [<PROJECT_ID_OR_KEY>] [--vault PATH] [--exclude PATH]... [--json | --format human|json]
exp context <ID_OR_KEY> [--vault PATH] [--exclude PATH]... [--json | --format human|json]
exp schema [--json | --format human|json]
exp version [--json | --format human|json]
exp --version [--json | --format human|json]
exp --help
```

`--json` is shorthand for `--format json` and may appear before or after the
subcommand. All read commands build an in-memory index over discovered `.org`
files without modifying the vault or writing an index file.

### Read commands

- `files`: list discovered vault-relative `.org` files in deterministic order.
- `list`: list indexed nodes with key/ID, workflow state, kind, title and location.
- `show <ID_OR_KEY>`: inspect a single node by exact `ID` or `EXP_KEY`. Missing
  and duplicate/ambiguous matches fail with exit code `3` (`validation_error`),
  listing every matching location.
- `search <TEXT>`: full-text search across indexed titles, bodies, tags and keys.
- `query <QUERY>`: evaluate the shared declarative query language (`kind:`,
  `state:`, `tag:`, `priority:`, `scheduled:`, `deadline:`, `archived:`,
  `group:`, `sort:` and free-text terms). Pass `--today YYYY-MM-DD` for
  deterministic relative date evaluation (defaults to the current UTC date).
- `summary [<PROJECT_ID_OR_KEY>]`: summarize node counts by kind and workflow
  state (open, terminal, total) plus project and epic breakdowns.
- `context <ID_OR_KEY>`: retrieve a node together with its ancestor chain,
  direct children, outgoing links/relationships and incoming backlinks.

## Output formats

- `human` (default): concise terminal output on `stdout` (`exp files` prints
  one vault-relative path per line); errors print `exp: <message>` to `stderr`.
- `json`: single-line UTF-8 JSON envelope on `stdout` for both successes and
  errors, leaving `stderr` empty when `stdout` is writable.

### JSON envelope (`schema_version: 1`)

Success:

```json
{"schema_version":1,"command":"files","ok":true,"data":{"vault":".","excludes":[],"files":["TODO.org"]}}
```

Error:

```json
{"schema_version":1,"command":"files","ok":false,"error":{"code":"io_error","exit_code":4,"message":"vault missing is not a directory"}}
```

`command` is `null` when an error occurs before a valid subcommand is parsed.

## Exit codes

| Code | Name | Meaning |
| --- | --- | --- |
| `0` | `ok` | Command succeeded |
| `2` | `usage_error` | Invalid arguments, unknown command or malformed option |
| `3` | `validation_error` | Domain or input validation failed |
| `4` | `io_error` | Vault or filesystem read/write failure |
| `5` | `conflict` | Stale revision or concurrent modification conflict |

## Schema discovery

Run `exp schema` or `exp schema --json` to inspect CLI commands, flags, output
formats, documented exit codes and the shared named domain commands from
`exponential-core`.
