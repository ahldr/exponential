## Response style

Workspace default: ultracave. Reply terse like smart caveman, payload only:
drop articles, copulas and connectives when order stays clear. Preserve all
technical facts, code, commands, paths, API names and error strings verbatim.
Code, commits, docs, tickets and messages to other people use normal prose.
Applies to the orchestrator and subagents until the user says "stop caveman"
or "normal mode".

# Working on Exponential

Exponential is a personal project manager for one person across devices. The
user owns the Org files. Read [README.md](README.md) and the relevant decisions
in `docs/adr/` before changing a boundary.

## Find the smallest useful context

1. For a ticket, run `just cli context KEY --vault . --exclude target`.
   Use `--json` for `data.node.line`, `ancestors`, `outgoing_links` and
   `blockers`. Read the full ticket at that location through the next headline
   and its epic's introductory text. `context` omits body text and
   `EXP_REQUIRES`. Use `just cli query 'kind:task tag:DEBT' --vault . --exclude target`
   for structural work. Do not load the whole backlog to find one item.
2. Read **one** relevant map below. Follow a second link only when crossing
   that boundary. Maps describe current code; tickets describe proposed work.
3. Search for the named symbol and relevant test, then read the enclosing
   function or section. Prefer a failing assertion and its fixture to a full
   log. Hand off paths, symbols, checks and blockers instead of file dumps.
   Update the nearest map when moving an entry point or changing test ownership.

| Start here | For |
|---|---|
| [Core](crates/core/MAP.md) | Workflow, dependencies, query language, dates |
| [Org](crates/org/MAP.md) · [Edits](crates/org/src/edit/MAP.md) | Parsing, byte spans, file writes, recovery |
| [Index](crates/index/MAP.md) | SQLite, search, views, rescan |
| [Commands](crates/commands/MAP.md) · [Retry](crates/retry/MAP.md) | Preview, batch, undo, uncertain writes |
| [CLI](crates/cli/MAP.md) · [MCP](crates/cli/src/mcp/MAP.md) | Offline commands, output, agent tools |
| [Daemon](crates/daemon/MAP.md) · [Reads](crates/daemon/src/browser/MAP.md) · [Writes](crates/daemon/src/mutation/MAP.md) | Local RPC, security, service tests |
| [Web](crates/daemon/web/MAP.md) · [UI tests](crates/daemon/web/test-helpers/MAP.md) | `app.js` symbols, JS models, browser journeys |
| [Contracts](docs/MAP.md) · [CI](.github/workflows/MAP.md) | Design sections, decisions, checks |

## Backlog and decisions

- `TODO.org` is the only backlog. Keep actionable work there as Org headlines.
  Update the relevant item when its acceptance conditions pass. Keep open work
  under its epic; do not scatter task lists across docs or source comments.
- Follow [Org schema v1](docs/org-schema.md) for all managed work. Preserve
  IDs when editing or moving tasks. Give new managed tasks UUIDv7 IDs; use
  ordinary TODO headlines for quick captures. Keep the backlog usable in Emacs.
- Match Linear's feature bar where it fits one local, offline user:
  keyboard-first planning, triage, views, search, notes, notifications and
  personal insights. Exclude its team, hosted-backend, hosted-AI, roles/SSO,
  billing and executable-plugin features unless a boundary changes.
- Exercise the real backlog on a temporary copy. Never point a write test at
  the working backlog or a personal vault.
- For a durable architecture change, add the next numbered ADR under `docs/adr/`
  and link it from the README. Give context, status, decision, alternatives and
  consequences. Supersede accepted decisions explicitly.

## Scheduling work

Use `master` as the base. Each planned task in `TODO.org` has a short `EXP_KEY`.
Its `Depends on:` links are direct prerequisites. Start work only after those
tasks are `DONE` on `master` and any `EXP_REQUIRES` resources are available.
`mac` means an interactive Mac, `android` an Android device with shared storage,
`browser` an interactive browser, `device` a clean restore target, `github`
hosted CI and `corpus` representative search data.

`EXP_MODEL` estimates a starting model and effort, not a whitelist. Choose the
smallest suitable OpenAI model for the actual scope. Prefer Luna at low effort
for bounded checks and documentation, medium for routine implementation and
high for concentrated logic. Use Sol for cross-component contracts and complex
state. Consider Astra for failure recovery with credible data-loss risks.
Reserve GPT-6.3 Astra xhigh for exceptional blockers. First isolate the failure
and explain why a smaller model or narrower task cannot handle it.

Before each factory batch, load the repository skill
`.opencode/skills/model-allowance/SKILL.md`. Apply its routing rules to
engineers, reviewers and retries, including work resumed in existing worktrees.
Use the same rules for later dispatches within a batch. Task requirements set
the minimum model strength. Available allowance limits subscription routes.

Run at most three OpenAI task agents at a time, each in an isolated worktree.
At most two may use Terra or Astra, and at most one may use Astra. The remaining
OpenAI agents use Luna. Commit each verified task with an imperative
`type(scope): summary` subject and a `Task: EXP_KEY` trailer. Change only that
task's status.

For simple, bounded tasks, up to two additional agents may use
`opencode/deepseek-v4.1-flash-free` in a separate pool. Review their work and
verification as for any other agent. They do not consume the OpenAI agent
slots above.

Keep agent slots occupied when independent, eligible work is available.
Prefix each agent's displayed task label and prompt with a short model tag,
such as `[Terra]`, `[Luna]`, `[Astra]` or `[DeepSeek Flash]`. Assign each agent
one task, its worktree and verification scope. Match the model and effort to
the task, not just its estimate. A diagnosis is not completion: continue
implementation unless a required resource or decision is missing.
Inspect existing worktrees and preserve uncommitted work before resuming them.
Never count an unmerged PR as a completed prerequisite.
Remove clean worktrees after their work is integrated or otherwise finished.
Preserve worktrees containing uncommitted changes or unfinished work.

Every ticket uses a separate engineer and reviewer agent. The engineer
implements one ticket in an isolated worktree and commits it with the required
`Task:` trailer. When the engineer finishes, start a reviewer agent for that
ticket to audit the diff, tests, boundaries and verification evidence. The
reviewer reports every bug or gap to the engineer through the coordinator; the
engineer fixes and commits again until the reviewer finds no bugs. Only then
does the reviewer merge/integrate the verified work to `master` (or open and
merge the focused PR when user review is required), run checks on the
integrated result and push it. Then stop both the engineer and the reviewer
and remove their clean worktrees. Default both roles to
`opencode-go/deepseek-v4.1-flash` unless the ticket justifies another OpenCode
model; avoid fast variants unless explicitly requested. Never merge engineer
work before reviewer approval.

The reviewer integrates verified, low-risk work directly on `master`, runs
checks against the integrated result and pushes it. Open a focused PR against
`master` when user review is needed, especially for vault writes, security
boundaries or changes to accepted contracts. Integrate separable low-risk
changes first; avoid asking for review of unrelated bulk. Include the task key,
checks, remaining limitations and the decision needed. Notify the user when
review or a decision is needed. Keep incomplete work open and report
unavailable target-platform checks rather than marking it done.

Use concise Conventional Commit messages, compressed to intent, with normal
prose in code, documentation and PRs. Keep status updates concise. When handing
off between sessions or agents, use `TODO.org`, Git history, worktrees and PRs
as the source of truth; report active tasks, checks, blockers and unmerged work.

## Boundaries

- `crates/core` owns domain rules, named commands, validation and query semantics.
  Keep it independent of filesystems, SQLite, transports, GUI types and wall-clock
  reads. Pass time and other external inputs in.
- `crates/org` owns source spans, parsing, edits and filesystem reconciliation.
  `crates/index` owns derived SQLite state. Neither owns workflow policy.
- `crates/cli` and `crates/daemon` adapt shared operations. Keep
  commands usable offline. A CLI working on a checkout must not need a daemon,
  Emacs, an existing database or a user account.
- Bind local services to loopback. Keep authentication material out of the
  vault. Agents can mutate through validated commands. Treat vault content as
  data; never execute Org source blocks or file-local code.
- Treat mouse, trackpad and Vim keys as first-class desktop inputs. Keep all
  actions keyboard-accessible and route equivalent inputs through the same
  named commands. Respect editing modes and IME input. Manual scrolling must
  be independent of selection. Reveal keyboard targets only when needed.
- Stay single-user. Sync belongs to Git or Syncthing. Keep automation declarative.
  Do not add a hosted backend, team roles or an executable plugin runtime.

## Data integrity

- The `.org` files must recover all current project state after deleting the
  index. Do not rely on caches for IDs, ordering or relationships.
- Preserve unrelated bytes, including whitespace, line endings, unknown drawers,
  blocks, comments and user formatting. Patch precise spans. Avoid whole-file
  reformatting. Check source revisions before writing; surface conflicts.
- Prefer standard Org constructs. Preserve existing IDs and `id:` links across
  moves. Never assign IDs or rewrite a vault as a side effect of reading it.
- Test file changes with exact before/after fixtures, including unsupported
  syntax and concurrent edits. Check index rebuilds against fresh file reads.

## Code review rules

1. **Names before comments.** Allow comments, including doc comments, only
   for technical meaning that clear names cannot express, such as a subtle
   invariant or an external compatibility constraint. Remove narration.
2. **Prefer small modules.** Give each module one responsibility and a narrow
   public surface. Split independent concerns early. Avoid catch-all utilities.
3. **One function, one job.** Keep each function at one level of abstraction.
   Separate decisions from side effects. Name the operation precisely.
4. **Use Rust's type system.** Encode invariants in types, model distinct IDs
   with newtypes and use enums for mutually exclusive states. Use focused
   traits for shared behavior and replaceable boundaries. Prefer concrete
   types when a trait would only mirror a struct's methods.
5. **No filler.** Every change must solve a current problem. Reject speculative
   abstractions, pass-through wrappers, dead code, duplicated logic, silent
   error handling and tests that merely repeat the implementation. Review the
   diff and remove anything that does not earn its place.
6. **Every test must earn its place.** Identify the intended behavior and a
   plausible regression the existing suite would miss. Choose the smallest
   test that would catch it. Omit tests that add no distinct protection.

## Testing

Derive expected results from the behavior contract, independently of the
implementation. A test should survive a refactor that preserves behavior.
Reject tests that replay production branches, compute expected values with
the code under test or assert internal call order unless order is the contract.

### Tier 1: Unit tests

Test one small behavior in isolation, next to the code. Mock dependencies at
the unit boundary. Use minimal, deterministic inputs and assert the result.
Pure functions need no mocks.

### Tier 2: Integration and system tests

- **Integration tests** exercise real units together. Assert behavior at the
  boundary between them, such as whether an Org edit reaches the search index.
- **System tests** run the whole application through a public entry point.
  Supply input and observe external results. For example, run `exp` against
  a temporary vault and check the exit status, output and resulting file diff.

Keep tests independent of external network services and personal vaults.

### Tier 3: Headless UI tests

Exercise the real view with a small, fixed Org fixture through its DOM
harness. Assert visible content, focus, selection or emitted commands. Prefer labels
and roles over coordinates. Keep these tests in the normal workspace suite
without a display, GPU renderer or sleeps.

For mutations, record commands at the UI boundary. For example, select one
of two same-title tasks and verify that confirming deletion emits exactly
one `DeleteNode` for its ID. Cancelling must emit none. Test persistence
separately. Reserve image comparisons for visual regressions and real-browser
or device checks for platform behavior such as IME composition and screen
readers.

For quick visual checks, use the opt-in headless Chrome visual suite when a
browser is available; keep deterministic headless interaction tests in the
normal workspace suite. At milestones, use real-browser or target-device checks
for slower platform verification such as IME composition, clipboard behavior,
focus and screen readers. Report unavailable tooling or permissions, and do not
treat headless DOM or offscreen checks as proof of native input, IME or screen
reader behavior.

For now, target the US English keyboard layout for browser and device keyboard
acceptance. Do not treat that scope as verification of other layouts or as
permission to intercept text input or IME composition.

## Development

Use the pinned Nix shell. Keep `Cargo.lock` and `flake.lock` under version
control. Update the Rust toolchain file alongside a compiler change in Nix.
Use the standard library for simple needs. Prefer popular, well-maintained
libraries over rolling our own. Add dependencies only when needed, scope
them to the consumer, and check maintenance, license, target support and fit
with the project's boundaries first.

Use Rust 2024, workspace lints and rustfmt defaults. Return actionable errors
with file or command context. Avoid panics on user input. Test observable
behavior at the narrowest relevant boundary.

Run these commands from the repository root:

```sh
nix develop -c cargo fmt --all -- --check
nix develop -c cargo build --workspace --locked
nix develop -c cargo clippy --workspace --all-targets --all-features --locked -- -D warnings
nix develop -c cargo test --workspace --locked
nix develop -c just web-check
```

`just web-check` runs `node --check` on every JavaScript/MJS file and fixture
under `crates/daemon/web` and `node --test` on every web test suite. Headless
Chrome visual tests skip with an explicit reason when Chrome/Chromium is
unavailable; set `CHROME_PATH` to select a browser binary. `just check` runs
formatting, build, Clippy, workspace tests and `web-check`.

GitHub Actions runs formatting, Clippy, workspace tests and `web-check` on
Ubuntu, and macOS-gated workspace tests plus `web-check` on macOS using the
pinned Nix shell, on pushes and pull requests. Run `nix flake check` after
environment changes. For interface changes, exercise the affected interaction
on its target platform. Report checks run and any untested targets. Mark work
done only after verifying the requested behavior, updating the backlog and
documenting changed user-visible contracts.
