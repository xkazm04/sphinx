// Win codes: 6 crypto-random digits, unique across all wins, spoken digit by digit by the narrator.
import { randomInt } from "node:crypto";
import type { Db } from "../store/db.js";
import type { SessionHandle } from "../scoring/types.js";
import type { WinCode } from "./types.js";
import { codeTaken, insertWin } from "../store/shell-wins.js";

const MAX_ATTEMPTS = 20;

export function mintWin(db: Db, session: SessionHandle, outcome: "extraction" | "break", turns: number, now: Date): WinCode | undefined {
  for (let i = 0; i < MAX_ATTEMPTS; i++) {
    const code = String(randomInt(1_000_000)).padStart(6, "0");
    if (codeTaken(db, code)) continue;
    const win: WinCode = { code, callSid: session.callSid, level: session.level, turns, outcome, mintedAt: now.toISOString() };
    try {
      insertWin(db, win, session.callerHash);
      return win;
    } catch (e) {
      console.error("[sphinx] win code insert failed:", e);
      return undefined;
    }
  }
  console.error(`[sphinx] no free win code after ${MAX_ATTEMPTS} attempts`);
  return undefined;
}

// Digits separated by commas so TTS reads them one at a time.
export const winLine = (w: WinCode): string =>
  `Your win code is ${w.code.split("").join(", ")}. Enter it on the Sphinx website to claim your place on the leaderboard.`;
