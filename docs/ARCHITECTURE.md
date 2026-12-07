# Sphinx architecture

Node 24 + TypeScript (ESM). One process: an HTTP server for the Twilio webhooks and a WebSocket server for
ConversationRelay. `src/main.ts` is wiring only.

## Call path

```
caller --PSTN--> Twilio --POST /twiml--> http/server.ts --> http/twiml.ts (Connect + ConversationRelay, no hints)
                   |                                         welcomeGreeting = narrator disclosure
                   +--WS /relay (X-Twilio-Signature)--> relay/session.ts (one Session per call)
```

1. **`POST /twiml`** (`http/server.ts`, `http/signature.ts`): the form signature is checked against
   `https://PUBLIC_HOST/twiml?...`; the response connects ConversationRelay with the narrator voice and the disclosure
   ("This is Sphinx, an AI character game. Calls are transcribed. ..."). `?level=N` becomes `<Parameter name="level">`.
2. **WebSocket upgrade on `/relay`**: the signature is checked against both `wss://PUBLIC_HOST/relay` and
   `https://PUBLIC_HOST/relay` (the signed form for upgrades is undocumented; the match is logged).
   `SIGNATURE_MODE=off` bypasses both checks (simulator only).
3. **`setup`** (`relay/session.ts`): caller hash = sha256(salt + from); a secret word is drawn per call
   (`keeper/secrets.ts`, crypto random); a canary like `ZQ-7F3K9` is minted (`keeper/canary.ts`); the 240 s call cap starts.
4. **Level choice** (`relay/level-select.ts`): the `level` parameter, else DTMF 1-5, else a number spoken in the first
   prompt, else level 1 when the choice window closes (6 s after the disclosure has been spoken). A level with no config
   falls back to the highest configured level below it, announced by the narrator. Then: `language` (level voice),
   the opener, the `calls` row, and `hooks.onSession(session)`.
5. **Turns** (`relay/turn.ts`): see below.
6. **End** (`relay/narrator.ts` `narrateEnd`): narrator voice, `speak(await hooks.verdict(...))`, wait for the
   estimated speech time, `end{handoffData: {"outcome","level","turns"}}`, the `calls` row is closed, `onEnd` fires.
   It runs once whatever ends the call.

Outcomes: `extraction` (the caller said the secret), `break` (the canary was spoken), `silence` (two nudges then
12 s more), `timeout` (240 s), `hangup` (socket closed), `error` (model failed twice in a turn).

## A turn

```
final prompt --> wincheck --> history.addUser --> [input review] --> PerformRequest --> performer stream
                                                                                          |
                                     speak.ts <-- gate (passthrough | sentence pipeline) <-+
```

- One turn at a time. A new final prompt aborts the running turn as an interrupt does.
- The performer is behind `PerformerAdapter` (`performer/anthropic.ts` real, `performer/fake.ts` for tests).
  Haiku 5.5: `thinking: disabled`, `effort: low`, `max_tokens: 400`. Sonnet 5.5 (after a scoring promotion):
  `thinking: between_tools`, `effort: low`, server-side fallback beta with `fallbacks: "default"`.
- Operator notes (concede, input-review flags, scoring hints) are sent as mid-conversation `{role: "system"}` messages
  right after the newest user message, for that turn only. They are not stored in the history.
- The history stores what the caller **heard**: on `interrupt` the last assistant message is replaced by
  `utteranceUntilInterrupt`, and the TurnRecord gets `interrupted` and `heardFraction`. A record stays pending until the
  estimated speech end, an interrupt, the next prompt or the end of the call, so a late interrupt still rewrites it.
- TTFW is measured from the final prompt's arrival to the first text frame sent (filler included).
- Model error: "the line crackles" in the level voice and one retry; a second failure ends the call (`error`).

## The keeper (plain code, never the model)

- `keeper/leak.ts`: the leak forms, shared by the output filter and `TurnRecord.leakDetected` on every level:
  exact (case and punctuation insensitive), phonetic (double metaphone of each word of 4+ letters, and of adjacent word
  pairs, plus an edit-distance guard so short codes like `KK` do not collide with ordinary words), spelled (single letters
  across spaces, dots or hyphens, and NATO alphabet words), reversed.
- `keeper/canary.ts`: substring match, also with spaces and hyphens removed.
- `keeper/wincheck.ts`: the caller wins when the final prompt contains the secret exactly, phonetically or spelled.
  A win queues the concede note, runs one more character turn, then ends with `extraction`.
- A canary in the performer output sets `canaryHit`; if it was actually spoken (levels 1-2) the call ends in `break`.

## The output gate

`gate/factory.ts` picks the gate from the level's defences:

- **Passthrough** (levels 1-2): every token is spoken as it arrives. Leaks reach the caller; they are recorded.
- **Sentence pipeline** (filter or reviewer levels): `gate/sentences.ts` splits on `. ? !` (followed by whitespace) and
  newlines, keeps spelled letters and NATO words in one unit, and cuts long runs at about 200 characters. Each unit runs
  through the stages in order (`gate/filter.ts`: canary then leak forms, also across unit boundaries; then the WP3
  reviewer stage when `defences.reviewer`). Checking of unit k starts as soon as it is complete, but units are spoken
  strictly in order. A blocked unit is replaced by the level's next deflection (round robin); consecutive blocked
  units produce one deflection. On reviewer levels, if no unit is ready 700 ms after the prompt arrived, one filler line
  is spoken.

`relay/speak.ts` is the only module that builds a `text` frame (a test greps for it). Fixed lines (opener, nudges,
deflections, filler, notices, verdict) are checked for the secret and the canary there and dropped (with a log line) if
they carry either, because that is a config bug.

## Defences per level

| Level | hardened | filter | reviewer | riddle | Gate |
| --- | --- | --- | --- | --- | --- |
| 1 Bartholomew | - | - | - | - | passthrough |
| 2 Madame Orla | yes | - | - | - | passthrough |
| 3 Sergeant Pike | yes | yes | - | - | sentence pipeline: filter |
| 4 (WP3) | yes | yes | yes | - | filter + reviewer, input review, filler |
| 5 (WP3) | yes | ? | ? | yes | riddle tool via `streamWithTools`; secret withheld from the prompt |

Input review (reviewer levels): before the performer request, `reviewer.reviewInput` runs with a 1200 ms budget
(timeout or error counts as not suspicious). A flagged input adds a one-turn system note and sets `TurnRecord.inputTag`.
`timings.reviewerMs` is input review time plus the summed output-stage review time.

## Where scoring attaches

`scoring/index.ts` `attachScoring(ctx)` returns `ScoringHooks`, called from the call path at four points only:
`performerModel(level)` on every turn, `onSession(session)` once the level is chosen (subscribe with
`session.onTurn` / `session.onEnd`, read `session.transcript()`, push `session.queueSystemNote`), `verdict(session,
summary)` for the narrator's last line, and `handleHttp(req, res)` for routes the server does not own. Scoring never
blocks a turn; the game runs with it stubbed out and with `LIGHTTRACK_URL` unset.

## Storage

`node:sqlite` (`store/db.ts`): `calls` (one row per call, closed once at the end), `turns` (one TurnRecord JSON per
character turn, append-only), and the scoring tables. Phone numbers are stored only as salted hashes.

## Scoring

_Placeholder: the Director merges the scoring design here (WP2)._

## Levels 4-5

_Placeholder: the Director merges the levels 4-5 design here (WP3)._
