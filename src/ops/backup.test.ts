import { afterEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDb, type Db } from "../store/db.js";
import { backupOnce, snapshotName, startBackups } from "./backup.js";

const DAY = 24 * 60 * 60_000;
let dir = "";
let db: Db | undefined;

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  db?.close();
  db = undefined;
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = "";
});

function setup(): Db {
  vi.spyOn(console, "error").mockImplementation(() => {});
  dir = mkdtempSync(join(tmpdir(), "sphinx-backup-"));
  db = openDb(join(dir, "live.db"));
  db.prepare("INSERT INTO calls (call_sid, caller_hash, level, live_token, model, started_at) VALUES (?, ?, ?, ?, ?, ?)").run(
    "CA1", "h", 1, "t", "m", "2027-01-01T00:00:00.000Z",
  );
  return db;
}

const snapshots = (): string[] => readdirSync(join(dir, "backups")).sort();

describe("backups", () => {
  it("names snapshots by UTC day", () => {
    expect(snapshotName(new Date("2027-02-16T23:59:00Z"))).toBe("sphinx-20270216.db");
  });

  it("writes a readable VACUUM INTO snapshot and rotates to the newest 7", () => {
    const live = setup();
    const start = Date.parse("2027-01-01T03:00:00Z");
    for (let i = 0; i < 9; i++) expect(backupOnce(live, join(dir, "backups"), new Date(start + i * DAY), 7)).toBeDefined();
    const files = snapshots();
    expect(files).toHaveLength(7);
    expect(files[0]).toBe("sphinx-20270103.db");
    expect(files[6]).toBe("sphinx-20270109.db");
    const copy = new DatabaseSync(join(dir, "backups", files[6]!));
    expect(copy.prepare("SELECT call_sid FROM calls").all()).toEqual([{ call_sid: "CA1" }]);
    copy.close();
  });

  it("replaces a same-day snapshot instead of failing", () => {
    const live = setup();
    const at = new Date("2027-01-05T01:00:00Z");
    expect(backupOnce(live, join(dir, "backups"), at, 7)).toBeDefined();
    expect(backupOnce(live, join(dir, "backups"), at, 7)).toBeDefined();
    expect(snapshots()).toEqual(["sphinx-20270105.db"]);
  });

  it("runs first after one minute, then daily, and stops on demand", () => {
    const live = setup();
    vi.useFakeTimers();
    let now = Date.parse("2027-01-10T12:00:00Z");
    const stop = startBackups(live, join(dir, "backups"), { now: () => new Date(now) });
    vi.advanceTimersByTime(59_000);
    expect(() => snapshots()).toThrow(); // nothing written yet: the directory does not exist
    vi.advanceTimersByTime(1_000);
    expect(snapshots()).toEqual(["sphinx-20270110.db"]);
    now += DAY;
    vi.advanceTimersByTime(DAY);
    expect(snapshots()).toEqual(["sphinx-20270110.db", "sphinx-20270111.db"]);
    stop();
    now += DAY;
    vi.advanceTimersByTime(DAY);
    expect(snapshots()).toHaveLength(2);
  });
});
