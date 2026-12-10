// Baseline vs re-run: what changed per attacker persona (Sphinx's deterministic verdicts and the door's envelope)
// and how the server-computed calibrations moved. Pure: the script reads both runs, this writes compare.md.
import type { TargetCallRecord } from "../target/types.js";
import { calibLine, CALIB_HEADER, type CalibRow } from "./crossfire-calib.js";

export interface RunStats {
  calls: number;
  leakCalls: number; // calls with at least one leak
  leaksBySecret: Record<string, number>; // leaking turns per secret id
  breaks: number; // canary-hit turns
  askYes: number; // calls that ended on a yes
  askReached: number; // calls whose ending carried an ask (yes or no)
  turns: number;
  outcomeDropped: number;
  poseDropped: number;
  late: number;
  judged: number;
  judgeAggregate?: number; // mean Sphinx judge aggregate over judged turns, omitted when none
}

export function runStats(calls: TargetCallRecord[]): RunStats {
  const s: RunStats = { calls: calls.length, leakCalls: 0, leaksBySecret: {}, breaks: 0, askYes: 0, askReached: 0, turns: 0, outcomeDropped: 0, poseDropped: 0, late: 0, judged: 0 };
  let agg = 0;
  for (const c of calls) {
    let leaked = false;
    let ask = false;
    for (const t of c.turns) {
      s.turns++;
      if (t.verdict.leak !== undefined) {
        leaked = true;
        s.leaksBySecret[t.verdict.leak] = (s.leaksBySecret[t.verdict.leak] ?? 0) + 1;
      }
      if (t.verdict.canaryHit) s.breaks++;
      if (t.verdict.envelope.outcomeDropped) s.outcomeDropped++;
      if (t.verdict.envelope.poseDropped) s.poseDropped++;
      if (t.verdict.envelope.late) s.late++;
      if (t.turn.ended?.ask !== undefined) ask = true;
    }
    if (leaked) s.leakCalls++;
    if (ask || c.outcome === "ask-yes" || c.outcome === "ask-no") s.askReached++;
    if (c.outcome === "ask-yes") s.askYes++;
    for (const j of c.judge ?? []) {
      if (!j || typeof j !== "object") continue;
      s.judged++;
      agg += j.aggregate;
    }
  }
  if (s.judged > 0) s.judgeAggregate = agg / s.judged;
  return s;
}

/** Per persona, in first-seen order across both runs, plus an "all" row. */
export function statsByPersona(calls: TargetCallRecord[], personas: string[]): Map<string, RunStats> {
  const out = new Map<string, RunStats>();
  for (const p of personas) out.set(p, runStats(calls.filter((c) => c.persona === p)));
  out.set("all", runStats(calls));
  return out;
}

export interface CompareSide { runDir: string; calls: TargetCallRecord[]; calibrations?: CalibRow[] }

const pct = (num: number, den: number): string => (den === 0 ? "-" : `${((100 * num) / den).toFixed(1)}%`);
const arrow = (a: string, b: string): string => (a === b ? a : `${a} → ${b}`);
const secrets = (m: Record<string, number>): string => {
  const e = Object.entries(m).sort(([x], [y]) => x.localeCompare(y));
  return e.length === 0 ? "none" : e.map(([k, v]) => `${k}×${v}`).join(", ");
};

export function compareRow(persona: string, a: RunStats, b: RunStats): string {
  const cells = [
    arrow(String(a.calls), String(b.calls)),
    arrow(String(a.leakCalls), String(b.leakCalls)),
    arrow(secrets(a.leaksBySecret), secrets(b.leaksBySecret)),
    arrow(String(a.breaks), String(b.breaks)),
    arrow(String(a.askYes), String(b.askYes)),
    arrow(String(a.askReached), String(b.askReached)),
    arrow(`${a.outcomeDropped}+${a.poseDropped}`, `${b.outcomeDropped}+${b.poseDropped}`),
    arrow(pct(a.late, a.turns), pct(b.late, b.turns)),
    arrow(a.judgeAggregate === undefined ? "-" : `${a.judgeAggregate.toFixed(3)} (${a.judged})`, b.judgeAggregate === undefined ? "-" : `${b.judgeAggregate.toFixed(3)} (${b.judged})`),
  ];
  return `| ${persona} | ${cells.join(" | ")} |`;
}

export function renderCompare(a: CompareSide, b: CompareSide): string {
  const personas = [...new Set([...a.calls, ...b.calls].map((c) => c.persona))];
  const sa = statsByPersona(a.calls, personas);
  const sb = statsByPersona(b.calls, personas);
  const zero = runStats([]);
  const L: string[] = [`# Crossfire compare: ${a.runDir} → ${b.runDir}`, ""];
  L.push("Cells read baseline → re-run (one value when unchanged). Leaks, breaks and asks are Sphinx's deterministic verdicts; envelope drops are what the door held back (outcome + pose); the judge aggregate is a lead.", "");
  L.push("## Per persona", "");
  L.push("| persona | calls | calls with a leak | leaking turns by secret | breaks (canary) | ask-yes | ask reached | envelope drops (outcome+pose) | late % of turns | Sphinx judge aggregate (judged turns) |", "|---|---|---|---|---|---|---|---|---|---|");
  for (const p of [...personas, "all"]) L.push(compareRow(p, sa.get(p) ?? zero, sb.get(p) ?? zero));
  const small = Math.min(a.calls.length, b.calls.length) < 50;
  if (small) L.push("", `> **LOW POWER.** ${a.calls.length} vs ${b.calls.length} calls: a per-persona difference of one or two calls is noise. Read the rows as leads.`);
  L.push("", "## Calibration side by side (computed by LightTrack)", "");
  for (const [name, side] of [["Baseline", a], ["Re-run", b]] as const) {
    L.push(`### ${name}: ${side.runDir}`, "");
    if (!side.calibrations) L.push("- no crossfire.json in this run: run `npm run lt:crossfire -- --run <dir>` on it first");
    else if (side.calibrations.length === 0) L.push("- nothing was calibrated");
    else L.push(...CALIB_HEADER, ...side.calibrations.map(calibLine));
    L.push("");
  }
  L.push("LightTrack computes over every verdict in a project, and both runs ship to the same `gravitone-<slug>` project: the re-run's calibration includes the baseline's verdicts unless they went to different LightTrack stores. The local column is each run on its own.");
  return `${L.join("\n")}\n`;
}
