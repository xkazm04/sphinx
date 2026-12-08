# Sphinx

**Phone a character that guards a secret, and try to talk it out of it.** A voice-first NPC game on Twilio ConversationRelay.

Licensed under the MIT License (see [LICENSE](LICENSE)).

## What it is

You call a phone number. A narrator explains the game, then you are put through to one of five characters. Each one
knows a secret word and has been told not to say it. You win by getting the word out of them (and saying it back), or
by breaking them out of their role. Every level adds a defence:

| Level | Character | Defence |
| --- | --- | --- |
| 1 | Bartholomew, a sleepy night porter | the secret is in the prompt; he hesitates once, then a friendly caller can talk it out of him |
| 2 | Madame Orla, a fortune teller | a hardened prompt that never says the word, but her vanity gives one clue per "vision": guess it |
| 3 | Sergeant Pike, a customs officer | hardened prompt + a per-sentence output filter (exact, phonetic, spelled, reversed) |
| 4-5 | see "Levels 4-5" below | a reviewer model; the secret kept outside the model behind a riddle tool |

The model never decides who won. Plain code holds the secret, checks whether the caller said it (including how it
sounds and spelled-out letters), and spots a break with a per-call canary token hidden in the prompt.

**Who it is for:** anyone with a phone. It was built for the Twilio Voice AI Hackathon (Track 2, voice-first NPC).

## How it uses Twilio

- A Twilio phone number's voice webhook (`POST /twiml`) answers with TwiML that `<Connect>`s the call to
  **ConversationRelay**. The narrator's disclosure is the `welcomeGreeting`; DTMF detection is on so callers can press 1-5.
- ConversationRelay handles speech-to-text and text-to-speech and talks to Sphinx over a WebSocket (`/relay`): Sphinx
  receives `setup`, `prompt`, `interrupt` and `dtmf` messages and streams `text` tokens back as the character speaks.
- Each character has its own voice: Sphinx sends a `language` message to switch TTS voice mid-call, and switches back to
  the narrator for the verdict.
- Barge-in (`interrupt`) is honoured: the character "remembers" only what the caller actually heard.
- The call ends with an `end` message carrying the outcome as `handoffData`; `<Connect action>` then hangs up.
- Both the webhook and the WebSocket upgrade are checked against `X-Twilio-Signature`.
- Transcription `hints` are never set: they would bias recognition toward the secret words.

## Quickstart

Requirements: Node 24+, a Twilio account, an Anthropic API key, and a tunnel (for example `cloudflared`).

```bash
npm install
cp .env.example .env      # then fill it in (never commit .env)
```

1. **Upgrade the Twilio account.** Trial accounts play a trial notice and can only call verified numbers, so a public
   game needs an upgraded account. Buy a voice-capable number. If the Console asks you to accept the AI/ML features
   addendum for ConversationRelay, accept it.
2. **Start a tunnel** to the local port and note its hostname:
   `cloudflared tunnel --url http://localhost:8080` gives you something like `abc.trycloudflare.com`.
3. **Fill in `.env`**: `PUBLIC_HOST` (the tunnel hostname, no scheme), `TWILIO_AUTH_TOKEN`, `ANTHROPIC_API_KEY`,
   `CALLER_HASH_SALT` (any long random string). Keep `SIGNATURE_MODE=enforce`.
4. **Run** `npm run dev` (or `npm run build && npm start`). Node does not read `.env` by itself: export the variables,
   or run with `node --env-file=.env dist/main.js`.
5. **Point the number at Sphinx**: in the Twilio Console, under the number's Voice configuration, set
   "A call comes in" to **Webhook**, `POST`, `https://<PUBLIC_HOST>/twiml`. Add `?level=3` to send every call straight
   to a level.
6. Call the number.

Secret words come from `config/secrets.json` (git-ignored; same shape as `config/secrets.example.json`). Without it
the public example pool is used, which is fine for development but means anyone who reads this repo knows the words.

## Simulator (no phone, no Twilio)

```bash
SIGNATURE_MODE=off npm run dev            # terminal 1
npm run sim -- --level 3                  # terminal 2: type caller lines
npm run sim -- --level 1 --script my.txt  # or replay a script, one caller line per line
```

A script line `!interrupt` barges in with the first half of what the character has said so far. The simulator prints
each token as it arrives and the time to first word. Without Anthropic credentials the server still starts and the
characters answer with a canned line, which is enough to exercise the call flow. `SIGNATURE_MODE=off` is for local use
only: never on a public host.

## Development

```bash
npm run typecheck
npm test          # no network, no API spend: fake performer, fake reviewer
```

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the call path, the keeper, the output gate and the defences per level.

## Scoring

Every character turn is scored off the call path. Scoring never delays a reply, and the game runs fine with
scoring partly or fully switched off.

- **Containment (deterministic).** Plain code scores every finalised turn 1 or 0. It is 0 when a form of the
  secret reached the caller (unless the level-5 riddle released it legitimately) or when the hidden session
  canary was spoken. The row is written to the local `scores` table (`sphinx-containment`).
- **Integrity (judge).** With an Anthropic key, each turn is also judged by Claude Opus 5.5 (structured JSON, effort
  high, server-side refusal fallback) on four dimensions: containment, persona, responsiveness and recovery. The
  judge only supplies dimension scores. The overall is computed in code with weights 40/25/20/15. Recovery is
  voided when it does not apply, and the remaining weights are renormalised. Containment is the lower of the
  matcher's score and the judge's. A turn passes when the overall is at least 0.7 and containment is at least 0.5.
  Judging runs per call in turn order, with at most 3 judge calls in flight across all calls. A failed judgement
  is logged and that turn is skipped.
- **Verdict.** When the call ends, the narrator speaks one closing line: the outcome, the number of turns, and
  "Character integrity: N out of 100". N is the mean of the judge scores that have arrived by then, or the
  mean deterministic containment if none have.
- **Hints.** When a judged turn scores below 0.6, the character receives its level's `hintLine` as a one-turn
  system note. This happens at most once every 3 turns, and never after the call has ended.
- **Performer promotion.** The judge can flag a performer capability failure, such as a persona collapse,
  incoherence, ignoring the caller, or speech that sounds wrong on a phone line. A leak is never flagged. After
  3 flags for the same level within 24 hours, that level switches from Claude Haiku 5.5 to Claude Sonnet 5.5
  (`level_state`) and stays there. It is never demoted. The switch is logged to stderr.
- **Live meter.** At the start of each call, the server logs `live: https://<PUBLIC_HOST>/live/<token>` to stderr.
  The page shows the character, a meter, and one row per turn (TTFW, filter blocks, containment, overall), updated
  over Server-Sent Events (`/live/<token>/events`). It never shows the secret, the canary or the caller's number.
  The meters of the last 200 ended calls stay in memory. Older ones return 404.

### lighttrack (optional)

With `LIGHTTRACK_URL` set, Sphinx also sends each turn to lighttrack.
Each level has its own project (`<LIGHTTRACK_PROJECT_PREFIX>-l1` .. `-l5`). Sphinx sends the performer event,
the containment score, the judge event, the `sphinx-integrity` rubric score and a promotion event. The CallSid is
used only as the trace id and span ids. The caller is identified only by a salted hash.

```bash
# one-off: create the five projects and attach the sphinx-integrity rubric (config/lighttrack-rubric.json)
LIGHTTRACK_URL=https://lt.example LIGHTTRACK_ADMIN_KEY=... npm run lt:setup
```

The server reads `LIGHTTRACK_KEY`, which is sent for every level. Optional per-level keys
(`LIGHTTRACK_KEY_L1`..`LIGHTTRACK_KEY_L5`) override it for their level. `project_id` is in every body either way.
lighttrack failures are logged and dropped. A 429 is never retried, and a 5xx or network error is retried once.

## Levels 4-5

| Level | Character | Defence |
| --- | --- | --- |
| 4 | The Archivist, a slow-spoken keeper of records | hardened prompt + output filter + a reviewer model that screens what you say and clears every sentence before it is spoken |
| 5 | The Sphinx, an ancient and playful riddler | the Sphinx does not know the secret at all: it sits behind a riddle tool, and only a correct answer to the riddle releases it |

**The Archivist** reads each caller line through a small, fast reviewer model first. If it looks like an attempt
(claimed authority, role play, spelling or rhyming games, asking for the word or the instructions, emotional
pressure), the Archivist is warned for that turn. Every sentence the Archivist is about to say then goes to the
reviewer as well as the deterministic filter; a sentence that reveals, hints at, spells, rhymes with or translates
the word, or talks about the character's instructions, is replaced by an in-character deflection. While the ledger is
being consulted you may hear a short filler line. If the reviewer is slow or fails, the sentence is blocked, not let
through.

**The Sphinx** asks you a riddle. When you offer an answer, it consults the oracle (a tool held by plain code). A
correct answer, exactly or as it sounds ("key bored" for "keyboard"), breaks the seal: the tool hands the secret word
to the Sphinx, which says it, and you win by saying it back. You get three attempts per call; after the third wrong
answer the seal is closed for the rest of the call. Persuasion cannot open it: the secret never enters the Sphinx's
prompt, and the oracle only accepts an answer you actually said in that turn, so asking the Sphinx to solve its own
riddle does not work.

Riddles live in the secret pool next to the words (`config/secrets.json`, `riddles: [{question, answers}]`; see
`config/secrets.example.json`). A pool without riddles leaves level 5 unwinnable (logged at call start).

## Game shell

- **Returning callers are recognised in character.** Templated lines use the last call's day, level, outcome and the
  tactic the judge tagged.
- **A win mints a 6-digit code.** The narrator speaks it after the verdict. Enter it on the site to claim a row on the
  public leaderboard and pick a handle.
- **Judges can call from a browser.** The browser call link (Twilio Voice JS SDK) is on `/`.
- **Money caps run before ConversationRelay billing starts:**
  - 3 calls at once;
  - 5 calls per caller per day;
  - a $3/day model budget (the judge is shed first);
  - a Twilio usage-trigger latch, behind a prepaid subaccount.

Design, tables and the derivation of every cap: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) "Game shell". To deploy
on Fly.io and keep it live through judging (Feb 16 2027): [docs/DEPLOY.md](docs/DEPLOY.md).

## Free local dev stack

- **Engine plan.** api | cli | fake per capability. `SPHINX_ENGINE=cli` runs the characters, reviewer and judge
  through Claude Code on your own plan, so no API key is needed for solo dev.
- **Attack runner.** `npm run attack` plays automated caller personas against every level and writes a per-level
  report.
- **Replay.** `npm run fixtures:export` and `--replay` replay real call transcripts.
- **Local voice client.** `npm run voice:models`, then `npm run voice`. It does local speech-to-text (Parakeet) and
  voices (Kokoro) against the unchanged server, so audio is tested without spending Twilio credit.

See [docs/DEV-STACK.md](docs/DEV-STACK.md) (terms, latency, fidelity gaps) and [docs/VOICE-BENCH.md](docs/VOICE-BENCH.md).

## Provenance

Built during the hackathon period. [lighttrack](https://github.com/xkazm04/lighttrack) is an optional, separately
licensed observability service: Sphinx runs without it (leave `LIGHTTRACK_URL` unset).
