// JSON API for the browser: token, the caller's own call result, and win-code claims.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { WebDeps } from "./deps.js";
import { clientIp, readJson, sendJson, str } from "./http.js";
import { clientFrom, identityOf, isClientSecret, mintVoiceToken, TOKEN_TTL_S } from "./token.js";

const CALL_SID_RE = /^[A-Za-z0-9]{1,64}$/;

export async function postToken(d: WebDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const creds = d.settings.voice;
  if (!creds) return sendJson(res, 503, { error: "web-calling-off" });
  if (!d.limits.token.take(clientIp(req))) return sendJson(res, 429, { error: "rate-limited" }, { "retry-after": "600" });
  const body = await readJson(req);
  if (!isClientSecret(body.secret)) return sendJson(res, 400, { error: "bad-secret" });
  const identity = identityOf(body.secret);
  sendJson(res, 200, { token: mintVoiceToken(creds, identity), identity, ttl: TOKEN_TTL_S });
}

// The secret proves which browser placed the call: the shell only answers for the caller hash it recorded.
export async function postResult(d: WebDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const body = await readJson(req);
  const callSid = str(body.callSid, 64);
  if (!callSid || !CALL_SID_RE.test(callSid) || !isClientSecret(body.secret)) return sendJson(res, 400, { error: "bad-request" });
  const result = d.shell.callResult(callSid, d.shell.callerHashOf(clientFrom(identityOf(body.secret))));
  if (!result) return sendJson(res, 404, { error: "not-found" });
  sendJson(res, 200, result);
}

export async function postClaim(d: WebDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  if (!d.limits.claim.take(clientIp(req))) return sendJson(res, 429, { error: "rate-limited" }, { "retry-after": "3600" });
  const body = await readJson(req);
  const code = str(body.code, 32);
  const handle = str(body.handle, 64);
  if (!code || !handle) return sendJson(res, 400, { error: "bad-request" });
  sendJson(res, 200, d.shell.claim(code.trim(), handle));
}
