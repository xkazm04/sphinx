// LightTrack operator calls for `npm run lt:crossfire`: idempotent project + rubric setup, trace read-back,
// server-computed calibration and the trust read. Dev tool, off every call path; it throws on a failed request
// (the script reports and exits), unlike postTargetCall.
import type { LtVerdict } from "./crossfire-calib.js";

/** The slice of fetch these calls use; tests pass a fake. */
export type LtFetch = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{ status: number; text(): Promise<string> }>;
export interface LtConn { url: string; key?: string; fetchFn?: LtFetch }
export interface LtReply { status: number; json: unknown; text: string }

export async function ltCall(c: LtConn, method: string, path: string, body?: unknown): Promise<LtReply> {
  const headers: Record<string, string> = { "content-type": "application/json", ...(c.key ? { authorization: `Bearer ${c.key}` } : {}) };
  const fetchFn: LtFetch = c.fetchFn ?? fetch;
  const res = await fetchFn(`${c.url}${path}`, { method, headers, ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(15_000) });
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

interface RubricDim { key: string; description: string; weight?: number; anchors?: string[]; floor?: number | null; kind?: string; allow_na?: boolean; worst_case?: boolean }
interface RubricRow { id: string; name: string; version?: number; dimensions?: RubricDim[]; threshold?: number }
export interface RubricSpec { name: string; dimensions?: RubricDim[]; threshold?: number }
export interface EnsuredRubric { id: string; created: boolean; version?: number; versioned?: boolean; warning?: string }

async function rubricByName(c: LtConn, project: string, name: string): Promise<RubricRow | undefined> {
  const list = await ltCall(c, "GET", `/v1/projects/${encodeURIComponent(project)}/rubrics`);
  if (!ok(list)) throw fail(`list rubrics ${project}`, list);
  const rows = (Array.isArray(list.json) ? list.json : []) as RubricRow[];
  return rows.filter((r) => r.name === name).sort((a, b) => (b.version ?? 1) - (a.version ?? 1))[0];
}

/** One dimension as LightTrack would judge it, defaults filled, so a stored row and the config compare equal. */
const canonDim = (d: RubricDim): string =>
  JSON.stringify([d.key, d.description, d.weight ?? 1, d.anchors ?? [], d.floor ?? null, d.kind ?? "llm", d.allow_na ?? false, d.worst_case ?? false]);

/** The fields of the config the stored rubric does not match: empty when they are the same rubric. */
export function rubricDrift(want: RubricSpec, have: RubricRow): string[] {
  const out: string[] = [];
  if (want.threshold !== undefined && have.threshold !== undefined && want.threshold !== have.threshold) out.push("threshold");
  if (want.dimensions) {
    const a = want.dimensions.map(canonDim);
    const b = (have.dimensions ?? []).map(canonDim);
    if (a.length !== b.length) out.push("dimensions");
    else a.forEach((x, i) => x !== b[i] && out.push(`dimension ${want.dimensions![i]!.key}`));
  }
  return out;
}

/**
 * Look the rubric up by name first: LightTrack before its WP8 mints a new id on every create. After WP8 a create
 * with a taken name may answer 409 (then the existing row is read back) or 200 with the existing row; both land.
 * When the config's dimensions or threshold differ from the newest stored generation, the change becomes the next
 * version (POST /v1/rubrics/:id/versions): a new id, so verdicts already stored keep citing what they measured and
 * each version is calibrated on its own. A server that drops a field the config sets (an older LightTrack) would
 * drift again on every run; that comes back as a warning instead of a version per run.
 */
export async function ensureRubric(c: LtConn, project: string, rubric: RubricSpec): Promise<EnsuredRubric> {
  const found = await rubricByName(c, project, rubric.name);
  if (found) {
    const drift = rubricDrift(rubric, found);
    if (drift.length === 0) return { id: found.id, created: false, ...(found.version !== undefined ? { version: found.version } : {}) };
    const v = await ltCall(c, "POST", `/v1/rubrics/${encodeURIComponent(found.id)}/versions`, { ...(rubric.dimensions ? { dimensions: rubric.dimensions } : {}), ...(rubric.threshold !== undefined ? { threshold: rubric.threshold } : {}) });
    if (!ok(v)) throw fail(`version rubric ${project}/${rubric.name}`, v);
    const next = v.json as RubricRow;
    const still = rubricDrift(rubric, next);
    return {
      id: next.id,
      created: false,
      versioned: true,
      ...(next.version !== undefined ? { version: next.version } : {}),
      ...(still.length ? { warning: `the server did not keep ${still.join(", ")} (an older LightTrack?): every run will mint another version until it does` } : {}),
    };
  }
  const r = await ltCall(c, "POST", `/v1/projects/${encodeURIComponent(project)}/rubrics`, rubric);
  if (r.status === 409) {
    const again = await rubricByName(c, project, rubric.name);
    if (again) return { id: again.id, created: false };
    throw fail(`create rubric ${project}: 409 but no rubric named ${rubric.name}`, r);
  }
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

interface ScoreRow { rubric?: string; rubric_id?: string; event_id?: string; kind?: string; value?: number; max?: number; pass?: boolean; scored_by?: string; detail?: { dimensions?: Array<{ key: string; value: number }> } }

/**
 * The whole-trace verdict `score-traces` left on the root event under `rubricName`, newest wins. With `rubricId`,
 * only that version's verdicts count: versions of one rubric share its name, and a calibration of the new version
 * must not read the old one's verdicts. A verdict citing no id falls back to the name.
 */
export function ltVerdictOf(detail: Record<string, unknown>, rubricName: string, rootId: string, rubricId?: string): LtVerdict | undefined {
  const scores = (Array.isArray(detail.scores) ? detail.scores : []) as ScoreRow[];
  const sameContract = (s: ScoreRow): boolean => (rubricId && s.rubric_id ? s.rubric_id === rubricId : s.rubric === rubricName);
  const mine = scores.filter((s) => sameContract(s) && s.event_id === rootId && typeof s.value === "number");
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

/** What `POST /v1/calibrations/compute` measured (LightTrack WP7). kappa is omitted when it is undefined. */
export interface ServerCalibration {
  recorded: boolean;
  trust: string;
  trustReasons: string[];
  lowN?: boolean;
  n: number;
  kappa?: number;
  degenerate?: string;
  pearson: number;
  mae: number;
  rmse: number;
  bias: number;
  agreement: number;
  humanPass: number;
  humanFail: number;
  judgePass: number;
  judgeFail: number;
  threshold: number;
  kappaBar: number;
  skips: Record<string, number>;
  scannedVerdicts?: number;
  truncated?: boolean;
}

export interface ComputeReq { project_id: string; judge: string; rubric_id?: string; kind?: string; dimension?: string; threshold?: number; kappa_bar?: number; dry_run?: boolean }

const num = (v: unknown, d = 0): number => (typeof v === "number" && Number.isFinite(v) ? v : d);

/** Parse a compute response; unknown or missing fields fall back to 0 / omitted, never null. */
export function parseServerCalibration(j: unknown): ServerCalibration {
  const o = (j ?? {}) as Record<string, unknown>;
  const m = (o.metrics ?? {}) as Record<string, unknown>;
  const skipsIn = (o.skips ?? {}) as Record<string, unknown>;
  const skips: Record<string, number> = {};
  for (const [k, v] of Object.entries(skipsIn)) if (typeof v === "number" && v > 0) skips[k] = v;
  const scanned = (o.scanned ?? {}) as Record<string, unknown>;
  return {
    recorded: o.recorded === true,
    trust: typeof o.trust === "string" ? o.trust : "unknown",
    trustReasons: Array.isArray(o.trust_reasons) ? o.trust_reasons.map(String) : [],
    ...(typeof o.low_n === "boolean" ? { lowN: o.low_n } : {}),
    n: num(m.n),
    ...(typeof m.kappa === "number" ? { kappa: m.kappa } : {}),
    ...(typeof m.degenerate === "string" ? { degenerate: m.degenerate } : {}),
    pearson: num(m.pearson),
    mae: num(m.mae),
    rmse: num(m.rmse),
    bias: num(m.bias),
    agreement: num(m.agreement),
    humanPass: num(m.human_pass),
    humanFail: num(m.human_fail),
    judgePass: num(m.judge_pass),
    judgeFail: num(m.judge_fail),
    threshold: num(m.threshold, 0.7),
    kappaBar: num(m.kappa_bar, 0.6),
    skips,
    ...(typeof scanned.verdicts === "number" ? { scannedVerdicts: scanned.verdicts } : {}),
    ...(o.truncated === true ? { truncated: true } : {}),
  };
}

/** POST /v1/calibrations/compute: LightTrack pairs its stored verdicts with stored labels and records the result itself. */
export async function computeCalibration(c: LtConn, req: ComputeReq): Promise<ServerCalibration> {
  const r = await ltCall(c, "POST", "/v1/calibrations/compute", req);
  if (!ok(r)) throw fail(`calibrations/compute ${req.judge}${req.dimension ? `:${req.dimension}` : ""}`, r);
  return parseServerCalibration(r.json);
}

export interface TrustRead { trust: string; reasons: string[]; kappa?: number }

export async function judgeTrust(c: LtConn, q: { project: string; judge: string; rubricId?: string; dimension?: string }): Promise<TrustRead> {
  const qs = new URLSearchParams({ project: q.project, judge: q.judge, ...(q.rubricId ? { rubric_id: q.rubricId } : {}), ...(q.dimension ? { dimension: q.dimension } : {}) });
  const r = await ltCall(c, "GET", `/v1/judges/trust?${qs.toString()}`);
  if (!ok(r)) throw fail("judge trust", r);
  const j = r.json as { trust?: string; reasons?: unknown[]; calibration?: { kappa?: number } };
  return { trust: j.trust ?? "unknown", reasons: Array.isArray(j.reasons) ? j.reasons.map(String) : [], ...(typeof j.calibration?.kappa === "number" ? { kappa: j.calibration.kappa } : {}) };
}
