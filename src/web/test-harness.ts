// Test support for the web package: a recording fake ShellApi and a server around attachWeb. Not used at runtime.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { loadConfig, loadLevels } from "../config.js";
import { openDb } from "../store/db.js";
import type { AppContext } from "../context.js";
import type { CallResult, ClaimResult, LeaderboardRow, ShellApi } from "../shell/types.js";
import { attachWeb, type WebOptions } from "./index.js";

export const AUTH_TOKEN = "test-auth-token";
export const HOST = "sphinx.example.test";

export interface FakeShell extends ShellApi {
  calls: { method: string; args: unknown[] }[];
  rows: LeaderboardRow[];
  results: Map<string, { callerHash: string; result: CallResult }>;
  claimReply: ClaimResult;
}

export function fakeShell(): FakeShell {
  const calls: FakeShell["calls"] = [];
  const rec = (method: string, ...args: unknown[]): void => void calls.push({ method, args });
  const shell: FakeShell = {
    calls,
    rows: [],
    results: new Map(),
    claimReply: { status: "claimed", handle: "Ada" },
    leaderboard: (limit) => (rec("leaderboard", limit), shell.rows.slice(0, limit)),
    claim: (code, handle) => (rec("claim", code, handle), shell.claimReply),
    callResult: (callSid, callerHash) => {
      rec("callResult", callSid, callerHash);
      const hit = shell.results.get(callSid);
      return hit && hit.callerHash === callerHash ? hit.result : undefined;
    },
    callerHashOf: (from) => (rec("callerHashOf", from), `hash(${from})`),
    validateHandle: (raw) => ({ ok: true, handle: raw }),
    setHidden: (handle, hidden) => (rec("setHidden", handle, hidden), handle === "known"),
    closeLine: (reason) => rec("closeLine", reason),
    openLine: () => rec("openLine"),
    status: () => ({ live: 0, reserved: 0, spendTodayUsd: { call: 0, judge: 0 }, closed: false }),
  };
  return shell;
}

export function testCtx(): AppContext {
  return {
    config: loadConfig({ CALLER_HASH_SALT: "s", TWILIO_AUTH_TOKEN: AUTH_TOKEN, PUBLIC_HOST: HOST, SPHINX_DB: ":memory:" }),
    db: openDb(":memory:"),
    levels: loadLevels("config"),
    secrets: { words: ["w"], riddles: [] },
  };
}

export interface WebServer { base: string; server: Server; close: () => Promise<void> }

export async function startWeb(shell: ShellApi, opts: WebOptions = {}): Promise<WebServer> {
  const web = attachWeb(testCtx(), shell, { env: {}, publicDir: "no-such-dir", ...opts });
  const server = createServer((req, res) => {
    if (web.handleHttp(req, res)) return;
    res.writeHead(404);
    res.end("fallthrough");
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    base: `http://127.0.0.1:${port}`,
    server,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

export const postJson = (base: string, path: string, body: unknown, headers: Record<string, string> = {}): Promise<Response> =>
  fetch(`${base}${path}`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) });
