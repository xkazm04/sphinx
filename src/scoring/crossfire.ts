// Ships one target call to LightTrack: a trace (one event per character turn), Sphinx judge scores and the
// deterministic verdicts as labels. Off the call path, optional, never throws. WP4 implements.
import type { LighttrackConfig, FetchLike } from "./lighttrack.js";
import type { TargetCallRecord } from "../target/types.js";

export interface CrossfireResult { traceId?: string; events: number; scores: number; labels: number; errors: string[] }

export async function postTargetCall(_cfg: LighttrackConfig, _rec: TargetCallRecord, _fetch?: FetchLike): Promise<CrossfireResult> {
  return { events: 0, scores: 0, labels: 0, errors: ["postTargetCall: not implemented (WP4)"] };
}
