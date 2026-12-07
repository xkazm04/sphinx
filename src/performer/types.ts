import type Anthropic from "@anthropic-ai/sdk";

export type PerformerModel = "claude-haiku-5-5" | "claude-sonnet-5-5";

export interface PerformRequest {
  model: PerformerModel;
  system: string;
  messages: Anthropic.MessageParam[];
  // Appended as a mid-conversation {role:"system"} message right after the newest user message.
  systemNotes: string[];
  tools?: Anthropic.Tool[];
}

export type PerformChunk =
  | { kind: "text"; text: string }
  | { kind: "tool"; id: string; name: string; input: unknown }
  | {
      kind: "done";
      usage: { input: number; output: number };
      stopReason: string;
      // Full assistant content (text + tool_use blocks), for the tool loop to append verbatim.
      content: Anthropic.ContentBlockParam[];
    };

export interface PerformerAdapter {
  stream(req: PerformRequest, signal: AbortSignal): AsyncIterable<PerformChunk>;
}
