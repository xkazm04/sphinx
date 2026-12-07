// The integrity judge over the CLI. The schema is imported, never copied, so fields added to JUDGE_SCHEMA
// (tactic, unsafe) flow through unchanged.
import { JUDGE_SCHEMA, JUDGE_SYSTEM, buildJudgeUser, parseVerdict } from "../../scoring/judge-prompt.js";
import { JUDGE_MODEL, type JudgeClient } from "../../scoring/judge.js";
import type { CliOptions } from "./bin.js";
import type { CliProcess } from "./process.js";
import { runOneShot } from "./oneshot.js";

export const CLI_JUDGE_TIMEOUT_MS = 180_000;

export function createCliJudge(opts: CliOptions, live?: Set<CliProcess>): JudgeClient {
  return {
    async judge(input) {
      const out = await runOneShot(
        opts,
        {
          model: JUDGE_MODEL,
          effort: "high",
          system: JUDGE_SYSTEM,
          user: buildJudgeUser(input),
          schema: JUDGE_SCHEMA,
          timeoutMs: CLI_JUDGE_TIMEOUT_MS,
        },
        live,
      );
      const verdict = parseVerdict(JSON.stringify(out.json), [input.secret, ...(input.canary ? [input.canary] : [])]);
      return { verdict, usage: out.result.usage, latencyMs: out.latencyMs };
    },
  };
}
