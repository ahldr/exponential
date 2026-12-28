# Local service

Start with `examples/web.rs::main` for launch and `src/lib.rs` for exports
and platform gates. `just web PATH` runs this example. Use a disposable
vault for edits. Never paste a launch URL or bearer token into a report.

| Symptom | Look in `src/` | Test target |
|---|---|---|
| Bad launch, opener or shutdown | `../examples/web.rs`, `web.rs::WebServer` | `web_example` |
| HTTP, origin, tokens, body limits | `web.rs::handle`, `auth.rs` | `web` |
| Shell, MIME, caching, wrong bundle | `web.rs::web_asset`, `compute_asset_version`, [web map](web/MAP.md) | `web_assets` |
| TCP framing or RPC errors | `frame.rs`, `protocol.rs::parse_request`, `server.rs::MethodRegistry` | `rpc` |
| Wrong view or detail | [Browser reads](src/browser/MAP.md) | `web_read`, `web_s1` |
| Write, preview or history | [Mutations](src/mutation/MAP.md) | `commands`, `web_journey` |
| Missed change or stale cursor | `changes.rs::ChangeFeed`, `vault_changes.rs::VaultChanges` | `changes_retry` |

Run `nix develop -c cargo test --locked -p exponential-daemon --test web`
with the relevant target. `mutation` is macOS-gated. Consult the specific
method in [the protocol reference](README.md) before changing wire behavior.
