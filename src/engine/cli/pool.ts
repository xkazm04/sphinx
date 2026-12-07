// Warm pool: one pre-spawned process per exact (model, system prompt), waiting on streaming stdin. Taking it
// spawns its replacement at once, so the next turn of the same call finds a process that has already booted.
import { CliProcess } from "./process.js";
import type { CliOptions } from "./bin.js";

export const IDLE_MS = 120_000;
export const MAX_LIVE = 6;

interface Idle { proc: CliProcess; timer: NodeJS.Timeout }

export interface PoolStats { spawned: number; reused: number; evicted: number; live: number; idle: number }

export class WarmPool {
  private readonly idle = new Map<string, Idle>(); // insertion order = oldest first
  private readonly all = new Set<CliProcess>();
  private closed = false;
  private readonly counts = { spawned: 0, reused: 0, evicted: 0 };

  constructor(private readonly opts: CliOptions, private readonly limits: { idleMs?: number; maxLive?: number } = {}) {}

  // A process for this key: the warm one if it is still alive, else a fresh (cold) spawn. Either way the key's
  // replacement is pre-spawned for the next request.
  take(key: string, args: readonly string[]): { proc: CliProcess; warm: boolean } {
    if (this.closed) throw new Error("cli engine is closed");
    const slot = this.idle.get(key);
    if (slot) {
      this.idle.delete(key);
      clearTimeout(slot.timer);
    }
    const warm = slot !== undefined && slot.proc.alive;
    if (slot && !warm) this.all.delete(slot.proc);
    if (warm) this.counts.reused++;
    else this.makeRoom(1);
    const proc = warm && slot ? slot.proc : this.spawn(args);
    this.prespawn(key, args);
    return { proc, warm };
  }

  stats(): PoolStats {
    return { ...this.counts, live: [...this.all].filter((p) => p.alive).length, idle: this.idle.size };
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const s of this.idle.values()) clearTimeout(s.timer);
    this.idle.clear();
    const procs = [...this.all];
    for (const p of procs) p.kill();
    await Promise.all(procs.map((p) => p.exited));
    this.all.clear();
  }

  private spawn(args: readonly string[]): CliProcess {
    const p = new CliProcess(this.opts, args);
    this.counts.spawned++;
    this.all.add(p);
    void p.exited.then(() => this.all.delete(p));
    return p;
  }

  private liveCount(): number {
    return [...this.all].filter((p) => p.alive).length;
  }

  // Kill the oldest idle processes until `n` more fit under the cap. In-use processes are never touched.
  private makeRoom(n: number): void {
    const max = this.limits.maxLive ?? MAX_LIVE;
    for (const [key, s] of this.idle) {
      if (this.liveCount() + n <= max) return;
      this.idle.delete(key);
      clearTimeout(s.timer);
      s.proc.kill();
      this.all.delete(s.proc);
      this.counts.evicted++;
    }
  }

  private prespawn(key: string, args: readonly string[]): void {
    if (this.idle.has(key)) return;
    this.makeRoom(1);
    if (this.liveCount() >= (this.limits.maxLive ?? MAX_LIVE)) return; // every live process is serving a request
    const proc = this.spawn(args);
    const timer = setTimeout(() => {
      if (this.idle.get(key)?.proc !== proc) return;
      this.idle.delete(key);
      proc.kill();
    }, this.limits.idleMs ?? IDLE_MS);
    timer.unref();
    this.idle.set(key, { proc, timer });
  }
}
