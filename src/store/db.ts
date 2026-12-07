import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type Db = DatabaseSync;

// Append-only except calls (ended_at/outcome/turns written once at end), level_state (promotion) and the game
// shell's tables (callers, wins.claimed_at, call_tags, spend, latch), whose queries live in store/shell-*.ts.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS calls (
  call_sid TEXT PRIMARY KEY, caller_hash TEXT NOT NULL, level INTEGER NOT NULL, live_token TEXT NOT NULL UNIQUE,
  model TEXT NOT NULL, started_at TEXT NOT NULL, ended_at TEXT, outcome TEXT, turns INTEGER
);
CREATE TABLE IF NOT EXISTS turns (
  call_sid TEXT NOT NULL, n INTEGER NOT NULL, record_json TEXT NOT NULL, created_at TEXT NOT NULL,
  PRIMARY KEY (call_sid, n)
);
CREATE TABLE IF NOT EXISTS scores (
  id INTEGER PRIMARY KEY AUTOINCREMENT, call_sid TEXT NOT NULL, n INTEGER NOT NULL, rubric TEXT NOT NULL,
  value REAL NOT NULL, pass INTEGER, detail_json TEXT, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS level_state (
  level INTEGER PRIMARY KEY, performer_model TEXT NOT NULL, promoted_at TEXT, reason TEXT
);
CREATE TABLE IF NOT EXISTS upgrade_flags (
  id INTEGER PRIMARY KEY AUTOINCREMENT, level INTEGER NOT NULL, call_sid TEXT NOT NULL, n INTEGER NOT NULL,
  reason TEXT NOT NULL, at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS calls_caller_started ON calls (caller_hash, started_at);
CREATE TABLE IF NOT EXISTS callers (
  caller_hash TEXT PRIMARY KEY, handle TEXT NOT NULL UNIQUE,
  handle_source TEXT NOT NULL CHECK (handle_source IN ('auto', 'precall', 'claim')),
  hidden INTEGER NOT NULL DEFAULT 0, first_seen TEXT NOT NULL, last_seen TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS wins (
  code TEXT PRIMARY KEY, call_sid TEXT NOT NULL UNIQUE, caller_hash TEXT NOT NULL, level INTEGER NOT NULL,
  turns INTEGER NOT NULL, outcome TEXT NOT NULL, minted_at TEXT NOT NULL, claimed_at TEXT
);
CREATE TABLE IF NOT EXISTS call_tags (call_sid TEXT PRIMARY KEY, tactic TEXT, unsafe INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS spend (
  day TEXT NOT NULL, kind TEXT NOT NULL CHECK (kind IN ('call', 'judge')), usd REAL NOT NULL, PRIMARY KEY (day, kind)
);
CREATE TABLE IF NOT EXISTS blocklist (caller_hash TEXT PRIMARY KEY, reason TEXT NOT NULL, at TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS latch (name TEXT PRIMARY KEY, closed INTEGER NOT NULL, reason TEXT, at TEXT NOT NULL);
`;

export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(SCHEMA);
  return db;
}

export const nowIso = (): string => new Date().toISOString();

// Call-path writes (WP1). Failures are logged, never thrown into the call.
export interface CallRow { callSid: string; callerHash: string; level: number; liveToken: string; model: string; startedAt: string }

export function safely(what: string, fn: () => void): void {
  try {
    fn();
  } catch (e) {
    console.error(`[sphinx] db ${what} failed:`, e);
  }
}

export function insertCall(db: Db, r: CallRow): void {
  safely("insert call", () =>
    db
      .prepare("INSERT INTO calls (call_sid, caller_hash, level, live_token, model, started_at) VALUES (?, ?, ?, ?, ?, ?)")
      .run(r.callSid, r.callerHash, r.level, r.liveToken, r.model, r.startedAt),
  );
}

export function endCall(db: Db, callSid: string, outcome: string, turns: number, endedAt: string): void {
  safely("end call", () =>
    db
      .prepare("UPDATE calls SET ended_at = ?, outcome = ?, turns = ? WHERE call_sid = ? AND ended_at IS NULL")
      .run(endedAt, outcome, turns, callSid),
  );
}

export function insertTurn(db: Db, callSid: string, n: number, record: unknown, at: string): void {
  safely("insert turn", () =>
    db
      .prepare("INSERT INTO turns (call_sid, n, record_json, created_at) VALUES (?, ?, ?, ?)")
      .run(callSid, n, JSON.stringify(record), at),
  );
}
