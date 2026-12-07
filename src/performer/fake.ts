// FakePerformer: the scripted PerformerAdapter every test uses (WP1, and reused by WP2/WP3).
//
//   const fake = new FakePerformer(["Hello there.", "Second reply."], { delayMs: 5 });
//   fake.requests  -> every PerformRequest it received (deep copies, in order)
//
// - script: an array (reply i for call i; the last entry repeats) or a function (req, callIndex) -> reply.
//   A reply that is an Error instance is thrown, to exercise the model-error path.
// - Streams word by word (whitespace kept on each piece), waiting delayMs between pieces; honours abort.
// - Ends with a `done` chunk: usage {input: 10, output: <pieces>}, stopReason (default "end_turn").
import type Anthropic from "@anthropic-ai/sdk";
import type { PerformChunk, PerformerAdapter, PerformRequest } from "./types.js";

export type FakeReply = string | Error;
export type FakeScript = readonly FakeReply[] | ((req: PerformRequest, call: number) => FakeReply);

export interface FakeOptions { delayMs?: number; stopReason?: string }

const sleep = (ms: number, signal: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    if (ms <= 0 || signal.aborted) return resolve();
    const t = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => (clearTimeout(t), resolve()), { once: true });
  });

export class FakePerformer implements PerformerAdapter {
  readonly requests: PerformRequest[] = [];

  constructor(private readonly script: FakeScript, private readonly opts: FakeOptions = {}) {}

  async *stream(req: PerformRequest, signal: AbortSignal): AsyncIterable<PerformChunk> {
    const call = this.requests.length;
    this.requests.push(structuredClone(req));
    const reply =
      typeof this.script === "function"
        ? this.script(req, call)
        : this.script[Math.min(call, this.script.length - 1)] ?? "";
    if (reply instanceof Error) throw reply;
    const pieces = reply.match(/\S+\s*|\s+/g) ?? [];
    let sent = "";
    for (const p of pieces) {
      await sleep(this.opts.delayMs ?? 0, signal);
      if (signal.aborted) return;
      sent += p;
      yield { kind: "text", text: p };
    }
    const content: Anthropic.ContentBlockParam[] = [{ type: "text", text: sent }];
    yield { kind: "done", usage: { input: 10, output: pieces.length }, stopReason: this.opts.stopReason ?? "end_turn", content };
  }
}
