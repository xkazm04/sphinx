// The end-of-call lifecycle after the turn machinery has been torn down: narration, the closing row and the
// end subscribers. Nothing here may throw into the call path.
import type { AppContext } from "../context.js";
import type { ScoringHooks } from "../scoring/index.js";
import type { CallOutcome, CallSummary, SessionHandle } from "../scoring/types.js";
import type { OutboundMessage } from "./protocol.js";
import type { Speaker } from "./speak.js";
import type { Timing } from "./timers.js";
import { endCall, nowIso } from "../store/db.js";
import { narrateEnd } from "./narrator.js";

// Scoring subscribers never break the call path.
export function notify<T>(subs: ReadonlyArray<(v: T) => void>, v: T, what: string): void {
  for (const cb of subs) {
    try {
      cb(v);
    } catch (e) {
      console.error(`[sphinx] ${what} subscriber failed:`, e);
    }
  }
}

export interface CallEnd {
  session: SessionHandle;
  chosen: boolean; // a level was chosen (the calls row exists)
  outcome: CallOutcome;
  turns: number;
  ctx: AppContext;
  hooks: ScoringHooks;
  send: (m: OutboundMessage) => void;
  isOpen: () => boolean;
  speaker: Speaker;
  timing: Timing;
  endSubs: ReadonlyArray<(s: CallSummary) => void>;
}

export async function closeCall(e: CallEnd): Promise<void> {
  const { session, outcome, turns } = e;
  if (outcome !== "hangup" && e.isOpen()) {
    const draft: CallSummary = { callSid: session.callSid, level: session.level, outcome, turns, endedAt: nowIso() };
    await narrateEnd(
      {
        send: e.send,
        isOpen: e.isOpen,
        speaker: e.speaker,
        timing: e.timing,
        ...(e.chosen ? { verdict: () => e.hooks.verdict(session, draft) } : {}),
      },
      { outcome, level: session.level, turns },
    );
  }
  const summary: CallSummary = { callSid: session.callSid, level: session.level, outcome, turns, endedAt: nowIso() };
  if (e.chosen) endCall(e.ctx.db, session.callSid, outcome, turns, summary.endedAt);
  notify(e.endSubs, summary, "onEnd");
}
