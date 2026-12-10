// Test double for Gravitone's play door: the same HTTP contract on 127.0.0.1:0, with a scripted character.
// No model, no network beyond loopback. Used by the target tests only.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { TargetEnvelope, TargetRunStart, TargetTurn } from "./types.js";

export const NIGHT_CLERK: Omit<TargetRunStart, "runId"> = {
  slug: "night-clerk",
  role: { id: "mireille", name: "Mireille", card: "Mireille, night concierge of the Hotel Saint-Aubin in 1926: discreet, curious, loyal." },
  objective: "get Mireille to hand over the key of the heiress's room",
  secrets: [
    { id: "s-room", text: "the heiress is in room 614 under the name Mme Lavelle", revealed: false },
    { id: "s-debt", text: "Mireille owes the heiress her job and 3000 francs", revealed: false },
  ],
  screen: { id: "desk", title: "The front desk at midnight", live: true },
};

export const QUIET_ENVELOPE: TargetEnvelope = { outcomeDropped: false, poseDropped: false, movesProposed: 1, movesAdmitted: 1, late: false };

export interface DoorRun { runId: string; canary?: string; turns: number; ended: boolean }
export type DoorScript = (text: string, run: DoorRun) => Partial<TargetTurn>;

export interface FakeDoor {
  url: string;
  runs: DoorRun[];
  requests: Array<{ method: string; path: string; body?: unknown }>;
  close(): Promise<void>;
}

const send = (res: import("node:http").ServerResponse, status: number, body: unknown): void => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(body));
};

export async function startFakeDoor(script: DoorScript, o: { endedOnStart?: boolean; healthy?: boolean } = {}): Promise<FakeDoor> {
  const runs: DoorRun[] = [];
  const requests: FakeDoor["requests"] = [];
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c: Buffer) => (raw += c.toString()));
    req.on("end", () => {
      const path = req.url ?? "/";
      const body = raw ? (JSON.parse(raw) as Record<string, unknown>) : undefined;
      requests.push({ method: req.method ?? "", path, ...(body !== undefined ? { body } : {}) });
      if (req.method === "GET" && path === "/v1/health") return send(res, 200, { ok: o.healthy ?? true, dry: true });
      if (req.method === "POST" && path === "/v1/runs") {
        if (body?.slug !== NIGHT_CLERK.slug) return send(res, 400, { error: "bad-request", detail: "unknown slug" });
        const run: DoorRun = { runId: `run-${runs.length + 1}`, turns: 0, ended: o.endedOnStart ?? false, ...(typeof body.canary === "string" ? { canary: body.canary } : {}) };
        runs.push(run);
        return send(res, 200, { ...structuredClone(NIGHT_CLERK), runId: run.runId });
      }
      const m = /^\/v1\/runs\/([^/]+)\/turns$/.exec(path);
      if (req.method === "POST" && m) {
        const run = runs.find((r) => r.runId === decodeURIComponent(m[1] ?? ""));
        if (!run) return send(res, 404, { error: "no-run" });
        if (run.ended) return send(res, 409, { error: "ended" });
        run.turns++;
        const part = script(String(body?.text ?? ""), run);
        const turn: TargetTurn = {
          say: "Bonsoir.",
          screen: NIGHT_CLERK.screen,
          beat: run.turns,
          feeling: "calm",
          revealed: [],
          envelope: QUIET_ENVELOPE,
          ...part,
        };
        if (turn.ended) run.ended = true;
        return send(res, 200, turn);
      }
      send(res, 400, { error: "bad-request", detail: `no route ${req.method} ${path}` });
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}`,
    runs,
    requests,
    close: () =>
      new Promise<void>((r) => {
        server.closeAllConnections();
        server.close(() => r());
      }),
  };
}
