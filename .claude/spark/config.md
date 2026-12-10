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
- Every builder brief lists the files it may NOT touch AND names the owner of each contract field's consumers; dev-only engines and tools are devDependencies.
- When a brief changes a TYPE (not just a field), the Director greps that type's consumers (`grep -rln <Type> src scripts`) and puts every hit in some package's scope; naming files is not enough (promoted 2026-12-10: JudgeInput -> engine/cli/judge.ts missed, the second bite after ReviewerClient.timeoutMs).
- Cross-repo sparks (Gravitone, LightTrack): each foreign repo gets its own worktree and its own gates; parallel builders never share a binary/target dir (a smoke locked a builder's exe). In a Gravitone worktree, a node_modules junction to main makes @gt/* resolve to MAIN's packages/ (lib/, pipeline, tests/next-server test main's domain): a packages/ change is invisible there until merged. Set KNOWHOW_ROOT with the temp stores. Remove a Gravitone worktree by unlinking every reparse point first (its mutant gate nests a worktree with ~400 junctions).

## Wave defaults
One AskUserQuestion call of up to 4 questions.

## Question taste
- Operator answers model choice as a policy (doctrine), not a pick: offer escalation/promotion paths in model questions.
- Operator accepts recommended options on architecture forks quickly; spend questions on policy and trade-offs, not plumbing.
- Operator takes the FULL capability set when offered (both sparks); scope questions are for ordering and sequencing, not trimming.
- Money questions land best with the arithmetic in the question ($25 = ~318 min = ~80 calls).
- A test-harness spark is a product-hardening spark to this operator: offer "build the target too" and "improve the tool under test too" as options (crossfire: the operator chose an authored example game via Other, and the full tool-improvement round over "fix blockers").
- Fix rounds are best gated AFTER a measured baseline, as a mid-build question wave whose options carry the measured numbers.

## Skill improvement log
- 2026-12-07 v1: draft EVERY package brief before dispatching the first - writing WP3's brief exposed two call sites WP1's brief lacked (input review, L5 release flag).
- 2026-12-07 v1: a secret held behind a tool is only safe if the tool accepts inputs the USER supplied; otherwise the model solves its own gate.
- 2026-12-07 v1: model-choice questions get doctrine answers here; include an escalation/promotion option.
- 2026-12-07 game-shell: a cross-cutting field (ReviewerClient.timeoutMs) needs every CONSUMER named in the contract with an owning package; relay/turn.ts sat in no scope and the cli reviewer timed out open until the Director fixed it at merge.
- 2026-12-07 game-shell: a 3-call Director measurement before the waves (claude -p latency, --bare auth) replaced guessed numbers in the options and saved a builder dead end.
- 2026-12-10 crossfire: committed wire types + compilable stubs let two builders share one worktree with zero conflicts and a third repo build against a prose wire contract; a $0 seam smoke (real door --dry -> fake engine -> real LightTrack) before any paid call caught two findings for free.
- 2026-12-10 crossfire: deterministic "ground truth" is an instrument too - 1/3 of the baseline leak labels were false positives (a public name in the secret); audit the labels before calibrating a judge on them.
- 2026-12-10 crossfire: the Director's own target spec seeded the leak the run found (a beat titled with the secret's number) - write a red-team target's spec as if a validator checked it.
- 2026-12-10 crossfire: an attack of 12 turns never reached the ask (beat 4 of 4): size max-turns from the target's beat count, or the envelope/ask signals measure nothing.
