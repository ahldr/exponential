# 0019. Adopt SolidJS for the local web frontend

**Status:** Accepted. User decision. Amends [0015](0015-web-first-local-frontend.md)
D-03 on browser rendering and build tooling; the web-first local service,
security and storage boundaries remain in force.

## Context

Manual DOM construction makes the application responsible for synchronizing
markup, focus and event handlers with view state. The DEBT-0009 palette pilot
met the shell and palette budgets but failed its maintained-line comparison.
It did not verify the full workspace. The user chose the simpler design and
migration path over a line-count gate. Prefer popular, well-maintained
libraries to custom equivalents when they fit the project's boundaries.

## Decision

Adopt SolidJS directly for the current desktop web surfaces and replace the
handwritten DOM test doubles with test-only jsdom. Use plain JavaScript JSX
compiled by Vite and `vite-plugin-solid` into one embedded browser app bundle.
Pin the Node toolchain through `flake.lock` and exact npm dependencies through
a private manifest and lockfile, realized with Nix `importNpmLock`. Check
maintenance, license, supported targets and scope before adding dependencies;
reuse existing tooling rather than writing another bundler or DOM shim.
Cargo builds from those local inputs; the standalone `exp` build does not
require Node.

Keep Org authoritative and reuse the Rust and browser models, validated
commands, and key engine. Keep strict CSP, local-only assets, static-only
offline caching, inert vault text, keyboard/focus/IME behavior, the 500 KB
compressed shell limit, and the 50/30 ms palette limits. This is a renderer
replacement, not a feature redesign or a change to schema, RPC, or storage.
See the [implementation notes](../solidjs-migration.md).

## Alternatives

- **Modular vanilla rendering:** Avoids a build dependency but retains manual
  DOM synchronization. Prefer Solid's declarative rendering with the existing
  models and commands rather than building more DOM plumbing.
- **Staged bake-off and line-count gates:** Reject more prototypes, maintained
  line-count gates and the dependent ticket chain. Verify the shipped behavior
  and artifact instead.

## Consequences

The daemon build gains a pinned JavaScript toolchain. Each migrated surface
removes the renderer it replaces. The completed migration has no second
renderer or runtime fallback flag. Roll back by reverting the relevant Git
changes or rebuilding the previous Git revision and serving its complete
shell, not by rolling back vault data. Prove native input, cache transitions
and performance on the served build; the pilot does not establish parity.
