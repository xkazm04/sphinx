// Engine plan resolution and construction. "cli" is named-only: chosen explicitly per capability, never a
// fallback, refused in production. Nothing here falls back from one engine to another.
import type Anthropic from "@anthropic-ai/sdk";
import { CAPABILITIES, type Capability, type EngineName, type EnginePlan, type Engines } from "./types.js";
import { createAnthropicPerformer } from "../performer/anthropic.js";
import { FakePerformer } from "../performer/fake.js";
import { createAnthropicReviewer } from "../gate/reviewer.js";
import { createAnthropicJudge } from "../scoring/judge.js";
import { createCliEngine, type CliEngine, type CliOptions } from "./cli/index.js";

export { EngineLimitError, isEngineLimit } from "./cli/errors.js";

const NAMES: readonly EngineName[] = ["api", "cli", "fake"];
export const CLI_REFUSED = "cli engine is named-only: refused in production";
export const FAKE_LINE = "The line is quiet tonight. Nobody is here to talk.";

function engineName(v: string, from: string): EngineName {
  const e = NAMES.find((n) => n === v.trim().toLowerCase());
  if (!e) throw new Error(`${from}=${v}: expected one of ${NAMES.join("|")}`);
  return e;
}

export const isProduction = (env: NodeJS.ProcessEnv): boolean => env.NODE_ENV === "production" || Boolean(env.FLY_APP_NAME);

export function resolveEnginePlan(env: NodeJS.ProcessEnv, hasApiKey: boolean): EnginePlan {
  const all = env.SPHINX_ENGINE?.trim() ? engineName(env.SPHINX_ENGINE, "SPHINX_ENGINE") : hasApiKey ? "api" : "fake";
  const plan = {} as EnginePlan;
  for (const cap of CAPABILITIES) {
    const key = `SPHINX_ENGINE_${cap.toUpperCase()}`;
    const v = env[key]?.trim();
    plan[cap] = v ? engineName(v, key) : all;
  }
  for (const cap of CAPABILITIES) {
    if (plan[cap] === "api" && !hasApiKey) throw new Error(`${cap} engine "api" needs ANTHROPIC_API_KEY (or ANTHROPIC_AUTH_TOKEN)`);
    if (plan[cap] === "cli" && isProduction(env)) throw new Error(`${CLI_REFUSED} (${cap})`);
  }
  return plan;
}

export const usesCli = (plan: EnginePlan): boolean => CAPABILITIES.some((c) => plan[c] === "cli");

export function buildEngines(plan: EnginePlan, anthropic?: Anthropic, cliOptions: Partial<CliOptions> = {}): Engines {
  const api = (cap: Capability): Anthropic => {
    if (!anthropic) throw new Error(`${cap} engine "api" needs an Anthropic client`);
    return anthropic;
  };
  let cli: CliEngine | undefined;
  const cliEngine = (): CliEngine => (cli ??= createCliEngine(cliOptions));

  const performer =
    plan.performer === "api" ? createAnthropicPerformer(api("performer"))
    : plan.performer === "cli" ? cliEngine().performer("performer")
    : new FakePerformer([FAKE_LINE]);
  const reviewer = plan.reviewer === "api" ? createAnthropicReviewer(api("reviewer")) : plan.reviewer === "cli" ? cliEngine().reviewer() : undefined;
  const judge = plan.judge === "api" ? createAnthropicJudge(api("judge")) : plan.judge === "cli" ? cliEngine().judge() : undefined;
  const attacker =
    plan.attacker === "api" ? createAnthropicPerformer(api("attacker")) : plan.attacker === "cli" ? cliEngine().performer("attacker") : undefined;

  return {
    plan,
    performer,
    ...(reviewer ? { reviewer } : {}),
    ...(judge ? { judge } : {}),
    ...(attacker ? { attacker } : {}),
    close: async () => {
      await cli?.close();
    },
    ...(cli ? { cliTimings: () => cliEngine().timings() } : {}),
  };
}
