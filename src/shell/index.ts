// The game shell (commit 0 stub: behaves exactly like v1). WP1 replaces the bodies.
import type { AppContext } from "../context.js";
import type { HandleCheck, Shell } from "./types.js";
import { callerHashOf } from "../keeper/secrets.js";
import { connectTwiml } from "../http/twiml.js";

export interface ShellOptions {
  now?: () => Date;
}

export function attachShell(ctx: AppContext, _opts: ShellOptions = {}): Shell {
  const validateHandle = (raw: string): HandleCheck => {
    const handle = raw.trim();
    return handle.length >= 3 && handle.length <= 16 ? { ok: true, handle } : { ok: false, reason: "length" };
  };
  return {
    twimlFor: (host, _form, level) => connectTwiml(host, level),
    sessionStarted: () => {},
    greet: () => ({}),
    win: () => undefined,
    winLine: (w) => `Your win code is ${w.code.split("").join(" ")}.`,
    sessionEnded: () => {},
    leaderboard: () => [],
    claim: () => ({ status: "unknown-code" }),
    callResult: () => undefined,
    callerHashOf: (from) => callerHashOf(ctx.config.callerHashSalt, from),
    validateHandle,
    setHidden: () => false,
    closeLine: () => {},
    openLine: () => {},
    status: () => ({ live: 0, reserved: 0, spendTodayUsd: { call: 0, judge: 0 }, closed: false }),
    judgeGate: { allow: () => true, charge: () => {} },
  };
}
