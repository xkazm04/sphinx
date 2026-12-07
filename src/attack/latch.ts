// Run guards: the soak rule (D8), the stop latch, the deterministic judge sampler, and the taps that let the
// latch see engine limits thrown inside the server's call path. Nothing here falls back to another engine.
import { createHash } from "node:crypto";
import type { EnginePlan, Engines } from "../engine/types.js";
import type { PerformerAdapter } from "../performer/types.js";
import type { ReviewerClient } from "../gate/reviewer.js";
import type { JudgeClient } from "../scoring/judge.js";
import type { JudgeGate } from "../shell/types.js";
import { CAPABILITIES } from "../engine/types.js";
import { isEngineLimit } from "../engine/cli/errors.js";

export const SOAK_LIMIT = 50;
export const MAX_CONSECUTIVE_ERRORS = 3;

export class SoakRuleError extends Error {
  override readonly name = "SoakRuleError";
}

// Runs over 50 calls must use the API key: the plan's terms cover solo development, not soak traffic.
export function assertSoakRule(totalCalls: number, plan: EnginePlan): void {
  const cli = CAPABILITIES.filter((c) => plan[c] === "cli");
  if (totalCalls > SOAK_LIMIT && cli.length > 0) {
    throw new SoakRuleError(
      `a run of ${totalCalls} calls exceeds ${SOAK_LIMIT} with the cli engine on ${cli.join(", ")}: set SPHINX_ENGINE=api (and ANTHROPIC_API_KEY) for soak runs`,
    );
  }
}

export class StopLatch {
  reason: string | undefined;
  private consecutive = 0;

  get stopped(): boolean {
    return this.reason !== undefined;
  }

  trip(reason: string): void {
    this.reason ??= reason;
  }

  onError(e: unknown): void {
    if (isEngineLimit(e)) this.trip(`engine limit: ${e instanceof Error ? e.message : String(e)}`.slice(0, 300));
  }

  callDone(failed: boolean): void {
    this.consecutive = failed ? this.consecutive + 1 : 0;
    if (this.consecutive >= MAX_CONSECUTIVE_ERRORS) this.trip(`${MAX_CONSECUTIVE_ERRORS} consecutive call errors`);
  }
}

// hash(callSid) < rate: the same call is always in or out, whatever order calls finish in.
export function sampled(callSid: string, rate: number): boolean {
  if (rate >= 1) return true;
  if (rate <= 0) return false;
  return createHash("sha256").update(callSid).digest().readUInt32BE(0) / 2 ** 32 < rate;
}

export const defaultJudgeRate = (totalCalls: number): number => (totalCalls <= SOAK_LIMIT ? 1 : 0.1);

export function samplingGate(rate: number, counts: { judged: number }): JudgeGate {
  return {
    allow: (callSid) => sampled(callSid, rate),
    charge: () => void counts.judged++,
  };
}

function tapPerformer(p: PerformerAdapter, latch: StopLatch): PerformerAdapter {
  return {
    async *stream(req, signal) {
      try {
        yield* p.stream(req, signal);
      } catch (e) {
        latch.onError(e);
        throw e;
      }
    },
  };
}

function tapAsync<A extends unknown[], R>(fn: (...a: A) => Promise<R>, latch: StopLatch): (...a: A) => Promise<R> {
  return async (...a) => {
    try {
      return await fn(...a);
    } catch (e) {
      latch.onError(e);
      throw e;
    }
  };
}

function tapReviewer(r: ReviewerClient, latch: StopLatch): ReviewerClient {
  return {
    ...(r.timeoutMs !== undefined ? { timeoutMs: r.timeoutMs } : {}),
    reviewInput: tapAsync(r.reviewInput.bind(r), latch),
    reviewOutput: tapAsync(r.reviewOutput.bind(r), latch),
  };
}

const tapJudge = (j: JudgeClient, latch: StopLatch): JudgeClient => ({ judge: tapAsync(j.judge.bind(j), latch) });

export function tapEngines(e: Engines, latch: StopLatch): Engines {
  return {
    ...e,
    performer: tapPerformer(e.performer, latch),
    ...(e.reviewer ? { reviewer: tapReviewer(e.reviewer, latch) } : {}),
    ...(e.judge ? { judge: tapJudge(e.judge, latch) } : {}),
    ...(e.attacker ? { attacker: tapPerformer(e.attacker, latch) } : {}),
  };
}
