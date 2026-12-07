// Admission at /twiml, before <Connect>: blocklist -> latch -> call-path budget -> concurrency -> per-caller
// daily cap -> reserve the seat. A reservation holds a seat until the relay socket starts (sessionStarted) or
// RESERVATION_TTL_MS passes; a live seat holds until sessionEnded.
import type { Db } from "../store/db.js";
import type { BusyReason } from "./types.js";
import type { ShellConfig } from "./config.js";
import { isBlocked, readLatch } from "../store/shell-callers.js";
import { callSidsSince, spendOn, utcDay } from "../store/shell-spend.js";

export const RESERVATION_TTL_MS = 30_000;
// Self-healing only: a live seat whose session never reported its end frees itself after this long
// (the hard call cap is 4 min, so 10 min can only be a lost sessionEnded).
export const LIVE_TTL_MS = 10 * 60_000;

interface Seat { callerHash?: string; live: boolean; expiresAt: number }

export type Decision = { kind: "reject" } | { kind: "busy"; reason: BusyReason } | { kind: "connect" };

export class Admission {
  private readonly seats = new Map<string, Seat>();

  constructor(private readonly db: Db, private readonly cfg: ShellConfig, private readonly now: () => Date) {}

  private prune(): void {
    const t = this.now().getTime();
    for (const [sid, s] of this.seats) if (s.expiresAt <= t) this.seats.delete(sid);
  }

  counts(): { live: number; reserved: number } {
    this.prune();
    let live = 0;
    for (const s of this.seats.values()) if (s.live) live++;
    return { live, reserved: this.seats.size - live };
  }

  decide(callSid: string, callerHash: string): Decision {
    if (isBlocked(this.db, callerHash)) return { kind: "reject" };
    if (readLatch(this.db).closed) return { kind: "busy", reason: "closed" };
    const now = this.now();
    if (spendOn(this.db, utcDay(now)).call >= this.cfg.dailyModelUsd) return { kind: "busy", reason: "budget" };
    const { live, reserved } = this.counts();
    if (live + reserved >= this.cfg.maxConcurrent) return { kind: "busy", reason: "concurrency" };
    if (this.callerToday(callerHash, now) >= this.cfg.callerDaily) return { kind: "busy", reason: "caller-daily" };
    this.seats.set(callSid, { callerHash, live: false, expiresAt: now.getTime() + RESERVATION_TTL_MS });
    return { kind: "connect" };
  }

  // Calls rows started since UTC midnight, plus this caller's held seats that have no calls row yet.
  private callerToday(callerHash: string, now: Date): number {
    const rows = callSidsSince(this.db, callerHash, `${utcDay(now)}T00:00:00.000Z`);
    let held = 0;
    for (const [sid, s] of this.seats) if (s.callerHash === callerHash && !rows.has(sid)) held++;
    return rows.size + held;
  }

  started(callSid: string): void {
    const s = this.seats.get(callSid);
    const expiresAt = this.now().getTime() + LIVE_TTL_MS;
    // A socket with no reservation (a test harness, or a reservation that expired) still occupies a seat.
    this.seats.set(callSid, s ? { ...s, live: true, expiresAt } : { live: true, expiresAt });
  }

  attribute(callSid: string, callerHash: string): void {
    const s = this.seats.get(callSid);
    if (s && !s.callerHash) s.callerHash = callerHash;
  }

  ended(callSid: string): void {
    this.seats.delete(callSid);
  }
}
