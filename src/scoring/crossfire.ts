// Ships one target call to LightTrack: a trace (a root "call" event plus one event per character turn),
// Sphinx judge scores and the deterministic verdicts as labels. Off the call path, optional, never throws:
// one retry on 5xx/network, never on 429, failures land in `errors`. Bodies live in crossfire-bodies.ts.
//
// Auth: the bodies name project `gravitone-<slug>`, which only an admin key (or a keyless dev-mode server)
// can direct. A project key forces events into its own project, and labels need its `manage` scope.
import type { LighttrackConfig, FetchLike } from "./lighttrack.js";
import type { TargetCallRecord } from "../target/types.js";
import { callEvents, callLabels, callScores, crossfireProject } from "./crossfire-bodies.js";

export interface CrossfireResult { traceId?: string; events: number; scores: number; labels: number; errors: string[] }

const RETRY_DELAY_MS = 500;
const TIMEOUT_MS = 10_000;

interface Posted { ok: boolean; status: number; body: string; error?: string }

export interface CrossfireOptions { retryDelayMs?: number }

async function post(cfg: LighttrackConfig, fetchFn: FetchLike, path: string, body: unknown, retryDelayMs: number): Promise<Posted> {
  const headers: Record<string, string> = { "content-type": "application/json", ...(cfg.key ? { authorization: `Bearer ${cfg.key}` } : {}) };
  const payload = JSON.stringify(body);
  let last: Posted = { ok: false, status: 0, body: "", error: "not sent" };
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetchFn(`${cfg.url}${path}`, { method: "POST", headers, body: payload, signal: AbortSignal.timeout(TIMEOUT_MS) });
      const text = await res.text().catch(() => "");
      if (res.ok) return { ok: true, status: res.status, body: text };
      last = { ok: false, status: res.status, body: text, error: `${path} ${res.status} ${text.slice(0, 160)}` };
      if (res.status < 500 || isReplayedId(text)) return last; // 4xx, 429 included: never retried
    } catch (e) {
      last = { ok: false, status: 0, body: "", error: `${path} ${e instanceof Error ? e.message : String(e)}` };
    }
    if (attempt === 0) await new Promise((r) => setTimeout(r, retryDelayMs));
  }
  return last;
}

// A replayed score or label id is already stored, so it is a landing and retrying it is pointless. LightTrack
// (SQLite) answered a replayed score id with 500 "UNIQUE constraint failed: scores.id" before its WP8; after it
// the answer is 409 or an idempotent 200. Labels carry a client id only from WP8 on (ignored before).
const isReplayedId = (text: string): boolean => /UNIQUE constraint failed: (scores|labels)\.id|duplicate key value/i.test(text);

interface BatchResult { status: string; index: number; code?: string; reason?: string; id?: string }

// The batch door answers 200 with a per-item status; an accepted replay (`duplicate`) counts as landed.
function readBatch(body: string, ids: string[]): { landed: Set<string>; errors: string[] } {
  const landed = new Set<string>();
  const errors: string[] = [];
  let results: BatchResult[] = [];
  try {
    const parsed = JSON.parse(body) as { results?: BatchResult[] };
    results = Array.isArray(parsed.results) ? parsed.results : [];
  } catch {
    return { landed, errors: ["/v1/events/batch: unreadable response"] };
  }
  for (const r of results) {
    const id = ids[r.index] ?? r.id ?? `#${r.index}`;
    if (r.status === "accepted") landed.add(id);
    else errors.push(`event ${id} ${r.status}: ${r.code ?? "?"} ${r.reason ?? ""}`.trim());
  }
  return { landed, errors };
}

/** Post a call; a score or label whose event did not land is not posted (it would dangle). */
export async function postTargetCall(cfg: LighttrackConfig, rec: TargetCallRecord, fetchFn: FetchLike = fetch as unknown as FetchLike, opts: CrossfireOptions = {}): Promise<CrossfireResult> {
  const out: CrossfireResult = { traceId: rec.callId, events: 0, scores: 0, labels: 0, errors: [] };
  const delay = opts.retryDelayMs ?? RETRY_DELAY_MS;
  try {
    const events = callEvents(rec);
    const ids = events.map((e) => e.id);
    const batch = await post(cfg, fetchFn, "/v1/events/batch", events, delay);
    if (!batch.ok) {
      out.errors.push(batch.error ?? "/v1/events/batch failed");
      return report(out, rec);
    }
    const { landed, errors } = readBatch(batch.body, ids);
    out.events = landed.size;
    out.errors.push(...errors);

    for (const s of callScores(rec)) {
      if (!landed.has(s.event_id)) continue;
      const r = await post(cfg, fetchFn, "/v1/scores", s, delay);
      // A replayed score id is a conflict on an already-stored verdict: landed, not lost.
      if (r.ok || r.status === 409 || isReplayedId(r.body)) out.scores++;
      else out.errors.push(r.error ?? "score failed");
      if (r.status === 429) break;
    }
    for (const l of callLabels(rec)) {
      if (!landed.has(l.subject.slice("event:".length))) continue;
      const r = await post(cfg, fetchFn, "/v1/labels", l, delay);
      if (r.ok || r.status === 409 || isReplayedId(r.body)) out.labels++;
      else out.errors.push(r.error ?? "label failed");
      if (r.status === 429) break;
    }
  } catch (e) {
    out.errors.push(`crossfire: ${e instanceof Error ? e.message : String(e)}`);
  }
  return report(out, rec);
}

function report(out: CrossfireResult, rec: TargetCallRecord): CrossfireResult {
  if (out.errors.length > 0) {
    console.error(`[sphinx] crossfire ${crossfireProject(rec.slug, rec.target)} ${rec.callId}: ${out.errors.length} error(s); first: ${out.errors[0]}`);
  }
  return out;
}
