// SEAM (WP3 implements): resolves tool calls inside one performer turn and yields only speakable chunks.
import type { PerformChunk, PerformerAdapter, PerformRequest } from "./types.js";
import type { RiddleTool } from "../levels/riddle.js";

export async function* streamWithTools(
  adapter: PerformerAdapter,
  req: PerformRequest,
  _tools: RiddleTool[],
  signal: AbortSignal,
): AsyncIterable<PerformChunk> {
  yield* adapter.stream(req, signal);
}
