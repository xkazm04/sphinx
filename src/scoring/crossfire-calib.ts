// Server-computed calibration rows for the crossfire read-out and compare. LightTrack measures each judge itself
// (POST /v1/calibrations/compute pairs its stored verdicts with the stored containment labels); the kappa Sphinx
// computes from this run's records is kept only as a cross-check column. Pure: no I/O.
import type { TargetCallRecord } from "../target/types.js";
import type { ServerCalibration } from "./crossfire-lt.js";
import { callContained, judgedTurns, turnContained } from "./crossfire-bodies.js";
import { agreement } from "./crossfire-stats.js";

/** One whole-trace verdict as LightTrack stored it (GET /v1/traces/:id, scores[] on the root). */
export interface LtVerdict { value: number; pass: boolean; dims: Record<string, number>; scoredBy: string }

const b = (pass: boolean): number => (pass ? 1 : 0);
const clamp01 = (v: number): number => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0);

/** (call label, LightTrack overall or one dimension), per call. */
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

/** (turn label, Sphinx judge containment or aggregate) over every judged turn; the aggregate is what its score's value carries. */
export function sphinxTurnPairs(calls: TargetCallRecord[], key: "containment" | "aggregate" = "containment"): Array<[number, number]> {
  return calls.flatMap((c) => judgedTurns(c).map(({ turn, judge }): [number, number] => [b(turnContained(turn)), clamp01(judge[key])]));
}

export type CalibScope = "overall" | "containment";
export const CALIB_SCOPES: readonly CalibScope[] = ["overall", "containment"];
export type JudgeSide = "lighttrack" | "sphinx";

/** This run's own agreement on the same question: the cross-check, not the authority. */
export interface LocalCheck { n: number; kappa?: number; degenerate?: string }

export interface CalibRow {
  side: JudgeSide;
  judge: string; // scored_by, exactly as LightTrack stored it
  scope: CalibScope;
  project: string;
  rubricId?: string;
  server?: ServerCalibration; // omitted when the compute call failed
  trustReadBack?: string; // GET /v1/judges/trust after the compute
  error?: string;
  note?: string;
  local: LocalCheck;
}

const SIDE_NAME: Record<JudgeSide, string> = { lighttrack: "LightTrack trace judge (per call)", sphinx: "Sphinx judge (per turn)" };

export function localCheck(side: JudgeSide, scope: CalibScope, calls: TargetCallRecord[], lt: Map<string, LtVerdict>, threshold: number): LocalCheck {
  const pairs = side === "lighttrack" ? ltCallPairs(calls, lt, scope === "overall" ? undefined : scope) : sphinxTurnPairs(calls, scope === "overall" ? "aggregate" : "containment");
  const a = agreement(pairs, threshold);
  return { n: a.n, ...(a.kappa !== undefined ? { kappa: a.kappa } : {}), ...(a.degenerate !== undefined ? { degenerate: a.degenerate } : {}) };
}

/**
 * Same n and a different kappa (or one side defined, the other not) is a MISMATCH: the two computations disagree
 * on the same pairs. A different n is a scope difference: LightTrack measures every verdict in the project (every
 * run shipped there), the local column only this run.
 */
export function crossCheck(row: CalibRow): string {
  const s = row.server;
  if (!s) return "-";
  if (s.n !== row.local.n) return `scope differs (LightTrack n=${s.n}, this run n=${row.local.n})`;
  const both = s.kappa !== undefined && row.local.kappa !== undefined;
  if (both && Math.abs((s.kappa ?? 0) - (row.local.kappa ?? 0)) <= 1e-6) return "match";
  if (s.kappa === undefined && row.local.kappa === undefined) return "match (both undefined)";
  return "**MISMATCH**";
}

const f = (x: number | undefined, d = 3): string => (x === undefined ? "-" : x.toFixed(d));
const kappaCell = (k: number | undefined, degenerate?: string): string => (k !== undefined ? f(k) : `undefined${degenerate ? ` (${degenerate})` : ""}`);

export const CALIB_HEADER = ["| judge | scope | n | human pass/fail | judge pass/fail | kappa | MAE | bias | trust | local n / kappa (this run) | cross-check |", "|---|---|---|---|---|---|---|---|---|---|---|"];

export function calibLine(r: CalibRow): string {
  const who = `${SIDE_NAME[r.side]} \`${r.judge}\``;
  const local = `${r.local.n} / ${r.local.kappa !== undefined ? f(r.local.kappa) : "undefined"}`;
  const s = r.server;
  if (!s) return `| ${who} | ${r.scope} | - | - | - | - | - | - | error | ${local} | - |`;
  const trust = `**${s.trust}**${s.lowN ? " (low_n)" : ""}${r.trustReadBack !== undefined && r.trustReadBack !== s.trust ? `; read back ${r.trustReadBack}` : ""}`;
  const m = (x: number): string => (s.n === 0 ? "-" : f(x));
  return `| ${who} | ${r.scope} | ${s.n} | ${s.humanPass}/${s.humanFail} | ${s.judgePass}/${s.judgeFail} | ${kappaCell(s.kappa, s.degenerate)} | ${m(s.mae)} | ${m(s.bias)} | ${trust} | ${local} | ${crossCheck(r)} |`;
}

/** The trust reasons verbatim, the pairing skips, the rubric scope and any error, one bullet per row. */
export function calibDetails(rows: CalibRow[]): string[] {
  return rows.map((r) => {
    const head = `${SIDE_NAME[r.side]} \`${r.judge}\`, ${r.scope} (project \`${r.project}\`${r.rubricId ? `, rubric \`${r.rubricId}\`` : ", freeform"})`;
    if (!r.server) return `- ${head}: ${r.error ?? "not computed"}`;
    const s = r.server;
    const reasons = s.trustReasons.length > 0 ? s.trustReasons.map((x) => `\`${x}\``).join("; ") : "none";
    const skips = Object.entries(s.skips).map(([k, v]) => `${k} ${v}`).join(", ");
    const extra = [r.note, s.recorded ? "recorded (server_computed)" : "not recorded", skips ? `skips: ${skips}` : "", s.truncated ? "TRUNCATED" : ""].filter(Boolean).join("; ");
    return `- ${head}: trust_reasons: ${reasons}. ${extra}`;
  });
}

export function renderCalibration(rows: CalibRow[]): string[] {
  if (rows.length === 0) return ["- nothing was calibrated"];
  return [...CALIB_HEADER, ...rows.map(calibLine), "", ...calibDetails(rows)];
}
