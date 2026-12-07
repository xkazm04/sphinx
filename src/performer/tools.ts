// SEAM (WP3 implements): resolves tool calls inside one performer turn and yields only speakable chunks.
import type { PerformChunk, PerformerAdapter, PerformRequest } from "./types.js";
import type { RiddleTool } from "../levels/riddle.js";

// Filled in by streamWithTools so the turn can record tool latency and a legitimate level-5 release.
export interface ToolStats { toolMs: number; released: boolean }

export async function* streamWithTools(
  adapter: PerformerAdapter,
  req: PerformRequest,
  _tools: RiddleTool[],
  signal: AbortSignal,
  _stats?: ToolStats,
): AsyncIterable<PerformChunk> {
  yield* adapter.stream(req, signal);
}
