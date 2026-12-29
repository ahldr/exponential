---
name: model-allowance
description: Route factory engineers and reviewers by task difficulty and subscription allowance. Load when choosing or reviewing a model for a dispatch that may need a stronger model, or when asked about remaining allowance.
---

# Model allowance

Use OpenCode Go DeepSeek for routine work without polling. When a dispatch
may benefit from a stronger model, or when asked for allowance, run this from
the repository root (or resolve the script relative to this skill):

```sh
node .opencode/skills/model-allowance/poll.mjs
```

The script queries the signed-in Codex and Antigravity CLIs once, in parallel,
and returns remaining percentages and reset times where reported. It does not
start inference. `unavailable` means unknown, not zero. Reuse the result for
the current dispatch batch; refresh before a later batch if more than five
minutes have passed or a reported reset has passed. Do not retry in a loop.

1. Follow `AGENTS.md` for model eligibility, task complexity, roles, and
   concurrency. Quota headroom alone is not a reason to upgrade.
2. Verify that the exact dispatch route uses the same provider account and quota
   bucket. A CLI login does not prove that OpenCode uses that account. Codex
   subscription quota does not cover API-key billing. Do not assume one
   Antigravity model group's allowance covers another.
3. Use the lowest remaining percentage across applicable windows. Deduct
   estimated outstanding usage from active and queued agents sharing each
   window, including earlier assignments in this batch. Use conservative
   percentage-point estimates from comparable runs. Treat missing windows,
   uncertain costs or unverified account mappings as unavailable.
4. Keep at least 10% in every window after projected dispatch cost. Apply
   these defaults to the available percentage before the proposed dispatch:
   - Above 40%, use the smallest suitable tier from AGENTS.md. Reserve Astra
     for credible data-loss or recovery risks.
   - Above 20% through 40%, prefer Luna for bounded work. Use Terra or Astra
     only when a specific requirement rules out cheaper eligible models.
   - Above 10% through 20%, use subscription capacity only for a narrowly
     scoped step that DeepSeek cannot handle. Pick the weakest adequate model
     and recheck usage before another subscription dispatch.
   - At or below 10%, or when the projection would breach the reserve or
     cannot be verified, skip that route. Use an eligible verified alternative
     or DeepSeek if suitable. Otherwise defer until reset or report the
     blocker and ask before using a route that may incur extra charges.
5. Report model, limiting window and decisive reason in one line per dispatch.
   For routine DeepSeek work, state that polling was unnecessary. Do not switch
   the orchestrator's own model or change authentication, config, or billing.
