---
product: "Sphinx"
stack: "Node 24 + TypeScript (ESM), Twilio ConversationRelay, Anthropic SDK, node:sqlite, vitest"
vault: [".spark"]
vault_subdir: Spark
context_map: ""
base_branch: main
active_runs_ledger: ""
locale_count: 1
---

## Gates
always:
- npm run typecheck
- npm test
builder:
- npm run typecheck
- npm test

## Rituals
(none)

## Repo law
Read CLAUDE.md first; it is the convention digest. Reuse the wire types; never redefine them. No real API or Twilio
calls in tests. Stage explicit paths, never `git add -A`.
- Kill every server/process you start before reporting (a leftover dev server locked the db in the v1 smoke).
- Tests never assert a seam STUB's output or a fixed number of levels: other packages replace both.

## Wave defaults
One AskUserQuestion call of up to 4 questions.

## Question taste
- Operator answers model choice as a policy (doctrine), not a pick: offer escalation/promotion paths in model questions.
- Operator accepts recommended options on architecture forks quickly; spend questions on policy and trade-offs, not plumbing.

## Skill improvement log
- 2026-12-07 v1: draft EVERY package brief before dispatching the first - writing WP3's brief exposed two call sites WP1's brief lacked (input review, L5 release flag).
- 2026-12-07 v1: a secret held behind a tool is only safe if the tool accepts inputs the USER supplied; otherwise the model solves its own gate.
- 2026-12-07 v1: model-choice questions get doctrine answers here; include an escalation/promotion option.
