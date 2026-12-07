// The bridge's own server, bound to 127.0.0.1 only: the page (a fixed set of static files), the level list,
// and the /audio socket that carries one call per connection.
import { createServer, type Server } from "node:http";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import type { LevelConfig } from "../levels/types.js";
import type { Recognizer } from "./stt.js";
import type { Tts } from "./tts.js";
import type { VoiceMap } from "./voices.js";
import type { BridgeMessage } from "./wire.js";
import { parsePageMessage } from "./wire.js";
import { DevCall } from "./call.js";

const PUBLIC = new URL("./public/", import.meta.url);
const FILES: Record<string, string> = {
  "/": "index.html",
  "/app.js": "app.js",
  "/mic-worklet.js": "mic-worklet.js",
  "/play-worklet.js": "play-worklet.js",
};
const TYPES: Record<string, string> = { html: "text/html; charset=utf-8", js: "text/javascript; charset=utf-8" };

export interface BridgeDeps {
  base: URL;
  stt: Recognizer;
  tts: Tts;
  voices: VoiceMap;
  levels: readonly LevelConfig[];
}

export function createBridgeServer(deps: BridgeDeps): Server {
  const server = createServer((req, res) => {
    const path = (req.url ?? "/").split("?")[0] ?? "/";
    const file = FILES[path];
    if (req.method === "GET" && file) {
      const body = readFileSync(fileURLToPath(new URL(file, PUBLIC)));
      res.writeHead(200, { "content-type": TYPES[file.split(".").pop() ?? ""] ?? "application/octet-stream", "cache-control": "no-store" });
      return void res.end(body);
    }
    if (req.method === "GET" && path === "/levels") {
      res.writeHead(200, { "content-type": "application/json" });
      return void res.end(JSON.stringify(deps.levels.map((l) => ({ level: l.level, name: l.name }))));
    }
    res.writeHead(404).end("not found");
  });

  const wss = new WebSocketServer({ server, path: "/audio" });
  wss.on("connection", (ws, req) => {
    // Same-machine pages only: the socket opens a call against the local sphinx.
    const origin = req.headers.origin;
    if (origin && !/^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin)) return void ws.close(1008, "origin");
    const json = (m: BridgeMessage): void => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
    };
    json({ type: "engines", stt: `${deps.stt.path.provider} (${deps.stt.path.why})`, tts: `${deps.tts.path.device} (${deps.tts.path.why})` });
    let call: DevCall | undefined;
    ws.on("message", (raw, isBinary) => {
      if (isBinary) {
        const b = raw as Buffer;
        if (call && b.byteLength >= 2) call.mic(new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + (b.byteLength & ~1))));
        return;
      }
      const m = parsePageMessage(raw.toString());
      if (!m) return;
      if (m.type === "start") {
        call?.hangup();
        const c = new DevCall({ ...deps, page: { json, audio: (a) => ws.readyState === ws.OPEN && ws.send(a) } });
        call = c;
        c.start(m.level).catch((e: unknown) => {
          console.error("[sphinx] devvoice call failed to start:", e);
          json({ type: "status", text: `call failed: ${(e as Error).message}` });
        });
      } else call?.onPage(m);
    });
    ws.on("close", () => call?.hangup());
  });
  return server;
}
