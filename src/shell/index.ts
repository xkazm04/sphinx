// The game shell: admission at /twiml, returning-caller recognition, win codes, the daily model budget, handles
// and the leaderboard. Every hook on the call path logs its failures and degrades to v1 behaviour.
import type { AppContext } from "../context.js";
import type { SessionHandle } from "../scoring/types.js";
import type { Recognition, Shell } from "./types.js";
import { callerHashOf } from "../keeper/secrets.js";
import { busyTwiml, connectTwiml, rejectTwiml } from "../http/twiml.js";
import { BUSY_LINES } from "../relay/narrator.js";
import { parseLevelParam } from "../relay/level-select.js";
import { getCaller, handleOwner, insertCaller, readLatch, setHidden, touchCaller, writeLatch } from "../store/shell-callers.js";
import { callerHistory } from "../store/shell-spend.js";
import { callResult, leaderboard } from "../store/shell-wins.js";
import { shellConfig } from "./config.js";
import { Admission } from "./admission.js";
import { Budget } from "./budget.js";
import { autoHandle, validateHandle } from "./handles.js";
import { recognize } from "./recognition.js";
import { mintWin, winLine } from "./wins.js";
import { claimWin } from "./claim.js";

export interface ShellOptions {
  now?: () => Date;
  env?: NodeJS.ProcessEnv; // caps (SPHINX_MAX_CONCURRENT, SPHINX_CALLER_DAILY, SPHINX_DAILY_MODEL_USD); default process.env
}

const MAX_HANDLE_ATTEMPTS = 50;

export function attachShell(ctx: AppContext, opts: ShellOptions = {}): Shell {
  const now = opts.now ?? (() => new Date());
  const cfg = shellConfig(opts.env ?? process.env);
  const { db } = ctx;
  const admission = new Admission(db, cfg, now);
  const budget = new Budget(db, cfg.dailyModelUsd, now);

  // First sight: the precall handle when it is valid and free, else the deterministic auto handle.
  function ensureCaller(callerHash: string, precall: string | undefined): void {
    const at = now().toISOString();
    if (getCaller(db, callerHash)) return touchCaller(db, callerHash, at);
    const check = precall !== undefined ? validateHandle(precall) : undefined;
    if (check?.ok && handleOwner(db, check.handle) === undefined) return insertCaller(db, callerHash, check.handle, "precall", at);
    for (let i = 0; i < MAX_HANDLE_ATTEMPTS; i++) {
      const handle = autoHandle(callerHash, i);
      if (handleOwner(db, handle) === undefined) return insertCaller(db, callerHash, handle, "auto", at);
    }
    console.error(`[sphinx] no free auto handle after ${MAX_HANDLE_ATTEMPTS} attempts`);
  }

  function greet(session: SessionHandle, params: Record<string, string>): Recognition {
    try {
      admission.attribute(session.callSid, session.callerHash);
      ensureCaller(session.callerHash, params.handle);
      budget.meter(session);
      return recognize(session.character, callerHistory(db, session.callerHash, session.callSid), session.callSid, now());
    } catch (e) {
      console.error("[sphinx] shell greet failed:", e);
      return {};
    }
  }

  function twimlFor(host: string, form: Record<string, string>, level?: number): string {
    const callSid = form.CallSid ?? "";
    try {
      const d = admission.decide(callSid, callerHashOf(ctx.config.callerHashSalt, form.From ?? ""));
      if (d.kind === "reject") {
        console.error(`[sphinx] /twiml rejected blocklisted call ${callSid}`);
        return rejectTwiml();
      }
      if (d.kind === "busy") {
        console.error(`[sphinx] /twiml busy (${d.reason}) for ${callSid}`);
        return busyTwiml(BUSY_LINES[d.reason]);
      }
      const handle = form.handle !== undefined ? validateHandle(form.handle) : undefined;
      return connectTwiml(host, level ?? parseLevelParam(form.level), handle?.ok ? { handle: handle.handle } : {});
    } catch (e) {
      // Fail closed: a shell that cannot read its caps must not admit unmetered calls.
      console.error("[sphinx] admission failed, turning the call away:", e);
      return busyTwiml(BUSY_LINES.closed);
    }
  }

  return {
    twimlFor,
    sessionStarted: (callSid) => admission.started(callSid),
    greet,
    win: (session, outcome, turns) => mintWin(db, session, outcome, turns, now()),
    winLine,
    sessionEnded: (callSid) => admission.ended(callSid),
    leaderboard: (limit) => leaderboard(db, limit),
    claim: (code, handle) => claimWin(db, code, handle, now()),
    callResult: (callSid, callerHash) => callResult(db, callSid, callerHash),
    callerHashOf: (from) => callerHashOf(ctx.config.callerHashSalt, from),
    validateHandle,
    setHidden: (handle, hidden) => setHidden(db, handle, hidden),
    closeLine: (reason) => writeLatch(db, true, reason, now().toISOString()),
    openLine: () => writeLatch(db, false, undefined, now().toISOString()),
    status: () => {
      const latch = readLatch(db);
      return {
        ...admission.counts(),
        spendTodayUsd: budget.today(),
        closed: latch.closed,
        ...(latch.reason ? { closedReason: latch.reason } : {}),
      };
    },
    judgeGate: budget.judgeGate,
  };
}
