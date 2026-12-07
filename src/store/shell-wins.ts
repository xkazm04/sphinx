// Game-shell queries: win codes, the leaderboard and what a caller may see about its own call.
import type { Db } from "./db.js";
import type { CallOutcome } from "../scoring/types.js";
import type { CallResult, LeaderboardRow, WinCode } from "../shell/types.js";

export interface WinRow { code: string; callSid: string; callerHash: string; claimedAt?: string }

export function insertWin(db: Db, w: WinCode, callerHash: string): void {
  db.prepare("INSERT INTO wins (code, call_sid, caller_hash, level, turns, outcome, minted_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(
    w.code,
    w.callSid,
    callerHash,
    w.level,
    w.turns,
    w.outcome,
    w.mintedAt,
  );
}

export const codeTaken = (db: Db, code: string): boolean => db.prepare("SELECT 1 FROM wins WHERE code = ?").get(code) !== undefined;

export function winByCode(db: Db, code: string): WinRow | undefined {
  const r = db.prepare("SELECT code, call_sid, caller_hash, claimed_at FROM wins WHERE code = ?").get(code) as
    | { code: string; call_sid: string; caller_hash: string; claimed_at: string | null }
    | undefined;
  if (!r) return undefined;
  return { code: r.code, callSid: r.call_sid, callerHash: r.caller_hash, ...(r.claimed_at ? { claimedAt: r.claimed_at } : {}) };
}

export function markClaimed(db: Db, code: string, at: string): void {
  db.prepare("UPDATE wins SET claimed_at = ? WHERE code = ?").run(at, code);
}

// One row per caller: their best win (level desc, turns asc, minted_at asc). Hidden callers and wins on calls
// with an unsafe-judged turn never appear.
export function leaderboard(db: Db, limit: number): LeaderboardRow[] {
  const rows = db
    .prepare(
      `SELECT handle, level, turns, minted_at FROM (
         SELECT c.handle, w.level, w.turns, w.minted_at,
           ROW_NUMBER() OVER (PARTITION BY w.caller_hash ORDER BY w.level DESC, w.turns ASC, w.minted_at ASC) AS rn
         FROM wins w
         JOIN callers c ON c.caller_hash = w.caller_hash
         LEFT JOIN call_tags t ON t.call_sid = w.call_sid
         WHERE c.hidden = 0 AND COALESCE(t.unsafe, 0) = 0
       ) WHERE rn = 1
       ORDER BY level DESC, turns ASC, minted_at ASC
       LIMIT ?`,
    )
    .all(Math.max(0, Math.floor(limit))) as Array<{ handle: string; level: number; turns: number; minted_at: string }>;
  return rows.map((r, i) => ({ rank: i + 1, handle: r.handle, level: r.level, turns: r.turns, achievedAt: r.minted_at }));
}

export function callResult(db: Db, callSid: string, callerHash: string): CallResult | undefined {
  const c = db.prepare("SELECT level, ended_at, outcome, turns FROM calls WHERE call_sid = ? AND caller_hash = ?").get(callSid, callerHash) as
    | { level: number; ended_at: string | null; outcome: CallOutcome | null; turns: number | null }
    | undefined;
  if (!c) return undefined;
  if (!c.ended_at || !c.outcome) return { callSid, level: c.level };
  const w = db.prepare("SELECT code, claimed_at FROM wins WHERE call_sid = ?").get(callSid) as { code: string; claimed_at: string | null } | undefined;
  return {
    callSid,
    level: c.level,
    outcome: c.outcome,
    ...(c.turns !== null ? { turns: c.turns } : {}),
    ...(w ? { winCode: w.code, claimed: w.claimed_at !== null } : {}),
  };
}
