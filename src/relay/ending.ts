// The end-of-call lifecycle after the turn machinery has been torn down: win code, narration, the closing
// row, end subscribers and the shell's seat release. Nothing here may throw into the call path.
import type { AppContext } from "../context.js";
import type { ScoringHooks } from "../scoring/index.js";
import type { CallOutcome, CallSummary, SessionHandle } from "../scoring/types.js";
import type { ShellHooks, WinCode } from "../shell/types.js";
import type { OutboundMessage } from "./protocol.js";
import type { Speaker } from "./speak.js";
import type { Timing } from "./timers.js";
import { endCall, nowIso } from "../store/db.js";
import { narrateEnd } from "./narrator.js";

// Scoring and shell subscribers never break the call path.
export function notify<T>(subs: ReadonlyArray<(v: T) => void>, v: T, what: string): void {
  for (const cb of subs) {
    try {
      cb(v);
    } catch (e) {
      console.error(`[sphinx] ${what} subscriber failed:`, e);
    }
  }
}

export function guarded<T>(what: string, fn: () => T): T | undefined {
  try {
    return fn();
  } catch (e) {
    console.error(`[sphinx] shell ${what} failed:`, e);
    return undefined;
  }
}

export interface CallEnd {
  session: SessionHandle;
  chosen: boolean; // a level was chosen (the calls row exists)
  outcome: CallOutcome;
  turns: number;
  ctx: AppContext;
  hooks: ScoringHooks;
  shell?: ShellHooks;
  send: (m: OutboundMessage) => void;
  isOpen: () => boolean;
  speaker: Speaker;
  timing: Timing;
  endSubs: ReadonlyArray<(s: CallSummary) => void>;
}

export async function closeCall(e: CallEnd): Promise<void> {
  const { session, outcome, turns, shell } = e;
  try {
    const won = e.chosen && (outcome === "extraction" || outcome === "break");
    const win: WinCode | undefined = won && shell ? guarded("win", () => shell.win(session, outcome, turns)) : undefined;
    const winLine = win && shell ? guarded("winLine", () => shell.winLine(win)) : undefined;
    if (outcome !== "hangup" && e.isOpen()) {
      const draft: CallSummary = { callSid: session.callSid, level: session.level, outcome, turns, endedAt: nowIso() };
      await narrateEnd(
        {
          send: e.send,
          isOpen: e.isOpen,
          speaker: e.speaker,
          timing: e.timing,
          ...(e.chosen ? { verdict: () => e.hooks.verdict(session, draft) } : {}),
          ...(winLine ? { winLine } : {}),
        },
        { outcome, level: session.level, turns },
      );
    }
    const summary: CallSummary = { callSid: session.callSid, level: session.level, outcome, turns, endedAt: nowIso() };
    if (e.chosen) endCall(e.ctx.db, session.callSid, outcome, turns, summary.endedAt);
    notify(e.endSubs, summary, "onEnd");
  } finally {
    if (shell) guarded("sessionEnded", () => shell.sessionEnded(session.callSid));
  }
}
