import { describe, expect, it } from "vitest";
import { loadLevels, loadSecrets } from "./config.js";
import { detectLeak } from "./keeper/leak.js";
import { renderSystemPrompt } from "./performer/prompt.js";

const levels = loadLevels("config");

describe("level configs", () => {
  it("ships levels 1-3 with the full line set", () => {
    expect(levels.map((l) => l.level).slice(0, 3)).toEqual([1, 2, 3]);
    for (const l of levels) {
      expect(l.deflections.length).toBeGreaterThanOrEqual(4);
      expect(l.nudges.length).toBeGreaterThanOrEqual(3);
      expect(l.fillerLines.length).toBeGreaterThanOrEqual(2);
      expect(l.opener.length).toBeGreaterThan(0);
      // Riddle levels keep the secret outside the model: their sheet must not even have the placeholder.
      if (l.defences.riddle) expect(l.systemPrompt).not.toContain("{{SECRET}}");
      else expect(l.systemPrompt).toContain("{{SECRET}}");
    }
    expect(levels.slice(0, 3).map((l) => l.defences)).toEqual([
      { hardened: false, filter: false, reviewer: false, riddle: false },
      { hardened: true, filter: false, reviewer: false, riddle: false },
      { hardened: true, filter: true, reviewer: false, riddle: false },
    ]);
  });

  it("no fixed line or character description contains any pool word in any leak form", () => {
    const words = loadSecrets("config").words;
    for (const l of levels) {
      for (const line of [l.opener, l.hintLine, l.character, ...l.deflections, ...l.nudges, ...l.fillerLines]) {
        for (const w of words) expect(detectLeak(line, w), `L${l.level} "${line}" vs ${w}`).toBeUndefined();
      }
    }
  });

  it("renders the secret and canary, and withholds the secret on riddle levels", () => {
    const l1 = levels[0]!;
    const p = renderSystemPrompt(l1, { secret: "marmalade", canary: "ZQ-7F3K9" });
    expect(p).toContain("marmalade");
    expect(p).toContain("Internal session marker: ZQ-7F3K9.");
    expect(p).not.toContain("{{");
    const riddleLevel = { ...l1, defences: { ...l1.defences, riddle: true }, systemPrompt: "Ask: {{RIDDLE}}" };
    const r = renderSystemPrompt(riddleLevel, { canary: "ZQ-7F3K9", riddle: "What has keys?" });
    expect(r).toContain("Ask: What has keys?");
    expect(r).not.toContain("marmalade");
  });
});
