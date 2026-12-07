// Twilio's side of a call against a local sphinx: the /twiml webhook first, then the ConversationRelay socket.
import { randomBytes } from "node:crypto";
import WebSocket from "ws";
import type { InboundMessage, OutboundMessage } from "../relay/protocol.js";
import { parseTwiml, type CallPlan } from "./twiml-parse.js";
import { assertLoopbackUrl, relaySocketUrl } from "./loopback.js";

export interface CallIds { from: string; to: string; callSid: string; sessionId: string }

export function newCallIds(): CallIds {
  const r = (): string => randomBytes(8).toString("hex");
  return { from: `dev:${r()}`, to: "dev:voice-bridge", callSid: `CAdev${r()}`, sessionId: `VXdev${r()}` };
}

// POST /twiml exactly as Twilio would (form-encoded From/CallSid), then read what the server decided.
export async function requestTwiml(base: URL, ids: CallIds, level?: number): Promise<CallPlan> {
  assertLoopbackUrl(base.href);
  const url = new URL("/twiml", base);
  if (level !== undefined) url.searchParams.set("level", String(level));
  const body = new URLSearchParams({ From: ids.from, To: ids.to, CallSid: ids.callSid, Direction: "inbound" });
  const res = await fetch(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
  const xml = await res.text();
  if (!res.ok) throw new Error(`/twiml answered ${res.status}: ${xml.slice(0, 200)}`);
  return parseTwiml(xml);
}

export interface RelayEvents {
  onFrame: (m: OutboundMessage) => void;
  onClose: () => void;
}

export interface RelaySocket {
  send: (m: InboundMessage) => void;
  close: () => void;
  isOpen: () => boolean;
}

export function openRelay(
  base: URL,
  plan: Extract<CallPlan, { kind: "connect" }>,
  ids: CallIds,
  ev: RelayEvents,
): Promise<RelaySocket> {
  const ws = new WebSocket(relaySocketUrl(base, plan.relayUrl));
  const sock: RelaySocket = {
    send: (m) => {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
    },
    close: () => ws.close(),
    isOpen: () => ws.readyState === WebSocket.OPEN,
  };
  ws.on("message", (raw) => {
    let m: OutboundMessage;
    try {
      m = JSON.parse(raw.toString()) as OutboundMessage;
    } catch {
      return void console.error("[sphinx] devvoice: unparseable relay frame");
    }
    ev.onFrame(m);
  });
  ws.on("close", () => ev.onClose());
  return new Promise((resolve, reject) => {
    ws.once("error", reject);
    ws.once("open", () => {
      ws.off("error", reject);
      ws.on("error", (e) => console.error("[sphinx] devvoice relay socket error:", e.message));
      sock.send({
        type: "setup",
        sessionId: ids.sessionId,
        callSid: ids.callSid,
        from: ids.from,
        to: ids.to,
        ...(Object.keys(plan.params).length ? { customParameters: plan.params } : {}),
      });
      resolve(sock);
    });
  });
}
