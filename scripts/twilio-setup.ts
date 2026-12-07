// Operator-run Twilio wiring: `npm run twilio:setup` (dry run) or `npm run twilio:setup -- --apply`.
// Idempotent: a TwiML app "sphinx" -> https://HOST/twiml, the number's VoiceUrl -> the same, and two daily
// totalprice usage triggers ($3 alert, $8 close) -> https://HOST/ops/usage-trigger. Never creates API keys.
// Needs TWILIO_ACCOUNT_SID, TWILIO_AUTH_TOKEN, PUBLIC_HOST, SPHINX_PHONE_NUMBER (.env in the cwd is read when present).
import { existsSync } from "node:fs";
import twilio from "twilio";
import { buildPlan, describe, normalizeHost, type Action, type TwilioState } from "../src/ops/twilio-plan.js";

if (existsSync(".env")) process.loadEnvFile(".env");

const apply = process.argv.includes("--apply");
const env = (k: string): string => {
  const v = process.env[k]?.trim();
  if (!v) {
    console.error(`twilio:setup needs ${k}`);
    process.exit(1);
  }
  return v;
};
const accountSid = env("TWILIO_ACCOUNT_SID");
const host = normalizeHost(env("PUBLIC_HOST"));
const phoneNumber = env("SPHINX_PHONE_NUMBER");
const client = twilio(accountSid, env("TWILIO_AUTH_TOKEN"));

async function readState(): Promise<TwilioState> {
  const [apps, numbers, triggers] = await Promise.all([
    client.applications.list({ friendlyName: "sphinx" }),
    client.incomingPhoneNumbers.list({ phoneNumber }),
    client.usage.triggers.list({ usageCategory: "totalprice" }),
  ]);
  return {
    apps: apps.map((a) => ({ sid: a.sid, friendlyName: a.friendlyName, voiceUrl: a.voiceUrl, voiceMethod: a.voiceMethod })),
    numbers: numbers.map((n) => ({ sid: n.sid, phoneNumber: n.phoneNumber, voiceUrl: n.voiceUrl, voiceMethod: n.voiceMethod })),
    triggers: triggers.map((t) => ({
      sid: t.sid,
      friendlyName: t.friendlyName,
      usageCategory: t.usageCategory,
      triggerValue: t.triggerValue,
      recurring: String(t.recurring),
      callbackUrl: t.callbackUrl,
    })),
  };
}

// Returns the TwiML app SID when the action creates or touches the app.
async function execute(a: Action): Promise<string | undefined> {
  switch (a.kind) {
    case "create-app":
      return (await client.applications.create({ friendlyName: a.friendlyName, voiceUrl: a.voiceUrl, voiceMethod: a.voiceMethod })).sid;
    case "update-app":
      return (await client.applications(a.sid).update({ voiceUrl: a.voiceUrl, voiceMethod: a.voiceMethod })).sid;
    case "update-number":
      await client.incomingPhoneNumbers(a.sid).update({ voiceUrl: a.voiceUrl, voiceMethod: a.voiceMethod });
      return undefined;
    case "replace-trigger":
      await client.usage.triggers(a.sid).remove();
      await client.usage.triggers.create(a.spec);
      return undefined;
    case "create-trigger":
      await client.usage.triggers.create(a.spec);
      return undefined;
    case "update-trigger":
      await client.usage.triggers(a.sid).update({ callbackUrl: a.callbackUrl, callbackMethod: a.callbackMethod, friendlyName: a.friendlyName });
      return undefined;
    case "ok":
    case "error":
      return undefined;
  }
}

const state = await readState();
const plan = buildPlan({ host, phoneNumber, state });
console.log(`${apply ? "Applying" : "Dry run (pass --apply to execute)"} for https://${host} on ${accountSid}:`);
for (const a of plan) console.log(`  - ${describe(a)}`);
const errors = plan.filter((a) => a.kind === "error");
if (errors.length) {
  console.error("Fix the errors above first; nothing was changed.");
  process.exit(1);
}

let appSid = state.apps.find((a) => a.friendlyName === "sphinx")?.sid;
if (apply) {
  for (const a of plan) {
    const sid = await execute(a);
    if (sid) appSid = sid;
    if (a.kind !== "ok") console.log(`    done: ${a.kind}`);
  }
}
console.log("\nPut in the deployment env (fly secrets set ...):");
console.log(`  TWILIO_ACCOUNT_SID=${accountSid}`);
console.log(`  TWILIO_TWIML_APP_SID=${appSid ?? "(created on --apply)"}`);
console.log("  TWILIO_API_KEY_SID / TWILIO_API_KEY_SECRET: create an API key in the Console (this script never does)");
