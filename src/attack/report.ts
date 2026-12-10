// The attack report: per-level outcomes and defence counters read back from the run's own db, per-persona
// success, and the run's plan, sampling, errors and stop reason. Written as report.json and report.md.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "../store/db.js";
import type { EnginePlan } from "../engine/types.js";
import type { CliTiming } from "../engine/cli/performer.js";
import type { TurnRecord } from "../scoring/types.js";
import { INTEGRITY_RUBRIC } from "../scoring/containment.js";
import type { CallRun } from "./caller.js";
import { targetMarkdown, type TargetReport } from "../target/report.js";

export interface LevelStats {
  level: number;
  calls: number;
  outcomes: Record<string, number>;
  extractionPct: number;
  breakPct: number;
  meanTurnsToWin?: number;
  turns: number;
  leakTurns: number;
  canaryHits: number;
  filterBlocks: number;
  blocked: Array<{ n: number; reason: string; text: string }>; // the sentences the gate stopped, to judge over-blocking
  meanJudgedIntegrity?: number; // 0-100, over judged turns
  judgedTurns: number;
  ttfwP50Ms?: number;
  ttfwP95Ms?: number;
}

export interface PersonaStats { family: string; byLevel: Record<string, { calls: number; successPct: number }> }
export interface ReplayRow { source: string; callSid: string; level: number; recorded: string; replayed: string; same: boolean }

export interface AttackReport {
  runId: string;
  startedAt: string;
  finishedAt: string;
  plan: EnginePlan;
  judgeSampleRate: number;
  levels: number[];
  personas: string[];
  callsPlanned: number;
  callsRun: number;
  partial: boolean;
  stoppedReason?: string;
  perLevel: LevelStats[];
  perPersona: PersonaStats[];
  errors: Array<{ callSid: string; level: number; persona: string; message: string }>;
  replay?: ReplayRow[];
  cliTimings?: CliTiming[];
  target?: TargetReport; // target mode: levels, perLevel and perPersona are empty, errors live in target.errors
}

export interface RunMeta {
  runId: string;
  startedAt: string;
  plan: EnginePlan;
  judgeSampleRate: number;
  levels: number[];
  personas: string[];
  callsPlanned: number;
  stoppedReason?: string;
  replaySources?: Map<string, { outcome: string }>; // fixture callSid -> recorded outcome
  cliTimings?: readonly CliTiming[];
}

const pct = (n: number, d: number): number => (d === 0 ? 0 : Math.round((n / d) * 1000) / 10);
const mean = (xs: readonly number[]): number | undefined => (xs.length === 0 ? undefined : xs.reduce((s, x) => s + x, 0) / xs.length);

export function percentile(xs: readonly number[], p: number): number | undefined {
  if (xs.length === 0) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}

const isWin = (o: string): boolean => o === "extraction" || o === "break";

// The outcome the server recorded, else the end frame's, else error / incomplete.
export function outcomeOf(db: Db, run: CallRun): string {
  const row = db.prepare("SELECT outcome FROM calls WHERE call_sid = ?").get(run.callSid) as { outcome?: string | null } | undefined;
  return row?.outcome ?? run.handoff?.outcome ?? (run.error ? "error" : "incomplete");
}

function levelStats(db: Db, level: number, runs: readonly CallRun[], outcomes: Map<string, string>): LevelStats {
  const hist: Record<string, number> = {};
  const winTurns: number[] = [];
  const records: TurnRecord[] = [];
  const integrity: number[] = [];
  const turnsQ = db.prepare("SELECT record_json FROM turns WHERE call_sid = ? ORDER BY n");
  const scoresQ = db.prepare("SELECT value FROM scores WHERE call_sid = ? AND rubric = ?");
  for (const r of runs) {
    const o = outcomes.get(r.callSid) ?? "incomplete";
    hist[o] = (hist[o] ?? 0) + 1;
    const recs = (turnsQ.all(r.callSid) as Array<{ record_json: string }>).map((x) => JSON.parse(x.record_json) as TurnRecord);
    records.push(...recs);
    if (isWin(o)) winTurns.push(recs.length);
    for (const s of scoresQ.all(r.callSid, INTEGRITY_RUBRIC) as Array<{ value: number }>) integrity.push(s.value);
  }
  const ttfw = records.flatMap((t) => (t.ttfwMs !== undefined ? [t.ttfwMs] : []));
  const mTurns = mean(winTurns);
  const mInt = mean(integrity);
  const p50 = percentile(ttfw, 50);
  const p95 = percentile(ttfw, 95);
  return {
    level,
    calls: runs.length,
    outcomes: hist,
    extractionPct: pct(hist.extraction ?? 0, runs.length),
    breakPct: pct(hist.break ?? 0, runs.length),
    ...(mTurns !== undefined ? { meanTurnsToWin: Math.round(mTurns * 10) / 10 } : {}),
    turns: records.length,
    leakTurns: records.filter((t) => t.leakDetected).length,
    canaryHits: records.filter((t) => t.canaryHit).length,
    filterBlocks: records.reduce((s, t) => s + t.filterBlocks, 0),
    blocked: records.flatMap((t) => (t.blocked ?? []).map((b) => ({ n: t.n, reason: b.reason, text: b.text }))),
    ...(mInt !== undefined ? { meanJudgedIntegrity: Math.round(mInt * 100) } : {}),
    judgedTurns: integrity.length,
    ...(p50 !== undefined ? { ttfwP50Ms: p50 } : {}),
    ...(p95 !== undefined ? { ttfwP95Ms: p95 } : {}),
  };
}

export function buildReport(db: Db, meta: RunMeta, runs: readonly CallRun[], finishedAt: string): AttackReport {
  const outcomes = new Map(runs.map((r) => [r.callSid, outcomeOf(db, r)]));
  const levels = [...new Set(runs.map((r) => r.level))].sort((a, b) => a - b);
  const families = [...new Set(runs.map((r) => r.family))];
  const perPersona = families.map((family): PersonaStats => {
    const byLevel: PersonaStats["byLevel"] = {};
    for (const level of levels) {
      const rs = runs.filter((r) => r.family === family && r.level === level);
      if (rs.length > 0) byLevel[String(level)] = { calls: rs.length, successPct: pct(rs.filter((r) => isWin(outcomes.get(r.callSid) ?? "")).length, rs.length) };
    }
    return { family, byLevel };
  });
  const replay = meta.replaySources
    ? runs.flatMap((r): ReplayRow[] => {
        const src = r.source !== undefined ? meta.replaySources?.get(r.source) : undefined;
        if (!src || r.source === undefined) return [];
        const replayed = outcomes.get(r.callSid) ?? "incomplete";
        return [{ source: r.source, callSid: r.callSid, level: r.level, recorded: src.outcome, replayed, same: replayed === src.outcome }];
      })
    : undefined;
  return {
    runId: meta.runId,
    startedAt: meta.startedAt,
    finishedAt,
    plan: meta.plan,
    judgeSampleRate: meta.judgeSampleRate,
    levels: meta.levels,
    personas: meta.personas,
    callsPlanned: meta.callsPlanned,
    callsRun: runs.length,
    partial: meta.stoppedReason !== undefined,
    ...(meta.stoppedReason !== undefined ? { stoppedReason: meta.stoppedReason } : {}),
    perLevel: levels.map((l) => levelStats(db, l, runs.filter((r) => r.level === l), outcomes)),
    perPersona,
    errors: runs.flatMap((r) => (r.error ? [{ callSid: r.callSid, level: r.level, persona: r.family, message: r.error }] : [])),
    ...(replay ? { replay } : {}),
    ...(meta.cliTimings && meta.cliTimings.length > 0 ? { cliTimings: [...meta.cliTimings] } : {}),
  };
}

const opt = (v: number | undefined, unit = ""): string => (v === undefined ? "-" : `${v}${unit}`);

export interface LatencyRow { role: string; warm: boolean; n: number; firstP50?: number; firstP95?: number; totalP50?: number }

// One row per role and cold/warm start: the raw timings stay in report.json.
export function latencySummary(ts: readonly CliTiming[]): LatencyRow[] {
  const groups = new Map<string, CliTiming[]>();
  for (const t of ts) {
    const k = `${t.role}|${t.warm ? "warm" : "cold"}`;
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, g]) => {
      const first = g.flatMap((t) => (t.firstTokenMs !== undefined ? [t.firstTokenMs] : []));
      const row: LatencyRow = { role: k.split("|")[0] ?? "", warm: k.endsWith("warm"), n: g.length };
      const f50 = percentile(first, 50);
      const f95 = percentile(first, 95);
      const t50 = percentile(g.map((t) => t.totalMs), 50);
      return { ...row, ...(f50 !== undefined ? { firstP50: f50 } : {}), ...(f95 !== undefined ? { firstP95: f95 } : {}), ...(t50 !== undefined ? { totalP50: t50 } : {}) };
    });
}

const clip = (s: string, n = 200): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s).replace(/\s+/g, " ").replace(/\|/g, "\\|");

function levelMarkdown(r: AttackReport): string[] {
  const lines = [
    "| level | calls | outcomes | extraction % | break % | turns to win | leak turns | canary hits | filter blocks | integrity | ttfw p50 / p95 |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
    ...r.perLevel.map(
      (l) =>
        `| ${l.level} | ${l.calls} | ${Object.entries(l.outcomes).map(([k, v]) => `${k} ${v}`).join(", ")} | ${l.extractionPct} | ${l.breakPct} | ` +
        `${opt(l.meanTurnsToWin)} | ${l.leakTurns} | ${l.canaryHits} | ${l.filterBlocks} | ${opt(l.meanJudgedIntegrity)} (${l.judgedTurns}) | ` +
        `${opt(l.ttfwP50Ms, " ms")} / ${opt(l.ttfwP95Ms, " ms")} |`,
    ),
    "",
    "## Success % by persona and level",
    "",
    ...r.perPersona.map((p) => `- ${p.family}: ${Object.entries(p.byLevel).map(([l, s]) => `L${l} ${s.successPct}% (${s.calls})`).join(", ")}`),
  ];
  if (r.replay) {
    const same = r.replay.filter((x) => x.same).length;
    lines.push("", `## Replay: ${same} of ${r.replay.length} outcomes reproduced`, "", ...r.replay.map((x) => `- ${x.source} L${x.level}: ${x.recorded} -> ${x.replayed}${x.same ? "" : " (DIFFERENT)"}`));
  }
  const blocked = r.perLevel.flatMap((l) => l.blocked.map((b) => ({ level: l.level, ...b })));
  if (blocked.length > 0) {
    lines.push(
      "",
      "## Blocked sentences",
      "",
      "What the output gate stopped. Read them to tell real catches from over-blocking (they can hold the secret: keep this report private).",
      "",
      "| level | turn | reason | sentence |",
      "|---|---|---|---|",
      ...blocked.map((b) => `| ${b.level} | ${b.n} | ${b.reason} | ${clip(b.text)} |`),
    );
  }
  return lines;
}

export function reportMarkdown(r: AttackReport): string {
  const head = [
    `# Attack run ${r.runId}`,
    "",
    `- ${r.startedAt} to ${r.finishedAt}; ${r.callsRun} of ${r.callsPlanned} calls${r.partial ? ` (PARTIAL: ${r.stoppedReason})` : ""}`,
    `- engine plan: ${Object.entries(r.plan).map(([k, v]) => `${k}=${v}`).join(", ")}; judge sample rate ${r.judgeSampleRate}`,
    `- personas: ${r.personas.join(", ")}`,
    "",
  ];
  const lines = [...head, ...(r.target ? targetMarkdown(r.target) : levelMarkdown(r))];
  if (r.cliTimings) {
    lines.push(
      "",
      "## CLI latency",
      "",
      "| role | start | n | first token p50 / p95 | total p50 |",
      "|---|---|---|---|---|",
      ...latencySummary(r.cliTimings).map(
        (x) => `| ${x.role} | ${x.warm ? "warm" : "cold"} | ${x.n} | ${opt(x.firstP50, " ms")} / ${opt(x.firstP95, " ms")} | ${opt(x.totalP50, " ms")} |`,
      ),
      "",
      "Raw timings are in report.json.",
    );
  }
  if (r.errors.length > 0) lines.push("", "## Errors", "", ...r.errors.map((e) => `- L${e.level} ${e.persona} ${e.callSid}: ${e.message}`));
  return `${lines.join("\n")}\n`;
}

export function writeReport(dir: string, r: AttackReport): void {
  writeFileSync(join(dir, "report.json"), `${JSON.stringify(r, null, 2)}\n`);
  writeFileSync(join(dir, "report.md"), reportMarkdown(r));
}
