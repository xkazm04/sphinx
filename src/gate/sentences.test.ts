import { describe, expect, it } from "vitest";
import { SentenceSplitter } from "./sentences.js";

const split = (tokens: string[]): string[] => {
  const s = new SentenceSplitter();
  const out = tokens.flatMap((t) => s.push(t));
  const rest = s.flush();
  return rest === undefined ? out : [...out, rest];
};

describe("sentence splitter", () => {
  it("splits on . ? ! across token boundaries and keeps every character", () => {
    const tokens = ["Hel", "lo there. How", " are you? Fine", "! Bye"];
    const units = split(tokens);
    expect(units).toEqual(["Hello there. ", "How are you? ", "Fine! ", "Bye"]);
    expect(units.join("")).toBe(tokens.join(""));
  });
  it("splits on newlines", () => {
    expect(split(["one\ntwo"])).toEqual(["one\n", "two"]);
  });
  it("does not split a terminator without following whitespace (3.5, ...)", () => {
    expect(split(["It costs 3.5 pounds. Ok"])).toEqual(["It costs 3.5 pounds. ", "Ok"]);
  });
  it("keeps spelled letters and NATO words in one unit", () => {
    expect(split(["M. A. R. M. A. L. A. D. E. Done. "])).toEqual(["M. A. R. M. A. L. A. D. E. Done. "]);
    expect(split(["Mike. Alpha. Romeo. That is all. "])).toEqual(["Mike. Alpha. Romeo. That is all. "]);
  });
  it("only a standalone letter counts as spelling (a code ending in a letter still splits)", () => {
    expect(split(["Marker ZQ-7F3KA. Next. "])).toEqual(["Marker ZQ-7F3KA. ", "Next. "]);
  });
  it("falls back to a cut near the max length", () => {
    const long = "word ".repeat(80);
    const units = split([long]);
    expect(units.length).toBeGreaterThan(1);
    expect(units.every((u) => u.length <= 201)).toBe(true);
    expect(units.join("")).toBe(long);
  });
});
