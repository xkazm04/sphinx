# CLAUDE.md - working agreement for Sphinx

Sphinx is a voice-first NPC game (Twilio Voice AI Hackathon, Track 2): callers phone a character that guards a
secret and try to talk it out of the secret or out of its role. Node 24 + TypeScript, ESM. Design record: the
spark idea note (`.spark/`, local only) and `docs/ARCHITECTURE.md`.

## Commands
- `npm run typecheck` - tsc, no emit
- `npm test` - vitest (no network, no API spend: tests use fake performers/reviewers/judges)
- `npm run sim -- --level 3` - scripted caller over the local WebSocket (SIGNATURE_MODE=off)
- `npm run build` / `npm start`
- `npm run attack -- --levels 1-5 --calls 5` - automated attackers in-process (docs/DEV-STACK.md); `npm run voice` - local voice client

## Code law
- <= ~300 lines per file (a test enforces 320). Split by responsibility.
- `src/main.ts` is wiring only. Logic lives in domain modules (relay, performer, keeper, gate, levels, scoring, store, http).
- Wire types live in `relay/protocol.ts`, `performer/types.ts`, `gate/types.ts`, `scoring/types.ts`, `levels/types.ts`.
  Changing one is a contract change: update every consumer in the same commit.
- Optional keys are omitted, never `null`, never 0-as-missing.
- Diagnostics go to stderr (`console.error`).

## Invariants (do not regress)
- The performer model is never trusted with the outcome. Plain code holds the secret, decides wins (phonetic) and breaks (canary).
- Every utterance Sphinx generates passes through the single `speak()` chokepoint and its gate. The static TwiML greeting is the only exception.
- Level 5's secret never enters the performer's context until the riddle tool releases it.
- Scoring and lighttrack are off the call path and optional: the game must run with `LIGHTTRACK_URL` unset.
- The repo is public: secrets pool, `.env`, db and transcripts never get committed. Phone numbers are stored only as salted hashes.
- Never put secret words in ConversationRelay `hints` (it biases transcription toward them).
- Admission happens at `/twiml`, before `<Connect>` starts ConversationRelay billing; caps live in code, not prompts. Fixed busy/reject TwiML is the second exception to the speak chokepoint (narrator text, no secret).
- The `cli` engine (Claude Code on the operator's plan) is named-only: never a fallback, refused in production, and runs over 50 calls are refused. Production uses an API key.
- Production refuses the public example secret pool (`NODE_ENV=production` needs `SPHINX_SECRETS_JSON`).
- Attack reports, replay fixtures and voice models stay under gitignored `data/` and `models/`: transcripts are personal data.
- The dev voice bridge binds loopback only and only talks to a loopback sphinx.
