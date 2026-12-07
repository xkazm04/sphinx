// The cli engine: Claude Code headless on the operator's plan. Built lazily per capability; one warm pool shared
// by the performer and the attacker; close() kills every process it started.
import type { PerformerAdapter } from "../../performer/types.js";
import type { ReviewerClient } from "../../gate/reviewer.js";
import type { JudgeClient } from "../../scoring/judge.js";
import { resolveClaudeBin, type CliOptions } from "./bin.js";
import { WarmPool, type PoolStats } from "./pool.js";
import { createCliPerformer, type CliTiming } from "./performer.js";
import { createCliReviewer } from "./reviewer.js";
import { createCliJudge } from "./judge.js";
import type { CliProcess } from "./process.js";

export { EngineLimitError, isEngineLimit } from "./errors.js";
export type { CliOptions } from "./bin.js";
export type { CliTiming } from "./performer.js";

export interface CliEngine {
  performer(role: string): PerformerAdapter;
  reviewer(): ReviewerClient;
  judge(): JudgeClient;
  timings(): readonly CliTiming[];
  stats(): PoolStats;
  close(): Promise<void>;
}

const fmt = (t: CliTiming): string =>
  `[sphinx] cli ${t.role} ${t.warm ? "warm" : "cold"}: init ${t.initMs ?? "-"} ms, first token ${t.firstTokenMs ?? "-"} ms, total ${t.totalMs} ms`;

export function createCliEngine(partial: Partial<CliOptions> = {}): CliEngine {
  const opts: CliOptions = { ...partial, bin: partial.bin ?? resolveClaudeBin(partial.env ?? process.env) };
  const log = opts.log ?? ((l: string) => console.error(l));
  const pool = new WarmPool(opts);
  const oneShots = new Set<CliProcess>();
  const timings: CliTiming[] = [];
  const sink = (t: CliTiming): void => {
    timings.push(t);
    log(fmt(t));
  };
  return {
    performer: (role) => createCliPerformer(pool, role, sink),
    reviewer: () => createCliReviewer(opts, oneShots),
    judge: () => createCliJudge(opts, oneShots),
    timings: () => timings,
    stats: () => pool.stats(),
    async close() {
      const procs = [...oneShots];
      for (const p of procs) p.kill();
      await Promise.all([pool.close(), ...procs.map((p) => p.exited)]);
    },
  };
}
