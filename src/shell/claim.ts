// Claiming a win code on the web: the code's caller takes a filtered handle and the win is marked claimed.
import type { Db } from "../store/db.js";
import type { ClaimResult } from "./types.js";
import { handleOwner, setHandle } from "../store/shell-callers.js";
import { markClaimed, winByCode } from "../store/shell-wins.js";
import { validateHandle } from "./handles.js";

// Claims close three days after the Fly.io hosting window (through 2027-02-16) ends.
export const CLAIM_DEADLINE = new Date("2027-02-19T00:00:00Z");

export function claimWin(db: Db, rawCode: string, rawHandle: string, now: Date): ClaimResult {
  const code = rawCode.replace(/[\s,.-]/g, "");
  const win = /^\d{6}$/.test(code) ? winByCode(db, code) : undefined;
  if (!win) return { status: "unknown-code" };
  if (now.getTime() >= CLAIM_DEADLINE.getTime()) return { status: "expired" };
  if (win.claimedAt) return { status: "already-claimed" };
  const check = validateHandle(rawHandle);
  if (!check.ok) return { status: "bad-handle" };
  const owner = handleOwner(db, check.handle);
  if (owner !== undefined && owner !== win.callerHash) return { status: "bad-handle" };
  const at = now.toISOString();
  try {
    db.exec("BEGIN");
    setHandle(db, win.callerHash, check.handle, "claim", at);
    markClaimed(db, win.code, at);
    db.exec("COMMIT");
  } catch (e) {
    if (db.isTransaction) db.exec("ROLLBACK");
    console.error("[sphinx] claim failed:", e);
    return { status: "bad-handle" };
  }
  return { status: "claimed", handle: check.handle };
}
