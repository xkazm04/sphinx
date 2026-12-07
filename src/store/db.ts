import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

export type Db = DatabaseSync;

// Append-only except calls (ended_at/outcome/turns written once at end) and level_state (promotion).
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
`;

export function openDb(path: string): Db {
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec("PRAGMA journal_mode = WAL;");
  db.exec(SCHEMA);
  return db;
}

export const nowIso = (): string => new Date().toISOString();
