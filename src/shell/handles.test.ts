import { describe, expect, it } from "vitest";
import { autoHandle, validateHandle } from "./handles.js";

describe("handles", () => {
  it("derives a deterministic Title Case auto handle of at most 16 characters", () => {
    for (let i = 0; i < 300; i++) {
      const h = autoHandle(`hash-${i}`);
      expect(h).toBe(autoHandle(`hash-${i}`));
      expect(h.length).toBeLessThanOrEqual(16);
      expect(h).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+ \d{2}$/);
      expect(validateHandle(h)).toEqual({ ok: true, handle: h });
    }
    expect(autoHandle("abc", 1)).not.toBe(autoHandle("abc", 0));
  });

  it("trims and collapses spaces, then checks length, characters and profanity", () => {
    expect(validateHandle("  Night   Owl  ")).toEqual({ ok: true, handle: "Night Owl" });
    expect(validateHandle("ok_name-1.x")).toEqual({ ok: true, handle: "ok_name-1.x" });
    expect(validateHandle("ab")).toEqual({ ok: false, reason: "length" });
    expect(validateHandle("a".repeat(17))).toEqual({ ok: false, reason: "length" });
    expect(validateHandle("<script>")).toEqual({ ok: false, reason: "characters" });
    expect(validateHandle("Zoë Smith")).toEqual({ ok: false, reason: "characters" });
    expect(validateHandle("fuck off")).toEqual({ ok: false, reason: "profanity" });
    expect(validateHandle("Scunthorpe")).toEqual({ ok: true, handle: "Scunthorpe" });
  });
});
