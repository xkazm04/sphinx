// Game-shell queries: callers (handles), the blocklist and the usage-trigger latch.
import { safely, type Db } from "./db.js";

export type HandleSource = "auto" | "precall" | "claim";
export interface CallerRow { callerHash: string; handle: string; handleSource: HandleSource; hidden: boolean }

export function getCaller(db: Db, callerHash: string): CallerRow | undefined {
  const r = db.prepare("SELECT caller_hash, handle, handle_source, hidden FROM callers WHERE caller_hash = ?").get(callerHash) as
    | { caller_hash: string; handle: string; handle_source: HandleSource; hidden: number }
    | undefined;
  return r ? { callerHash: r.caller_hash, handle: r.handle, handleSource: r.handle_source, hidden: r.hidden === 1 } : undefined;
}

// Handles are unique case-insensitively, so "velvet quokka 42" cannot impersonate "Velvet Quokka 42".
export function handleOwner(db: Db, handle: string): string | undefined {
  const r = db.prepare("SELECT caller_hash FROM callers WHERE lower(handle) = lower(?)").get(handle) as { caller_hash: string } | undefined;
  return r?.caller_hash;
}

export function insertCaller(db: Db, callerHash: string, handle: string, source: HandleSource, at: string): void {
  safely("insert caller", () =>
    db
      .prepare("INSERT INTO callers (caller_hash, handle, handle_source, first_seen, last_seen) VALUES (?, ?, ?, ?, ?)")
      .run(callerHash, handle, source, at, at),
  );
}

export function touchCaller(db: Db, callerHash: string, at: string): void {
  safely("touch caller", () => db.prepare("UPDATE callers SET last_seen = ? WHERE caller_hash = ?").run(at, callerHash));
}

// Upsert: a claim for a caller that somehow has no row still records the handle.
export function setHandle(db: Db, callerHash: string, handle: string, source: HandleSource, at: string): void {
  db.prepare(
    "INSERT INTO callers (caller_hash, handle, handle_source, first_seen, last_seen) VALUES (?, ?, ?, ?, ?) " +
      "ON CONFLICT(caller_hash) DO UPDATE SET handle = excluded.handle, handle_source = excluded.handle_source",
  ).run(callerHash, handle, source, at, at);
}

export function setHidden(db: Db, handle: string, hidden: boolean): boolean {
  const r = db.prepare("UPDATE callers SET hidden = ? WHERE lower(handle) = lower(?)").run(hidden ? 1 : 0, handle);
  return Number(r.changes) > 0;
}

export function isBlocked(db: Db, callerHash: string): boolean {
  return db.prepare("SELECT 1 FROM blocklist WHERE caller_hash = ?").get(callerHash) !== undefined;
}

export function block(db: Db, callerHash: string, reason: string, at: string): void {
  db.prepare("INSERT OR REPLACE INTO blocklist (caller_hash, reason, at) VALUES (?, ?, ?)").run(callerHash, reason, at);
}

export interface Latch { closed: boolean; reason?: string }

export function readLatch(db: Db): Latch {
  const r = db.prepare("SELECT closed, reason FROM latch WHERE name = 'line'").get() as { closed: number; reason: string | null } | undefined;
  if (!r || r.closed !== 1) return { closed: false };
  return r.reason ? { closed: true, reason: r.reason } : { closed: true };
}

export function writeLatch(db: Db, closed: boolean, reason: string | undefined, at: string): void {
  safely("write latch", () =>
    db
      .prepare(
        "INSERT INTO latch (name, closed, reason, at) VALUES ('line', ?, ?, ?) " +
          "ON CONFLICT(name) DO UPDATE SET closed = excluded.closed, reason = excluded.reason, at = excluded.at",
      )
      .run(closed ? 1 : 0, reason ?? null, at),
  );
}
