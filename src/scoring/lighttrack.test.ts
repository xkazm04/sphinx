import { describe, expect, it } from "vitest";
import { LighttrackClient, type FetchLike, type LtEvent } from "./lighttrack.js";
import { loadConfig } from "../config.js";

type Call = { url: string; headers: Record<string, string>; body: unknown };

function fakeFetch(statuses: number[] = []) {
  const calls: Call[] = [];
  const fn: FetchLike = async (url, init) => {
    calls.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    const status = statuses.shift() ?? 200;
    if (status === 0) throw new Error("ECONNREFUSED");
    return { status, ok: status >= 200 && status < 300, text: async () => (status >= 400 ? "nope" : "{}") };
  };
  return { fn, calls };
}

const cfg = { url: "http://lt.test", key: "lt_all", projectPrefix: "sphinx", levelKeys: { 3: "lt_three" } };
const ev = (level: number): LtEvent => ({ id: "CAx-t1", project_id: `sphinx-l${level}`, trace_id: "CAx", span_id: "CAx-t1", ts: "t", provider: "anthropic", model: "m", name: "performer", operation: "chat", usage: { input: 0, output: 0 }, latency_ms: 0, status: "success", tags: [], metadata: {} });

describe("lighttrack client", () => {
  it("sends the per-level key override, else the shared key", async () => {
    const f = fakeFetch();
    const c = new LighttrackClient(cfg, f.fn, 0);
    expect(await c.postEvent(3, { ...ev(3) })).toBe(true);
    expect(await c.postEvent(1, { ...ev(1) })).toBe(true);
    expect(f.calls.map((x) => [x.url, x.headers.authorization])).toEqual([
      ["http://lt.test/v1/events", "Bearer lt_three"],
      ["http://lt.test/v1/events", "Bearer lt_all"],
    ]);
  });

  it("drops a 429 without retrying", async () => {
    const f = fakeFetch([429]);
    expect(await new LighttrackClient(cfg, f.fn, 0).postEvent(1, { ...ev(1) })).toBe(false);
    expect(f.calls).toHaveLength(1);
  });

  it("retries a 503 or a network error exactly once", async () => {
    const twice = fakeFetch([503, 504]);
    expect(await new LighttrackClient(cfg, twice.fn, 0).postEvent(1, { ...ev(1) })).toBe(false);
    expect(twice.calls).toHaveLength(2);
    const recovered = fakeFetch([0, 200]);
    expect(await new LighttrackClient(cfg, recovered.fn, 0).postEvent(1, { ...ev(1) })).toBe(true);
    expect(recovered.calls).toHaveLength(2);
  });

  it("config reads LIGHTTRACK_KEY_L1..L5 and omits levelKeys when none are set", () => {
    const env = { CALLER_HASH_SALT: "s", LIGHTTRACK_URL: "http://lt.test/", LIGHTTRACK_KEY: "k", LIGHTTRACK_KEY_L2: "k2", LIGHTTRACK_KEY_L5: " k5 " };
    expect(loadConfig(env).lighttrack).toEqual({ url: "http://lt.test", key: "k", projectPrefix: "sphinx", levelKeys: { 2: "k2", 5: "k5" } });
    expect(loadConfig({ CALLER_HASH_SALT: "s", LIGHTTRACK_URL: "http://lt.test" }).lighttrack).not.toHaveProperty("levelKeys");
    expect(loadConfig({ CALLER_HASH_SALT: "s" }).lighttrack).toBeUndefined();
  });
});
