// The public web's process settings, read once from the environment at attach time.
export interface TwilioVoiceCreds {
  accountSid: string;
  apiKeySid: string;
  apiKeySecret: string;
  twimlAppSid: string;
}

export interface WebSettings {
  phoneNumber?: string; // SPHINX_PHONE_NUMBER: shown on the landing page only when set
  voice?: TwilioVoiceCreds; // omitted = browser calling off (POST /api/token answers 503)
  adminToken?: string; // omitted = admin routes are 404
  closeAtUsd: number; // SPHINX_TRIGGER_CLOSE_USD: a usage trigger at or above this closes the line
  publicDir: string; // where the esbuild bundle lives (dist/public)
}

const val = (env: NodeJS.ProcessEnv, k: string): string | undefined => env[k]?.trim() || undefined;

export function readWebSettings(env: NodeJS.ProcessEnv, publicDir = "dist/public"): WebSettings {
  const accountSid = val(env, "TWILIO_ACCOUNT_SID");
  const apiKeySid = val(env, "TWILIO_API_KEY_SID");
  const apiKeySecret = val(env, "TWILIO_API_KEY_SECRET");
  const twimlAppSid = val(env, "TWILIO_TWIML_APP_SID");
  const phoneNumber = val(env, "SPHINX_PHONE_NUMBER");
  const adminToken = val(env, "ADMIN_TOKEN");
  const close = Number(val(env, "SPHINX_TRIGGER_CLOSE_USD") ?? 8);
  return {
    ...(phoneNumber ? { phoneNumber } : {}),
    ...(accountSid && apiKeySid && apiKeySecret && twimlAppSid
      ? { voice: { accountSid, apiKeySid, apiKeySecret, twimlAppSid } }
      : {}),
    ...(adminToken ? { adminToken } : {}),
    closeAtUsd: Number.isFinite(close) && close > 0 ? close : 8,
    publicDir,
  };
}
