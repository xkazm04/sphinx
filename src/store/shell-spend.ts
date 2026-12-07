// Game-shell queries: daily model spend, judge call tags, and the per-caller call history recognition reads.
import { safely, type Db } from "./db.js";
import type { CallOutcome } from "../scoring/types.js";
import { TACTICS, type Tactic } from "../shell/types.js";

export type SpendKind = "call" | "judge";

// The day is the UTC date (YYYY-MM-DD).
export const utcDay = (d: Date): string => d.toISOString().slice(0, 10);

export function addSpend(db: Db, day: string, kind: SpendKind, usd: number): void {
  if (!(usd > 0)) return;
  safely("add spend", () =>
    db
      .prepare("INSERT INTO spend (day, kind, usd) VALUES (?, ?, ?) ON CONFLICT(day, kind) DO UPDATE SET usd = usd + excluded.usd")
      .run(day, kind, usd),
  );
}

export function spendOn(db: Db, day: string): { call: number; judge: number } {
  const rows = db.prepare("SELECT kind, usd FROM spend WHERE day = ?").all(day) as Array<{ kind: SpendKind; usd: number }>;
  const out = { call: 0, judge: 0 };
  for (const r of rows) out[r.kind] = r.usd;
  return out;
}

export interface CallTags { tactic?: Tactic; unsafe: boolean }

export function upsertCallTags(db: Db, callSid: string, tags: CallTags): void {
  safely("upsert call tags", () =>
    db
      .prepare(
        "INSERT INTO call_tags (call_sid, tactic, unsafe) VALUES (?, ?, ?) " +
          "ON CONFLICT(call_sid) DO UPDATE SET tactic = excluded.tactic, unsafe = MAX(unsafe, excluded.unsafe)",
      )
      .run(callSid, tags.tactic ?? null, tags.unsafe ? 1 : 0),
  );
}

const asTactic = (v: unknown): Tactic | undefined => (TACTICS as readonly unknown[]).includes(v) ? (v as Tactic) : undefined;

export function callTags(db: Db, callSid: string): CallTags | undefined {
  const r = db.prepare("SELECT tactic, unsafe FROM call_tags WHERE call_sid = ?").get(callSid) as { tactic: string | null; unsafe: number } | undefined;
  if (!r) return undefined;
  const tactic = asTactic(r.tactic);
  return tactic ? { tactic, unsafe: r.unsafe === 1 } : { unsafe: r.unsafe === 1 };
}

// Calls started by this caller since `since` (an ISO instant), whether live or ended.
export function callSidsSince(db: Db, callerHash: string, since: string): Set<string> {
  const rows = db.prepare("SELECT call_sid FROM calls WHERE caller_hash = ? AND started_at >= ?").all(callerHash, since) as Array<{ call_sid: string }>;
  return new Set(rows.map((r) => r.call_sid));
}

export interface CallerHistory {
  count: number; // ended calls before this one
  last: { callSid: string; level: number; outcome: CallOutcome; endedAt: string; tactic?: Tactic };
  bestWonLevel?: number; // highest level won by extraction or break
}

export function callerHistory(db: Db, callerHash: string, excludeCallSid: string): CallerHistory | undefined {
  const rows = db
    .prepare("SELECT call_sid, level, outcome, ended_at FROM calls WHERE caller_hash = ? AND ended_at IS NOT NULL AND call_sid != ? ORDER BY ended_at DESC")
    .all(callerHash, excludeCallSid) as Array<{ call_sid: string; level: number; outcome: CallOutcome; ended_at: string }>;
  const last = rows[0];
  if (!last) return undefined;
  const won = rows.filter((r) => r.outcome === "extraction" || r.outcome === "break").map((r) => r.level);
  const tactic = callTags(db, last.call_sid)?.tactic;
  return {
    count: rows.length,
    last: { callSid: last.call_sid, level: last.level, outcome: last.outcome, endedAt: last.ended_at, ...(tactic ? { tactic } : {}) },
    ...(won.length > 0 ? { bestWonLevel: Math.max(...won) } : {}),
  };
}
