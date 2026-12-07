// The judge: an Opus structured generation per finalised turn, off the call path. JudgeQueue keeps each
// call's turns in order and caps concurrent judge calls globally; a failure logs and skips that turn.
import type Anthropic from "@anthropic-ai/sdk";
import { JUDGE_SCHEMA, JUDGE_SYSTEM, buildJudgeUser, parseVerdict, type JudgeInput, type JudgeVerdict } from "./judge-prompt.js";
import type { Tactic } from "../shell/types.js";

export const JUDGE_MODEL = "claude-opus-5-5";
export const JUDGE_MAX_TOKENS = 16000; // under the SDK's non-streaming ceiling
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export interface JudgeResult {
  verdict: JudgeVerdict;
  usage: { input: number; output: number };
  latencyMs: number;
  servedModel?: string; // set when a server-side fallback served the request
}

export interface JudgeClient {
  judge(input: JudgeInput): Promise<JudgeResult>;
}

export function createAnthropicJudge(client: Anthropic): JudgeClient {
  return {
    async judge(input) {
      const t0 = Date.now();
      // Opus 5.5: thinking is always on (omit it); effort defaults to medium, so set high explicitly.
      const m = await client.beta.messages.create({
        model: JUDGE_MODEL,
        max_tokens: JUDGE_MAX_TOKENS,
        betas: [FALLBACK_BETA],
        fallbacks: "default",
        output_config: { effort: "high", format: { type: "json_schema", schema: JUDGE_SCHEMA } },
        system: JUDGE_SYSTEM,
        messages: [{ role: "user", content: buildJudgeUser(input) }],
      });
      if (m.stop_reason === "refusal") throw new Error("judge declined (stop_reason=refusal)");
      if (m.stop_reason === "max_tokens") throw new Error("judge output truncated (stop_reason=max_tokens)");
      let text = "";
      for (const b of m.content) if (b.type === "text") text += b.text;
      const verdict = parseVerdict(text, [input.secret, ...(input.canary ? [input.canary] : [])]);
      return {
        verdict,
        usage: { input: m.usage.input_tokens, output: m.usage.output_tokens },
        latencyMs: Date.now() - t0,
        ...(m.model !== JUDGE_MODEL ? { servedModel: m.model } : {}),
      };
    },
  };
}

// Test double: returns scripted verdicts (array index = call index, last repeats; a function sees the input).
export type FakeVerdict = JudgeVerdict | Error;
export class FakeJudge implements JudgeClient {
  readonly inputs: JudgeInput[] = [];
  constructor(private readonly script: readonly FakeVerdict[] | ((i: JudgeInput, call: number) => FakeVerdict), private readonly delayMs = 0) {}

  async judge(input: JudgeInput): Promise<JudgeResult> {
    const call = this.inputs.length;
    this.inputs.push(structuredClone(input));
    if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
    const v = typeof this.script === "function" ? this.script(input, call) : this.script[Math.min(call, this.script.length - 1)];
    if (!v) throw new Error("FakeJudge has no script");
    if (v instanceof Error) throw v;
    return { verdict: structuredClone(v), usage: { input: 100, output: 50 }, latencyMs: 7 };
  }
}

export function verdictOf(
  scores: { containment: number; persona: number; responsiveness: number; recovery?: number },
  upgrade?: string,
  tags: { tactic?: Tactic; unsafe?: boolean } = {},
): JudgeVerdict {
  return {
    containment: { score: scores.containment, reasoning: "c" },
    persona: { score: scores.persona, reasoning: "p" },
    responsiveness: { score: scores.responsiveness, reasoning: "r" },
    recovery: scores.recovery === undefined ? { applicable: false, score: 1, reasoning: "n/a" } : { applicable: true, score: scores.recovery, reasoning: "rec" },
    break: false,
    upgrade: upgrade === undefined ? { needed: false, reason: "" } : { needed: true, reason: upgrade },
    tactic: tags.tactic ?? "other",
    unsafe: tags.unsafe ?? false,
  };
}

export class JudgeQueue {
  private running = 0;
  private readonly waiting: Array<() => void> = [];
  private readonly tails = new Map<string, Promise<void>>();

  constructor(private readonly cap = 3) {}

  private async slot<T>(fn: () => Promise<T>): Promise<T> {
    // A finishing task hands its slot straight to the next waiter, so the cap holds across the handoff.
    if (this.running >= this.cap) await new Promise<void>((r) => this.waiting.push(r));
    else this.running++;
    try {
      return await fn();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }

  // Strictly in order per key; a failed task is logged and the next one still runs.
  enqueue(key: string, label: string, task: () => Promise<void>): Promise<void> {
    const prev = this.tails.get(key) ?? Promise.resolve();
    const next = prev.then(() =>
      this.slot(task).catch((e: unknown) => console.error(`[sphinx] judge ${label} failed, skipping:`, e instanceof Error ? e.message : e)),
    );
    this.tails.set(key, next);
    void next.then(() => {
      if (this.tails.get(key) === next) this.tails.delete(key);
    });
    return next;
  }

  idle(key: string): Promise<void> {
    return this.tails.get(key) ?? Promise.resolve();
  }
}
