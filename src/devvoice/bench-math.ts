// Small, pure helpers for scripts/voice-bench.ts (kept here so they are typechecked and tested).

export function median(xs: readonly number[]): number {
  if (xs.length === 0) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? (s[m] as number) : ((s[m - 1] as number) + (s[m] as number)) / 2;
}

export const normWords = (t: string): string[] =>
  t
    .toLowerCase()
    .replace(/[^a-z0-9'\s]/g, " ")
    .split(/\s+/)
    .filter(Boolean);

// Word error rate of `hyp` against `ref` (Levenshtein over normalised words / reference length).
export function wordErrorRate(ref: string, hyp: string): number {
  const r = normWords(ref);
  const h = normWords(hyp);
  if (r.length === 0) return h.length === 0 ? 0 : 1;
  let prev = Array.from({ length: h.length + 1 }, (_, j) => j);
  for (let i = 1; i <= r.length; i++) {
    const cur = [i];
    for (let j = 1; j <= h.length; j++) {
      const sub = (prev[j - 1] as number) + (r[i - 1] === h[j - 1] ? 0 : 1);
      cur[j] = Math.min(sub, (prev[j] as number) + 1, (cur[j - 1] as number) + 1);
    }
    prev = cur;
  }
  return (prev[h.length] as number) / r.length;
}

// 24 kHz (Kokoro) -> 16 kHz (Parakeet), linear interpolation.
export function resampleLinear(x: Float32Array, from: number, to: number): Float32Array {
  const ratio = to / from;
  const n = Math.floor(x.length * ratio);
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const p = i / ratio;
    const j = Math.floor(p);
    const f = p - j;
    out[i] = (x[j] ?? 0) * (1 - f) + (x[j + 1] ?? x[j] ?? 0) * f;
  }
  return out;
}

export interface Budget { rtfMax: number; firstAudioMaxMs: number }
export const TURN_BUDGET: Budget = { rtfMax: 0.5, firstAudioMaxMs: 500 };

// The admission rule (voice-io / real-time-synthesis-budget): turn loop iff the warm real-time factor is
// comfortably below 1 AND the first sentence's audio arrives inside the budget.
export function admit(rtf: number, firstAudioMs: number, b: Budget = TURN_BUDGET): { turnLoop: boolean; why: string } {
  const fails: string[] = [];
  if (!(rtf <= b.rtfMax)) fails.push(`RTF ${rtf.toFixed(2)} > ${b.rtfMax}`);
  if (!(firstAudioMs <= b.firstAudioMaxMs)) fails.push(`first audio ${Math.round(firstAudioMs)} ms > ${b.firstAudioMaxMs} ms`);
  return fails.length ? { turnLoop: false, why: fails.join("; ") } : { turnLoop: true, why: "inside both budgets" };
}
