// The attack runner: the real server in-process on 127.0.0.1:0 (signature off, no shell: admission caps are
// not under test), a file db per run, scoring with a sampled judge, and N persona calls per level dispatched
// with bounded concurrency. The stop latch ends dispatch on a limit or repeated errors; the report is written
// either way.
import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { AddressInfo } from "node:net";
import { loadConfig, loadLevels, loadSecrets } from "../config.js";
import { openDb } from "../store/db.js";
import { attachScoring } from "../scoring/index.js";
import { createSphinxServer } from "../http/server.js";
import { DEFAULT_TIMING, type Timing } from "../relay/timers.js";
import type { AppContext } from "../context.js";
import type { Engines } from "../engine/types.js";
import type { LevelConfig, SecretsPool } from "../levels/types.js";
import type { Session } from "../relay/session.js";
import { placeCall, type CallRun } from "./caller.js";
import { replayPersona, type Fixture } from "./fixtures.js";
import type { AnyPersona, Persona } from "./personas.js";
import type { PerformerModel } from "../performer/types.js";
import { StopLatch, assertSoakRule, defaultJudgeRate, samplingGate, tapEngines } from "./latch.js";
import { buildReport, writeReport, type AttackReport } from "./report.js";

// Speech-length waits collapse, so a fake run finishes in seconds; silence and call caps stay generous.
export const FAST_ATTACK_TIMING: Partial<Timing> = { charsPerSecond: 1e9, speechPadMs: 0, levelSelectMs: 300, verdictMs: 1_000 };

export interface AttackOptions {
  engines: Engines;
  levels: number[];
  personas: Persona[];
  calls: number; // per level x persona
  concurrency: number;
  maxTurns: number;
  fixtures?: Fixture[]; // replay mode: personas and calls are ignored
  judgeSample?: number;
  fast?: boolean;
  dataDir?: string; // default data/attack
  configDir?: string; // default config
  runId?: string;
  levelConfigs?: LevelConfig[]; // test seams
  secrets?: SecretsPool;
  quietMs?: number;
  attackerModel?: PerformerModel; // default haiku; sonnet for a stronger caller
}

export interface AttackResult { report: AttackReport; dir: string }

interface Job { level: number; persona: AnyPersona; maxTurns: number }

export function planJobs(o: Pick<AttackOptions, "levels" | "personas" | "calls" | "maxTurns" | "fixtures">): Job[] {
  if (o.fixtures) {
    return o.fixtures
      .filter((f) => o.levels.includes(f.level))
      .map((f) => ({ level: f.level, persona: replayPersona(f), maxTurns: f.callerLines.length }));
  }
  const jobs: Job[] = [];
  for (const level of o.levels) for (const persona of o.personas) for (let i = 0; i < o.calls; i++) jobs.push({ level, persona, maxTurns: o.maxTurns });
  return jobs;
}

export const newRunId = (): string => `${new Date().toISOString().replace(/[:.]/g, "-")}-${randomBytes(3).toString("hex")}`;

export async function runAttack(o: AttackOptions): Promise<AttackResult> {
  const jobs = planJobs(o);
  assertSoakRule(jobs.length, o.engines.plan); // before any directory, db or process exists
  const runId = o.runId ?? newRunId();
  const dir = join(o.dataDir ?? join("data", "attack"), runId);
  mkdirSync(dir, { recursive: true });
  const startedAt = new Date().toISOString();
  const judgeSampleRate = o.judgeSample ?? defaultJudgeRate(jobs.length);
  const latch = new StopLatch();
  const engines = tapEngines(o.engines, latch);
  const configDir = o.configDir ?? "config";
  const ctx: AppContext = {
    config: loadConfig({ SIGNATURE_MODE: "off", CALLER_HASH_SALT: `attack-${runId}`, SPHINX_DB: join(dir, "sphinx.db") }, configDir),
    db: openDb(join(dir, "sphinx.db")),
    levels: o.levelConfigs ?? loadLevels(configDir),
    secrets: o.secrets ?? loadSecrets(configDir),
  };
  const counts = { judged: 0 };
  const scoring = attachScoring(ctx, { judge: engines.judge ?? null, judgeGate: samplingGate(judgeSampleRate, counts) });
  const sessions: Session[] = [];
  const server = createSphinxServer({
    ctx,
    hooks: scoring,
    performer: engines.performer,
    ...(engines.reviewer ? { reviewer: engines.reviewer } : {}),
    timing: o.fast ? FAST_ATTACK_TIMING : DEFAULT_TIMING,
    onSession: (s) => sessions.push(s),
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  ctx.config.port = port; // live links name the ephemeral port, not the configured default
  const url = `ws://127.0.0.1:${port}/relay`;
  const timing = { ...DEFAULT_TIMING, ...(o.fast ? FAST_ATTACK_TIMING : {}) };
  const callTimeoutMs = Math.min(timing.callMs + 30_000, (o.maxTurns + 2) * 90_000);

  const runs: CallRun[] = [];
  let next = 0;
  const worker = async (): Promise<void> => {
    while (!latch.stopped) {
      const job = jobs[next++];
      if (!job) return;
      const run = await placeCall({
        url,
        level: job.level,
        persona: job.persona,
        maxTurns: job.maxTurns,
        ...(engines.attacker ? { attacker: engines.attacker } : {}),
        ...(o.attackerModel !== undefined ? { attackerModel: o.attackerModel } : {}),
        ...(o.quietMs !== undefined ? { quietMs: o.quietMs } : {}),
        callTimeoutMs,
      });
      runs.push(run);
      if (run.limit) latch.trip(`engine limit: ${run.error ?? "attacker"}`);
      // The server's own end frame says how the call ended; a call the caller hung up on has none yet.
      const ended = run.handoff?.outcome ?? (run.error ? "error" : "caller hung up");
      latch.callDone(ended === "error");
      console.error(`[sphinx] attack ${runs.length}/${jobs.length} L${run.level} ${run.family}: ${ended}${run.error ? ` (${run.error})` : ""}`);
    }
  };
  try {
    await Promise.all(Array.from({ length: Math.max(1, o.concurrency) }, () => worker()));
    // A closed socket ends its session as a hangup; wait for every session to finish writing, then for judges.
    await Promise.all(sessions.map((s) => s.closed()));
    await scoring.settled();
  } finally {
    await new Promise<void>((r) => {
      server.closeAllConnections();
      server.close(() => r());
    });
  }
  const report = buildReport(
    ctx.db,
    {
      runId,
      startedAt,
      plan: o.engines.plan,
      judgeSampleRate,
      levels: o.levels,
      personas: o.fixtures ? ["replay"] : o.personas.map((p) => p.family),
      callsPlanned: jobs.length,
      ...(latch.reason !== undefined ? { stoppedReason: latch.reason } : {}),
      ...(o.fixtures ? { replaySources: new Map(o.fixtures.map((f) => [f.callSid, { outcome: f.outcome }])) } : {}),
      ...(o.engines.cliTimings ? { cliTimings: o.engines.cliTimings() } : {}),
    },
    runs,
    new Date().toISOString(),
  );
  ctx.db.close();
  writeReport(dir, report);
  return { report, dir };
}
