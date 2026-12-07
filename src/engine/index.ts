// Engine plan resolution and construction (commit 0 stub: v1 behaviour, api when a key exists else fake).
// WP3 adds the cli engine, per-capability env overrides and the production refusal.
import type Anthropic from "@anthropic-ai/sdk";
import type { EnginePlan, Engines } from "./types.js";
import { createAnthropicPerformer } from "../performer/anthropic.js";
import { FakePerformer } from "../performer/fake.js";
import { createAnthropicReviewer } from "../gate/reviewer.js";
import { createAnthropicJudge } from "../scoring/judge.js";

export function resolveEnginePlan(_env: NodeJS.ProcessEnv, hasApiKey: boolean): EnginePlan {
  const e = hasApiKey ? "api" : "fake";
  return { performer: e, reviewer: e, judge: e, attacker: e };
}

export function buildEngines(plan: EnginePlan, anthropic?: Anthropic): Engines {
  const api = anthropic;
  return {
    plan,
    performer:
      plan.performer === "api" && api
        ? createAnthropicPerformer(api)
        : new FakePerformer(["The line is quiet tonight. Nobody is here to talk."]),
    ...(plan.reviewer === "api" && api ? { reviewer: createAnthropicReviewer(api) } : {}),
    ...(plan.judge === "api" && api ? { judge: createAnthropicJudge(api) } : {}),
    ...(plan.attacker === "api" && api ? { attacker: createAnthropicPerformer(api) } : {}),
    close: async () => {},
  };
}
