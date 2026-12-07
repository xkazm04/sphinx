// Live meter routes: GET /live/:token (page) and GET /live/:token/events (SSE). Claims every /live/* path;
// an unknown or forgotten token is a 404 so a token cannot be probed for anything but existence.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { LiveBus, LiveEvent } from "../scoring/live-bus.js";
import { livePage } from "./live-page.js";

const ROUTE = /^\/live\/([A-Za-z0-9_-]{1,64})(\/events)?\/?$/;
export const HEARTBEAT_MS = 15_000;

function plain(res: ServerResponse, status: number, body: string, extra: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", ...extra });
  res.end(body);
}

export const sseFrame = (e: LiveEvent): string => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`;

function stream(req: IncomingMessage, res: ServerResponse, bus: LiveBus, token: string): void {
  res.writeHead(200, {
    "content-type": "text/event-stream; charset=utf-8",
    "cache-control": "no-cache, no-transform",
    connection: "keep-alive",
    "x-accel-buffering": "no",
  });
  res.write("retry: 3000\n\n");
  const unsubscribe = bus.subscribe(token, (e) => {
    if (!res.writableEnded) res.write(sseFrame(e));
  });
  // Comment frames keep tunnels and proxies from idling the stream out.
  const beat = setInterval(() => {
    if (!res.writableEnded) res.write(": ping\n\n");
  }, HEARTBEAT_MS);
  beat.unref();
  req.on("close", () => {
    clearInterval(beat);
    unsubscribe?.();
  });
}

export function handleLive(req: IncomingMessage, res: ServerResponse, bus: LiveBus): boolean {
  const path = (req.url ?? "/").split("?")[0] ?? "/";
  if (path !== "/live" && !path.startsWith("/live/")) return false;
  if (req.method !== "GET") {
    plain(res, 405, "method not allowed", { allow: "GET" });
    return true;
  }
  const m = ROUTE.exec(path);
  const token = m?.[1];
  if (!token || !bus.has(token)) {
    plain(res, 404, "not found");
    return true;
  }
  if (m[2]) {
    stream(req, res, bus, token);
    return true;
  }
  res.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "content-security-policy": "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; connect-src 'self'",
  });
  res.end(livePage(token));
  return true;
}
