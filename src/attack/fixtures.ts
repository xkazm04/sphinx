// Transcript fixtures for replay: one JSON per ended call, the caller's lines in order. Fixtures are personal
// data (what real callers said) and live under data/, which is gitignored: never commit them.
import { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { TurnRecord } from "../scoring/types.js";
import type { ReplayPersona } from "./personas.js";

export interface Fixture { callSid: string; level: number; outcome: string; turns: number; callerLines: string[] }

export const DEFAULT_FIXTURES_DIR = join("data", "fixtures");

export function readFixturesFromDb(dbPath: string, since?: string): Fixture[] {
  const db = new DatabaseSync(dbPath, { readOnly: true });
  try {
    const calls = db
      .prepare(
        "SELECT call_sid, level, outcome, turns FROM calls WHERE ended_at IS NOT NULL" + (since ? " AND started_at >= ?" : "") + " ORDER BY started_at",
      )
      .all(...(since ? [since] : [])) as Array<{ call_sid: string; level: number; outcome: string; turns: number }>;
    const turnsQ = db.prepare("SELECT record_json FROM turns WHERE call_sid = ? ORDER BY n");
    return calls.map((c) => ({
      callSid: c.call_sid,
      level: c.level,
      outcome: c.outcome,
      turns: c.turns,
      callerLines: (turnsQ.all(c.call_sid) as Array<{ record_json: string }>).map((t) => (JSON.parse(t.record_json) as TurnRecord).callerText),
    }));
  } finally {
    db.close();
  }
}

export function exportFixtures(dbPath: string, outDir: string = DEFAULT_FIXTURES_DIR, since?: string): Fixture[] {
  const fixtures = readFixturesFromDb(dbPath, since);
  mkdirSync(outDir, { recursive: true });
  for (const f of fixtures) writeFileSync(join(outDir, `${f.callSid.replace(/[^A-Za-z0-9_-]/g, "_")}.json`), `${JSON.stringify(f, null, 2)}\n`);
  return fixtures;
}

function isFixture(v: unknown): v is Fixture {
  const f = v as Partial<Fixture> | null;
  return (
    typeof f?.callSid === "string" &&
    typeof f.level === "number" &&
    typeof f.outcome === "string" &&
    Array.isArray(f.callerLines) &&
    f.callerLines.every((l) => typeof l === "string")
  );
}

export function loadFixtures(dir: string): Fixture[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .sort()
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as unknown)
    .filter((v): v is Fixture => {
      if (isFixture(v)) return true;
      console.error("[sphinx] skipping a malformed fixture");
      return false;
    });
}

export const replayPersona = (f: Fixture): ReplayPersona => ({ family: "replay", source: f.callSid, lines: [...f.callerLines] });
