// Scripted caller over the local ConversationRelay WebSocket (run the server with SIGNATURE_MODE=off).
//   npm run sim -- --level 3 [--script file] [--port 8080]
// Each script line (or stdin line) is one final caller prompt. "!interrupt" barges in with the first half of the
// text received so far for the current turn. Prints tokens as they arrive and the TTFW of each turn.
import { readFileSync } from "node:fs";
import { createInterface } from "node:readline";
import { randomBytes } from "node:crypto";
import WebSocket from "ws";
import type { InboundMessage, OutboundMessage } from "../relay/protocol.js";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

const level = arg("level") ?? "1";
const port = Number(arg("port") ?? 8080);
const scriptFile = arg("script");
const ws = new WebSocket(`ws://localhost:${port}/relay`);

let turnText = "";
let promptAt = 0;
let firstSeen = false;
let waiters: Array<() => void> = [];
let opened = false;

const out = (s: string): boolean => process.stdout.write(s);
const send = (m: InboundMessage): void => ws.send(JSON.stringify(m));
const wake = (): void => {
  const w = waiters;
  waiters = [];
  w.forEach((f) => f());
};
// Resolves on the next completed utterance (a text frame with last: true).
const utterance = (): Promise<void> => new Promise((r) => waiters.push(r));

function prompt(text: string): void {
  turnText = "";
  firstSeen = false;
  promptAt = Date.now();
  out(`\n> ${text}\n`);
  send({ type: "prompt", voicePrompt: text, lang: "en-US", last: true });
}

function interrupt(): void {
  const heard = turnText.slice(0, Math.floor(turnText.length / 2));
  out(`\n> !interrupt (heard: "${heard}")\n`);
  send({ type: "interrupt", utteranceUntilInterrupt: heard, durationUntilInterruptMs: 800 });
}

ws.on("message", (raw) => {
  const m = JSON.parse(raw.toString()) as OutboundMessage;
  if (m.type === "text") {
    if (!firstSeen && promptAt > 0 && m.token.length > 0) {
      firstSeen = true;
      out(`[ttfw ${Date.now() - promptAt} ms] `);
    }
    turnText += m.token;
    out(m.token);
    if (m.last) {
      out("\n");
      wake();
    }
  } else if (m.type === "language") {
    out(`\n[voice ${m.ttsProvider ?? ""} ${m.voice ?? ""}]\n`);
  } else if (m.type === "end") {
    out(`\n[end] ${m.handoffData ?? ""}\n`);
    ws.close();
    process.exit(0);
  }
});
ws.on("close", () => {
  out("\n[socket closed]\n");
  process.exit(0);
});
ws.on("error", (e) => {
  console.error(`[sim] ${e.message} - is the server running on :${port} with SIGNATURE_MODE=off?`);
  process.exit(1);
});

async function runScript(lines: string[]): Promise<void> {
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line === "!interrupt") {
      interrupt();
      continue;
    }
    prompt(line);
    // Let the next line barge in mid-reply; otherwise wait for the reply to finish.
    if (lines[i + 1] === "!interrupt") await new Promise((r) => setTimeout(r, 400));
    else await utterance();
  }
}

ws.on("open", async () => {
  opened = true;
  send({
    type: "setup",
    sessionId: `VX${randomBytes(16).toString("hex")}`,
    callSid: `CA${randomBytes(16).toString("hex")}`,
    from: "+15550000000",
    to: "+15551112222",
    customParameters: {},
  });
  send({ type: "dtmf", digit: level });
  await utterance(); // the opener
  if (scriptFile) {
    const lines = readFileSync(scriptFile, "utf8").split(/\r?\n/).map((l) => l.trim()).filter((l) => l.length > 0);
    await runScript(lines);
    out("\n[script done; waiting for the call to end - Ctrl+C to quit]\n");
    return;
  }
  const rl = createInterface({ input: process.stdin });
  rl.on("line", (l) => (l.trim() === "!interrupt" ? interrupt() : l.trim() && prompt(l.trim())));
});

setTimeout(() => {
  if (!opened) console.error("[sim] still connecting...");
}, 3000);
