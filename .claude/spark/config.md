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

## Wave defaults
One AskUserQuestion call of up to 4 questions.

## Question taste
- Operator answers model choice as a policy (doctrine), not a pick: offer escalation/promotion paths in model questions.
- Operator accepts recommended options on architecture forks quickly; spend questions on policy and trade-offs, not plumbing.

## Skill improvement log
