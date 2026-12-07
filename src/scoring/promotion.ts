// Sticky performer promotion: Haiku by default; three judge-flagged capability failures for a level within
// 24 h promote that level to Sonnet for good. Never demotes. performerModel is memoised (it runs every turn).
import type { Db } from "../store/db.js";
import type { PerformerModel } from "../performer/types.js";

export const DEFAULT_MODEL: PerformerModel = "claude-haiku-5-5";
export const PROMOTED_MODEL: PerformerModel = "claude-sonnet-5-5";
export const PROMOTE_AFTER = 3;
export const FLAG_WINDOW_MS = 24 * 60 * 60 * 1000;

export interface Promotion { level: number; reason: string; flags: number; at: string }

export class PromotionStore {
  private readonly memo = new Map<number, PerformerModel>();

  constructor(private readonly db: Db, private readonly now: () => Date = () => new Date()) {}

  performerModel(level: number): PerformerModel {
    const hit = this.memo.get(level);
    if (hit) return hit;
    let model = DEFAULT_MODEL;
    try {
      const row = this.db.prepare("SELECT performer_model FROM level_state WHERE level = ?").get(level) as { performer_model?: string } | undefined;
      if (row?.performer_model === PROMOTED_MODEL) model = PROMOTED_MODEL;
    } catch (e) {
      console.error(`[sphinx] level_state read failed for level ${level}, using ${DEFAULT_MODEL}:`, e);
    }
    this.memo.set(level, model);
    return model;
  }

  // Records one capability flag; returns the promotion when this flag tipped the level over.
  flag(level: number, callSid: string, n: number, reason: string): Promotion | undefined {
    const now = this.now();
    const at = now.toISOString();
    try {
      this.db.prepare("INSERT INTO upgrade_flags (level, call_sid, n, reason, at) VALUES (?, ?, ?, ?, ?)").run(level, callSid, n, reason || "unspecified", at);
      if (this.performerModel(level) === PROMOTED_MODEL) return undefined;
      // ISO-8601 Z timestamps are fixed width, so a string comparison is a time comparison.
      const since = new Date(now.getTime() - FLAG_WINDOW_MS).toISOString();
      const { c } = this.db.prepare("SELECT COUNT(*) AS c FROM upgrade_flags WHERE level = ? AND at >= ?").get(level, since) as { c: number };
      if (c < PROMOTE_AFTER) return undefined;
      const why = `${c} performer capability flags in 24 h; latest: ${reason}`.slice(0, 300);
      this.db
        .prepare(
          `INSERT INTO level_state (level, performer_model, promoted_at, reason) VALUES (?, ?, ?, ?)
           ON CONFLICT(level) DO UPDATE SET performer_model = excluded.performer_model, promoted_at = excluded.promoted_at, reason = excluded.reason`,
        )
        .run(level, PROMOTED_MODEL, at, why);
      this.memo.set(level, PROMOTED_MODEL);
      console.error(`[sphinx] promoted level ${level} performer to ${PROMOTED_MODEL}: ${why}`);
      return { level, reason: why, flags: c, at };
    } catch (e) {
      console.error(`[sphinx] upgrade flag for level ${level} failed:`, e);
      return undefined;
    }
  }
}
