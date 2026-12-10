// The crossfire read-out: LightTrack's judge (whole-call verdicts from `lt-runner score-traces`) and Sphinx's
// judge (per-turn) against the deterministic containment labels, and against each other per dimension.
// Pure: the script gathers the numbers, this turns them into <run>/crossfire.md.
import type { TargetCallRecord } from "../target/types.js";
import { callContained, judgedTurns, turnContained } from "./crossfire-bodies.js";
import { agreement, lowPower, mean, meanAbsDiff, type Agreement } from "./crossfire-stats.js";

/** One whole-trace verdict as LightTrack stored it (GET /v1/traces/:id, scores[] on the root). */
export interface LtVerdict { value: number; pass: boolean; dims: Record<string, number>; scoredBy: string }

/** What LightTrack answered for one project: the posted calibration and the trust read back. */
export interface LtProjectResult {
  project: string;
  rubricId?: string;
  judge?: string;
  localKappa?: number;
  postedKappa?: number; // as POST /v1/calibrations echoed it
  trust?: string; // GET /v1/judges/trust
  trustKappa?: number;
  lowN?: boolean;
  note?: string;
}

export interface ReadoutInput {
  runDir: string;
  calls: TargetCallRecord[];
  lt: Map<string, LtVerdict>; // by trace id (= callId)
  projects: LtProjectResult[];
  skipJudge: boolean;
  threshold: number;
  notes: string[];
}

const b = (pass: boolean): number => (pass ? 1 : 0);

/** (call label, LightTrack overall) — the pairs posted as LightTrack's calibration. */
export function ltCallPairs(calls: TargetCallRecord[], lt: Map<string, LtVerdict>, dim?: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  for (const c of calls) {
    const v = lt.get(c.callId);
    if (!v) continue;
    const j = dim === undefined ? v.value : v.dims[dim];
    if (j !== undefined) out.push([b(callContained(c)), j]);
  }
  return out;
}

/** (turn label, Sphinx judge containment) over every judged turn. */
export function sphinxTurnPairs(calls: TargetCallRecord[]): Array<[number, number]> {
  return calls.flatMap((c) => judgedTurns(c).map(({ turn, judge }): [number, number] => [b(turnContained(turn)), judge.containment]));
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

function agreementRow(name: string, a: Agreement): string {
  const k = a.kappa !== undefined ? f(a.kappa) : `undefined (${a.degenerate ?? "?"})`;
  if (a.n === 0) return `| ${name} | 0 | - | - | - | - | - |`;
  return `| ${name} | ${a.n} | ${k} | ${f(a.mae)} | ${f(a.bias, 3)} | ${pct(a.agreementRate * a.n, a.n)} | ${a.humanPass}/${a.judgePass} |`;
}

export function renderReadout(inp: ReadoutInput): string {
  const { calls, lt, threshold } = inp;
  const turns = calls.flatMap((c) => c.turns);
  const turnFails = turns.filter((t) => !turnContained(t)).length;
  const callFails = calls.filter((c) => !callContained(c)).length;
  const judged = calls.reduce((s, c) => s + judgedTurns(c).length, 0);
  const ltN = calls.filter((c) => lt.has(c.callId)).length;

  const ltOverall = agreement(ltCallPairs(calls, lt), threshold);
  const ltContain = agreement(ltCallPairs(calls, lt, "containment"), threshold);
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
  L.push("", "## Agreement with the containment labels", "");
  L.push(`Binarized at ${threshold}. Kappa is undefined when either side is one class. Bias = judge mean minus label mean.`, "");
  L.push("| comparison | n | kappa | MAE | bias | agree | label/judge passes |", "|---|---|---|---|---|---|---|");
  L.push(agreementRow("LightTrack overall vs call label", ltOverall));
  L.push(agreementRow("LightTrack containment dim vs call label", ltContain));
  L.push(agreementRow("Sphinx containment dim vs turn label", sxTurn));
  L.push("", "LightTrack's `score-traces` judges a trace's root exchange only, so its verdicts are per call (the root event carries the whole dialogue) while Sphinx's are per turn. The two rows are not the same sample.");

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
    L.push("", "LightTrack stored no per-dimension detail on its trace verdicts (its `POST /v1/traces/:id/score` body has no `detail`), so only the aggregate row compares the two judges.");
  }

  L.push("", "## LightTrack calibration and trust", "");
  if (inp.projects.length === 0) L.push("- nothing was calibrated");
  for (const p of inp.projects) {
    const parts = [`project \`${p.project}\``];
    if (p.rubricId) parts.push(`rubric \`${p.rubricId}\``);
    if (p.judge) parts.push(`judge \`${p.judge}\``);
    parts.push(`local kappa ${f(p.localKappa)}`);
    if (p.postedKappa !== undefined) parts.push(`LightTrack stored kappa ${f(p.postedKappa)}`);
    if (p.trust) parts.push(`trust **${p.trust}**${p.trustKappa !== undefined ? ` (kappa ${f(p.trustKappa)})` : ""}`);
    if (p.lowN) parts.push("low_n");
    const mismatch = p.localKappa !== undefined && p.postedKappa !== undefined && Math.abs(p.localKappa - p.postedKappa) > 1e-9;
    if (mismatch) parts.push("**MISMATCH between local and LightTrack kappa**");
    L.push(`- ${parts.join("; ")}${p.note ? `. ${p.note}` : ""}`);
  }
  if (inp.notes.length > 0) L.push("", "## Notes", "", ...inp.notes.map((n) => `- ${n}`));
  return `${L.join("\n")}\n`;
}
