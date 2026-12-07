// Small response/request helpers for the public web. Every HTML page carries the same security headers.
import type { IncomingMessage, ServerResponse } from "node:http";

export const MAX_BODY = 64 * 1024;

export const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "connect-src 'self' https://*.twilio.com wss://*.twilio.com",
  "img-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "media-src 'self' blob:",
].join("; ");

export function sendHtml(res: ServerResponse, status: number, html: string): void {
  res.writeHead(status, {
    "content-type": "text/html; charset=utf-8",
    "content-security-policy": CSP,
    "referrer-policy": "no-referrer",
    "x-content-type-options": "nosniff",
    "cache-control": "no-store",
  });
  res.end(html);
}

export function sendJson(res: ServerResponse, status: number, body: unknown, extra: Record<string, string> = {}): void {
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    ...extra,
  });
  res.end(JSON.stringify(body));
}

export function sendText(res: ServerResponse, status: number, body: string, extra: Record<string, string> = {}): void {
  res.writeHead(status, { "content-type": "text/plain; charset=utf-8", ...extra });
  res.end(body);
}

export class BodyError extends Error {
  constructor(readonly status: 400 | 413, message: string) {
    super(message);
  }
}

export function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    let body = "";
    let done = false;
    req.setEncoding("utf8");
    req.on("data", (c: string) => {
      if (done) return;
      body += c;
      if (body.length > MAX_BODY) {
        done = true;
        reject(new BodyError(413, "body too large"));
      }
    });
    req.on("end", () => {
      if (!done) resolve(body);
    });
    req.on("error", reject);
  });
}

// JSON objects only: anything else (wrong content type, unparseable, an array or a scalar) is a 400.
export async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const type = (req.headers["content-type"] ?? "").toLowerCase();
  if (!type.startsWith("application/json")) throw new BodyError(400, "expected application/json");
  const raw = await readBody(req);
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new BodyError(400, "invalid json");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new BodyError(400, "expected a json object");
  return parsed as Record<string, unknown>;
}

export async function readForm(req: IncomingMessage): Promise<Record<string, string>> {
  return Object.fromEntries(new URLSearchParams(await readBody(req)));
}

const firstHeader = (req: IncomingMessage, name: string): string | undefined => {
  const h = req.headers[name];
  return Array.isArray(h) ? h[0] : h;
};

// Fly's edge sets Fly-Client-IP; without it (local runs) the socket address is the client.
export function clientIp(req: IncomingMessage): string {
  return firstHeader(req, "fly-client-ip")?.trim() || req.socket.remoteAddress || "unknown";
}

export const header = firstHeader;

export const str = (v: unknown, max: number): string | undefined =>
  typeof v === "string" && v.length > 0 && v.length <= max ? v : undefined;
