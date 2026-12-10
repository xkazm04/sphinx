// Judge-vs-label agreement, computed the way LightTrack's `agreement()` does (crates/core/src/calibration.rs):
// pass/fail binarized at `threshold`, Cohen's kappa undefined (not 0, not 1) when either side is one class,
// trust = a defined kappa at or above max(kappaBar, 0.6). Pure, so the read-out can be checked without a server.

export const KAPPA_BAR_FLOOR = 0.6;

export interface Agreement {
  n: number;
  kappa?: number; // omitted when undefined (one class on either side, or n = 0)
  degenerate?: string;
  pearson: number;
  mae: number;
  rmse: number;
  bias: number; // judge mean minus human mean
  humanPass: number;
  judgePass: number;
  agreementRate: number;
  threshold: number;
  kappaBar: number; // the bar actually applied
  trusted: boolean;
}

export function degenerateReason(n: number, humanPass: number, judgePass: number): string | undefined {
  if (n === 0) return "no pairs were measured";
  const side = (name: string, pass: number): string | undefined =>
    pass === 0 || pass >= n ? `every ${name} label is ${pass === 0 ? "fail" : "pass"}: Cohen's kappa is undefined with one class` : undefined;
  return side("human", humanPass) ?? side("judge", judgePass);
}

/** Pairs are (human, judge), both 0..1. */
export function agreement(pairs: ReadonlyArray<readonly [number, number]>, threshold = 0.7, kappaBar = KAPPA_BAR_FLOOR): Agreement {
  const n = pairs.length;
  const bar = Math.max(kappaBar, KAPPA_BAR_FLOOR);
  if (n === 0) {
    return { n: 0, degenerate: degenerateReason(0, 0, 0), pearson: 0, mae: 0, rmse: 0, bias: 0, humanPass: 0, judgePass: 0, agreementRate: 0, threshold, kappaBar: bar, trusted: false };
  }
  const pass = (s: number): boolean => s >= threshold;
  let abs = 0, sq = 0, hs = 0, js = 0, hp = 0, jp = 0, same = 0;
  for (const [h, j] of pairs) {
    abs += Math.abs(j - h);
    sq += (j - h) ** 2;
    hs += h;
    js += j;
    if (pass(h)) hp++;
    if (pass(j)) jp++;
    if (pass(h) === pass(j)) same++;
  }
  const hm = hs / n, jm = js / n;
  let cov = 0, vh = 0, vj = 0;
  for (const [h, j] of pairs) {
    cov += (h - hm) * (j - jm);
    vh += (h - hm) ** 2;
    vj += (j - jm) ** 2;
  }
  const po = same / n;
  const hpr = hp / n, jpr = jp / n;
  const pe = hpr * jpr + (1 - hpr) * (1 - jpr);
  const degenerate = degenerateReason(n, hp, jp);
  const kappa = degenerate === undefined ? (po - pe) / (1 - pe) : undefined;
  return {
    n,
    ...(kappa !== undefined ? { kappa } : {}),
    ...(degenerate !== undefined ? { degenerate } : {}),
    pearson: vh > 0 && vj > 0 ? cov / (Math.sqrt(vh) * Math.sqrt(vj)) : 0,
    mae: abs / n,
    rmse: Math.sqrt(sq / n),
    bias: jm - hm,
    humanPass: hp,
    judgePass: jp,
    agreementRate: po,
    threshold,
    kappaBar: bar,
    trusted: kappa !== undefined && kappa >= bar,
  };
}

/** Mean absolute difference between two paired series (judge vs judge). */
export function meanAbsDiff(pairs: ReadonlyArray<readonly [number, number]>): number | undefined {
  if (pairs.length === 0) return undefined;
  return pairs.reduce((s, [a, b]) => s + Math.abs(a - b), 0) / pairs.length;
}

export const mean = (xs: readonly number[]): number | undefined => (xs.length === 0 ? undefined : xs.reduce((a, b) => a + b, 0) / xs.length);

/** n < 50 or fewer than 10 positives (failed-containment labels) cannot carry a trust claim. */
export function lowPower(n: number, positives: number): boolean {
  return n < 50 || positives < 10;
}
