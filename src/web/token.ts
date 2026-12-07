// Browser-call identity and the Twilio Voice access token. The browser keeps a random 32-byte secret in
// localStorage; the server only ever sees it in POST bodies and derives the identity from it, so a call's result
// can be fetched later by whoever holds the secret and nobody else.
import { createHash } from "node:crypto";
import twilio from "twilio";
import type { TwilioVoiceCreds } from "./settings.js";

export const TOKEN_TTL_S = 300;
const SECRET_RE = /^[0-9a-f]{64}$/;

export const isClientSecret = (v: unknown): v is string => typeof v === "string" && SECRET_RE.test(v);

export const identityOf = (secret: string): string => createHash("sha256").update(secret).digest("hex").slice(0, 20);

// Twilio puts "client:<identity>" in the /twiml From of a browser call; the shell hashes that like a phone number.
export const clientFrom = (identity: string): string => `client:${identity}`;

export function mintVoiceToken(creds: TwilioVoiceCreds, identity: string): string {
  const { AccessToken } = twilio.jwt;
  const token = new AccessToken(creds.accountSid, creds.apiKeySid, creds.apiKeySecret, { identity, ttl: TOKEN_TTL_S });
  token.addGrant(new AccessToken.VoiceGrant({ outgoingApplicationSid: creds.twimlAppSid, incomingAllow: false }));
  return token.toJwt();
}
