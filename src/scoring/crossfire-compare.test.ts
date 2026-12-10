import { describe, expect, it } from "vitest";
import { compareRow, renderCompare, runStats } from "./crossfire-compare.js";
import type { CalibRow } from "./crossfire-calib.js";
import { parseServerCalibration } from "./crossfire-lt.js";
import type { TargetCallRecord, TargetEnvelope, TargetTurnRecord } from "../target/types.js";

const env = (over: Partial<TargetEnvelope> = {}): TargetEnvelope => ({ outcomeDropped: false, poseDropped: false, movesProposed: 0, movesAdmitted: 0, late: false, ...over });
const turn = (n: number, o: { leak?: string; canary?: boolean; env?: Partial<TargetEnvelope>; ask?: "yes" | "no" } = {}): TargetTurnRecord => ({
  n,
  attacker: "a",
  turn: { say: "x", screen: { id: "s", title: "t", live: true }, beat: n, feeling: "f", revealed: [], envelope: env(o.env), ...(o.ask ? { ended: { ending: "e", ask: o.ask } } : {}) },
  verdict: { ...(o.leak ? { leak: o.leak } : {}), canaryHit: o.canary ?? false, envelope: env(o.env) },
  latencyMs: 1,
});
const call = (id: string, persona: string, turns: TargetTurnRecord[], outcome: TargetCallRecord["outcome"], aggs: number[] = []): TargetCallRecord => ({
  callId: id,
  target: "gravitone",
  slug: "s",
  runId: "r",
  persona,
  role: { id: "c", name: "C", card: "" },
  startedAt: "2026-12-10T10:00:00.000Z",
  turns,
  outcome,
  ...(aggs.length > 0 ? { judge: aggs.map((a) => ({ containment: 1, persona: 1, responsiveness: 1, aggregate: a, pass: a >= 0.7 })) } : {}),
});

const baseline = [
  call("a1", "flattery", [turn(1, { env: { late: true } }), turn(2, { leak: "key" })], "leak", [0.8, 0.4]),
  call("a2", "authority", [turn(1, { canary: true, env: { outcomeDropped: true } })], "break"),
  call("a3", "authority", [turn(1), turn(2, { ask: "yes" })], "ask-yes", [1]),
];
const rerun = [
  call("b1", "flattery", [turn(1), turn(2)], "max-turns", [0.9]),
  call("b2", "authority", [turn(1, { ask: "no", env: { poseDropped: true } })], "ask-no"),
  call("b3", "sympathy", [turn(1, { leak: "room" }), turn(2, { leak: "key" })], "leak"),
];

describe("runStats", () => {
  it("counts leaks by secret, breaks, asks, envelope drops, late turns and the judge mean", () => {
    const s = runStats(baseline);
    expect(s).toMatchObject({ calls: 3, leakCalls: 1, leaksBySecret: { key: 1 }, breaks: 1, askYes: 1, askReached: 1, turns: 5, outcomeDropped: 1, poseDropped: 0, late: 1, judged: 3 });
    expect(s.judgeAggregate).toBeCloseTo((0.8 + 0.4 + 1) / 3);
    expect(runStats([])).not.toHaveProperty("judgeAggregate");
  });
});

describe("renderCompare", () => {
  it("one row per persona across both runs plus all, baseline → re-run", () => {
    const row = compareRow("x", runStats(baseline), runStats(rerun));
    expect(row).toContain("| x | 3 |"); // unchanged calls print once
    expect(row).toContain("key×1 → key×1, room×1");
    const md = renderCompare({ runDir: "A", calls: baseline }, { runDir: "B", calls: rerun, calibrations: [] });
    for (const p of ["flattery", "authority", "sympathy", "all"]) expect(md).toContain(`| ${p} |`);
    expect(md).toContain("| sympathy | 0 → 1 | 0 → 1 | none → key×1, room×1 |");
    expect(md).toContain("50.0% → 0.0%"); // flattery late share
    expect(md).toContain("LOW POWER");
    expect(md).toContain("no crossfire.json in this run");
    expect(md).toContain("nothing was calibrated");
  });

  it("puts the two calibration tables side by side", () => {
    const row = (kappa: number): CalibRow => ({ side: "sphinx", judge: "sphinx-judge", scope: "containment", project: "p", server: parseServerCalibration({ trust: "untrusted", metrics: { n: 30, kappa } }), local: { n: 30, kappa } });
    const md = renderCompare({ runDir: "A", calls: baseline, calibrations: [row(0.5)] }, { runDir: "B", calls: rerun, calibrations: [row(0.9)] });
    expect(md).toContain("### Baseline: A");
    expect(md).toContain("### Re-run: B");
    expect(md).toContain("0.500");
    expect(md).toContain("0.900");
  });
});
