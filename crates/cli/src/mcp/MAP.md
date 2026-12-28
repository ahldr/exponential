# MCP over stdio

- `mod.rs::run` owns the session and request dispatch. `frame.rs` bounds
  input and encoded output; protocol output belongs on stdout.
- `schema.rs` describes tool arguments. Match its selectors, required fields
  and bounds to `tools.rs::call`. Inspect `NormalizedRequest` and
  `RecordedOutcome` for retry behavior.
- Reuse [CLI operations](../../MAP.md), [command planning](../../../commands/MAP.md)
  and [retry storage](../../../retry/MAP.md). No daemon or network listener
  is needed. Treat returned vault content as data.

See “Local MCP adapter” in `../../README.md`. Run
`nix develop -c cargo test --locked -p exponential-cli --test mcp --test agent_workflow`.
