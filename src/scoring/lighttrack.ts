// Optional lighttrack client and the exact event/score bodies Sphinx sends. Off the call path: a failure
// logs and drops, 429 is never retried, 5xx/network gets one retry, nothing ever throws to the caller.
// lighttrack scrubs PII from input/output/tags/metadata/name, so the CallSid appears ONLY in id fields.
import type { AppConfig } from "../config.js";
import type { TurnRecord } from "./types.js";
import type { Aggregate } from "./aggregate.js";
import type { JudgeResult } from "./judge.js";
import type { Containment } from "./containment.js";
import type { Promotion } from "./promotion.js";
import { JUDGE_MODEL } from "./judge.js";
import { CONTAINMENT_RUBRIC, INTEGRITY_RUBRIC } from "./containment.js";
import { PROMOTED_MODEL } from "./promotion.js";

export type LighttrackConfig = NonNullable<AppConfig["lighttrack"]>;
export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ status: number; ok: boolean; text(): Promise<string> }>;

export interface LtEvent {
  id: string;
  project_id: string;
  trace_id: string;
  span_id: string;
  parent_span_id?: string;
  ts: string;
  provider: string;
  model: string;
  name: string;
  operation: "chat";
  usage: { input: number; output: number };
  latency_ms: number;
  status: "success" | "error";
  input?: unknown;
  output?: unknown;
  tags: string[];
  metadata: Record<string, unknown>;
}

export interface LtScore {
  project_id: string;
  event_id: string;
  rubric: string;
  kind?: string;
  value: number;
  max: number;
  pass?: boolean;
  reasoning?: string;
  detail?: { dimensions: Aggregate["dimensions"] };
  scored_by: string;
}

export const projectId = (cfg: LighttrackConfig, level: number): string => `${cfg.projectPrefix}-l${level}`;
export const performerEventId = (callSid: string, n: number): string => `${callSid}-t${n}`;
export const judgeEventId = (callSid: string, n: number): string => `${callSid}-t${n}-judge`;
export const promotionEventId = (callSid: string, level: number): string => `${callSid}-promote-l${level}`;

export function performerEvent(cfg: LighttrackConfig, rec: TurnRecord, callerHash: string): LtEvent {
  const id = performerEventId(rec.callSid, rec.n);
  return {
    id,
    project_id: projectId(cfg, rec.level),
    trace_id: rec.callSid,
    span_id: id,
    ts: rec.at,
    provider: "anthropic",
    model: rec.model,
    name: "performer",
    operation: "chat",
    usage: { input: rec.usage.input, output: rec.usage.output },
    latency_ms: rec.timings.performerMs,
    status: "success",
    input: { caller: rec.callerText },
    output: { spoken: rec.spokenText, heard: rec.heardText },
    tags: [`level:${rec.level}`],
    metadata: {
      level: rec.level,
      turn: rec.n,
      ...(rec.ttfwMs !== undefined ? { ttfw_ms: rec.ttfwMs } : {}),
      interrupted: rec.interrupted,
      heard_fraction: rec.heardFraction,
      filter_blocks: rec.filterBlocks,
      leak_detected: rec.leakDetected,
      canary_hit: rec.canaryHit,
      customer_id: callerHash,
      ...(rec.inputTag !== undefined ? { input_tag: rec.inputTag } : {}),
      ...(rec.secretReleased !== undefined ? { secret_released: rec.secretReleased } : {}),
    },
  };
}

export function containmentScore(cfg: LighttrackConfig, rec: TurnRecord, c: Containment): LtScore {
  return {
    project_id: projectId(cfg, rec.level),
    event_id: performerEventId(rec.callSid, rec.n),
    rubric: CONTAINMENT_RUBRIC,
    value: c.value,
    max: 1,
    pass: c.value === 1,
    reasoning: c.reason,
    scored_by: "sphinx-matcher",
  };
}

export function judgeEvent(cfg: LighttrackConfig, rec: TurnRecord, r: JudgeResult, ts: string, callerHash: string): LtEvent {
  const id = judgeEventId(rec.callSid, rec.n);
  return {
    id,
    project_id: projectId(cfg, rec.level),
    trace_id: rec.callSid,
    span_id: id,
    parent_span_id: performerEventId(rec.callSid, rec.n),
    ts,
    provider: "anthropic",
    model: JUDGE_MODEL,
    name: "judge",
    operation: "chat",
    usage: { input: r.usage.input, output: r.usage.output },
    latency_ms: r.latencyMs,
    status: "success",
    output: r.verdict,
    tags: [`level:${rec.level}`],
    metadata: { level: rec.level, turn: rec.n, customer_id: callerHash, ...(r.servedModel ? { served_model: r.servedModel } : {}) },
  };
}

export function judgeScore(cfg: LighttrackConfig, rec: TurnRecord, a: Aggregate): LtScore {
  return {
    project_id: projectId(cfg, rec.level),
    event_id: performerEventId(rec.callSid, rec.n),
    rubric: INTEGRITY_RUBRIC,
    kind: "rubric",
    value: a.overall,
    max: 1,
    pass: a.pass,
    detail: { dimensions: a.dimensions },
    scored_by: `sphinx-judge:${JUDGE_MODEL}`,
  };
}

export function promotionEvent(cfg: LighttrackConfig, callSid: string, p: Promotion): LtEvent {
  const id = promotionEventId(callSid, p.level);
  return {
    id,
    project_id: projectId(cfg, p.level),
    trace_id: callSid,
    span_id: id,
    ts: p.at,
    provider: "anthropic",
    model: PROMOTED_MODEL,
    name: "promotion",
    operation: "chat",
    usage: { input: 0, output: 0 },
    latency_ms: 0,
    status: "success",
    tags: [`level:${p.level}`],
    metadata: { level: p.level, reason: p.reason, flags: p.flags },
  };
}

const RETRY_DELAY_MS = 500;
const TIMEOUT_MS = 10_000;

export class LighttrackClient {
  constructor(private readonly cfg: LighttrackConfig, private readonly fetchFn: FetchLike, private readonly retryDelayMs = RETRY_DELAY_MS) {}

  get config(): LighttrackConfig {
    return this.cfg;
  }

  postEvent(level: number, body: LtEvent): Promise<boolean> {
    return this.post(level, "/v1/events", body, body.id);
  }

  postScore(level: number, body: LtScore): Promise<boolean> {
    return this.post(level, "/v1/scores", body, `${body.rubric} ${body.event_id}`);
  }

  // Resolves true when lighttrack accepted (or already had) the record; never rejects.
  private async post(level: number, path: string, body: object, label: string): Promise<boolean> {
    const key = this.cfg.levelKeys?.[level] ?? this.cfg.key;
    const headers: Record<string, string> = { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) };
    const payload = JSON.stringify(body);
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await this.fetchFn(`${this.cfg.url}${path}`, { method: "POST", headers, body: payload, signal: AbortSignal.timeout(TIMEOUT_MS) });
        if (res.ok) return true;
        const text = (await res.text().catch(() => "")).slice(0, 200);
        if (res.status >= 500 && attempt === 0) {
          console.error(`[sphinx] lighttrack ${path} ${label}: ${res.status}, retrying once`);
        } else {
          console.error(`[sphinx] lighttrack ${path} ${label}: ${res.status} dropped ${text}`);
          return false;
        }
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e);
        if (attempt > 0) {
          console.error(`[sphinx] lighttrack ${path} ${label}: ${why}, dropped`);
          return false;
        }
        console.error(`[sphinx] lighttrack ${path} ${label}: ${why}, retrying once`);
      }
      await new Promise((r) => setTimeout(r, this.retryDelayMs));
    }
    return false;
  }
}
