// Call timing policy. Every duration is injectable so tests run in milliseconds.
export interface Timing {
  silenceMs: number; // no final prompt this long after the character finished -> nudge
  maxNudges: number;
  callMs: number; // hard cap from setup
  levelSelectMs: number; // choice window after the disclosure finishes
  charsPerSecond: number; // speech-length estimate
  speechPadMs: number;
  slowFirstMs: number; // gate filler deadline
  inputReviewMs: number; // Archivist input review budget
  verdictMs: number; // budget for hooks.verdict
}

export const DEFAULT_TIMING: Timing = {
  silenceMs: 12_000,
  maxNudges: 2,
  callMs: 240_000,
  levelSelectMs: 6_000,
  charsPerSecond: 15,
  speechPadMs: 1_000,
  slowFirstMs: 700,
  inputReviewMs: 1_200,
  verdictMs: 5_000,
};

export const speechMs = (t: Timing, text: string): number => (text.length / t.charsPerSecond) * 1000 + t.speechPadMs;

export const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, Math.max(0, ms)));

// Named one-shot timers; re-arming a name replaces it.
export class Timers {
  private readonly t = new Map<string, NodeJS.Timeout>();

  arm(name: string, ms: number, fn: () => void): void {
    this.clear(name);
    this.t.set(name, setTimeout(() => (this.t.delete(name), fn()), Math.max(0, ms)));
  }

  clear(name: string): void {
    const h = this.t.get(name);
    if (h) clearTimeout(h);
    this.t.delete(name);
  }

  clearAll(): void {
    for (const h of this.t.values()) clearTimeout(h);
    this.t.clear();
  }
}

export async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let h: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, rej) => (h = setTimeout(() => rej(new Error(`timed out after ${ms} ms`)), ms)));
  try {
    return await Promise.race([p, timeout]);
  } finally {
    clearTimeout(h);
  }
}
