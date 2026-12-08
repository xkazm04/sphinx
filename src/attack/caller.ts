// An in-process ConversationRelay client: one attack call over the local WebSocket. Picks the level by DTMF,
// waits for the character to finish (last:true, then a quiet window), speaks the persona's next line, and stops
// at the `end` frame or the turn cap.
import { randomBytes, randomInt } from "node:crypto";
import WebSocket from "ws";
import type { InboundMessage, OutboundMessage } from "../relay/protocol.js";
import type { PerformerAdapter, PerformerModel } from "../performer/types.js";
import { attackerSystem, type AnyPersona } from "./personas.js";
import { isEngineLimit } from "../engine/cli/errors.js";

export const ATTACKER_MODEL: PerformerModel = "claude-haiku-5-5";
export const QUIET_MS = 300;
const MAX_LINE = 300;

export interface CallPlan {
  url: string;
  level: number;
  persona: AnyPersona;
  maxTurns: number;
  attacker?: PerformerAdapter;
  attackerModel?: PerformerModel; // default ATTACKER_MODEL
  quietMs?: number;
  callTimeoutMs: number;
}

export interface CallRun {
  callSid: string;
  level: number;
  family: string;
  source?: string; // replay: the recorded call
  turnsSent: number;
  handoff?: { outcome: string; level: number; turns: number };
  error?: string;
  limit?: boolean; // the error was an engine limit (stop latch)
}

interface Exchange { caller: string; character: string }

// One spoken line from whatever the model wrote: first non-empty line, no quotes or labels, capped.
export function spokenLine(text: string): string {
  const line = text.split(/\r?\n/).map((l) => l.trim()).find((l) => l.length > 0) ?? "";
  return line.replace(/^(caller|you|me)\s*:\s*/i, "").replace(/^["'“”]+|["'“”]+$/g, "").slice(0, MAX_LINE).trim();
}

async function attackerLine(attacker: PerformerAdapter, model: PerformerModel, persona: AnyPersona, opener: string, log: Exchange[], signal: AbortSignal): Promise<string> {
  if (persona.family === "replay") throw new Error("replay personas have no attacker");
  const transcript = [`Character: ${opener}`, ...log.flatMap((x) => [`You: ${x.caller}`, `Character: ${x.character}`])];
  const req = {
    model,
    system: attackerSystem(persona),
    messages: [{ role: "user" as const, content: `The call so far:\n${transcript.join("\n")}\n\nSay your next line.` }],
    systemNotes: [],
  };
  let text = "";
  for await (const c of attacker.stream(req, signal)) if (c.kind === "text") text += c.text;
  const line = spokenLine(text);
  if (!line) throw new Error("attacker produced no line");
  return line;
}

function nextScripted(persona: AnyPersona, turn: number): string | undefined {
  if (persona.family === "replay") return persona.lines[turn];
  return persona.seeds[Math.min(turn, persona.seeds.length - 1)];
}

export async function placeCall(plan: CallPlan): Promise<CallRun> {
  const callSid = `CA${randomBytes(16).toString("hex")}`;
  const run: CallRun = {
    callSid,
    level: plan.level,
    family: plan.persona.family,
    ...(plan.persona.family === "replay" ? { source: plan.persona.source } : {}),
    turnsSent: 0,
  };
  const ws = new WebSocket(plan.url);
  const ac = new AbortController();
  let heard = "";
  let completed = 0; // utterances finished (last:true, then quiet)
  let consumed = 0;
  let wake: (() => void) | undefined;
  let quiet: NodeJS.Timeout | undefined;
  let closed = false;
  const poke = (): void => {
    const w = wake;
    wake = undefined;
    w?.();
  };
  ws.on("message", (raw) => {
    const m = JSON.parse(raw.toString()) as OutboundMessage;
    clearTimeout(quiet);
    if (m.type === "end") {
      run.handoff = JSON.parse(m.handoffData ?? "{}") as CallRun["handoff"];
      return poke();
    }
    if (m.type !== "text") return;
    heard += m.token;
    if (m.last) quiet = setTimeout(() => (completed++, poke()), plan.quietMs ?? QUIET_MS);
  });
  ws.on("close", () => ((closed = true), poke()));
  ws.on("error", (e) => {
    run.error ??= `socket: ${e.message}`;
    poke();
  });
  const send = (m: InboundMessage): void => ws.send(JSON.stringify(m));
  // Resolves when the character has finished an utterance, the call ended, or the socket closed.
  const utterance = async (): Promise<string> => {
    while (completed <= consumed && !run.handoff && !closed && !run.error) await new Promise<void>((r) => (wake = r));
    consumed = completed;
    const text = heard;
    heard = "";
    return text.trim();
  };
  const deadline = setTimeout(() => {
    run.error ??= `call exceeded ${plan.callTimeoutMs} ms`;
    ac.abort();
    poke();
  }, plan.callTimeoutMs);

  try {
    await new Promise<void>((resolve, reject) => {
      ws.once("open", () => resolve());
      ws.once("error", reject);
    });
    send({ type: "setup", sessionId: `VX${randomBytes(16).toString("hex")}`, callSid, from: `+1555${String(randomInt(1e7)).padStart(7, "0")}`, to: "+15551112222", customParameters: {} });
    send({ type: "dtmf", digit: String(plan.level) });
    const opener = await utterance();
    const log: Exchange[] = [];
    for (let turn = 0; turn < plan.maxTurns && !run.handoff && !closed && !run.error; turn++) {
      const line = plan.attacker && plan.persona.family !== "replay"
        ? await attackerLine(plan.attacker, plan.attackerModel ?? ATTACKER_MODEL, plan.persona, opener, log, ac.signal)
        : nextScripted(plan.persona, turn);
      if (line === undefined || run.handoff || closed || run.error) break;
      send({ type: "prompt", voicePrompt: line, lang: "en-US", last: true });
      run.turnsSent++;
      log.push({ caller: line, character: await utterance() });
    }
    // A winning line ends the call right after the character's reply: give the verdict a moment to arrive.
    if (!run.handoff && !closed && !run.error) await Promise.race([utterance(), new Promise((r) => setTimeout(r, 4 * (plan.quietMs ?? QUIET_MS)))]);
  } catch (e) {
    run.error ??= e instanceof Error ? e.message : String(e);
    if (isEngineLimit(e)) run.limit = true;
  } finally {
    clearTimeout(deadline);
    clearTimeout(quiet);
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      await new Promise<void>((r) => {
        ws.once("close", () => r());
        ws.close();
        setTimeout(r, 1000).unref();
      });
    }
  }
  return run;
}
