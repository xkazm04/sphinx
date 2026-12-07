import { describe, expect, it } from "vitest";
import { buildPlan, describe as describeAction, triggerName, type TwilioState } from "./twilio-plan.js";

const HOST = "sphinx-game.fly.dev";
const NUMBER = "+15550100199";
const empty: TwilioState = { apps: [], numbers: [{ sid: "PN1", phoneNumber: NUMBER }], triggers: [] };

describe("buildPlan", () => {
  it("creates the app, points the number, and creates the $3 and $8 daily totalprice triggers on a fresh account", () => {
    const plan = buildPlan({ host: `https://${HOST}/`, phoneNumber: "+1 (555) 010-0199", state: empty });
    expect(plan.map((a) => a.kind)).toEqual(["create-app", "update-number", "create-trigger", "create-trigger"]);
    expect(plan[0]).toMatchObject({ voiceUrl: `https://${HOST}/twiml`, voiceMethod: "POST" });
    expect(plan[1]).toMatchObject({ sid: "PN1", voiceUrl: `https://${HOST}/twiml` });
    const specs = plan.flatMap((a) => (a.kind === "create-trigger" ? [a.spec] : []));
    expect(specs.map((s) => s.triggerValue)).toEqual(["3", "8"]);
    for (const s of specs) {
      expect(s).toMatchObject({ usageCategory: "totalprice", recurring: "daily", triggerBy: "price", callbackUrl: `https://${HOST}/ops/usage-trigger`, callbackMethod: "POST" });
    }
  });

  it("is idempotent: a configured account plans only ok steps", () => {
    const state: TwilioState = {
      apps: [{ sid: "AP1", friendlyName: "sphinx", voiceUrl: `https://${HOST}/twiml`, voiceMethod: "POST" }],
      numbers: [{ sid: "PN1", phoneNumber: NUMBER, voiceUrl: `https://${HOST}/twiml`, voiceMethod: "POST" }],
      triggers: [3, 8].map((usd) => ({
        sid: `UT${usd}`,
        friendlyName: triggerName(usd),
        usageCategory: "totalprice",
        triggerValue: String(usd),
        recurring: "daily",
        callbackUrl: `https://${HOST}/ops/usage-trigger`,
      })),
    };
    expect(buildPlan({ host: HOST, phoneNumber: NUMBER, state }).map((a) => a.kind)).toEqual(["ok", "ok", "ok", "ok"]);
  });

  it("updates a moved host, replaces a trigger whose immutable fields differ, and errors on a missing number", () => {
    const state: TwilioState = {
      apps: [{ sid: "AP1", friendlyName: "sphinx", voiceUrl: "https://old.example/twiml", voiceMethod: "POST" }],
      numbers: [],
      triggers: [
        { sid: "UT3", friendlyName: triggerName(3), usageCategory: "totalprice", triggerValue: "3", recurring: "daily", callbackUrl: "https://old.example/ops/usage-trigger" },
        { sid: "UT8", friendlyName: triggerName(8), usageCategory: "totalprice", triggerValue: "8", recurring: "monthly", callbackUrl: `https://${HOST}/ops/usage-trigger` },
      ],
    };
    const plan = buildPlan({ host: HOST, phoneNumber: NUMBER, state });
    expect(plan.map((a) => a.kind)).toEqual(["update-app", "error", "update-trigger", "replace-trigger"]);
    expect(plan.map(describeAction).every((s) => s.length > 0)).toBe(true);
  });

  it("refuses to guess between duplicate apps", () => {
    const apps = [1, 2].map((n) => ({ sid: `AP${n}`, friendlyName: "sphinx" }));
    expect(buildPlan({ host: HOST, phoneNumber: NUMBER, state: { ...empty, apps } })[0]?.kind).toBe("error");
  });
});
