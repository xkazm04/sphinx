// SEAM (WP2 implements). Stub keeps WP1 compiling and the game running with scoring off.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AppContext } from "../context.js";
import type { PerformerModel } from "../performer/types.js";
import type { SessionHandle, VerdictProvider } from "./types.js";

export interface ScoringHooks {
  onSession(session: SessionHandle): void; // subscribe to turns/end; never blocks the call path
  verdict: VerdictProvider; // one narrator sentence at call end
  performerModel(level: number): PerformerModel; // sticky promotion lives behind this
  handleHttp(req: IncomingMessage, res: ServerResponse): boolean; // live meter routes; true = handled
}

export function attachScoring(_ctx: AppContext): ScoringHooks {
  return {
    onSession: () => {},
    verdict: async (s, sum) => `That was ${s.character.name}. Outcome: ${sum.outcome}, after ${sum.turns} turns.`,
    performerModel: () => "claude-haiku-5-5",
    handleHttp: () => false,
  };
}
