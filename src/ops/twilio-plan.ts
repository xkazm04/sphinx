// The pure half of scripts/twilio-setup.ts: given what the account holds now, the actions that make it match the
// deployment. No network here; the script fetches the state and executes the plan.
export const APP_NAME = "sphinx";
export const TRIGGER_USD = [3, 8] as const;
export const triggerName = (usd: number): string => `sphinx-daily-${usd}usd`;

export interface AppState { sid: string; friendlyName: string; voiceUrl?: string; voiceMethod?: string }
export interface NumberState { sid: string; phoneNumber: string; voiceUrl?: string; voiceMethod?: string }
export interface TriggerState {
  sid: string;
  friendlyName: string;
  usageCategory: string;
  triggerValue: string;
  recurring: string;
  callbackUrl: string;
}
export interface TwilioState { apps: AppState[]; numbers: NumberState[]; triggers: TriggerState[] }

export interface TriggerSpec { friendlyName: string; usageCategory: "totalprice"; triggerBy: "price"; recurring: "daily"; triggerValue: string; callbackUrl: string; callbackMethod: "POST" }

export type Action =
  | { kind: "create-app"; friendlyName: string; voiceUrl: string; voiceMethod: "POST" }
  | { kind: "update-app"; sid: string; voiceUrl: string; voiceMethod: "POST" }
  | { kind: "update-number"; sid: string; phoneNumber: string; voiceUrl: string; voiceMethod: "POST" }
  | { kind: "create-trigger"; spec: TriggerSpec }
  | { kind: "update-trigger"; sid: string; friendlyName: string; callbackUrl: string; callbackMethod: "POST" }
  | { kind: "replace-trigger"; sid: string; spec: TriggerSpec } // value/category/recurrence are immutable: delete + create
  | { kind: "ok"; what: string }
  | { kind: "error"; what: string };

export interface PlanInput { host: string; phoneNumber: string; state: TwilioState }

const digits = (n: string): string => n.replace(/[^\d]/g, "");

export function normalizeHost(raw: string): string {
  return raw.trim().replace(/^https?:\/\//, "").replace(/\/+$/, "");
}

export function buildPlan(input: PlanInput): Action[] {
  const host = normalizeHost(input.host);
  const twimlUrl = `https://${host}/twiml`;
  const triggerUrl = `https://${host}/ops/usage-trigger`;
  const actions: Action[] = [];

  const apps = input.state.apps.filter((a) => a.friendlyName === APP_NAME);
  const app = apps[0];
  if (apps.length > 1) actions.push({ kind: "error", what: `${apps.length} TwiML apps are named "${APP_NAME}"; delete the extras first` });
  else if (!app) actions.push({ kind: "create-app", friendlyName: APP_NAME, voiceUrl: twimlUrl, voiceMethod: "POST" });
  else if (app.voiceUrl !== twimlUrl || (app.voiceMethod ?? "POST").toUpperCase() !== "POST")
    actions.push({ kind: "update-app", sid: app.sid, voiceUrl: twimlUrl, voiceMethod: "POST" });
  else actions.push({ kind: "ok", what: `TwiML app ${app.sid} already points at ${twimlUrl}` });

  const number = input.state.numbers.find((n) => digits(n.phoneNumber) === digits(input.phoneNumber));
  if (!number) actions.push({ kind: "error", what: `number ${input.phoneNumber} is not on this account; buy it first` });
  else if (number.voiceUrl !== twimlUrl || (number.voiceMethod ?? "POST").toUpperCase() !== "POST")
    actions.push({ kind: "update-number", sid: number.sid, phoneNumber: number.phoneNumber, voiceUrl: twimlUrl, voiceMethod: "POST" });
  else actions.push({ kind: "ok", what: `number ${number.phoneNumber} already points at ${twimlUrl}` });

  for (const usd of TRIGGER_USD) {
    const spec: TriggerSpec = {
      friendlyName: triggerName(usd),
      usageCategory: "totalprice",
      triggerBy: "price",
      recurring: "daily",
      triggerValue: String(usd),
      callbackUrl: triggerUrl,
      callbackMethod: "POST",
    };
    const have = input.state.triggers.find((t) => t.friendlyName === spec.friendlyName);
    if (!have) actions.push({ kind: "create-trigger", spec });
    else if (have.usageCategory !== "totalprice" || have.recurring !== "daily" || Number(have.triggerValue) !== usd)
      actions.push({ kind: "replace-trigger", sid: have.sid, spec });
    else if (have.callbackUrl !== triggerUrl)
      actions.push({ kind: "update-trigger", sid: have.sid, friendlyName: spec.friendlyName, callbackUrl: triggerUrl, callbackMethod: "POST" });
    else actions.push({ kind: "ok", what: `trigger ${spec.friendlyName} (${have.sid}) is in place` });
  }
  return actions;
}

export function describe(a: Action): string {
  switch (a.kind) {
    case "create-app":
      return `create TwiML app "${a.friendlyName}" with VoiceUrl ${a.voiceUrl} (POST)`;
    case "update-app":
      return `update TwiML app ${a.sid}: VoiceUrl -> ${a.voiceUrl} (POST)`;
    case "update-number":
      return `update number ${a.phoneNumber} (${a.sid}): VoiceUrl -> ${a.voiceUrl} (POST)`;
    case "create-trigger":
      return `create daily usage trigger ${a.spec.friendlyName}: totalprice >= $${a.spec.triggerValue} -> ${a.spec.callbackUrl}`;
    case "update-trigger":
      return `update usage trigger ${a.sid}: callback -> ${a.callbackUrl}`;
    case "replace-trigger":
      return `replace usage trigger ${a.sid} (wrong value/category/recurrence) with ${a.spec.friendlyName}: totalprice >= $${a.spec.triggerValue}`;
    case "ok":
      return `ok: ${a.what}`;
    case "error":
      return `ERROR: ${a.what}`;
  }
}
