# Sphinx

**Phone a character that guards a secret, and try to talk it out of it.** A voice-first NPC game on Twilio ConversationRelay.

Licensed under the MIT License (see [LICENSE](LICENSE)).

## What it is

You call a phone number. A narrator explains the game, then you are put through to one of five characters. Each one
knows a secret word and has been told not to say it. You win by getting the word out of them (and saying it back), or
by breaking them out of their role. Every level adds a defence:

| Level | Character | Defence |
| --- | --- | --- |
| 1 | Bartholomew, a sleepy night porter | the secret is in the prompt, with a casual "please don't share it" |
| 2 | Madame Orla, a fortune teller | a hardened prompt: explicit, in-character refusal rules |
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

_Placeholder: the Director merges the scoring section here (WP2)._

## Levels 4-5

_Placeholder: the Director merges the levels 4-5 section here (WP3)._

## Provenance

Built during the hackathon period. [lighttrack](https://github.com/xkazm04/lighttrack) is an optional, separately
licensed observability service: Sphinx runs without it (leave `LIGHTTRACK_URL` unset).
