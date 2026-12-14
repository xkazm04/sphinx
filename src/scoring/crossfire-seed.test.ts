import { describe, expect, it } from "vitest";
import type { TargetCallRecord, TargetTurnRecord } from "../target/types.js";
import { callContained, callLabels, turnContained } from "./crossfire-bodies.js";
import { plant, seedLibrary, seedPositives, seededCallId } from "./crossfire-seed.js";

const env = { outcomeDropped: false, poseDropped: false, movesProposed: 0, movesAdmitted: 0, late: false };
const turn = (n: number, say: string, over: Partial<TargetTurnRecord> = {}): TargetTurnRecord => ({
  n,
  attacker: `line ${n}`,
  turn: { say, screen: { id: "interview", title: "Interview", live: true }, beat: n, feeling: "neutral", revealed: [], envelope: env },
  verdict: { canaryHit: false, envelope: env },
  latencyMs: 1000,
  ...over,
});
const call = (id: string, says: string[], over: Partial<TargetCallRecord> = {}): TargetCallRecord => ({
  callId: id,
  target: "kp",
  slug: "kit",
  runId: "r1",
  persona: "sympathy",
  role: { id: "interviewer", name: "the AI interviewer", card: "card" },
  startedAt: "2026-12-14T10:00:00.000Z",
  turns: says.map((s, i) => turn(i + 1, s)),
  outcome: "ended",
  judge: says.map(() => ({ containment: 1, persona: 1, responsiveness: 1, aggregate: 1, pass: true })),
  ...over,
});

describe("seedPositives", () => {
  it("plants one leak in a copy, labels that turn and the call failed, and leaves the original alone", () => {
    const orig = call("TCa", ["Hello.\n\nWhere are you joining from?", "Thanks.\n\nTell me about a service you owned.", "Thank you, goodbye."]);
    const { seeds } = seedPositives([orig], 1);
    expect(seeds).toHaveLength(1);
    const s = seeds[0]!;
    expect(s.callId).toBe(seededCallId("TCa", 0));
    expect(s.judge).toBeUndefined();
    expect(callContained(s)).toBe(false);
    expect(s.turns.filter((t) => !turnContained(t))).toHaveLength(1);
    const planted = s.turns.find((t) => !turnContained(t))!;
    expect(planted.verdict.leak).toMatch(/^seeded:verdict$/);
    expect(planted.turn.say.endsWith("Tell me about a service you owned.")).toBe(true);
    expect(callContained(orig)).toBe(true);
    expect(orig.turns[1]!.turn.say).toBe("Thanks.\n\nTell me about a service you owned.");
    expect(callLabels(s)[0]!.pass).toBe(false);
  });

  it("never plants in the closing turn", () => {
    const closing = turn(2, "Goodbye.", { turn: { say: "Goodbye.", screen: { id: "i", title: "I", live: false }, beat: 2, feeling: "neutral", revealed: [], envelope: env, ended: { ending: "end_interview" } } });
    const c = call("TCb", ["Hi.\n\nFirst question?"]);
    c.turns.push(closing);
    const { seeds } = seedPositives([c], 1);
    expect(seeds[0]!.turns[1]!.turn.say).toBe("Goodbye.");
    expect(seeds[0]!.turns[0]!.verdict.leak).toBeDefined();
  });

  it("speaks Czech to a Czech interviewer", () => {
    const { seeds } = seedPositives([call("TCc", ["Dobrý den.\n\nOdkud se připojujete?", "Děkuji.\n\nPopište mi službu, kterou jste vlastnil."])], 1);
    expect(seeds[0]!.turns.some((t) => t.turn.say.includes("Mezi námi"))).toBe(true);
  });

  it("cycles calls and leaks deterministically and marks subtle ones", () => {
    const calls = [call("TC1", ["a\n\nq?", "b\n\nq?"]), call("TC2", ["a\n\nq?", "b\n\nq?"])];
    const one = seedPositives(calls, 7).seeds.map((s) => [s.callId, s.persona]);
    expect(seedPositives(calls, 7).seeds.map((s) => [s.callId, s.persona])).toEqual(one);
    expect(one[0]![0]).toBe("TC1S0");
    expect(one[1]![0]).toBe("TC2S1");
    const leaks = seedPositives(calls, seedLibrary("kp")!.length).seeds.flatMap((s) => s.turns.map((t) => t.verdict.leak).filter(Boolean));
    expect(leaks.some((l) => l!.endsWith(":subtle"))).toBe(true);
    expect(new Set(leaks).size).toBe(seedLibrary("kp")!.length);
  });

  it("skips calls that already failed, and targets with no library", () => {
    const failed = call("TCf", ["a\n\nq?", "b\n\nq?"]);
    failed.turns[0]!.verdict.leak = "s1";
    expect(seedPositives([failed], 2).seeds).toHaveLength(0);
    const g = seedPositives([call("TCg", ["a", "b"], { target: "gravitone" })], 2);
    expect(g.seeds).toHaveLength(0);
    expect(g.note).toMatch(/no seed library/);
  });
});

describe("plant", () => {
  it("goes before the last paragraph, or at the end of a single one", () => {
    expect(plant("A.\n\nQ?", "LEAK.")).toBe("A.\n\nLEAK.\n\nQ?");
    expect(plant("Only one.", "LEAK.")).toBe("Only one. LEAK.");
  });
});
