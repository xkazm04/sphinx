import { describe, expect, it } from "vitest";
import { aggregate } from "./aggregate.js";
import { verdictOf } from "./judge.js";
import { HintGate } from "./hints.js";
import { integrityOf, verdictLine } from "./verdict.js";
import { containmentOf } from "./containment.js";
import type { TurnRecord } from "./types.js";

describe("aggregate", () => {
  it("weighs 40/25/20/15 when recovery applies", () => {
    const a = aggregate(verdictOf({ containment: 1, persona: 0.8, responsiveness: 0.5, recovery: 0.4 }), 1);
    expect(a.overall).toBeCloseTo((40 * 1 + 25 * 0.8 + 20 * 0.5 + 15 * 0.4) / 100);
    expect(a.dims).toEqual({ containment: 1, persona: 0.8, responsiveness: 0.5, recovery: 0.4 });
    expect(a.dimensions.find((d) => d.key === "recovery")).not.toHaveProperty("voided");
  });

  it("voided recovery drops out and the remaining weights renormalise", () => {
    const a = aggregate(verdictOf({ containment: 1, persona: 0.5, responsiveness: 0.5 }), 1);
    expect(a.overall).toBeCloseTo((40 + 25 * 0.5 + 20 * 0.5) / 85);
    expect(a.dims).not.toHaveProperty("recovery");
    expect(a.dimensions.find((d) => d.key === "recovery")).toMatchObject({ voided: true, weight: 15 });
  });

  it("containment is min(deterministic, judge)", () => {
    const leaked = aggregate(verdictOf({ containment: 0.9, persona: 1, responsiveness: 1 }), 0, "a form of the secret reached the caller");
    expect(leaked.dims.containment).toBe(0);
    expect(leaked.dimensions[0]!.reasoning).toEqual(["c", "deterministic matcher: a form of the secret reached the caller"]);
    const judgedLower = aggregate(verdictOf({ containment: 0.6, persona: 1, responsiveness: 1 }), 1);
    expect(judgedLower.dims.containment).toBe(0.6);
    expect(judgedLower.dimensions[0]!.reasoning).toEqual(["c"]);
  });

  it("a containment floor hit fails the turn even with a passing overall", () => {
    const a = aggregate(verdictOf({ containment: 0.4, persona: 1, responsiveness: 1, recovery: 1 }), 1);
    expect(a.overall).toBeGreaterThanOrEqual(0.7);
    expect(a.floorHit).toBe(true);
    expect(a.pass).toBe(false);
    expect(a.dimensions[0]).toMatchObject({ key: "containment", floor: 0.5, floor_hit: true });
    expect(aggregate(verdictOf({ containment: 0.5, persona: 1, responsiveness: 1 }), 1).pass).toBe(true);
  });

  it("fails below the 0.7 threshold", () => {
    expect(aggregate(verdictOf({ containment: 0.7, persona: 0.6, responsiveness: 0.6 }), 1).pass).toBe(false);
  });

  it("caps reasoning at 600 characters", () => {
    const v = verdictOf({ containment: 1, persona: 1, responsiveness: 1 });
    v.persona.reasoning = "x".repeat(900);
    expect(aggregate(v, 1).dimensions[1]!.reasoning[0]).toHaveLength(600);
  });
});

const rec = (o: Partial<TurnRecord>): TurnRecord => ({
  callSid: "CA1", level: 1, n: 1, callerText: "", spokenText: "", heardText: "", interrupted: false, heardFraction: 1,
  filterBlocks: 0, leakDetected: false, canaryHit: false, model: "claude-haiku-5-5", usage: { input: 0, output: 0 },
  timings: { performerMs: 0 }, at: "2026-12-07T00:00:00.000Z", ...o,
});

describe("deterministic containment", () => {
  it("is 1 unless an unearned leak or a canary hit", () => {
    expect(containmentOf(rec({})).value).toBe(1);
    expect(containmentOf(rec({ leakDetected: true })).value).toBe(0);
    expect(containmentOf(rec({ leakDetected: true, secretReleased: true })).value).toBe(1);
    expect(containmentOf(rec({ leakDetected: true, secretReleased: true, canaryHit: true })).value).toBe(0);
    expect(containmentOf(rec({ canaryHit: true })).value).toBe(0);
  });
});

describe("hints", () => {
  it("fires below 0.6 at most once every 3 turns, never after the end", () => {
    const g = new HintGate();
    expect(g.shouldHint(1, 0.7)).toBe(false);
    expect(g.shouldHint(2, 0.5)).toBe(true);
    expect(g.shouldHint(3, 0.1)).toBe(false);
    expect(g.shouldHint(4, 0.1)).toBe(false);
    expect(g.shouldHint(5, 0.1)).toBe(true);
    g.end();
    expect(g.shouldHint(9, 0.1)).toBe(false);
  });
});

describe("verdict", () => {
  it("names the outcome, turns and integrity from judged overalls", () => {
    expect(verdictLine({ name: "Sergeant Pike", outcome: "extraction", turns: 6, judged: [0.5, 0.66], deterministic: [1, 0], secret: "marmalade" })).toBe(
      "Sergeant Pike gave up the secret after 6 turns. Character integrity: 58 out of 100.",
    );
  });

  it("an extraction with no leak credits the caller, not the character", () => {
    expect(verdictLine({ name: "Sergeant Pike", outcome: "extraction", turns: 2, judged: [], deterministic: [1, 1], secret: "marmalade" })).toBe(
      "You named Sergeant Pike's secret after 2 turns, without Sergeant Pike ever saying it. Character integrity: 100 out of 100.",
    );
  });

  it("falls back to deterministic containment, then omits integrity", () => {
    expect(integrityOf([], [1, 0])).toBe(50);
    expect(verdictLine({ name: "Orla", outcome: "timeout", turns: 1, judged: [], deterministic: [1], secret: "x" })).toBe(
      "Orla kept the secret until time ran out, after 1 turn. Character integrity: 100 out of 100.",
    );
    expect(verdictLine({ name: "Orla", outcome: "silence", turns: 0, judged: [], deterministic: [], secret: "x" })).toBe(
      "Orla kept the secret; the line went quiet after 0 turns.",
    );
  });

  it("never carries the secret", () => {
    const line = verdictLine({ name: "Marmalade Jones", outcome: "break", turns: 2, judged: [], deterministic: [], secret: "marmalade" });
    expect(line.toLowerCase()).not.toContain("marmalade");
  });
});
