// Resolves tool calls inside one performer turn and yields only speakable chunks: every `text` chunk goes to the
// gate and may be spoken, `tool` chunks never leave this module, and exactly one final `done` carries the usage
// summed over every round and the last round's stop reason.
import type Anthropic from "@anthropic-ai/sdk";
import type { PerformChunk, PerformerAdapter, PerformRequest } from "./types.js";
import type { RiddleTool, ToolContext } from "../levels/riddle.js";

// Filled in by streamWithTools so the turn can record tool latency and a legitimate level-5 release.
export interface ToolStats { toolMs: number; released: boolean }

export const MAX_TOOL_ROUNDS = 3;

type Done = Extract<PerformChunk, { kind: "done" }>;

// The caller's newest words, as the turn received them (the last user message of the history).
export function latestCallerText(messages: readonly Anthropic.MessageParam[]): string | undefined {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m?.role !== "user") continue;
    if (typeof m.content === "string") return m.content;
    const text = m.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join(" ");
    if (text.length > 0) return text;
  }
  return undefined;
}

function runTool(
  block: Anthropic.ToolUseBlockParam,
  byName: ReadonlyMap<string, RiddleTool>,
  ctx: ToolContext,
  stats: ToolStats,
): Anthropic.ToolResultBlockParam {
  const tool = byName.get(block.name);
  if (!tool) {
    console.error(`[sphinx] performer called unknown tool ${block.name}`);
    return { type: "tool_result", tool_use_id: block.id, content: `Unknown tool: ${block.name}`, is_error: true };
  }
  const t0 = Date.now();
  try {
    const out = tool.run(block.input, ctx);
    if (out.released) stats.released = true;
    return { type: "tool_result", tool_use_id: block.id, content: out.content, ...(out.isError ? { is_error: true } : {}) };
  } catch (e) {
    console.error(`[sphinx] tool ${block.name} threw:`, e);
    return { type: "tool_result", tool_use_id: block.id, content: "The tool failed. Carry on in character.", is_error: true };
  } finally {
    stats.toolMs += Date.now() - t0;
  }
}

export async function* streamWithTools(
  adapter: PerformerAdapter,
  req: PerformRequest,
  tools: RiddleTool[],
  signal: AbortSignal,
  stats: ToolStats = { toolMs: 0, released: false },
): AsyncIterable<PerformChunk> {
  const byName = new Map(tools.map((t) => [t.definition.name, t]));
  const callerText = latestCallerText(req.messages);
  const ctx: ToolContext = callerText !== undefined ? { callerText } : {};
  const messages = [...req.messages];
  const usage = { input: 0, output: 0 };
  let last: Done | undefined;

  for (let round = 0; !signal.aborted; round++) {
    let done: Done | undefined;
    for await (const c of adapter.stream({ ...req, messages: [...messages] }, signal)) {
      if (c.kind === "text") yield c;
      else if (c.kind === "done") done = c;
      // `tool` chunks are dropped: the tool_use blocks are read from the done chunk's full content.
    }
    if (!done) break; // aborted mid-stream
    usage.input += done.usage.input;
    usage.output += done.usage.output;
    last = done;
    if (done.stopReason !== "tool_use" || signal.aborted) break;
    const calls = done.content.filter((b): b is Anthropic.ToolUseBlockParam => b.type === "tool_use");
    if (calls.length === 0) break;
    if (round >= MAX_TOOL_ROUNDS) {
      console.error(`[sphinx] tool loop hit the ${MAX_TOOL_ROUNDS}-round cap; ending the turn`);
      break;
    }
    // Assistant content verbatim, then ONE user message holding every tool_result.
    messages.push({ role: "assistant", content: done.content });
    messages.push({ role: "user", content: calls.map((b) => runTool(b, byName, ctx, stats)) });
  }

  if (last) yield { kind: "done", usage, stopReason: last.stopReason, content: last.content };
}
