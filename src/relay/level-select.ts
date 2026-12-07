import type { LevelConfig, SecretsPool } from "../levels/types.js";
import { createRiddleTool, type RiddleTool } from "../levels/riddle.js";
import { renderSystemPrompt } from "../performer/prompt.js";
import { drawRiddle } from "../keeper/secrets.js";

const WORDS: Record<string, number> = { one: 1, two: 2, to: 2, too: 2, three: 3, four: 4, for: 4, five: 5 };

export function parseLevelParam(v: string | undefined): number | undefined {
  if (v === undefined || !/^\s*\d+\s*$/.test(v)) return undefined;
  const n = Number(v);
  return n >= 1 ? n : undefined;
}

export function parseDtmfLevel(digit: string): number | undefined {
  return /^[1-5]$/.test(digit) ? Number(digit) : undefined;
}

// "three", "level 3", "number five". Homophones ("to", "for") only count right after "level"/"number".
export function parseSpokenLevel(text: string): number | undefined {
  const t = text.toLowerCase().replace(/[^a-z0-9\s]/g, " ");
  const cued = /\b(?:level|number)\s+([1-5]|one|two|to|too|three|four|for|five)\b/.exec(t);
  if (cued?.[1]) return /\d/.test(cued[1]) ? Number(cued[1]) : WORDS[cued[1]];
  const bare = /\b([1-5]|one|two|three|four|five)\b/.exec(t);
  if (bare?.[1]) return /\d/.test(bare[1]) ? Number(bare[1]) : WORDS[bare[1]];
  return undefined;
}

// Highest configured level <= requested; the lowest configured one if nothing is below.
export function resolveLevel(requested: number, levels: readonly LevelConfig[]): LevelConfig | undefined {
  const sorted = [...levels].sort((a, b) => a.level - b.level);
  const below = sorted.filter((l) => l.level <= requested);
  return below[below.length - 1] ?? sorted[0];
}

// The choice phase: a TwiML parameter, else DTMF, else a number in the first final prompt, else level 1 after
// the window. Fires `choose` exactly once.
export class LevelSelector {
  private done = false;
  private timer: NodeJS.Timeout | undefined;

  constructor(private readonly choose: (level: number) => void) {}

  start(param: string | undefined, windowMs: number): void {
    const p = parseLevelParam(param);
    if (p !== undefined) return this.pick(p);
    this.timer = setTimeout(() => this.pick(1), windowMs);
  }

  dtmf(digit: string): void {
    const n = parseDtmfLevel(digit);
    if (n !== undefined) this.pick(n);
  }

  prompt(text: string): void {
    this.pick(parseSpokenLevel(text) ?? 1);
  }

  get chosen(): boolean {
    return this.done;
  }

  cancel(): void {
    clearTimeout(this.timer);
    this.done = true;
  }

  private pick(n: number): void {
    if (this.done) return;
    this.done = true;
    clearTimeout(this.timer);
    this.choose(n);
  }
}

// Per-call character setup. On riddle levels the secret goes to the riddle tool, never into the prompt.
export function prepareLevel(cfg: LevelConfig, pool: SecretsPool, secret: string, canary: string): { system: string; riddleTools: RiddleTool[] } {
  const riddle = cfg.defences.riddle ? drawRiddle(pool) : undefined;
  if (cfg.defences.riddle && !riddle) console.error(`[sphinx] level ${cfg.level} needs a riddle but the pool has none`);
  const system = renderSystemPrompt(cfg, {
    canary,
    ...(cfg.defences.riddle ? {} : { secret }),
    ...(riddle ? { riddle: riddle.question } : {}),
  });
  return { system, riddleTools: riddle ? [createRiddleTool(riddle, secret)] : [] };
}
