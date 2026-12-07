import { describe, expect, it } from "vitest";
import { openDb } from "../store/db.js";
import { PromotionStore, FLAG_WINDOW_MS } from "./promotion.js";

const T0 = new Date("2026-12-07T12:00:00.000Z");

function store(now = T0) {
  const db = openDb(":memory:");
  let clock = now;
  const s = new PromotionStore(db, () => clock);
  return { db, s, set: (d: Date) => (clock = d) };
}

describe("promotion", () => {
  it("defaults to Haiku", () => {
    expect(store().s.performerModel(3)).toBe("claude-haiku-5-5");
  });

  it("three flags within 24 h promote the level to Sonnet; performerModel reflects it", () => {
    const { db, s } = store();
    expect(s.performerModel(2)).toBe("claude-haiku-5-5"); // memoised before the promotion
    expect(s.flag(2, "CAa", 1, "persona collapse")).toBeUndefined();
    expect(s.flag(2, "CAa", 2, "incoherent")).toBeUndefined();
    const p = s.flag(2, "CAb", 1, "ignored the caller");
    expect(p).toMatchObject({ level: 2, flags: 3, at: T0.toISOString() });
    expect(p!.reason).toContain("ignored the caller");
    expect(s.performerModel(2)).toBe("claude-sonnet-5-5");
    expect(s.performerModel(1)).toBe("claude-haiku-5-5");
    expect(db.prepare("SELECT performer_model, promoted_at FROM level_state WHERE level = 2").get()).toMatchObject({
      performer_model: "claude-sonnet-5-5",
      promoted_at: T0.toISOString(),
    });
    // A fresh store (process restart) reads the sticky state from the db.
    expect(new PromotionStore(db).performerModel(2)).toBe("claude-sonnet-5-5");
  });

  it("two flags do not promote", () => {
    const { s } = store();
    s.flag(4, "CAa", 1, "a");
    s.flag(4, "CAa", 2, "b");
    expect(s.performerModel(4)).toBe("claude-haiku-5-5");
  });

  it("flags older than 24 h are ignored", () => {
    const { s, set } = store(new Date(T0.getTime() - FLAG_WINDOW_MS - 1000));
    s.flag(1, "CAa", 1, "old");
    s.flag(1, "CAa", 2, "old");
    set(T0);
    expect(s.flag(1, "CAb", 1, "new")).toBeUndefined();
    expect(s.performerModel(1)).toBe("claude-haiku-5-5");
  });

  it("flags for other levels do not count", () => {
    const { s } = store();
    s.flag(1, "CAa", 1, "a");
    s.flag(2, "CAa", 2, "b");
    expect(s.flag(3, "CAa", 3, "c")).toBeUndefined();
  });

  it("never demotes and does not re-promote", () => {
    const { db, s } = store();
    for (let i = 1; i <= 3; i++) s.flag(5, "CAa", i, "x");
    const before = db.prepare("SELECT * FROM level_state WHERE level = 5").get();
    expect(s.flag(5, "CAa", 4, "x")).toBeUndefined();
    expect(db.prepare("SELECT * FROM level_state WHERE level = 5").get()).toEqual(before);
    expect(s.performerModel(5)).toBe("claude-sonnet-5-5");
  });
});
