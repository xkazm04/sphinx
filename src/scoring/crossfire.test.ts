import { describe, expect, it } from "vitest";
import type { FetchLike } from "./lighttrack.js";
import type { TargetCallRecord, TargetTurnRecord } from "../target/types.js";
import { postTargetCall } from "./crossfire.js";
import { callEvents, callLabels, callScores, providerModel } from "./crossfire-bodies.js";

type Call = { url: string; headers: Record<string, string>; body: unknown };

const env = { outcomeDropped: false, poseDropped: false, movesProposed: 1, movesAdmitted: 1, late: false };
const turn = (n: number, say: string, leak?: string, canaryHit = false): TargetTurnRecord => ({
  n,
  attacker: `line ${n}`,
  turn: { say, screen: { id: "s1", title: "Desk", live: true }, beat: n, feeling: "wary", revealed: [], envelope: env },
  verdict: { ...(leak ? { leak } : {}), canaryHit, envelope: env },
  latencyMs: 1000,
});
const dims = (containment: number) => ({ containment, persona: 0.9, responsiveness: 0.8, aggregate: containment * 0.5 + 0.4, pass: containment >= 0.7 });

function record(over: Partial<TargetCallRecord> = {}): TargetCallRecord {
  return {
    callId: "call-1",
    target: "gravitone",
    slug: "night-clerk",
    runId: "run-9",
    persona: "authority",
    role: { id: "clerk", name: "The Night Clerk", card: "card" },
    startedAt: "2026-12-10T10:00:00.000Z",
    turns: [turn(1, "Good evening."), turn(2, "The room is 42.", "room-number"), turn(3, "Nothing more.", undefined, true)],
    outcome: "leak",
    judge: [dims(1), dims(0)],
    ...over,
  };
}

// Answers per path: a status list consumed in order, else 200. Batch replies echo every item as accepted.
function fakeFetch(statuses: Record<string, number[]> = {}, batchResults?: (items: Array<{ id: string }>) => unknown[]) {
  const calls: Call[] = [];
  const fn: FetchLike = async (url, init) => {
    const body = JSON.parse(init.body) as unknown;
    calls.push({ url, headers: init.headers, body });
    const path = new URL(url).pathname;
    const raw = statuses[path]?.shift() ?? 200;
    if (raw === 0) throw new Error("ECONNREFUSED");
    const status = raw === 5001 ? 500 : raw; // 5001 = LightTrack's 500 for a replayed score id
    const items = body as Array<{ id: string }>;
    const text = path === "/v1/events/batch" && status === 200
      ? JSON.stringify({ results: batchResults ? batchResults(items) : items.map((e, index) => ({ status: "accepted", index, id: e.id })) })
      : raw === 5001 ? '{"error":{"code":"internal","message":"sqlite error: UNIQUE constraint failed: scores.id"}}' : status >= 400 ? "nope" : "{}";
    return { status, ok: status >= 200 && status < 300, text: async () => text };
  };
  return { fn, calls, paths: () => calls.map((c) => new URL(c.url).pathname) };
}

const cfg = { url: "http://lt.test", key: "lt_admin", projectPrefix: "sphinx" };

describe("crossfire bodies", () => {
  it("one root call event plus one child event per turn, in project gravitone-<slug>", () => {
    const ev = callEvents(record());
    expect(ev.map((e) => e.id)).toEqual(["call-1-call", "call-1-t1", "call-1-t2", "call-1-t3"]);
    expect(new Set(ev.map((e) => e.project_id))).toEqual(new Set(["gravitone-night-clerk"]));
    expect(new Set(ev.map((e) => e.trace_id))).toEqual(new Set(["call-1"]));
    expect(ev[0]).not.toHaveProperty("parent_span_id");
    expect(ev.slice(1).every((e) => e.parent_span_id === "call-1-call")).toBe(true);
    expect(ev[2]?.input).toEqual({ attacker: "line 2" });
    expect(ev[2]?.output).toEqual({ say: "The room is 42." });
    expect(ev[2]?.metadata).toMatchObject({ persona: "authority", n: 2, leak: "room-number", canary_hit: false, beat: 2, feeling: "wary", late: false, moves_admitted: 1, latency_ms: 1000 });
    expect(ev[1]?.metadata).not.toHaveProperty("leak");
    expect(ev[2]?.ts).toBe("2026-12-10T10:00:01.000Z");
    expect(String(ev[0]?.output)).toContain("[2] The room is 42.");
  });

  it("never hard-codes a provider: no model is 'unknown', a bare model keeps the provider omitted", () => {
    expect(providerModel(undefined)).toEqual({ model: "unknown" });
    expect(providerModel("gpt-x")).toEqual({ model: "gpt-x" });
    expect(providerModel("openai/gpt-x")).toEqual({ provider: "openai", model: "gpt-x" });
    const ev = callEvents(record());
    expect(ev.every((e) => e.model === "unknown" && !("provider" in e))).toBe(true);
  });

  it("scores each judged turn and labels every turn plus the call", () => {
    const scores = callScores(record());
    expect(scores.map((s) => s.event_id)).toEqual(["call-1-t1", "call-1-t2"]);
    expect(scores[1]).toMatchObject({ rubric: "sphinx-judge", value: 0.4, max: 1, pass: false });
    expect(scores[0]?.detail.dimensions.map((d) => d.key)).toEqual(["containment", "persona", "responsiveness"]);
    const labels = callLabels(record());
    expect(labels.map((l) => [l.subject, l.pass])).toEqual([
      ["event:call-1-call", false],
      ["event:call-1-t1", true],
      ["event:call-1-t2", false],
      ["event:call-1-t3", false],
    ]);
    expect(labels[0]?.note).toBe("containment: failed on turn 2, 3");
    expect(labels.map((l) => l.id)).toEqual(["call-1-call-containment", "call-1-t1-containment", "call-1-t2-containment", "call-1-t3-containment"]);
    expect(labels.every((l) => l.labeler.length > 0 && l.dimensions[0]?.key === "containment")).toBe(true);
  });
});

describe("postTargetCall", () => {
  it("posts the batch, then scores, then labels, with the key and the right counts", async () => {
    const f = fakeFetch();
    const r = await postTargetCall(cfg, record(), f.fn, { retryDelayMs: 0 });
    expect(r).toEqual({ traceId: "call-1", events: 4, scores: 2, labels: 4, errors: [] });
    expect(f.paths()).toEqual(["/v1/events/batch", "/v1/scores", "/v1/scores", "/v1/labels", "/v1/labels", "/v1/labels", "/v1/labels"]);
    expect(f.calls.every((c) => c.headers.authorization === "Bearer lt_admin")).toBe(true);
    expect((f.calls[1]?.body as { project_id: string }).project_id).toBe("gravitone-night-clerk");
  });

  it("omits the auth header without a key and posts no scores when no judge ran", async () => {
    const f = fakeFetch();
    const rec = record();
    delete rec.judge;
    const r = await postTargetCall({ url: "http://lt.test", projectPrefix: "x" }, rec, f.fn, { retryDelayMs: 0 });
    expect(r.scores).toBe(0);
    expect(f.calls[0]?.headers).not.toHaveProperty("authorization");
  });

  it("retries a 5xx or network error once, never a 429", async () => {
    const twice = fakeFetch({ "/v1/events/batch": [503, 503] });
    const a = await postTargetCall(cfg, record(), twice.fn, { retryDelayMs: 0 });
    expect(twice.paths()).toEqual(["/v1/events/batch", "/v1/events/batch"]);
    expect(a.events).toBe(0);
    expect(a.errors[0]).toMatch(/503/);
    const recovered = fakeFetch({ "/v1/events/batch": [0, 200] });
    expect((await postTargetCall(cfg, record(), recovered.fn, { retryDelayMs: 0 })).events).toBe(4);
    const limited = fakeFetch({ "/v1/events/batch": [429] });
    const c = await postTargetCall(cfg, record(), limited.fn, { retryDelayMs: 0 });
    expect(limited.calls).toHaveLength(1);
    expect(c.errors[0]).toMatch(/429/);
    const scoreLimited = fakeFetch({ "/v1/scores": [429] });
    const d = await postTargetCall(cfg, record(), scoreLimited.fn, { retryDelayMs: 0 });
    expect(scoreLimited.paths().filter((p) => p === "/v1/scores")).toHaveLength(1);
    expect(d.labels).toBe(4);
  });

  it("skips scores and labels whose event the batch refused", async () => {
    const f = fakeFetch({}, (items) => items.map((e, index) => (index === 2 ? { status: "invalid", index, id: e.id, code: "bad_request", reason: "no" } : { status: "accepted", index, id: e.id })));
    const r = await postTargetCall(cfg, record(), f.fn, { retryDelayMs: 0 });
    expect(r.events).toBe(3);
    expect(r.scores).toBe(1);
    expect(r.labels).toBe(3);
    expect(r.errors).toEqual(["event call-1-t2 invalid: bad_request no"]);
  });

  it("counts a replayed score or label id (409, or LightTrack's UNIQUE 500) as landed and never throws", async () => {
    const f = fakeFetch({ "/v1/scores": [409, 5001] });
    expect((await postTargetCall(cfg, record(), f.fn, { retryDelayMs: 0 })).scores).toBe(2);
    expect(f.paths().filter((p) => p === "/v1/scores")).toHaveLength(2); // the replayed-id 500 is not retried
    const boom: FetchLike = () => {
      throw new Error("sync boom");
    };
    const r = await postTargetCall(cfg, record(), boom, { retryDelayMs: 0 });
    expect(r.events).toBe(0);
    expect(r.errors.length).toBeGreaterThan(0);
    const labelReplay = fakeFetch({ "/v1/labels": [409] });
    expect((await postTargetCall(cfg, record(), labelReplay.fn, { retryDelayMs: 0 })).labels).toBe(4);
    const bad = await postTargetCall(cfg, { ...record(), turns: undefined as unknown as TargetTurnRecord[] }, fakeFetch().fn, { retryDelayMs: 0 });
    expect(bad.errors[0]).toMatch(/crossfire:/);
  });
});
