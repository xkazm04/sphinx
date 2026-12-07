// PerformerAdapter over Claude Code headless: a warm process per (model, system), text deltas streamed as
// they arrive, exactly one done chunk carrying the result message's usage.
import { randomBytes } from "node:crypto";
import type Anthropic from "@anthropic-ai/sdk";
import type { PerformChunk, PerformerAdapter, PerformRequest } from "../../performer/types.js";
import { RIDDLE_TOOL_NAME } from "../../levels/riddle.js";
import { baseArgs } from "./bin.js";
import { noResult, resultOf, textDelta, type CliResult } from "./process.js";
import { OracleScanner, hasOracle, renderSystem, renderUserMessage } from "./render.js";
import type { WarmPool } from "./pool.js";

// One request's latency, from stream() being called. initMs is negative when a warm process booted earlier.
export interface CliTiming {
  role: string;
  warm: boolean;
  initMs?: number;
  firstTokenMs?: number;
  totalMs: number;
}

export type TimingSink = (t: CliTiming) => void;

export function performerArgs(model: string, system: string): string[] {
  return [...baseArgs(model, system), "--input-format", "stream-json"];
}

export function createCliPerformer(pool: WarmPool, role: string, onTiming: TimingSink): PerformerAdapter {
  return {
    async *stream(req: PerformRequest, signal: AbortSignal): AsyncIterable<PerformChunk> {
      const t0 = Date.now();
      const system = renderSystem(req);
      const { proc, warm } = pool.take(`${req.model}\n${system}`, performerArgs(req.model, system));
      const oracle = hasOracle(req) ? new OracleScanner() : undefined;
      let first: number | undefined;
      let result: CliResult | undefined;
      let plain = "";
      try {
        if (signal.aborted) return;
        proc.sendUser(renderUserMessage(req));
        for await (const ev of proc.events(signal)) {
          const d = textDelta(ev);
          if (d !== undefined) {
            first ??= Date.now();
            const text = oracle ? oracle.push(d) : d;
            plain += oracle ? "" : d;
            if (text) yield { kind: "text", text };
          } else if (ev.type === "result") {
            result = resultOf(ev);
            break;
          }
        }
        if (signal.aborted) return;
        if (!result) throw await noResult(proc);
        if (first === undefined && result.text) {
          // No partial messages arrived: speak the final text in one piece.
          const text = oracle ? oracle.push(result.text) : result.text;
          plain += oracle ? "" : result.text;
          if (text) yield { kind: "text", text };
        }
        const tail = oracle?.finish();
        if (tail) yield { kind: "text", text: tail };
        const spoken = oracle ? oracle.text : plain;
        const content: Anthropic.ContentBlockParam[] = spoken ? [{ type: "text", text: spoken }] : [];
        let stopReason = result.stopReason ?? "end_turn";
        if (oracle?.answer !== undefined) {
          const id = `toolu_cli_${randomBytes(8).toString("hex")}`;
          content.push({ type: "tool_use", id, name: RIDDLE_TOOL_NAME, input: { answer: oracle.answer } });
          stopReason = "tool_use";
        }
        yield { kind: "done", usage: result.usage, stopReason, content };
      } finally {
        proc.kill(); // a stream-json process serves one turn; abort or an early return must not leave it running
        const end = Date.now();
        onTiming({
          role,
          warm,
          ...(proc.initAt !== undefined ? { initMs: proc.initAt - t0 } : {}),
          ...(first !== undefined ? { firstTokenMs: first - t0 } : {}),
          totalMs: end - t0,
        });
      }
    },
  };
}
