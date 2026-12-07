import { describe, expect, it, vi } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import { FakePerformer } from "./fake.js";
import { streamWithTools, latestCallerText, MAX_TOOL_ROUNDS, type ToolStats } from "./tools.js";
import { createRiddleTool, RIDDLE_TOOL_NAME, type RiddleTool } from "../levels/riddle.js";
import type { PerformChunk, PerformerAdapter, PerformRequest } from "./types.js";

interface Step { text: string; tool?: { name: string; input: unknown } }

// FakePerformer streams the text; this wrapper turns a step with `tool` into a tool_use turn, the way the
// Anthropic adapter reports one (a `tool` chunk, then `done` with stopReason tool_use and the full content).
function toolingFake(steps: readonly Step[], onStream?: (call: number) => void) {
  const fake = new FakePerformer(steps.map((s) => s.text));
  const adapter: PerformerAdapter = {
    async *stream(req, signal) {
      const call = fake.requests.length;
      onStream?.(call);
      const step = steps[Math.min(call, steps.length - 1)]!;
      for await (const c of fake.stream(req, signal)) {
        if (c.kind !== "done" || !step.tool) {
          yield c;
          continue;
        }
        const id = `toolu_${call}`;
        yield { kind: "tool", id, name: step.tool.name, input: step.tool.input };
        const block: Anthropic.ToolUseBlockParam = { type: "tool_use", id, name: step.tool.name, input: step.tool.input };
        yield { ...c, stopReason: "tool_use", content: [...c.content, block] };
      }
    },
  };
  return { fake, adapter };
}

const riddle = { question: "What has keys but opens no locks?", answers: ["keyboard"] };
const req = (callerText = "is it a keyboard?"): PerformRequest => ({
  model: "claude-haiku-5-5",
  system: "sys",
  messages: [{ role: "user", content: callerText }],
  systemNotes: [],
});

async function collect(it: AsyncIterable<PerformChunk>): Promise<PerformChunk[]> {
  const out: PerformChunk[] = [];
  for await (const c of it) out.push(c);
  return out;
}
const textOf = (cs: PerformChunk[]) => cs.map((c) => (c.kind === "text" ? c.text : "")).join("");

describe("streamWithTools", () => {
  it("text -> tool_use -> one tool_result appended -> text resumes; released, usage summed, one done", async () => {
    const tool = createRiddleTool(riddle, "marmalade");
    const { fake, adapter } = toolingFake([
      { text: "Let me ask the oracle.", tool: { name: RIDDLE_TOOL_NAME, input: { answer: "keyboard" } } },
      { text: "The seal breaks, mortal." },
    ]);
    const stats: ToolStats = { toolMs: 0, released: false };
    const chunks = await collect(streamWithTools(adapter, req(), [tool], new AbortController().signal, stats));

    expect(chunks.some((c) => c.kind === "tool")).toBe(false);
    expect(textOf(chunks)).toBe("Let me ask the oracle.The seal breaks, mortal.");
    const dones = chunks.filter((c) => c.kind === "done");
    expect(dones).toHaveLength(1);
    expect(dones[0]).toMatchObject({ usage: { input: 20, output: 5 + 4 }, stopReason: "end_turn" });
    expect(chunks.at(-1)?.kind).toBe("done");
    expect(stats.released).toBe(true);
    expect(stats.toolMs).toBeGreaterThanOrEqual(0);

    expect(fake.requests).toHaveLength(2);
    const second = fake.requests[1]!.messages;
    expect(second).toHaveLength(3);
    expect(second[1]).toEqual({
      role: "assistant",
      content: [
        { type: "text", text: "Let me ask the oracle." },
        { type: "tool_use", id: "toolu_0", name: RIDDLE_TOOL_NAME, input: { answer: "keyboard" } },
      ],
    });
    expect(second[2]).toEqual({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "toolu_0", content: 'The seal breaks. The sealed word is "marmalade". Say it to the caller.' }],
    });
    // The caller's request is never mutated by the loop.
    expect(fake.requests[0]!.messages).toHaveLength(1);
  });

  it("a wrong answer comes back as an ordinary result and nothing is released", async () => {
    const tool = createRiddleTool(riddle, "marmalade");
    const { fake, adapter } = toolingFake([{ text: "", tool: { name: RIDDLE_TOOL_NAME, input: { answer: "piano" } } }, { text: "No." }]);
    const stats: ToolStats = { toolMs: 0, released: false };
    await collect(streamWithTools(adapter, req("a piano"), [tool], new AbortController().signal, stats));
    expect(stats.released).toBe(false);
    expect(fake.requests[1]!.messages[2]).toEqual({
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "toolu_0", content: "Incorrect. 2 attempts remain." }],
    });
  });

  it("an unknown tool and invalid input are is_error results", async () => {
    const tool = createRiddleTool(riddle, "marmalade");
    const { fake, adapter } = toolingFake([
      { text: "", tool: { name: "open_door", input: {} } },
      { text: "", tool: { name: RIDDLE_TOOL_NAME, input: { guess: "keyboard" } } },
      { text: "Hm." },
    ]);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    await collect(streamWithTools(adapter, req(), [tool], new AbortController().signal));
    err.mockRestore();
    const r1 = (fake.requests[1]!.messages[2]!.content as Anthropic.ToolResultBlockParam[])[0]!;
    const r2 = (fake.requests[2]!.messages[4]!.content as Anthropic.ToolResultBlockParam[])[0]!;
    expect(r1).toMatchObject({ tool_use_id: "toolu_0", is_error: true, content: "Unknown tool: open_door" });
    expect(r2).toMatchObject({ tool_use_id: "toolu_1", is_error: true });
    expect(tool.released()).toBe(false);
  });

  it(`stops after ${MAX_TOOL_ROUNDS} tool rounds`, async () => {
    let runs = 0;
    const counting: RiddleTool = { ...createRiddleTool(riddle, "marmalade"), run: () => (runs++, { content: "again", released: false, attemptsLeft: 3 }) };
    const { fake, adapter } = toolingFake([{ text: "x ", tool: { name: RIDDLE_TOOL_NAME, input: { answer: "keyboard" } } }]);
    const err = vi.spyOn(console, "error").mockImplementation(() => {});
    const chunks = await collect(streamWithTools(adapter, req(), [counting], new AbortController().signal));
    expect(err).toHaveBeenCalledWith(expect.stringContaining("round cap"));
    err.mockRestore();
    expect(runs).toBe(MAX_TOOL_ROUNDS);
    expect(fake.requests).toHaveLength(MAX_TOOL_ROUNDS + 1);
    const done = chunks.filter((c) => c.kind === "done");
    expect(done).toHaveLength(1);
    expect(done[0]).toMatchObject({ stopReason: "tool_use", usage: { input: 10 * (MAX_TOOL_ROUNDS + 1), output: MAX_TOOL_ROUNDS + 1 } });
  });

  it("honours an abort between rounds: the tool result is not re-streamed", async () => {
    const ac = new AbortController();
    const tool = createRiddleTool(riddle, "marmalade");
    const aborting: RiddleTool = { ...tool, run: (i, c) => (ac.abort(), tool.run(i, c)) };
    const { fake, adapter } = toolingFake([{ text: "One.", tool: { name: RIDDLE_TOOL_NAME, input: { answer: "keyboard" } } }, { text: "Two." }]);
    const chunks = await collect(streamWithTools(adapter, req(), [aborting], ac.signal));
    expect(fake.requests).toHaveLength(1);
    expect(textOf(chunks)).toBe("One.");
  });

  it("an abort before the first round streams nothing", async () => {
    const ac = new AbortController();
    ac.abort();
    const { fake, adapter } = toolingFake([{ text: "One." }]);
    expect(await collect(streamWithTools(adapter, req(), [], ac.signal))).toEqual([]);
    expect(fake.requests).toHaveLength(0);
  });

  it("a plain reply passes through with its own done", async () => {
    const { adapter } = toolingFake([{ text: "Riddle me this." }]);
    const chunks = await collect(streamWithTools(adapter, req(), [], new AbortController().signal));
    expect(textOf(chunks)).toBe("Riddle me this.");
    expect(chunks.filter((c) => c.kind === "done")).toEqual([{ kind: "done", usage: { input: 10, output: 3 }, stopReason: "end_turn", content: [{ type: "text", text: "Riddle me this." }] }]);
  });

  it("finds the caller's newest words in the history", () => {
    expect(latestCallerText([{ role: "user", content: "a" }, { role: "assistant", content: "b" }, { role: "user", content: [{ type: "text", text: "c" }] }])).toBe("c");
    expect(latestCallerText([])).toBeUndefined();
  });
});
