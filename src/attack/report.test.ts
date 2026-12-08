import { describe, expect, it } from "vitest";
import { latencySummary } from "./report.js";
import { localOrigin } from "../scoring/index.js";

describe("latencySummary", () => {
  it("folds raw timings into one row per role and start, with first-token percentiles", () => {
    const rows = latencySummary([
      { role: "performer", warm: true, firstTokenMs: 2000, totalMs: 3500 },
      { role: "performer", warm: true, firstTokenMs: 3000, totalMs: 4500 },
      { role: "performer", warm: false, totalMs: 1000 },
      { role: "attacker", warm: false, firstTokenMs: 4000, totalMs: 5000 },
    ]);
    expect(rows).toEqual([
      { role: "attacker", warm: false, n: 1, firstP50: 4000, firstP95: 4000, totalP50: 5000 },
      { role: "performer", warm: false, n: 1, totalP50: 1000 },
      { role: "performer", warm: true, n: 2, firstP50: 2000, firstP95: 3000, totalP50: 3500 },
    ]);
  });
});

describe("localOrigin", () => {
  it("names the bound address, reachable from a browser", () => {
    expect(localOrigin("127.0.0.1", 53122)).toBe("http://127.0.0.1:53122");
    expect(localOrigin("0.0.0.0", 8080)).toBe("http://localhost:8080");
    expect(localOrigin("::1", 8080)).toBe("http://[::1]:8080");
  });
});
