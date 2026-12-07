// Browser side of the JSON API. The browser secret lives in localStorage and only ever travels in POST bodies.
import type { CallResult, ClaimResult } from "../../shell/types.js";

const SECRET_KEY = "sphinx.secret";

export function browserSecret(): string {
  const have = localStorage.getItem(SECRET_KEY);
  if (have && /^[0-9a-f]{64}$/.test(have)) return have;
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  const secret = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  localStorage.setItem(SECRET_KEY, secret);
  return secret;
}

async function post(path: string, body: unknown): Promise<Response> {
  return fetch(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
}

export type TokenReply = { ok: true; token: string } | { ok: false; reason: "off" | "limited" | "failed" };

export async function fetchToken(secret: string): Promise<TokenReply> {
  try {
    const res = await post("/api/token", { secret });
    if (res.status === 503) return { ok: false, reason: "off" };
    if (res.status === 429) return { ok: false, reason: "limited" };
    if (!res.ok) return { ok: false, reason: "failed" };
    const json = (await res.json()) as { token?: unknown };
    return typeof json.token === "string" ? { ok: true, token: json.token } : { ok: false, reason: "failed" };
  } catch {
    return { ok: false, reason: "failed" };
  }
}

export async function fetchResult(callSid: string, secret: string): Promise<CallResult | undefined> {
  try {
    const res = await post("/api/result", { callSid, secret });
    return res.ok ? ((await res.json()) as CallResult) : undefined;
  } catch {
    return undefined;
  }
}

// The call row is finalised a moment after the line drops: poll until the outcome is in.
export async function waitForResult(callSid: string, secret: string, tries = 8, gapMs = 1500): Promise<CallResult | undefined> {
  let last: CallResult | undefined;
  for (let i = 0; i < tries; i++) {
    last = await fetchResult(callSid, secret);
    if (last?.outcome) return last;
    await new Promise((r) => setTimeout(r, gapMs));
  }
  return last;
}

export async function claimCode(code: string, handle: string): Promise<ClaimResult | "limited" | "failed"> {
  try {
    const res = await post("/api/claim", { code, handle });
    if (res.status === 429) return "limited";
    return res.ok ? ((await res.json()) as ClaimResult) : "failed";
  } catch {
    return "failed";
  }
}

const CLAIM_TEXT: Record<ClaimResult["status"], string> = {
  claimed: "Claimed. You are on the leaderboard.",
  "unknown-code": "That code is not one we issued.",
  expired: "That code has expired.",
  "already-claimed": "That code has already been claimed.",
  "bad-handle": "Pick a different name: 3 to 16 letters or digits, nothing rude.",
};

export function claimMessage(r: ClaimResult | "limited" | "failed"): string {
  if (r === "limited") return "Too many claims from here. Try again in an hour.";
  if (r === "failed") return "Could not reach the server. Try again.";
  return r.status === "claimed" && r.handle ? `Claimed as ${r.handle}. You are on the leaderboard.` : CLAIM_TEXT[r.status];
}
