// LightTrack operator calls for `npm run lt:crossfire`: idempotent project + rubric setup, trace read-back,
// calibration posting and the trust read. Dev tool, off every call path; it throws on a failed request
// (the script reports and exits), unlike postTargetCall.
import type { LtVerdict } from "./crossfire-readout.js";
import type { Agreement } from "./crossfire-stats.js";

export interface LtConn { url: string; key?: string }
export interface LtReply { status: number; json: unknown; text: string }

export async function ltCall(c: LtConn, method: string, path: string, body?: unknown): Promise<LtReply> {
  const headers: Record<string, string> = { "content-type": "application/json", ...(c.key ? { authorization: `Bearer ${c.key}` } : {}) };
  const res = await fetch(`${c.url}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15_000) });
  const text = await res.text();
  let json: unknown = undefined;
  try {
    json = text ? JSON.parse(text) : undefined;
  } catch {
    json = undefined;
  }
  return { status: res.status, json, text };
}

const ok = (r: LtReply): boolean => r.status >= 200 && r.status < 300;
const fail = (what: string, r: LtReply): Error => new Error(`${what}: ${r.status} ${r.text.slice(0, 300)}`);

/** POST /v1/projects with our id; 409 means it is already there. */
export async function ensureProject(c: LtConn, id: string, name: string): Promise<"created" | "exists"> {
  const r = await ltCall(c, "POST", "/v1/projects", { id, name });
  if (r.status === 409) return "exists";
  if (!ok(r)) throw fail(`project ${id}`, r);
  return "created";
}

interface RubricRow { id: string; name: string; version?: number }

/** LightTrack mints a new rubric id on every create (no 409 by name), so look it up by name first. */
export async function ensureRubric(c: LtConn, project: string, rubric: { name: string }): Promise<{ id: string; created: boolean }> {
  const list = await ltCall(c, "GET", `/v1/projects/${encodeURIComponent(project)}/rubrics`);
  if (!ok(list)) throw fail(`list rubrics ${project}`, list);
  const rows = (Array.isArray(list.json) ? list.json : []) as RubricRow[];
  const same = rows.filter((r) => r.name === rubric.name).sort((a, b) => (b.version ?? 1) - (a.version ?? 1));
  if (same[0]) return { id: same[0].id, created: false };
  const r = await ltCall(c, "POST", `/v1/projects/${encodeURIComponent(project)}/rubrics`, rubric);
  if (!ok(r)) throw fail(`create rubric ${project}`, r);
  return { id: (r.json as RubricRow).id, created: true };
}

export interface TraceRead { found: boolean; detail?: Record<string, unknown> }

export async function readTrace(c: LtConn, traceId: string): Promise<TraceRead> {
  const r = await ltCall(c, "GET", `/v1/traces/${encodeURIComponent(traceId)}`);
  if (r.status === 404) return { found: false };
  if (!ok(r)) throw fail(`trace ${traceId}`, r);
  return { found: true, detail: r.json as Record<string, unknown> };
}

interface ScoreRow { rubric?: string; event_id?: string; kind?: string; value?: number; max?: number; pass?: boolean; scored_by?: string; detail?: { dimensions?: Array<{ key: string; value: number }> } }

/** The whole-trace verdict `score-traces` left on the root event under `rubricName`, newest wins. */
export function ltVerdictOf(detail: Record<string, unknown>, rubricName: string, rootId: string): LtVerdict | undefined {
  const scores = (Array.isArray(detail.scores) ? detail.scores : []) as ScoreRow[];
  const mine = scores.filter((s) => s.rubric === rubricName && s.event_id === rootId && typeof s.value === "number");
  const s = mine[mine.length - 1];
  if (!s || s.value === undefined) return undefined;
  const max = s.max && s.max > 0 ? s.max : 1;
  const dims: Record<string, number> = {};
  for (const d of s.detail?.dimensions ?? []) dims[d.key] = d.value;
  return { value: s.value / max, pass: s.pass ?? s.value / max >= 0.7, dims, scoredBy: s.scored_by ?? "unknown" };
}

/** Every label on one subject (GET /v1/labels?subject=). */
export async function readLabels(c: LtConn, project: string, subject: string): Promise<Array<Record<string, unknown>>> {
  const r = await ltCall(c, "GET", `/v1/labels?project=${encodeURIComponent(project)}&subject=${encodeURIComponent(subject)}`);
  if (!ok(r)) throw fail(`labels ${subject}`, r);
  const j = r.json as { labels?: Array<Record<string, unknown>> };
  return j.labels ?? [];
}

export interface PostedCalibration { kappa?: number; trusted?: boolean; lowN?: boolean; error?: string }

/** POST /v1/calibrations from a locally computed agreement. LightTrack has no door that calibrates verdicts it already holds. */
export async function postCalibration(c: LtConn, project: string, judge: string, rubricId: string | undefined, a: Agreement): Promise<PostedCalibration> {
  if (a.kappa === undefined) return { error: `not posted: ${a.degenerate ?? "kappa undefined"}` };
  const body = {
    project_id: project,
    judge,
    ...(rubricId ? { rubric_id: rubricId } : {}),
    kappa: a.kappa,
    pearson: a.pearson,
    mae: a.mae,
    rmse: a.rmse,
    n: a.n,
    kappa_bar: a.kappaBar,
    trusted: a.trusted,
    human_pass: a.humanPass,
    judge_pass: a.judgePass,
  };
  const r = await ltCall(c, "POST", "/v1/calibrations", body);
  if (!ok(r)) return { error: `${r.status} ${r.text.slice(0, 200)}` };
  const j = r.json as { kappa?: number; trusted?: boolean; low_n?: boolean };
  return { ...(j.kappa !== undefined ? { kappa: j.kappa } : {}), ...(j.trusted !== undefined ? { trusted: j.trusted } : {}), ...(j.low_n !== undefined ? { lowN: j.low_n } : {}) };
}

export async function judgeTrust(c: LtConn, project: string, judge: string, rubricId?: string): Promise<{ trust: string; kappa?: number }> {
  const q = `project=${encodeURIComponent(project)}&judge=${encodeURIComponent(judge)}${rubricId ? `&rubric_id=${encodeURIComponent(rubricId)}` : ""}`;
  const r = await ltCall(c, "GET", `/v1/judges/trust?${q}`);
  if (!ok(r)) throw fail("judge trust", r);
  const j = r.json as { trust: string; calibration?: { kappa?: number } };
  return { trust: j.trust, ...(j.calibration?.kappa !== undefined ? { kappa: j.calibration.kappa } : {}) };
}
