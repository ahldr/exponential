# Offline CLI

Start at `src/main.rs::execute` for dispatch, `src/cli.rs::parse_args`
for syntax. Check `src/schema.rs`, `src/output.rs`, `src/exit.rs` and
[CLI reference](README.md) together for a public command change.

| Operation | Implementation in `src/` | Integration target in `tests/` |
|---|---|---|
| Discovery, validation | `files.rs`, `vault.rs`, `diagnose.rs`, `validate.rs` | `read_only`, `clean_checkout` |
| List, query, context, summary | `read.rs`, `context.rs`, `summary.rs`, `views.rs` | `read_commands`, `backlog_fixture`, `views` |
| Index rebuild | `index.rs::rebuild` | `reopen_index` |
| Capture, create, simple edit | `capture.rs`, `create_task.rs`, `mutate.rs` | `capture`, `create_task`, `mutations` |
| Preview, batch, undo | `command.rs`, `history.rs`, [shared planner](../commands/MAP.md) | `commands`, `web_coordination` |
| Refile, move, recover | `mutate/refile.rs`, `mutate/cross_file.rs`, `coord.rs`, `move_journal.rs`, `conflict.rs` | `refile`, `move_journal`, `conflict_resolution` |
| Templates, Git, agent tools | `template.rs`, `git_links.rs`, `copy_branch.rs`, [MCP](src/mcp/MAP.md) | `templates`, `git_links`, `mcp` |

Run `nix develop -c cargo test --locked -p exponential-cli --test read_commands`
with the relevant target. `output_and_schema` checks discoverability. For
queries use `just cli show KEY --vault . --exclude target`. Write tests
require a temporary vault and separate private coordination directory.
