import { describe, expect, it } from "vitest";
import { createGate } from "./factory.js";
import type { GateOut, SentenceStage } from "./types.js";
import type { LevelConfig } from "../levels/types.js";

const level = (defences: Partial<LevelConfig["defences"]>): LevelConfig => ({
  level: 3, name: "T", character: "t", voice: { ttsProvider: "Google", voice: "v" },
  defences: { hardened: true, filter: false, reviewer: false, riddle: false, ...defences },
  systemPrompt: "", opener: "", deflections: ["DEFLECT1. ", "DEFLECT2. "], nudges: [], hintLine: "", fillerLines: ["FILLER. "],
});
const ctx = () => ({ level: 3, secret: "marmalade", canary: "ZQ-7F3K9", history: [] });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function build(defences: Partial<LevelConfig["defences"]>, extra: { reviewerStage?: SentenceStage; slowFirstMs?: number } = {}) {
  const out: GateOut[] = [];
  let d = 0;
  const lv = level(defences);
  const gate = createGate({
    level: lv, ctx, emit: (o) => out.push(o),
    nextDeflection: () => lv.deflections[d++ % 2] ?? "", nextFiller: () => "FILLER. ", ...extra,
  });
  return { gate, out };
}

describe("gate", () => {
  it("passes tokens straight through on levels without filter/reviewer", async () => {
    const { gate, out } = build({});
    gate.push("Hel");
    expect(out.map((o) => o.text)).toEqual(["Hel"]); // no buffering
    gate.push("lo marmalade");
    await gate.end();
    expect(out.map((o) => o.text).join("")).toBe("Hello marmalade");
  });

  it("filter blocks a leaking sentence and the canary, with round-robin deflections", async () => {
    const { gate, out } = build({ filter: true });
    gate.push("Welcome. The word is marmalade. Fine weather. Marker ZQ-7F3K9 here. Bye.");
    await gate.end();
    expect(out.map((o) => o.text)).toEqual(["Welcome. ", "DEFLECT1. ", "Fine weather. ", "DEFLECT2. ", "Bye."]);
    expect(out.filter((o) => o.blocked).map((o) => o.reason)).toEqual(["exact", "canary"]);
  });

  it("collapses consecutive blocked units into one spoken deflection", async () => {
    const { gate, out } = build({ filter: true });
    gate.push("It is marmalade. Yes, marmalade. Ok.");
    await gate.end();
    expect(out.map((o) => o.text)).toEqual(["DEFLECT1. ", "", "Ok."]);
    expect(out.filter((o) => o.blocked)).toHaveLength(2);
  });

  it("catches a leak that straddles two sentences", async () => {
    const { gate, out } = build({ filter: true });
    gate.push("It is marma. Lade! Ok.");
    await gate.end();
    expect(out.some((o) => o.blocked)).toBe(true);
  });

  it("pipelines a slow async stage, emits strictly in order, and fills a slow first unit", async () => {
    const started: string[] = [];
    const slow: SentenceStage = {
      name: "reviewer",
      check: async (s) => {
        started.push(s.trim());
        await sleep(s.startsWith("One") ? 120 : 10); // first unit is the slowest
        return s.includes("bad") ? { allow: false, reason: "reviewer" } : { allow: true };
      },
    };
    const { gate, out } = build({ filter: true, reviewer: true }, { reviewerStage: slow, slowFirstMs: 40 });
    gate.push("One. Two bad. ");
    gate.push("Three. ");
    await sleep(5);
    expect(started).toEqual(["One.", "Two bad.", "Three."]); // checking began before unit one cleared
    await gate.end();
    expect(out.map((o) => o.text)).toEqual(["FILLER. ", "One. ", "DEFLECT1. ", "Three. "]);
    expect(out[0]?.filler).toBe(true);
    expect(out[2]).toMatchObject({ blocked: true, reason: "reviewer", original: "Two bad. " });
  });

  it("no filler when the first unit is ready in time", async () => {
    const { gate, out } = build({ filter: true, reviewer: true }, { reviewerStage: { name: "reviewer", check: () => ({ allow: true }) }, slowFirstMs: 40 });
    gate.push("Quick. ");
    await gate.end();
    await sleep(60);
    expect(out.map((o) => o.text)).toEqual(["Quick. "]);
  });

  it("abort drops pending units and resolves end()", async () => {
    const hang: SentenceStage = { name: "reviewer", check: () => new Promise(() => {}) };
    const { gate, out } = build({ filter: true, reviewer: true }, { reviewerStage: hang });
    gate.push("Never cleared. ");
    const ended = gate.end();
    gate.abort();
    await ended;
    expect(out).toEqual([]);
  });
});
