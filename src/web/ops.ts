// Operator routes: the Twilio usage-trigger callback (signed) and the admin endpoints (bearer token).
import { createHash, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { checkSignature, webhookUrl } from "../http/signature.js";
import type { WebDeps } from "./deps.js";
import { header, readForm, readJson, sendJson, sendText, str } from "./http.js";

const hostOf = (d: WebDeps, req: IncomingMessage): string => d.ctx.config.publicHost ?? req.headers.host ?? "localhost";

// Twilio fires one callback per trigger crossing. TriggerValue is the threshold that fired: the $8 trigger closes
// the line (the latch), lower ones are alerts for the operator.
export async function postUsageTrigger(d: WebDeps, req: IncomingMessage, res: ServerResponse): Promise<void> {
  const params = await readForm(req);
  const check = checkSignature(d.ctx.config, header(req, "x-twilio-signature"), [webhookUrl(hostOf(d, req), req.url ?? "/")], params);
  if (!check.ok) {
    console.error(`[sphinx] rejected usage trigger: ${check.why}`);
    return sendText(res, 403, "forbidden");
  }
  const summary = ["UsageCategory", "TriggerValue", "CurrentValue", "UsageTriggerSid", "DateFired"]
    .filter((k) => params[k])
    .map((k) => `${k}=${params[k]}`)
    .join(" ");
  const value = Number(params.TriggerValue);
  if (Number.isFinite(value) && value >= d.settings.closeAtUsd) {
    console.error(`[sphinx] usage trigger reached the close threshold ($${d.settings.closeAtUsd}): closing the line (${summary})`);
    d.shell.closeLine(`usage-trigger ${summary}`);
  } else {
    console.error(`[sphinx] ALERT usage trigger fired below the close threshold: ${summary}`);
  }
  sendText(res, 200, "ok");
}

// Both sides are hashed first so the comparison is constant-time regardless of the presented length.
function bearerOk(expected: string, req: IncomingMessage): boolean {
  const m = /^Bearer\s+(.+)$/i.exec(header(req, "authorization") ?? "");
  const digest = (s: string): Buffer => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(m?.[1]?.trim() ?? ""), digest(expected)) && Boolean(m);
}

// Returns false when the route should not exist (ADMIN_TOKEN unset) so the caller answers 404.
export async function postAdmin(d: WebDeps, action: "hide" | "open", req: IncomingMessage, res: ServerResponse): Promise<boolean> {
  const expected = d.settings.adminToken;
  if (!expected) return false;
  if (!bearerOk(expected, req)) {
    sendJson(res, 401, { error: "unauthorized" }, { "www-authenticate": "Bearer" });
    return true;
  }
  if (action === "open") {
    d.shell.openLine();
    console.error("[sphinx] admin reopened the line");
    sendJson(res, 200, { ok: true, status: d.shell.status() });
    return true;
  }
  const body = await readJson(req);
  const handle = str(body.handle, 64);
  if (!handle || typeof body.hidden !== "boolean") {
    sendJson(res, 400, { error: "bad-request" });
    return true;
  }
  const matched = d.shell.setHidden(handle, body.hidden);
  console.error(`[sphinx] admin ${body.hidden ? "hid" : "unhid"} a handle (matched=${matched})`);
  sendJson(res, 200, { matched });
  return true;
}
