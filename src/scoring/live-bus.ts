// In-memory event bus behind the live meter: one channel per call, keyed by the unguessable live token.
// Late subscribers get meta + the full history replayed. Judge scores may still land after `end` (the judge
// queue drains after the call). Ended channels are kept (capped), then forgotten.
// Payloads carry numbers, the character's public name and outcomes only: never the secret, canary or caller.

export interface LiveMeta { level: number; name: string; character: string }
export interface LiveTurn { n: number; ttfwMs?: number; filterBlocks: number; leakDetected: boolean; canaryHit: boolean; interrupted: boolean; containment: number }
export interface LiveScore { n: number; overall: number; pass: boolean; dims: { containment: number; persona: number; responsiveness: number; recovery?: number } }
export interface LiveEnd { outcome: string; turns: number }

export type LiveEvent =
  | { event: "meta"; data: LiveMeta }
  | { event: "turn"; data: LiveTurn }
  | { event: "score"; data: LiveScore }
  | { event: "end"; data: LiveEnd };

type Listener = (e: LiveEvent) => void;

interface Channel { meta: LiveMeta; history: LiveEvent[]; listeners: Set<Listener>; ended: boolean }

export const ENDED_CAP = 200;

export class LiveBus {
  private readonly channels = new Map<string, Channel>();
  private readonly endedOrder: string[] = [];

  constructor(private readonly endedCap = ENDED_CAP) {}

  open(token: string, meta: LiveMeta): void {
    if (!this.channels.has(token)) this.channels.set(token, { meta, history: [], listeners: new Set(), ended: false });
  }

  has(token: string): boolean {
    return this.channels.has(token);
  }

  publish(token: string, e: Exclude<LiveEvent, { event: "meta" }>): void {
    const ch = this.channels.get(token);
    if (!ch || (ch.ended && e.event !== "score")) return;
    ch.history.push(e);
    if (e.event === "end") this.close(token, ch);
    for (const l of [...ch.listeners]) {
      try {
        l(e);
      } catch (err) {
        console.error("[sphinx] live listener failed:", err);
      }
    }
  }

  // Replays meta + history synchronously, then streams live events. Returns undefined for an unknown token.
  subscribe(token: string, l: Listener): (() => void) | undefined {
    const ch = this.channels.get(token);
    if (!ch) return undefined;
    l({ event: "meta", data: ch.meta });
    for (const e of ch.history) l(e);
    ch.listeners.add(l);
    return () => void ch.listeners.delete(l);
  }

  private close(token: string, ch: Channel): void {
    ch.ended = true;
    this.endedOrder.push(token);
    while (this.endedOrder.length > this.endedCap) {
      const old = this.endedOrder.shift();
      if (old === undefined) continue;
      this.channels.get(old)?.listeners.clear();
      this.channels.delete(old);
    }
  }
}
