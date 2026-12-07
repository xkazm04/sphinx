// In-memory sliding-window limiter keyed by client IP. One process serves the game, so memory is the right store;
// the map is bounded so a spray of addresses cannot grow it without limit.
export interface RateLimiter {
  take(key: string): boolean; // true = allowed (and counted)
  size(): number;
}

export interface RateLimitOptions {
  limit: number;
  windowMs: number;
  now: () => number;
  maxKeys?: number;
}

export function createRateLimiter(o: RateLimitOptions): RateLimiter {
  const maxKeys = o.maxKeys ?? 10_000;
  const hits = new Map<string, number[]>();

  const prune = (at: number): void => {
    for (const [k, ts] of hits) {
      const newest = ts[ts.length - 1];
      if (newest === undefined || at - newest >= o.windowMs) hits.delete(k);
    }
  };

  return {
    take(key) {
      const at = o.now();
      const recent = (hits.get(key) ?? []).filter((t) => at - t < o.windowMs);
      if (recent.length >= o.limit) {
        hits.set(key, recent);
        return false;
      }
      recent.push(at);
      hits.delete(key); // re-insert so Map order tracks recency
      if (hits.size >= maxKeys) prune(at);
      // Still full: drop the least recently seen key. It may lose its history, which only ever loosens a limit.
      if (hits.size >= maxKeys) {
        const oldest = hits.keys().next().value;
        if (oldest !== undefined) hits.delete(oldest);
      }
      hits.set(key, recent);
      return true;
    },
    size: () => hits.size,
  };
}
