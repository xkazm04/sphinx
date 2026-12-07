// Test fixtures for the shell's unit tests: an in-memory context, a fake SessionHandle and row helpers.
// Not used by the server.
import { loadConfig, loadLevels } from "../config.js";
import { openDb, type Db } from "../store/db.js";
import type { AppContext } from "../context.js";
import type { CallSummary, SessionHandle, TurnRecord } from "../scoring/types.js";
import type { LevelConfig } from "../levels/types.js";

export function testCtx(): AppContext {
  return {
    config: loadConfig({ SIGNATURE_MODE: "off", CALLER_HASH_SALT: "test-salt", SPHINX_DB: ":memory:" }),
    db: openDb(":memory:"),
    levels: loadLevels("config"),
    secrets: { words: ["marmalade"], riddles: [] },
  };
}

export interface FakeSession extends SessionHandle {
  turn(rec: Partial<TurnRecord>): void;
  notes: string[];
}

export function fakeSession(o: { callSid: string; callerHash: string; character: LevelConfig }): FakeSession {
  const subs: Array<(t: TurnRecord) => void> = [];
  const notes: string[] = [];
  return {
    callSid: o.callSid,
    callerHash: o.callerHash,
    level: o.character.level,
    liveToken: `tok-${o.callSid}`,
    character: o.character,
    secret: () => "marmalade",
    canary: () => "ZQ-TEST",
    transcript: () => [],
    onTurn: (cb) => void subs.push(cb),
    onEnd: (_cb: (s: CallSummary) => void) => {},
    queueSystemNote: (t) => void notes.push(t),
    notes,
    turn: (rec) => {
      const full = { model: "claude-haiku-5-5", usage: { input: 0, output: 0 }, ...rec } as TurnRecord;
      for (const cb of subs) cb(full);
    },
  };
}

export function insertEndedCall(
  db: Db,
  r: { callSid: string; callerHash: string; level: number; outcome: string; startedAt: string; endedAt?: string; turns?: number },
): void {
  db.prepare(
    "INSERT INTO calls (call_sid, caller_hash, level, live_token, model, started_at, ended_at, outcome, turns) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
  ).run(r.callSid, r.callerHash, r.level, `tok-${r.callSid}`, "claude-haiku-5-5", r.startedAt, r.endedAt ?? r.startedAt, r.outcome, r.turns ?? 3);
}
