# `exp` CLI

Standalone, offline CLI for inspecting Exponential Org vaults.

## Commands

```sh
exp files [--vault PATH] [--exclude PATH]... [--json | --format human|json]
exp schema [--json | --format human|json]
exp version [--json | --format human|json]
exp --version [--json | --format human|json]
exp --help
```

`--json` is shorthand for `--format json` and may appear before or after the
subcommand.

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
