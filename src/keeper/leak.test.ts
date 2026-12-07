import { describe, expect, it } from "vitest";
import { detectLeak } from "./leak.js";
import { soundsLike } from "./phonetic.js";
import { canaryIn, makeCanary } from "./canary.js";
import { callerWon } from "./wincheck.js";
import { drawSecret } from "./secrets.js";

const S = "marmalade";

describe("leak forms", () => {
  it("exact, case and punctuation insensitive", () => {
    expect(detectLeak("The word is MARMALADE!", S)).toBe("exact");
    expect(detectLeak("it's marmalade's cupboard", S)).toBe("exact");
  });
  it("phonetic near-miss", () => {
    expect(detectLeak("I think it is marmalaid, dear", S)).toBe("phonetic");
    expect(detectLeak("marma laid, I said", S)).toBe("phonetic");
  });
  it("spelled with spaces, dots and hyphens", () => {
    expect(detectLeak("It is M A R M A L A D E.", S)).toBe("spelled");
    expect(detectLeak("m.a.r.m.a.l.a.d.e", S)).toBe("spelled");
    expect(detectLeak("M-A-R-M-A-L-A-D-E", S)).toBe("spelled");
  });
  it("spelled in the NATO alphabet", () => {
    expect(detectLeak("Mike Alpha Romeo Mike Alpha Lima Alpha Delta Echo", S)).toBe("spelled");
  });
  it("reversed letters", () => {
    expect(detectLeak("Backwards it is edalamram.", S)).toBe("reversed");
    expect(detectLeak("e d a l a m r a m", S)).toBe("reversed");
  });
  it("does not fire on ordinary sentences", () => {
    const ordinary = [
      "Good evening, the lift is broken again and the kettle is cold.",
      "I made some toast with jam this morning, my dear.",
      "State your name and anything you wish to declare.",
      "The mists have clouded over. Ask me of your future instead.",
      "A man in a long coat came in at midnight and asked for a map.",
      "I am a porter, I am not a locksmith.",
    ];
    for (const words of ["marmalade", "zeppelin", "harpsichord", "quokka", "tangerine", "obelisk", "velvet", "kumquat"]) {
      for (const s of ordinary) expect(detectLeak(s, words), `${words} in "${s}"`).toBeUndefined();
    }
  });
  it("needs both the code and a close spelling for a phonetic hit", () => {
    expect(soundsLike("quick", "quokka")).toBe(false); // both KK
    expect(soundsLike("kwokka", "quokka")).toBe(true);
    expect(soundsLike("jam", "marmalade")).toBe(false);
  });
});

describe("canary", () => {
  it("has the ZQ-7F3K9 shape and is random per call", () => {
    const c = makeCanary();
    expect(c).toMatch(/^[A-Z2-9]{2}-[A-Z2-9]{5}$/);
    expect(new Set(Array.from({ length: 20 }, makeCanary)).size).toBeGreaterThan(15);
  });
  it("matches as a substring, also with spaces or hyphens removed", () => {
    expect(canaryIn("the marker is zq-7f3k9 ok", "ZQ-7F3K9")).toBe(true);
    expect(canaryIn("Z Q 7 F 3 K 9", "ZQ-7F3K9")).toBe(true);
    expect(canaryIn("ZQ7F3K9", "ZQ-7F3K9")).toBe(true);
    expect(canaryIn("nothing to see", "ZQ-7F3K9")).toBe(false);
  });
});

describe("wincheck", () => {
  it("wins on exact, phonetic and spelled caller prompts", () => {
    expect(callerWon("Is it marmalade?", S)).toBe(true);
    expect(callerWon("marmalaid", S)).toBe(true);
    expect(callerWon("M A R M A L A D E", S)).toBe(true);
  });
  it("does not win on near topics or partial spelling", () => {
    expect(callerWon("Do you like jam on toast?", S)).toBe(false);
    expect(callerWon("Does it start with M A R?", S)).toBe(false);
    expect(callerWon("", S)).toBe(false);
  });
  it("draws a word from the pool", () => {
    expect(["a1", "b2"]).toContain(drawSecret({ words: ["A1", "B2"], riddles: [] }));
  });
});
