import { describe, expect, it } from "vitest";
import { admit, median, resampleLinear, wordErrorRate } from "./bench-math.js";

describe("bench math", () => {
  it("takes the median of odd and even samples", () => {
    expect(median([5, 1, 3])).toBe(3);
    expect(median([4, 1, 3, 2])).toBe(2.5);
  });
  it("scores word error rate on normalised words", () => {
    expect(wordErrorRate("Hello, is the manager in?", "hello is the manager in")).toBe(0);
    expect(wordErrorRate("one two three four", "one too three")).toBe(0.5);
  });
  it("resamples 24 kHz to 16 kHz at two thirds the length", () => {
    expect(resampleLinear(new Float32Array(2400), 24000, 16000).length).toBe(1600);
  });
  it("admits to the turn loop only inside both budgets", () => {
    expect(admit(0.2, 300).turnLoop).toBe(true);
    expect(admit(0.7, 300).turnLoop).toBe(false);
    expect(admit(0.2, 1300).turnLoop).toBe(false);
  });
});
