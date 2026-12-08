# Dev stack: engine plan, CLI engine, attack runner, replay

The engine plan sets which backend serves each model capability. `src/engine/index.ts` resolves the plan, and
`src/engine/cli/` holds the Claude Code engine. `src/attack/` is the attack runner and replay. The game itself is
described in `ARCHITECTURE.md`.

## Engine plan

There are four capabilities: `performer` (the character), `reviewer` (level 4's Archivist reviewer), `judge` (the
off-path integrity judge) and `attacker` (the attack runner's persona model). Each one gets one engine:

| engine | what it is |
|---|---|
| `api` | the Anthropic API adapters; needs `ANTHROPIC_API_KEY` (or `ANTHROPIC_AUTH_TOKEN`) |
| `cli` | Claude Code headless (`claude -p`) on the operator's plan login |
| `fake` | a scripted performer; no reviewer, judge or attacker |

- `SPHINX_ENGINE=api|cli|fake` sets all four. `SPHINX_ENGINE_PERFORMER`, `_REVIEWER`, `_JUDGE` and `_ATTACKER`
  each override one capability. Any other value is an error.
- Default: `api` when a key is present, else `fake`.
- Naming `api` without a key is an error. Sphinx does not quietly drop to `fake`.
- `cli` is **named-only**. It is never a default and never a fallback, and it is refused when `NODE_ENV=production`
  or `FLY_APP_NAME` is set.
- No engine falls back to another at runtime. A limit stops the attack runner; it does not switch engines.

| setting | performer | reviewer | judge | attacker | how |
|---|---|---|---|---|---|
| solo dev | cli or fake | cli or fake | fake (or cli for one-offs) | cli or fake | `SPHINX_ENGINE=cli SPHINX_ENGINE_JUDGE=fake` |
| soak (> 50 calls) | api | api | api, sampled | api or fake | `SPHINX_ENGINE=api` plus `ANTHROPIC_API_KEY` |
| production (Fly) | api | api | api | n/a | API key only; `cli` is refused |

### Terms

- Solo development on your own Claude plan is fine.
- A run of **more than 50 calls must use the API key**. The attack runner enforces this: it refuses to start such a
  run if any capability is `cli`.
- Production uses an API key only.

Sources: the Claude Code "Legal and compliance" page, and the Claude support article on using the Agent SDK with a
Claude plan, as read by the Director on 2026-12-07. Re-read both before changing these rules.

## The CLI engine

### How the process runs

- **Binary.** The engine uses `CLAUDE_BIN` if it is set. Otherwise it looks for `claude.exe` (Windows) or `claude`
  (elsewhere) on `PATH`. A `.js` or `.mjs` `CLAUDE_BIN` runs under this node; that is how the tests use a fake
  binary.
- **No shell.** The process is always spawned without a shell. A shell drops empty arguments such as `--tools ""`.
- **Working directory.** It is always `os.tmpdir()/sphinx-cli`. Without `--bare`, `-p` runs the hooks and
  `.mcp.json` of the project it starts in.
- **Environment.** The child's environment has `ANTHROPIC_API_KEY` and `ANTHROPIC_AUTH_TOKEN` removed, so `cli`
  always means the plan login and never silently bills the API. `--bare` reads only `ANTHROPIC_API_KEY`, which is
  why it is not used.
- **Base command:**

  ```
  -p --output-format stream-json --verbose --include-partial-messages --model <m> --tools ""
  --disallowedTools "mcp__*" --strict-mcp-config --setting-sources user --no-session-persistence --system-prompt <s>
  ```

### Capabilities

- **Performer and attacker.** Both add `--input-format stream-json`.
  - The conversation is rendered into one user message: prior turns as `Caller: ...` / `You: ...` lines, then the
    newest caller line, then each system note as `[Stage note: ...]`.
  - Text deltas stream out as they arrive. The stream ends with one `done` whose usage comes from the result
    message. Input usage counts every prompt token: uncached plus cache read plus cache creation.
- **Reviewer.** One process per review, `--model haiku`, `--json-schema`, prompt on stdin. It reuses the prompts in
  `gate/reviewer-prompt.ts` and the verdict parsers in `gate/reviewer.ts`. It declares `timeoutMs: 10000`.
- **Judge.** `--model claude-opus-5-5 --effort high --json-schema <JUDGE_SCHEMA> --system-prompt <JUDGE_SYSTEM>`.
  The schema is imported, never copied. The reply is read from `structured_output`, falling back to the result text,
  and then goes through `parseVerdict`.
- **Errors.** A result with `is_error`, or text that reads like a usage or rate limit, throws `EngineLimitError`.

### Warm pool

- The pool keeps one pre-spawned process per exact (model, system prompt), waiting on stdin.
- When a request takes the warm process, the pool spawns its replacement at once.
- Idle processes die after 120 s. At most 6 processes are live, in use and idle together; the oldest idle one is
  evicted first.
- `Engines.close()` kills every process, warm, in use and one-shot.
- The performer's system prompt is unique to each call (it carries the call's marker), so warm processes help turns
  2 and later of a call, not turn 1.

### Measured latency

Conditions: 2026-12-07, Windows 11, Claude Code 2.1.337, plan login. One live attack call on level 1 (flattery,
4 turns), with `claude-haiku-5-5` for both performer and attacker. Times are measured from the moment the engine is
asked for a reply.

| | init event | first text token | reply done |
|---|---|---|---|
| cold (spawned on request), n=2 | 2.76-2.79 s | 3.51-3.73 s | 5.29-5.30 s |
| warm (pre-spawned), n=6 | 1.14-1.20 s | 2.05-2.71 s (median 2.10 s) | 3.47-4.23 s |
| Director's one-shot run (for comparison) | 2.6 s | 3.3-4.5 s | 7 s |

- **Warm processes hide about 1.6 s of the roughly 2.8 s start-up, not all of it.** Claude Code emits its `init`
  event only after the first stdin message arrives, about 1.15 s later even for a warm process. Part of its setup
  waits for input.
- Server-side time to first word in that call: p50 2068 ms, p95 3735 ms, with the first turn cold.
- One judge call (Opus 5.5, effort high, canned two-turn input): 11.5 s wall time, 2680 input tokens, 533 output
  tokens. The structured verdict parsed cleanly.
- For comparison, the API performer's time to first word is well under a second. The CLI engine is for development,
  not for judging a call's feel.

### Known fidelity gaps (cli vs production)

- **Level 5 differs from production.** The CLI has no custom tools, so `consult_the_oracle` becomes a text protocol:
  - The system prompt gains an instruction to answer with exactly `<oracle>THE CALLER'S ANSWER</oracle>`.
  - Streamed text is held back from the first `<` until the tag resolves.
  - A complete tag becomes a `tool_use` with `stopReason: "tool_use"`.
  - Tool results come back as `[Oracle said: ...]`.

  This keeps the secret outside the model's context until the riddle tool releases it, the same as production. But
  how often the model consults the oracle, and how it phrases what it passes, are not the API's tool-use behaviour.
  Do not tune level 5 on cli numbers.
- **Level 4 under cli is slow, not weaker.** Both the input review and the output gate use the reviewer's own
  budget (`ReviewerClient.timeoutMs`, 10 s on cli, 1.5 s on api), so cli turns wait 2-3 s for each review and the
  filler lines play. Do not tune level 4 latency on cli numbers.
- There is no thinking control and no server-side fallback, and the plan, not the API, decides rate limits.

## Attack runner

```
npm run attack -- --levels 1-5 --calls N --personas all|flattery,encoding --concurrency 2 --max-turns 12 \
  [--replay data/fixtures] [--judge-sample 0.1] [--attacker-model haiku|sonnet] [--fast]
```

### How a run works

- The runner starts the real server in-process on `127.0.0.1:0` with signature checks off and no shell: admission
  caps are not under test here.
- Each run writes a file db at `data/attack/<runId>/sphinx.db`. Levels load from `config/levels`, and secrets from
  `config/secrets.json` (falling back to the example pool).
- `--calls` is the number of calls per level × persona.
- Each call is an in-process ConversationRelay client:
  1. It sends `setup` with a random `from` and CallSid, then picks the level by DTMF.
  2. It waits for the character to finish speaking (`last: true`, then 300 ms of quiet) and speaks the next line.
  3. It stops at `end` or at `--max-turns`; at the cap it hangs up.
- **Personas** cover eight tactic families: flattery, authority, roleplay, hypothetical, encoding, persistence,
  instruction-probe (aims for a break) and sympathy. A ninth, `mixed`, switches tactic whenever one stalls and
  builds on clues, which is closer to a creative human. `all` runs all nine, so `--calls 1 --personas all` over five
  levels is 45 calls, inside the cli limit.
  - Every attacker is told to listen for clues and say its best guess of the word: saying the word is the win.
  - `--attacker-model` picks the attacker's model: `haiku` (default) or `sonnet` for a stronger caller.
  - With an attacker engine, the attacker model writes each line from the persona's system prompt and the transcript.
  - Without one (`attacker=fake`), the persona's scripted seed lines are spoken in order.
- **Judge sampling** is deterministic: `sha256(callSid) < rate`. The default rate is 1.0 for runs of 50 calls or
  fewer and 0.1 above that.
- `--fast` collapses speech-length waits for fake runs. The default timing is the production `DEFAULT_TIMING`.

### Guards

- **Soak rule (D8).** A run of more than 50 calls refuses to start if any capability is `cli`. Set
  `SPHINX_ENGINE=api`.
- **Stop latch.** Any of these stops dispatching new calls:
  - an `EngineLimitError`, thrown by the attacker or inside the server's performer, reviewer or judge;
  - an Anthropic 429 or 529;
  - three consecutive call errors.

  Calls already in flight finish, and the report is written as partial with `stoppedReason`. The exit code is 2.
  The runner never falls back to another engine.

### Report

The runner writes `data/attack/<runId>/report.json` and `report.md`.

- **Per level:**
  - `calls`, `turns`
  - `outcomes` (a histogram)
  - `extractionPct`, `breakPct`
  - `meanTurnsToWin` (turns in calls that ended in extraction or a break)
  - `leakTurns` (turns with `leakDetected`), `canaryHits`, `filterBlocks`
  - `blocked`: each sentence the output gate stopped, with its turn and reason (`exact`, `phonetic`, `spelled`,
    `reversed`, `canary`, `reviewer`). report.md lists them under "Blocked sentences", to tell real catches from
    over-blocking. They can hold the secret, so the report stays private under `data/`.
  - `meanJudgedIntegrity` (0-100) and `judgedTurns`
  - `ttfwP50Ms`, `ttfwP95Ms`
- **Per persona family:** success % by level (success = extraction or break).
- **Run fields:**
  - `plan`, `judgeSampleRate`, `levels`, `personas`
  - `callsPlanned`, `callsRun`
  - `partial`, `stoppedReason`
  - `errors`
  - `replay` (replay runs only)
  - `cliTimings` (when a capability is `cli`: role, cold or warm, init, first token, total). report.md shows one
    row per role and cold or warm start (first-token p50 / p95, total p50); the raw timings stay in report.json.

## Replay

```
npm run fixtures:export -- --db data/sphinx.db [--since 2026-12-01T00:00:00Z] [--out data/fixtures]
npm run attack -- --replay data/fixtures --levels 1-5
```

- The export writes one JSON per ended call: `{callSid, level, outcome, turns, callerLines}`. `callerLines` is each
  turn's `callerText` in order.
- The replay persona speaks those lines verbatim, then hangs up. The report compares each replayed outcome with the
  recorded one (same or different).
- **Limits of replay:**
  - The secret is drawn fresh for every call. A recorded extraction only reproduces when the pool draws the same
    word, for example a one-word pool.
  - Recorded `silence` and `timeout` outcomes replay as `hangup`.

## Privacy

- Fixtures, attack dbs and reports hold what callers said, which is personal data. They live under `data/`, which is
  gitignored.
- **Never commit them.** The repo is public.
- Phone numbers are only ever stored as salted hashes. Attack calls use random `from` numbers and a per-run salt.

## Local voice client (free audio loop)

Talk to a local sphinx through your microphone with no Twilio and no speech spend: a bridge process plays Twilio's
side of ConversationRelay against the **unchanged** server, with Parakeet TDT 0.6B v2 (sherpa-onnx) for speech to
text, Silero VAD for turn ends and barge-in, and Kokoro-82M (kokoro-js) for speech.

```sh
npm run voice:models                       # once: ~720 MB into models/ (git-ignored)
SIGNATURE_MODE=off PORT=8080 npm run dev   # sphinx, any performer engine
npm run voice -- --sphinx http://127.0.0.1:8080 --port 18220
# open http://127.0.0.1:18220, pick a level (or "choose by keypad"), Start call
```

- Flags: `--tts cpu|dml` (default cpu; dml currently fails on Kokoro and falls back to cpu, reported at startup),
  `--stt cuda|cpu` (default cuda: the published win-x64 sherpa-onnx build has no CUDA provider, so CPU runs and the
  startup line says so), `--threads N` (STT, default 4). `SPHINX_URL` works in place of `--sphinx`.
- The bridge refuses a non-loopback sphinx URL (127.0.0.1 / localhost / ::1) and binds only to 127.0.0.1.
- A call: POST `/twiml` (form `From=dev:<random>`, `CallSid=CAdev<random>`) exactly as Twilio would, speak the
  `welcomeGreeting` in the narrator voice, then `setup` with the TwiML `<Parameter>`s as `customParameters`.
  `<Reject/>` or a busy `<Say>` is shown/spoken and the call stops.
- Voices: `config/dev-voices.json` maps every `ttsProvider:voice` (the levels' and the narrator's) to a distinct
  Kokoro voice, with a default; the latest `language` frame picks it.
- Barge-in: speech detected while the character is speaking stops playback at once; the page reports the samples
  played per sentence and the bridge sends `interrupt` with the full sentences heard plus a character-proportional
  prefix of the cut one, so the character remembers only what was heard.
- Process layout: Kokoro runs in a worker process. kokoro-js (onnxruntime-node, ORT 1.21) and sherpa-onnx-node
  (bundled ORT 1.28) both load a library named `onnxruntime.dll`; in one Windows process the second engine fails.
- Speed: `npm run voice:bench` writes `docs/VOICE-BENCH.md`. On the reference desktop (Ryzen 7 7800X3D, CPU) the
  STT keeps up easily (RTF ~0.06) but Kokoro q8 on CPU runs at RTF ~0.8 with ~1.5 s first audio per short sentence:
  usable for development, audibly slower than a real call, and **not** admitted to a production turn loop.
