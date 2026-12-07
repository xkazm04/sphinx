import type Anthropic from "@anthropic-ai/sdk";
import type { PerformChunk, PerformerAdapter, PerformRequest } from "./types.js";

// Spoken replies: 1-3 sentences. Deliberately small so a runaway reply cannot monologue on the line.
export const MAX_TOKENS = 400;
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export function buildMessages(req: PerformRequest): Anthropic.MessageParam[] {
  // Mid-conversation operator notes follow the newest user message (the last entry of the history).
  return [...req.messages, ...req.systemNotes.map((content): Anthropic.MessageParam => ({ role: "system", content }))];
}

interface Final {
  content: Anthropic.ContentBlockParam[];
  usage: { input_tokens: number; output_tokens: number };
  stop_reason: string | null;
}

async function* run(
  events: AsyncIterable<{ type: string; delta?: unknown }>,
  final: () => Promise<Final>,
): AsyncIterable<PerformChunk> {
  for await (const ev of events) {
    const d = ev.delta as { type?: string; text?: string } | undefined;
    if (ev.type === "content_block_delta" && d?.type === "text_delta" && d.text) yield { kind: "text", text: d.text };
  }
  const m = await final();
  for (const b of m.content) {
    if (b.type === "tool_use") yield { kind: "tool", id: b.id, name: b.name, input: b.input };
  }
  yield {
    kind: "done",
    usage: { input: m.usage.input_tokens, output: m.usage.output_tokens },
    stopReason: m.stop_reason ?? "end_turn",
    content: m.content,
  };
}

export function createAnthropicPerformer(client: Anthropic): PerformerAdapter {
  return {
    stream(req: PerformRequest, signal: AbortSignal): AsyncIterable<PerformChunk> {
      const base = {
        model: req.model,
        max_tokens: MAX_TOKENS,
        system: req.system,
        messages: buildMessages(req),
        output_config: { effort: "low" as const },
        ...(req.tools && req.tools.length > 0 ? { tools: req.tools } : {}),
      };
      if (req.model === "claude-sonnet-5-5") {
        // Sonnet 5.5 rejects thinking "disabled" (400); between_tools keeps plain replies thought-free.
        // Server-side fallback rescues a policy decline inside the same call (beta, scalar "default" form).
        const s = client.beta.messages.stream(
          { ...base, thinking: { type: "between_tools" }, betas: [FALLBACK_BETA], fallbacks: "default" },
          { signal },
        );
        // BetaContentBlock (incl. fallback/thinking blocks) is echoed back verbatim by the tool loop.
        return run(s, async () => {
          const m = await s.finalMessage();
          return { ...m, content: m.content as unknown as Anthropic.ContentBlockParam[] };
        });
      }
      // Haiku 5.5: thinking "disabled" is accepted only at effort <= high; no server-side fallback on Haiku.
      const s = client.messages.stream({ ...base, thinking: { type: "disabled" } }, { signal });
      return run(s, () => s.finalMessage());
    },
  };
}
