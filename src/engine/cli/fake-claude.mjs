// Test double for the Claude Code CLI (set CLAUDE_BIN / CliOptions.bin to this file). Emits canned stream-json.
// FAKE_CLAUDE_MODE: text (default) | hang | limit | json | jsontext | silent-exit
// FAKE_CLAUDE_REPLY: the reply text ("{pid}" becomes this process id). FAKE_CLAUDE_JSON: structured output.
// FAKE_CLAUDE_LOG: a file that gets one JSON line per request {pid, args, input}.
import { appendFileSync } from "node:fs";

const mode = process.env.FAKE_CLAUDE_MODE ?? "text";
const args = process.argv.slice(2);
const streaming = args.includes("--input-format") && args[args.indexOf("--input-format") + 1] === "stream-json";
const out = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);

out({ type: "system", subtype: "init", session_id: "fake", model: args[args.indexOf("--model") + 1] });

let input = "";
let handled = false;
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => {
  input += c;
  if (!streaming || handled) return;
  const line = input.split("\n").find((l) => l.trim());
  if (line && input.includes("\n")) {
    handled = true;
    const msg = JSON.parse(line);
    answer(msg.message.content.map((b) => b.text).join(""));
  }
});
process.stdin.on("end", () => {
  if (!streaming && !handled) {
    handled = true;
    answer(input);
  }
});

function answer(prompt) {
  if (process.env.FAKE_CLAUDE_LOG) appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify({ pid: process.pid, args, input: prompt })}\n`);
  const reply = (process.env.FAKE_CLAUDE_REPLY ?? "Hello from the fake.").replaceAll("{pid}", String(process.pid));
  const usage = { input_tokens: 11, cache_read_input_tokens: 4, cache_creation_input_tokens: 0, output_tokens: 7 };
  if (mode === "silent-exit") return exit(3);
  if (mode === "limit") {
    out({ type: "result", subtype: "success", is_error: true, result: "Claude AI usage limit reached|1765000000", usage });
    return exit(1);
  }
  if (mode === "json" || mode === "jsontext") {
    const json = process.env.FAKE_CLAUDE_JSON ?? "{}";
    out({
      type: "result",
      subtype: "success",
      is_error: false,
      result: mode === "jsontext" ? "```json\n" + json + "\n```" : "",
      usage,
      total_cost_usd: 0.01,
      ...(mode === "json" ? { structured_output: JSON.parse(json) } : {}),
    });
    return exit(0);
  }
  out({ type: "stream_event", event: { type: "message_start", message: {} } });
  const pieces = reply.match(/.{1,6}/gs) ?? [];
  const send = (i) => {
    if (mode === "hang" && i === 1) return setInterval(() => {}, 1000);
    if (i >= pieces.length) {
      out({ type: "assistant", message: { content: [{ type: "text", text: reply }] } });
      out({ type: "result", subtype: "success", is_error: false, result: reply, stop_reason: "end_turn", usage, total_cost_usd: 0.002 });
      return exit(0);
    }
    out({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: pieces[i] } } });
    setTimeout(() => send(i + 1), 2);
  };
  send(0);
}
