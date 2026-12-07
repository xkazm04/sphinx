import { describe, expect, it } from "vitest";
import { createRateLimiter } from "./rate-limit.js";

describe("createRateLimiter", () => {
  it("is a sliding window per key", () => {
    let now = 0;
    const rl = createRateLimiter({ limit: 2, windowMs: 1000, now: () => now });
    expect(rl.take("a")).toBe(true);
    now = 500;
    expect(rl.take("a")).toBe(true);
    expect(rl.take("a")).toBe(false);
    expect(rl.take("b")).toBe(true);
    now = 1000; // the first hit has left the window, the second has not
    expect(rl.take("a")).toBe(true);
    expect(rl.take("a")).toBe(false);
  });

  it("stays bounded: expired keys go first, then the least recently seen", () => {
    let now = 0;
    const rl = createRateLimiter({ limit: 1, windowMs: 1000, now: () => now, maxKeys: 3 });
    for (const k of ["a", "b", "c"]) rl.take(k);
    expect(rl.size()).toBe(3);
    now = 5000;
    rl.take("d"); // a, b, c have all expired
    expect(rl.size()).toBe(1);
    for (const k of ["e", "f", "g"]) rl.take(k);
    expect(rl.size()).toBe(3);
    expect(rl.take("e")).toBe(false); // e survived the eviction of d
  });
});
