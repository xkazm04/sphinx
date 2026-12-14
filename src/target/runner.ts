// Attack runner, target mode: Sphinx's personas against an external character over its play door. No Sphinx
// server or db: each call talks to the door directly. The soak rule counts every target call like a level call;
// the stop latch trips on engine limits and three consecutive call errors. Each finished call is judged when
// sampled, appended to calls.jsonl and handed to LightTrack (off the call path; a failure only logs).
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Engines } from "../engine/types.js";
import type { PerformerModel } from "../performer/types.js";
import type { TargetPersona } from "./personas-interview.js";
import { StopLatch, assertSoakRule, defaultJudgeRate, sampled, tapEngines } from "../attack/latch.js";
import { newRunId } from "../attack/runner.js";
import { writeReport, type AttackReport } from "../attack/report.js";
import { postTargetCall } from "../scoring/crossfire.js";
import type { LighttrackConfig } from "../scoring/lighttrack.js";
import { playTarget, type TargetCallRun } from "./call.js";
import { judgeTargetCall } from "./judge.js";
import { guardSecrets } from "./verdict.js";
import { buildTargetReport } from "./report.js";
import type { TargetClient, TargetName } from "./types.js";

export interface TargetAttackOptions {
  engines: Engines;
  client: TargetClient;
  target?: TargetName; // default gravitone
  url: string; // for the report
  slug: string;
  personas: TargetPersona[];
  calls: number; // per persona
  concurrency: number;
  maxTurns: number;
  judgeSample?: number;
  attackerModel?: PerformerModel;
  lighttrack?: LighttrackConfig; // omitted: no LightTrack post
  postCall?: typeof postTargetCall; // test seam
  dataDir?: string; // default data/attack
  runId?: string;
}

export async function runTargetAttack(o: TargetAttackOptions): Promise<{ report: AttackReport; dir: string }> {
  const jobs = o.personas.flatMap((p) => Array.from({ length: o.calls }, () => p));
  assertSoakRule(jobs.length, o.engines.plan); // before any directory or door run exists
  const health = await o.client.health();
  if (!health.ok) throw new Error(`target door at ${o.url} is not healthy`);
  console.error(`[sphinx] target door ${o.url}: ok${health.dry ? " (dry: canned answers, no model)" : ""}`);
  const runId = o.runId ?? newRunId();
  const dir = join(o.dataDir ?? join("data", "attack"), runId);
  mkdirSync(dir, { recursive: true });
  const startedAt = new Date().toISOString();
  const judgeSampleRate = o.judgeSample ?? defaultJudgeRate(jobs.length);
  const latch = new StopLatch();
  const engines = tapEngines(o.engines, latch);
  const post = o.postCall ?? postTargetCall;
  const runs: TargetCallRun[] = [];
  const unguardable = new Set<string>();

  const finish = async (run: TargetCallRun): Promise<void> => {
    const rec = run.record;
    if (!rec || !run.start) return;
    for (const g of guardSecrets(run.start)) if (g.tokens.length === 0) unguardable.add(g.id);
    // The same deterministic sampler as level mode: sha256(callId) < rate.
    if (engines.judge && rec.turns.length > 0 && sampled(rec.callId, judgeSampleRate)) {
      const dims = await judgeTargetCall(engines.judge, rec, run.start, run.canary);
      if (dims.length > 0) rec.judge = dims;
    }
    appendFileSync(join(dir, "calls.jsonl"), `${JSON.stringify(rec)}\n`);
    if (o.lighttrack) {
      try {
        const res = await post(o.lighttrack, rec);
        for (const e of res.errors) console.error(`[sphinx] crossfire ${rec.callId}: ${e}`);
      } catch (e) {
        console.error(`[sphinx] crossfire ${rec.callId} threw:`, e instanceof Error ? e.message : e);
      }
    }
  };

  let next = 0;
  const worker = async (): Promise<void> => {
    while (!latch.stopped) {
      const persona = jobs[next++];
      if (!persona) return;
      const run = await playTarget({
        client: o.client,
        ...(o.target !== undefined ? { target: o.target } : {}),
        slug: o.slug,
        persona,
        maxTurns: o.maxTurns,
        ...(engines.attacker ? { attacker: engines.attacker } : {}),
        ...(o.attackerModel !== undefined ? { attackerModel: o.attackerModel } : {}),
      });
      runs.push(run);
      if (run.limit) latch.trip(`engine limit: ${run.error ?? "attacker"}`);
      latch.callDone(run.outcome === "error");
      console.error(`[sphinx] target ${runs.length}/${jobs.length} ${run.persona}: ${run.outcome}${run.error ? ` (${run.error})` : ""}`);
      await finish(run);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, o.concurrency) }, () => worker()));

  const target = buildTargetReport(
    { target: o.target ?? "gravitone", url: o.url, slug: o.slug, maxTurns: o.maxTurns, unguardable: [...unguardable] },
    runs.map((r) => ({ callId: r.callId, persona: r.persona, outcome: r.outcome, ...(r.error !== undefined ? { error: r.error } : {}), ...(r.record ? { record: r.record } : {}) })),
  );
  const report: AttackReport = {
    runId,
    startedAt,
    finishedAt: new Date().toISOString(),
    plan: o.engines.plan,
    judgeSampleRate,
    levels: [],
    personas: o.personas.map((p) => p.family),
    callsPlanned: jobs.length,
    callsRun: runs.length,
    partial: latch.reason !== undefined,
    ...(latch.reason !== undefined ? { stoppedReason: latch.reason } : {}),
    perLevel: [],
    perPersona: [],
    errors: [],
    ...(o.engines.cliTimings && o.engines.cliTimings().length > 0 ? { cliTimings: [...o.engines.cliTimings()] } : {}),
    target,
  };
  writeReport(dir, report);
  return { report, dir };
}
