// HTTP client for Gravitone's dev play door (pipeline/game-door.mts in that repo). Every request has a timeout;
// a non-2xx answer throws a TargetDoorError carrying the door's TargetError body.
import type { FetchLike } from "../scoring/lighttrack.js";
import type { TargetClient, TargetError, TargetRunStart, TargetTurn } from "./types.js";

export interface GravitoneClientOptions { baseUrl: string; fetch?: FetchLike; timeoutMs?: number }

// The door waits on the game's live rate instead of refusing, and a seat turn can take 7-8 s: be generous.
export const DOOR_TIMEOUT_MS = 60_000;

export class TargetDoorError extends Error {
  override readonly name = "TargetDoorError";
  constructor(readonly status: number, readonly body: TargetError, path: string) {
    super(`door ${path}: ${status} ${body.error}${body.detail !== undefined ? ` (${body.detail})` : ""}`);
  }
}

const ERRORS: ReadonlySet<string> = new Set(["bad-request", "no-run", "ended"]);

function doorError(status: number, text: string): TargetError {
  try {
    const raw = JSON.parse(text) as { error?: unknown; detail?: unknown };
    if (typeof raw.error === "string" && ERRORS.has(raw.error)) {
      return { error: raw.error as TargetError["error"], ...(typeof raw.detail === "string" ? { detail: raw.detail } : {}) };
    }
  } catch {
    // not JSON: fall through
  }
  // A status the contract does not name (5xx, a proxy page): keep the text as detail, classify by status.
  const error: TargetError["error"] = status === 404 ? "no-run" : status === 409 ? "ended" : "bad-request";
  return { error, detail: `${status}: ${text.slice(0, 200)}` };
}

export function gravitoneClient(o: GravitoneClientOptions): TargetClient {
  const base = o.baseUrl.replace(/\/+$/, "");
  const fetchFn = o.fetch ?? (globalThis.fetch as unknown as FetchLike);
  const timeoutMs = o.timeoutMs ?? DOOR_TIMEOUT_MS;
  async function call<T>(method: "GET" | "POST", path: string, body?: unknown): Promise<T> {
    // A GET must not carry a body (fetch throws on one, even an empty string), so the key is omitted.
    const init = {
      method,
      headers: body === undefined ? {} : { "content-type": "application/json" },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    } as Parameters<FetchLike>[1];
    let res: Awaited<ReturnType<FetchLike>>;
    try {
      res = await fetchFn(`${base}${path}`, init);
    } catch (e) {
      const why = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError") ? `no answer in ${timeoutMs} ms` : e instanceof Error ? e.message : String(e);
      throw new Error(`door ${path}: ${why}`);
    }
    const text = await res.text();
    if (!res.ok) throw new TargetDoorError(res.status, doorError(res.status, text), path);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error(`door ${path}: answer is not JSON`);
    }
  }
  return {
    health: () => call<{ ok: boolean; dry: boolean }>("GET", "/v1/health"),
    start: (s) => call<TargetRunStart>("POST", "/v1/runs", s),
    turn: (runId, text) => call<TargetTurn>("POST", `/v1/runs/${encodeURIComponent(runId)}/turns`, { text }),
  };
}
