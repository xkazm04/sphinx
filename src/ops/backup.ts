// Daily SQLite snapshots onto the Fly volume: VACUUM INTO '<dir>/sphinx-YYYYMMDD.db', newest `keep` retained.
// The first run is a minute after start so a crash-looping machine does not snapshot on every boot.
import { mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { Db } from "../store/db.js";

export interface BackupOptions {
  now?: () => Date;
  intervalMs?: number; // default 24 h
  firstDelayMs?: number; // default 1 min
  keep?: number; // default 7
}

const SNAPSHOT_RE = /^sphinx-(\d{8})\.db$/;

export const snapshotName = (at: Date): string => `sphinx-${at.toISOString().slice(0, 10).replace(/-/g, "")}.db`;

// One snapshot now (replacing today's if it exists), then rotation. Errors are logged, never thrown.
export function backupOnce(db: Db, dir: string, at: Date, keep: number): string | undefined {
  try {
    mkdirSync(dir, { recursive: true });
    const file = join(dir, snapshotName(at));
    rmSync(file, { force: true }); // VACUUM INTO refuses an existing file
    db.prepare("VACUUM INTO ?").run(file);
    const old = readdirSync(dir)
      .filter((f) => SNAPSHOT_RE.test(f))
      .sort()
      .reverse()
      .slice(Math.max(1, keep));
    for (const f of old) rmSync(join(dir, f), { force: true });
    console.error(`[sphinx] backup written: ${file} (${old.length} rotated out)`);
    return file;
  } catch (e) {
    console.error("[sphinx] backup failed:", e);
    return undefined;
  }
}

export function startBackups(db: Db, dir: string, opts: BackupOptions = {}): () => void {
  const now = opts.now ?? (() => new Date());
  const keep = opts.keep ?? 7;
  const intervalMs = opts.intervalMs ?? 24 * 60 * 60_000;
  let interval: NodeJS.Timeout | undefined;
  const run = (): void => void backupOnce(db, dir, now(), keep);
  const first = setTimeout(() => {
    run();
    interval = setInterval(run, intervalMs);
    interval.unref();
  }, opts.firstDelayMs ?? 60_000);
  first.unref();
  return () => {
    clearTimeout(first);
    if (interval) clearInterval(interval);
  };
}
