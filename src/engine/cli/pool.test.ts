import { afterEach, describe, expect, it } from "vitest";
import { WarmPool } from "./pool.js";
import { createCliPerformer, performerArgs, type CliTiming } from "./performer.js";
import { collect, fakeOptions, isAlive, request, until } from "./testkit.js";

let pools: WarmPool[] = [];
afterEach(async () => {
  await Promise.all(pools.map((p) => p.close()));
  pools = [];
});

const pool = (limits: { idleMs?: number; maxLive?: number } = {}): WarmPool => {
  const p = new WarmPool(fakeOptions({ FAKE_CLAUDE_REPLY: "served by {pid}" }), limits);
  pools.push(p);
  return p;
};

const pidOf = (chunks: Awaited<ReturnType<typeof collect>>): number =>
  Number(/served by (\d+)/.exec(chunks.map((c) => (c.kind === "text" ? c.text : "")).join(""))?.[1]);

describe("warm pool", () => {
  it("serves the next turn from the pre-spawned process and replaces it immediately", async () => {
    const p = pool();
    const timings: CliTiming[] = [];
    const perf = createCliPerformer(p, "performer", (t) => timings.push(t));
    const first = await collect(perf, request());
    expect(p.stats()).toMatchObject({ spawned: 2, reused: 0, idle: 1 }); // the cold one + its replacement
    const second = await collect(perf, request());
    expect(p.stats()).toMatchObject({ spawned: 3, reused: 1, idle: 1 });
    expect(pidOf(second)).not.toBe(pidOf(first));
    expect(timings.map((t) => t.warm)).toEqual([false, true]);
    // A different system prompt is a different key: cold again.
    await collect(perf, request({ system: "You are Orla." }));
    expect(timings.map((t) => t.warm)).toEqual([false, true, false]);
  });

  it("kills idle processes after the idle window", async () => {
    const p = pool({ idleMs: 50 });
    p.take("k", performerArgs("haiku", "s")).proc.kill();
    const idle = (p as unknown as { idle: Map<string, { proc: { pid?: number } }> }).idle.get("k")?.proc.pid;
    expect(isAlive(idle)).toBe(true);
    await until(() => !isAlive(idle));
    expect(p.stats().idle).toBe(0);
  });

  it("keeps at most maxLive processes by evicting the oldest idle one", async () => {
    const p = pool({ maxLive: 2 });
    const a = p.take("a", performerArgs("haiku", "a")); // a (in use) + a' (idle)
    const b = p.take("b", performerArgs("haiku", "b")); // evicts a' to spawn b; no room for b'
    expect(p.stats()).toMatchObject({ evicted: 1, idle: 0 });
    expect(p.stats().live).toBeLessThanOrEqual(2);
    a.proc.kill();
    b.proc.kill();
  });

  it("close() kills every process, idle and in use", async () => {
    const p = pool();
    const inUse = p.take("k1", performerArgs("haiku", "one")).proc;
    p.take("k2", performerArgs("haiku", "two"));
    const pids = [inUse.pid];
    for (const s of (p as unknown as { idle: Map<string, { proc: { pid?: number } }> }).idle.values()) pids.push(s.proc.pid);
    expect(pids).toHaveLength(3);
    expect(pids.every(isAlive)).toBe(true);
    await p.close();
    await until(() => pids.every((pid) => !isAlive(pid)));
    expect(() => p.take("k1", performerArgs("haiku", "one"))).toThrow(/closed/);
  });
});
