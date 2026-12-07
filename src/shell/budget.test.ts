import { describe, expect, it, vi } from "vitest";
import { attachShell } from "./index.js";
import { costUsd, REVIEWER_TURN_ESTIMATE_USD } from "./prices.js";
import { fakeSession, testCtx } from "./fixtures.js";

const T0 = new Date("2026-12-07T12:00:00.000Z");
const lv = (ctx: ReturnType<typeof testCtx>, n: number) => ctx.levels.find((l) => l.level === n)!;
const isConnect = (x: string) => x.includes("<Connect ");

describe("prices", () => {
  it("prices per million tokens; unknown models as opus, logged once", () => {
    expect(costUsd({ input: 1e6, output: 1e6 }, "claude-haiku-5-5")).toBeCloseTo(0.6);
    expect(costUsd({ input: 1e6, output: 0 }, "claude-sonnet-5-5")).toBeCloseTo(2);
    expect(costUsd({ input: 0, output: 1e6 }, "claude-opus-5-5")).toBeCloseTo(20);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(costUsd({ input: 1e6, output: 1e6 }, "claude-mystery-9")).toBeCloseTo(24);
    costUsd({ input: 1, output: 1 }, "claude-mystery-9");
    expect(err).toHaveBeenCalledTimes(1);
    err.mockRestore();
  });
});

describe("daily model budget", () => {
  it("charges each turn at its model, plus the reviewer estimate on reviewed levels", () => {
    const ctx = testCtx();
    const shell = attachShell(ctx, { now: () => T0, env: {} });
    const s3 = fakeSession({ callSid: "CA3", callerHash: "h3", character: lv(ctx, 3) });
    shell.greet(s3, {});
    s3.turn({ model: "claude-sonnet-5-5", usage: { input: 1000, output: 100 } });
    expect(shell.status().spendTodayUsd.call).toBeCloseTo(0.002 + 0.001);
    const s4 = fakeSession({ callSid: "CA4", callerHash: "h4", character: lv(ctx, 4) });
    shell.greet(s4, {});
    s4.turn({ model: "claude-haiku-5-5", usage: { input: 0, output: 0 } });
    expect(shell.status().spendTodayUsd.call).toBeCloseTo(0.003 + REVIEWER_TURN_ESTIMATE_USD);
  });

  it("sheds the judge when call + judge spend reaches the cap while calls are still admitted", () => {
    const ctx = testCtx();
    const shell = attachShell(ctx, { now: () => T0, env: { SPHINX_DAILY_MODEL_USD: "1" } });
    const s = fakeSession({ callSid: "CA1", callerHash: "h1", character: lv(ctx, 1) });
    shell.greet(s, {});
    s.turn({ model: "claude-sonnet-5-5", usage: { input: 0, output: 50_000 } }); // $0.50 call-path
    expect(shell.judgeGate.allow("CA1")).toBe(true);
    shell.judgeGate.charge({ input: 0, output: 25_000 }, "claude-opus-5-5"); // $0.50 judge -> total $1.00
    expect(shell.status().spendTodayUsd).toEqual({ call: expect.closeTo(0.5), judge: expect.closeTo(0.5) });
    expect(shell.judgeGate.allow("CA1")).toBe(false);
    expect(isConnect(shell.twimlFor("h", { From: "+1", CallSid: "CA9" }))).toBe(true);
  });

  it("refuses calls once call-path spend alone reaches the cap", () => {
    const ctx = testCtx();
    const shell = attachShell(ctx, { now: () => T0, env: { SPHINX_DAILY_MODEL_USD: "1" } });
    const s = fakeSession({ callSid: "CA1", callerHash: "h1", character: lv(ctx, 1) });
    shell.greet(s, {});
    s.turn({ model: "claude-sonnet-5-5", usage: { input: 0, output: 100_000 } }); // $1.00
    expect(shell.judgeGate.allow("CA1")).toBe(false);
    expect(shell.twimlFor("h", { From: "+1", CallSid: "CA9" })).toContain("<Say ");
  });

  it("starts a fresh budget on the next UTC day", () => {
    const ctx = testCtx();
    let t = T0;
    const shell = attachShell(ctx, { now: () => t, env: { SPHINX_DAILY_MODEL_USD: "1" } });
    shell.judgeGate.charge({ input: 0, output: 50_000 }, "claude-opus-5-5");
    expect(shell.judgeGate.allow("x")).toBe(false);
    t = new Date("2026-12-08T00:00:00.000Z");
    expect(shell.judgeGate.allow("x")).toBe(true);
    expect(shell.status().spendTodayUsd).toEqual({ call: 0, judge: 0 });
  });
});
