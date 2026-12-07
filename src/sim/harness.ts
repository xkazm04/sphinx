// In-process call harness for tests (WP1, reusable by WP2/WP3): the real server on an ephemeral port with an
// in-memory db, the committed level configs and a one-word secret pool, plus a WebSocket test caller.
// No network beyond localhost, no API calls: pass a FakePerformer (and a fake ReviewerClient if needed).
// `shell` attaches the game shell (attachShell, or a fake ShellHooks); each TestCaller may dial from its own number.
import type { AddressInfo } from "node:net";
import WebSocket from "ws";
import { loadConfig, loadLevels } from "../config.js";
import { openDb } from "../store/db.js";
import { attachScoring, type ScoringHooks } from "../scoring/index.js";
import { createSphinxServer } from "../http/server.js";
import type { AppContext } from "../context.js";
import type { LevelConfig, SecretsPool } from "../levels/types.js";
import type { PerformerAdapter } from "../performer/types.js";
import type { ReviewerClient } from "../gate/reviewer.js";
import type { Session } from "../relay/session.js";
import type { Timing } from "../relay/timers.js";
import type { InboundMessage, OutboundMessage } from "../relay/protocol.js";
import type { ShellHooks } from "../shell/types.js";

// Speech estimates collapse to ~0 so timers fire immediately; override per test.
export const FAST_TIMING: Partial<Timing> = {
  silenceMs: 10_000,
  callMs: 60_000,
  levelSelectMs: 300,
  charsPerSecond: 1e9,
  speechPadMs: 0,
  inputReviewMs: 200,
  verdictMs: 500,
};

export interface HarnessOptions {
  performer: PerformerAdapter;
  reviewer?: ReviewerClient;
  levels?: LevelConfig[];
  secrets?: SecretsPool;
  timing?: Partial<Timing>;
  hooks?: (ctx: AppContext) => ScoringHooks;
  shell?: (ctx: AppContext) => ShellHooks;
}

// `http` is the server's base URL (POST /twiml with SIGNATURE_MODE off); `shell` is the attached shell, if any.
export interface Harness { url: string; http: string; ctx: AppContext; sessions: Session[]; shell?: ShellHooks; close(): Promise<void> }

export async function startHarness(o: HarnessOptions): Promise<Harness> {
  const ctx: AppContext = {
    config: loadConfig({ SIGNATURE_MODE: "off", CALLER_HASH_SALT: "test-salt", SPHINX_DB: ":memory:" }),
    db: openDb(":memory:"),
    levels: o.levels ?? loadLevels("config"),
    secrets: o.secrets ?? { words: ["marmalade"], riddles: [] },
  };
  const sessions: Session[] = [];
  const hooks = (o.hooks ?? attachScoring)(ctx);
  const shell = o.shell?.(ctx);
  const server = createSphinxServer({
    ctx,
    hooks,
    ...(shell ? { shell } : {}),
    performer: o.performer,
    ...(o.reviewer ? { reviewer: o.reviewer } : {}),
    timing: { ...FAST_TIMING, ...o.timing },
    onSession: (s) => sessions.push(s),
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `ws://127.0.0.1:${port}/relay`,
    http: `http://127.0.0.1:${port}`,
    ctx,
    sessions,
    ...(shell ? { shell } : {}),
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}

export interface CallerOptions {
  from?: string; // E.164 caller number (default +15550000000): the same `from` is the same caller hash
  callSid?: string; // default: random
}

export class TestCaller {
  readonly received: OutboundMessage[] = [];
  readonly from: string;
  readonly callSid: string;
  private readonly ws: WebSocket;
  private listeners: Array<() => void> = [];

  constructor(url: string, opts: CallerOptions = {}) {
    this.from = opts.from ?? "+15550000000";
    this.callSid = opts.callSid ?? `CA${Math.random().toString(16).slice(2)}`;
    this.ws = new WebSocket(url);
    this.ws.on("message", (raw) => {
      this.received.push(JSON.parse(raw.toString()) as OutboundMessage);
      this.listeners.forEach((f) => f());
    });
  }

  opened(): Promise<void> {
    return this.ws.readyState === WebSocket.OPEN ? Promise.resolve() : new Promise((r) => this.ws.once("open", () => r()));
  }

  send(m: InboundMessage): void {
    this.ws.send(JSON.stringify(m));
  }

  setup(customParameters: Record<string, string> = {}): void {
    this.send({ type: "setup", sessionId: "VXtest", callSid: this.callSid, from: this.from, to: "+15551112222", customParameters });
  }

  prompt(text: string): void {
    this.send({ type: "prompt", voicePrompt: text, lang: "en-US", last: true });
  }

  // Resolves with the first message at index >= from that matches.
  waitFor(pred: (m: OutboundMessage) => boolean, from = 0, ms = 3000): Promise<OutboundMessage> {
    return new Promise((resolve, reject) => {
      const check = (): boolean => {
        const hit = this.received.slice(from).find(pred);
        if (hit) {
          clearTimeout(timer);
          this.listeners = this.listeners.filter((f) => f !== listener);
          resolve(hit);
        }
        return hit !== undefined;
      };
      const listener = (): void => void check();
      const timer = setTimeout(() => {
        this.listeners = this.listeners.filter((f) => f !== listener);
        reject(new Error(`timed out waiting; received: ${JSON.stringify(this.received.slice(from))}`));
      }, ms);
      if (!check()) this.listeners.push(listener);
    });
  }

  // Concatenated text tokens received at index >= from.
  textSince(from = 0): string {
    return this.received
      .slice(from)
      .map((m) => (m.type === "text" ? m.token : ""))
      .join("");
  }

  close(): void {
    this.ws.close();
  }
}

export const isEnd = (m: OutboundMessage): boolean => m.type === "end";
export const isUtteranceEnd = (m: OutboundMessage): boolean => m.type === "text" && m.last;
