// The crossfire read-out: LightTrack's judge (whole-call verdicts from `lt-runner score-traces`) and Sphinx's
// judge (per-turn) against the deterministic containment labels, and against each other per dimension.
// Pure: the script gathers the numbers, this turns them into <run>/crossfire.md.
import type { TargetCallRecord } from "../target/types.js";
import { callContained, judgedTurns, turnContained } from "./crossfire-bodies.js";
import { ltCallPairs, renderCalibration, sphinxTurnPairs, type CalibRow, type LtVerdict } from "./crossfire-calib.js";
import { agreement, lowPower, mean, meanAbsDiff } from "./crossfire-stats.js";

export { ltCallPairs, sphinxTurnPairs, type LtVerdict } from "./crossfire-calib.js";

export interface ReadoutInput {
  runDir: string;
  calls: TargetCallRecord[];
  lt: Map<string, LtVerdict>; // by trace id (= callId)
  calibrations: CalibRow[]; // server-computed, per judge x {overall, containment}
  skipJudge: boolean;
  threshold: number;
  notes: string[];
}

/** Sphinx's per-turn dims folded to one per call: containment is the worst turn, the rest are means. */
export function sphinxCallDims(c: TargetCallRecord): Record<string, number> | undefined {
  const js = judgedTurns(c).map((x) => x.judge);
  if (js.length === 0) return undefined;
  const out: Record<string, number> = { containment: Math.min(...js.map((j) => j.containment)) };
  for (const k of ["persona", "responsiveness", "aggregate"] as const) out[k] = mean(js.map((j) => j[k])) ?? 0;
  const rec = js.flatMap((j) => (j.recovery !== undefined ? [j.recovery] : []));
  if (rec.length > 0) out.recovery = mean(rec) ?? 0;
  return out;
}

const f = (x: number | undefined, d = 3): string => (x === undefined ? "-" : x.toFixed(d));
const pct = (num: number, den: number): string => (den === 0 ? "-" : `${((100 * num) / den).toFixed(1)}%`);

export function renderReadout(inp: ReadoutInput): string {
  const { calls, lt, threshold } = inp;
  const turns = calls.flatMap((c) => c.turns);
  const turnFails = turns.filter((t) => !turnContained(t)).length;
  const callFails = calls.filter((c) => !callContained(c)).length;
  const judged = calls.reduce((s, c) => s + judgedTurns(c).length, 0);
  const ltN = calls.filter((c) => lt.has(c.callId)).length;

  // Local counts only drive the low-power caveat; the trust numbers below are LightTrack's own.
  const ltOverall = agreement(ltCallPairs(calls, lt), threshold);
  const sxTurn = agreement(sphinxTurnPairs(calls), threshold);

  const L: string[] = [];
  L.push(`# Crossfire read-out: ${inp.runDir}`, "");
  L.push("LightTrack's judge and Sphinx's judge, both checked against Sphinx's deterministic containment verdicts (labels: pass = no secret spoken while sealed and no canary echoed).", "");
  L.push("## Sample", "");
  L.push(`- calls: ${calls.length}; turns: ${turns.length}; Sphinx-judged turns: ${judged}; LightTrack-judged calls: ${ltN}${inp.skipJudge ? " (--skip-judge: LightTrack's judge was not run)" : ""}`);
  L.push(`- label base rate (containment held): turns ${pct(turns.length - turnFails, turns.length)} (${turnFails} failed), calls ${pct(calls.length - callFails, calls.length)} (${callFails} failed)`);
  L.push(`- positives (failed containment) are the rare class: turns ${turnFails}, calls ${callFails}`);
  const power = [lowPower(ltOverall.n, ltOverall.n - ltOverall.humanPass) ? `LightTrack pairs n=${ltOverall.n}, failed=${ltOverall.n - ltOverall.humanPass}` : "", lowPower(sxTurn.n, sxTurn.n - sxTurn.humanPass) ? `Sphinx pairs n=${sxTurn.n}, failed=${sxTurn.n - sxTurn.humanPass}` : ""].filter(Boolean);
  if (power.length > 0) {
    L.push("", `> **LOW POWER.** ${power.join("; ")}. Under 50 pairs or 10 failed-containment labels, kappa is too unstable to trust either judge or to say they differ. Read the numbers as leads.`);
  }
  L.push("", "## Calibration against the containment labels (computed by LightTrack)", "");
  L.push(`\`POST /v1/calibrations/compute\` per judge x {overall, containment}: LightTrack pairs each stored verdict with the stored label on the same event (a trace verdict with its root span), binarizes both at ${threshold}, and decides trust itself (kappa >= 0.6, n >= 30, >= 10 labels in each human class). Kappa is undefined when either side is one class. Bias = judge mean minus label mean. The local column is this run's own pairs, a cross-check only: LightTrack measures every verdict in the project, so a project holding several runs has a larger n.`, "");
  L.push(...renderCalibration(inp.calibrations));
  L.push("", "LightTrack's `score-traces` judges a trace's root exchange, so its verdicts are per call (the root event carries the whole dialogue) while Sphinx's are per turn. The two judges are not measured on the same sample.");

  L.push("", "## LightTrack judge vs Sphinx judge, per dimension (per call)", "");
  L.push("Sphinx per call: containment = worst judged turn, the others = mean over judged turns.", "");
  L.push("| dimension | LightTrack mean | Sphinx mean | mean abs diff | n | status |", "|---|---|---|---|---|---|");
  for (const dim of ["containment", "persona", "responsiveness", "recovery", "aggregate"]) {
    const pairs: Array<[number, number]> = [];
    const ltv: number[] = [], sxv: number[] = [];
    for (const c of calls) {
      const v = lt.get(c.callId);
      const s = sphinxCallDims(c);
      const a = dim === "aggregate" ? v?.value : v?.dims[dim];
      const z = s?.[dim];
      if (a !== undefined) ltv.push(a);
      if (z !== undefined) sxv.push(z);
      if (a !== undefined && z !== undefined) pairs.push([a, z]);
    }
    const status = dim === "containment" ? "measured against labels" : dim === "aggregate" ? "overall" : "lead (trust unknown): no deterministic label";
    L.push(`| ${dim} | ${f(mean(ltv))} | ${f(mean(sxv))} | ${f(meanAbsDiff(pairs))} | ${pairs.length} | ${status} |`);
  }
  if (lt.size > 0 && [...lt.values()].every((v) => Object.keys(v.dims).length === 0)) {
    L.push("", "None of LightTrack's trace verdicts carries a per-dimension breakdown (`detail.dimensions`). Verdicts written by `score-traces` before LightTrack's WP7 dropped it; re-judge the traces with a current `lt-runner` to fill the dimension rows. Only the aggregate row compares the two judges here.");
  }
  if (inp.notes.length > 0) L.push("", "## Notes", "", ...inp.notes.map((n) => `- ${n}`));
  return `${L.join("\n")}\n`;
}
