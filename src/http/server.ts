import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { WebSocketServer, type WebSocket } from "ws";
import type { Duplex } from "node:stream";
import type { AppContext } from "../context.js";
import type { ScoringHooks } from "../scoring/index.js";
import type { PerformerAdapter } from "../performer/types.js";
import type { ReviewerClient } from "../gate/reviewer.js";
import type { Timing } from "../relay/timers.js";
import type { ShellHooks, WebHooks } from "../shell/types.js";
import { parseInbound, type OutboundMessage } from "../relay/protocol.js";
import { Session } from "../relay/session.js";
import { parseLevelParam } from "../relay/level-select.js";
import { checkSignature, relayUrls, webhookUrl } from "./signature.js";
import { connectTwiml, hangupTwiml } from "./twiml.js";

export interface ServerDeps {
  ctx: AppContext;
  hooks: ScoringHooks;
  performer: PerformerAdapter;
  reviewer?: ReviewerClient;
  shell?: ShellHooks; // omitted = v1 behaviour (no admission, no recognition, no win codes)
  web?: WebHooks; // public site routes, tried before the scoring routes
  timing?: Partial<Timing>;
  onSession?: (s: Session) => void; // test hook
}

const MAX_BODY = 64 * 1024;

function readForm(req: IncomingMessage): Promise<Record<string, string>> {
  return new Promise((resolve, reject) => {
    let body = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => {
      body += c;
      if (body.length > MAX_BODY) reject(new Error("body too large"));
    });
    req.on("end", () => resolve(Object.fromEntries(new URLSearchParams(body))));
    req.on("error", reject);
  });
}

const hostOf = (deps: ServerDeps, req: IncomingMessage): string => deps.ctx.config.publicHost ?? req.headers.host ?? "localhost";
const sigHeader = (req: IncomingMessage): string | undefined => {
  const h = req.headers["x-twilio-signature"];
  return Array.isArray(h) ? h[0] : h;
};

function send(res: ServerResponse, status: number, body: string, type = "text/plain"): void {
  res.writeHead(status, { "content-type": type });
  res.end(body);
}

async function webhook(
  deps: ServerDeps,
  req: IncomingMessage,
  res: ServerResponse,
  build: (host: string, form: Record<string, string>) => string,
): Promise<void> {
  const host = hostOf(deps, req);
  const params = await readForm(req);
  const check = checkSignature(deps.ctx.config, sigHeader(req), [webhookUrl(host, req.url ?? "/")], params);
  if (!check.ok) {
    console.error(`[sphinx] rejected ${req.url}: ${check.why}`);
    return send(res, 403, "forbidden");
  }
  send(res, 200, build(host, params), "text/xml");
}

export function attachRelay(ws: WebSocket, deps: ServerDeps): Session {
  const session = new Session({
    ctx: deps.ctx,
    hooks: deps.hooks,
    performer: deps.performer,
    ...(deps.reviewer ? { reviewer: deps.reviewer } : {}),
    ...(deps.shell ? { shell: deps.shell } : {}),
    ...(deps.timing ? { timing: deps.timing } : {}),
    send: (m: OutboundMessage) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
    },
    isOpen: () => ws.readyState === ws.OPEN,
  });
  ws.on("message", (raw) => {
    const msg = parseInbound(raw.toString());
    if (msg) session.handle(msg);
    else console.error("[sphinx] ignored an unparseable relay message");
  });
  ws.on("close", () => void session.closed());
  ws.on("error", (e) => console.error("[sphinx] relay socket error:", e.message));
  deps.onSession?.(session);
  return session;
}

export function createSphinxServer(deps: ServerDeps): Server {
  const wss = new WebSocketServer({ noServer: true });
  const server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0];
    const q = new URL(req.url ?? "/", "http://x").searchParams;
    if (req.method === "POST" && path === "/twiml") {
      const level = parseLevelParam(q.get("level") ?? undefined);
      return void webhook(deps, req, res, (host, form) =>
        deps.shell ? deps.shell.twimlFor(host, form, level) : connectTwiml(host, level),
      ).catch((e) => {
        console.error("[sphinx] /twiml failed:", e);
        send(res, 400, "bad request");
      });
    }
    if (req.method === "POST" && path === "/connect-action") {
      return void webhook(deps, req, res, () => hangupTwiml()).catch(() => send(res, 400, "bad request"));
    }
    if (req.method === "GET" && path === "/healthz") return send(res, 200, "ok");
    if (deps.web?.handleHttp(req, res)) return;
    if (deps.hooks.handleHttp(req, res)) return;
    send(res, 404, "not found");
  });
  server.on("upgrade", (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    const path = (req.url ?? "/").split("?")[0];
    if (path !== "/relay") return void socket.destroy();
    const check = checkSignature(deps.ctx.config, sigHeader(req), relayUrls(hostOf(deps, req), req.url ?? "/relay"), {});
    if (!check.ok) {
      console.error(`[sphinx] rejected relay upgrade: ${check.why}`);
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      return void socket.destroy();
    }
    if (check.matched) console.error(`[sphinx] relay signature matched ${check.matched}`);
    wss.handleUpgrade(req, socket, head, (ws) => attachRelay(ws, deps));
  });
  return server;
}
