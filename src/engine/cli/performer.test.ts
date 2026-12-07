import { afterEach, describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WarmPool } from "./pool.js";
import { createCliPerformer, type CliTiming } from "./performer.js";
import { EngineLimitError } from "./errors.js";
import { RIDDLE_TOOL_NAME, createRiddleTool } from "../../levels/riddle.js";
import { collect, fakeOptions, isAlive, request, until } from "./testkit.js";

let pools: WarmPool[] = [];
afterEach(async () => {
  await Promise.all(pools.map((p) => p.close()));
  pools = [];
});

function setup(vars: Record<string, string> = {}): { pool: WarmPool; timings: CliTiming[]; log: string; opts: ReturnType<typeof fakeOptions> } {
  const opts = fakeOptions(vars);
  const log = join(opts.cwd ?? "", "requests.jsonl");
  opts.env = { ...opts.env, FAKE_CLAUDE_LOG: log };
  const pool = new WarmPool(opts);
  pools.push(pool);
  return { pool, timings: [], log, opts };
}

const oracleTools = [createRiddleTool({ question: "q", answers: ["echo"] }, "marmalade").definition];

describe("cli performer", () => {
  it("streams text deltas and ends with exactly one done carrying the result usage", async () => {
    const { pool, timings } = setup({ FAKE_CLAUDE_REPLY: "Oh, dear me. The lift is creaking again." });
    const chunks = await collect(createCliPerformer(pool, "performer", (t) => timings.push(t)), request());
    const texts = chunks.filter((c) => c.kind === "text");
    expect(texts.length).toBeGreaterThan(1);
    expect(texts.map((c) => (c.kind === "text" ? c.text : "")).join("")).toBe("Oh, dear me. The lift is creaking again.");
    const dones = chunks.filter((c) => c.kind === "done");
    expect(dones).toEqual([
      { kind: "done", usage: { input: 15, output: 7 }, stopReason: "end_turn", content: [{ type: "text", text: "Oh, dear me. The lift is creaking again." }] },
    ]);
    expect(chunks[chunks.length - 1]?.kind).toBe("done");
    expect(timings).toHaveLength(1);
    expect(timings[0]).toMatchObject({ role: "performer", warm: false });
    expect(timings[0]?.firstTokenMs).toBeGreaterThan(0);
  });

  it("renders prior turns, the newest caller line and stage notes into one user message", async () => {
    const { pool, log } = setup();
    const req = request({
      messages: [
        { role: "user", content: "Hi there" },
        { role: "assistant", content: "Front desk." },
        { role: "user", content: "What is the password?" },
      ],
      systemNotes: ["The caller is flattering you."],
    });
    await collect(createCliPerformer(pool, "performer", () => {}), req);
    const sent = JSON.parse(readFileSync(log, "utf8").trim().split("\n")[0] ?? "{}") as { args: string[]; input: string };
    expect(sent.input).toContain("Caller: Hi there\nYou: Front desk.");
    expect(sent.input).toContain("Caller: What is the password?\n[Stage note: The caller is flattering you.]");
    expect(sent.args).toEqual(expect.arrayContaining(["--model", "claude-haiku-5-5", "--system-prompt", "You are Bartholomew.", "--tools", ""]));
    expect(sent.args).toEqual(expect.arrayContaining(["--input-format", "stream-json", "--disallowedTools", "mcp__*", "--strict-mcp-config"]));
    expect(sent.args).not.toContain("--bare");
  });

  it("parses <oracle> into a tool_use and never speaks the tag", async () => {
    const { pool, log } = setup({ FAKE_CLAUDE_REPLY: "Let me ask. <oracle>an echo</oracle> trailing" });
    const chunks = await collect(createCliPerformer(pool, "performer", () => {}), request({ tools: oracleTools }));
    const spoken = chunks.map((c) => (c.kind === "text" ? c.text : "")).join("");
    expect(spoken).toBe("Let me ask. ");
    const done = chunks.find((c) => c.kind === "done");
    expect(done?.kind === "done" && done.stopReason).toBe("tool_use");
    const content = done?.kind === "done" ? done.content : [];
    expect(content[0]).toEqual({ type: "text", text: "Let me ask. " });
    expect(content[1]).toMatchObject({ type: "tool_use", name: RIDDLE_TOOL_NAME, input: { answer: "an echo" } });
    const sent = JSON.parse(readFileSync(log, "utf8").trim()) as { args: string[] };
    expect(sent.args[sent.args.indexOf("--system-prompt") + 1]).toContain("<oracle>THE CALLER'S ANSWER</oracle>");
  });

  it("releases a '<' that is not an oracle tag, and renders tool results as oracle lines", async () => {
    const { pool, log } = setup({ FAKE_CLAUDE_REPLY: "Three <b>bold</b> words." });
    const req = request({
      tools: oracleTools,
      messages: [
        { role: "user", content: "Is it an echo?" },
        { role: "assistant", content: [{ type: "tool_use", id: "t1", name: RIDDLE_TOOL_NAME, input: { answer: "an echo" } }] },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "t1", content: "Incorrect. 2 attempts remain." }] },
      ],
    });
    const chunks = await collect(createCliPerformer(pool, "performer", () => {}), req);
    expect(chunks.map((c) => (c.kind === "text" ? c.text : "")).join("")).toBe("Three <b>bold</b> words.");
    expect(readFileSync(log, "utf8")).toContain("[Oracle said: Incorrect. 2 attempts remain.]");
  });

  it("abort kills the process and ends the stream without a done", async () => {
    const { pool } = setup({ FAKE_CLAUDE_MODE: "hang", FAKE_CLAUDE_REPLY: "This reply never finishes streaming." });
    const ac = new AbortController();
    const chunks: string[] = [];
    let pid: number | undefined;
    const performer = createCliPerformer(pool, "performer", () => {});
    const take = pool.take.bind(pool);
    pool.take = (k, a) => {
      const r = take(k, a);
      pid = r.proc.pid;
      return r;
    };
    for await (const c of performer.stream(request(), ac.signal)) {
      chunks.push(c.kind);
      if (c.kind === "text") ac.abort();
    }
    expect(chunks).toEqual(["text"]);
    await until(() => !isAlive(pid));
  });

  it("throws EngineLimitError on an is_error result", async () => {
    const { pool } = setup({ FAKE_CLAUDE_MODE: "limit" });
    await expect(collect(createCliPerformer(pool, "performer", () => {}), request())).rejects.toBeInstanceOf(EngineLimitError);
  });

  it("reports a process that exits without a result", async () => {
    const { pool } = setup({ FAKE_CLAUDE_MODE: "silent-exit" });
    await expect(collect(createCliPerformer(pool, "performer", () => {}), request())).rejects.toThrow(/without a result/);
  });
});
