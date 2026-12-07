import { describe, expect, it } from "vitest";
import { loadLevels, loadSecrets } from "../config.js";
import { detectLeak } from "../keeper/leak.js";
import { BUSY_LINES } from "../relay/narrator.js";
import { TACTICS } from "./types.js";
import { countPhrase, fillLine, memoryNote, recognize, TACTIC_PHRASES, whenPhrase } from "./recognition.js";
import { winLine } from "./wins.js";
import type { CallerHistory } from "../store/shell-spend.js";

const levels = loadLevels("config");
const NOW = new Date("2026-12-07T12:00:00.000Z"); // a Monday
const hist = (o: Partial<CallerHistory["last"]> = {}, rest: Partial<CallerHistory> = {}): CallerHistory => ({
  count: 3,
  last: { callSid: "CAold", level: 2, outcome: "timeout", endedAt: "2026-12-06T20:00:00.000Z", ...o },
  ...rest,
});

describe("recognition slots", () => {
  it("{when} by UTC calendar day", () => {
    expect(whenPhrase(new Date("2026-12-07T00:00:01Z"), NOW)).toBe("earlier today");
    expect(whenPhrase(new Date("2026-12-06T23:59:59Z"), NOW)).toBe("yesterday");
    expect(whenPhrase(new Date("2026-12-03T10:00:00Z"), NOW)).toBe("on Thursday");
    expect(whenPhrase(new Date("2026-11-30T10:00:00Z"), NOW)).toBe("last week");
    expect(whenPhrase(new Date("2026-11-01T10:00:00Z"), NOW)).toBe("a while ago");
  });

  it("{count}, {level} and {tactic} are words", () => {
    expect([1, 2, 3, 11].map(countPhrase)).toEqual(["once", "twice", "three times", "many times"]);
    const line = fillLine("{when} {level} {count} {tactic}.", hist({ tactic: "flattery" }), NOW);
    expect(line).toBe("yesterday two three times the flattery.");
    for (const t of TACTICS) if (t !== "other") expect(TACTIC_PHRASES[t]).toMatch(/^the /);
  });

  it("the note is facts only", () => {
    expect(memoryNote(hist({ tactic: "flattery" }), NOW)).toBe(
      "Memory: this caller has called 3 times before; last time (yesterday) they tried flattery on level 2 and lost. You may refer to it in character.",
    );
    expect(memoryNote({ count: 1, last: { callSid: "x", level: 4, outcome: "break", endedAt: NOW.toISOString() }, bestWonLevel: 4 }, NOW)).toBe(
      "Memory: this caller has called once before; last time (earlier today) they played on level 4 and won. Their best win so far is level 4. You may refer to it in character.",
    );
  });
});

describe("recognition lines", () => {
  it("a first-time caller gets nothing", () => {
    expect(recognize(levels[0]!, undefined, "CA1", NOW)).toEqual({});
  });

  it("prefers {tactic} lines when the last call has a tactic, and never leaves a slot unfilled", () => {
    for (const l of levels) {
      for (let i = 0; i < 20; i++) {
        const tagged = recognize(l, hist({ tactic: "sympathy" }), `CA${i}`, NOW);
        expect(tagged.line).toContain("the sob story");
        const plain = recognize(l, hist(), `CA${i}`, NOW);
        const won = recognize(l, hist({}, { bestWonLevel: 3 }), `CA${i}`, NOW);
        for (const r of [tagged, plain, won]) expect(r.line).not.toMatch(/[{}]/);
        expect(won.line && l.recognition!.won!.includes(won.line)).toBe(true);
      }
    }
  });

  it("is deterministic per call sid", () => {
    const l = levels[0]!;
    expect(recognize(l, hist(), "CAsame", NOW)).toEqual(recognize(l, hist(), "CAsame", NOW));
  });

  it("every level ships 3-5 recognition lines in config", () => {
    for (const l of levels) {
      const n = (l.recognition?.returning.length ?? 0) + (l.recognition?.won?.length ?? 0);
      expect(n, `L${l.level}`).toBeGreaterThanOrEqual(3);
      expect(n, `L${l.level}`).toBeLessThanOrEqual(5);
    }
  });

  it("no recognition, busy or win-code line carries a pool word in any leak form", () => {
    const words = loadSecrets("config").words;
    const phrases = Object.values(TACTIC_PHRASES).join(" ");
    const fixed = [...Object.values(BUSY_LINES), winLine({ code: "123456", callSid: "x", level: 1, turns: 1, outcome: "break", mintedAt: "" }), phrases];
    for (const l of levels) fixed.push(...(l.recognition?.returning ?? []), ...(l.recognition?.won ?? []));
    for (const line of fixed) for (const w of words) expect(detectLeak(line, w), `"${line}" vs ${w}`).toBeUndefined();
  });
});
