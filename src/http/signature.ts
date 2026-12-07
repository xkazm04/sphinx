import twilio from "twilio";
import type { AppConfig } from "../config.js";

export interface SignatureCheck { ok: boolean; matched?: string; why?: string }

// X-Twilio-Signature against each candidate URL. SIGNATURE_MODE=off bypasses (local simulator only).
export function checkSignature(
  config: Pick<AppConfig, "signatureMode" | "twilioAuthToken">,
  signature: string | undefined,
  urls: readonly string[],
  params: Record<string, string>,
): SignatureCheck {
  if (config.signatureMode === "off") return { ok: true, why: "SIGNATURE_MODE=off" };
  if (!config.twilioAuthToken) return { ok: false, why: "TWILIO_AUTH_TOKEN unset" };
  if (!signature) return { ok: false, why: "no X-Twilio-Signature" };
  for (const url of urls) {
    if (twilio.validateRequest(config.twilioAuthToken, signature, url, params)) return { ok: true, matched: url };
  }
  return { ok: false, why: "signature mismatch" };
}

// The signed URL form for the WebSocket upgrade is not documented in what we read, so both are tried and the
// match is logged: whichever wins in a real call is the one to keep.
export function relayUrls(host: string, path: string): string[] {
  return [`wss://${host}${path}`, `https://${host}${path}`];
}

export function webhookUrl(host: string, path: string): string {
  return `https://${host}${path}`;
}
