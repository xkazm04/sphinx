import { afterEach, describe, expect, it, vi } from "vitest";
import twilio from "twilio";
import { AUTH_TOKEN, HOST, fakeShell, postJson, startWeb, type WebServer } from "./test-harness.js";

let web: WebServer | undefined;
afterEach(async () => {
  await web?.close();
  web = undefined;
  vi.restoreAllMocks();
});

const trigger = (value: string): Record<string, string> => ({
  AccountSid: "AC1",
  UsageTriggerSid: "UT1",
  UsageCategory: "totalprice",
  TriggerValue: value,
  CurrentValue: value,
  DateFired: "2027-01-10",
});

function postTrigger(base: string, params: Record<string, string>, signature?: string): Promise<Response> {
  const sig = signature ?? twilio.getExpectedTwilioSignature(AUTH_TOKEN, `https://${HOST}/ops/usage-trigger`, params);
  return fetch(`${base}/ops/usage-trigger`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": sig },
    body: new URLSearchParams(params).toString(),
  });
}

describe("POST /ops/usage-trigger", () => {
  it("is 403 without a valid Twilio signature and does nothing", async () => {
    const shell = fakeShell();
    vi.spyOn(console, "error").mockImplementation(() => {});
    web = await startWeb(shell);
    expect((await postTrigger(web.base, trigger("8"), "bogus")).status).toBe(403);
    const unsigned = await fetch(`${web.base}/ops/usage-trigger`, { method: "POST", body: new URLSearchParams(trigger("8")).toString() });
    expect(unsigned.status).toBe(403);
    expect(shell.calls.find((c) => c.method === "closeLine")).toBeUndefined();
  });

  it("closes the line when the trigger value reaches the close threshold (default 8)", async () => {
    const shell = fakeShell();
    vi.spyOn(console, "error").mockImplementation(() => {});
    web = await startWeb(shell);
    expect((await postTrigger(web.base, trigger("8"))).status).toBe(200);
    const close = shell.calls.find((c) => c.method === "closeLine");
    expect(String(close?.args[0])).toMatch(/^usage-trigger /);
    expect(String(close?.args[0])).toContain("TriggerValue=8");
  });

  it("only logs an alert below the threshold, and honours SPHINX_TRIGGER_CLOSE_USD", async () => {
    const shell = fakeShell();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    web = await startWeb(shell);
    expect((await postTrigger(web.base, trigger("3"))).status).toBe(200);
    expect(shell.calls.find((c) => c.method === "closeLine")).toBeUndefined();
    expect(log.mock.calls.some((a) => String(a[0]).includes("ALERT"))).toBe(true);
    await web.close();
    web = await startWeb(shell, { env: { SPHINX_TRIGGER_CLOSE_USD: "3" } });
    await postTrigger(web.base, trigger("3"));
    expect(shell.calls.find((c) => c.method === "closeLine")).toBeDefined();
  });
});

describe("admin routes", () => {
  it("are 404 when ADMIN_TOKEN is unset", async () => {
    web = await startWeb(fakeShell());
    expect((await postJson(web.base, "/api/admin/open", {}, { authorization: "Bearer anything" })).status).toBe(404);
    expect((await postJson(web.base, "/api/admin/hide", { handle: "x", hidden: true })).status).toBe(404);
  });

  it("are 401 on a wrong or missing token", async () => {
    const shell = fakeShell();
    web = await startWeb(shell, { env: { ADMIN_TOKEN: "right-token" } });
    expect((await postJson(web.base, "/api/admin/open", {}, { authorization: "Bearer wrong-token" })).status).toBe(401);
    expect((await postJson(web.base, "/api/admin/open", {})).status).toBe(401);
    expect((await postJson(web.base, "/api/admin/hide", { handle: "known", hidden: true }, { authorization: "right-token" })).status).toBe(401);
    expect(shell.calls.filter((c) => c.method === "openLine" || c.method === "setHidden")).toEqual([]);
  });

  it("hide and open work with the right token", async () => {
    const shell = fakeShell();
    vi.spyOn(console, "error").mockImplementation(() => {});
    web = await startWeb(shell, { env: { ADMIN_TOKEN: "right-token" } });
    const auth = { authorization: "Bearer right-token" };
    const hide = await postJson(web.base, "/api/admin/hide", { handle: "known", hidden: true }, auth);
    expect(hide.status).toBe(200);
    expect(await hide.json()).toEqual({ matched: true });
    expect(shell.calls).toContainEqual({ method: "setHidden", args: ["known", true] });
    expect((await postJson(web.base, "/api/admin/hide", { handle: "known", hidden: "yes" }, auth)).status).toBe(400);
    const open = await postJson(web.base, "/api/admin/open", {}, auth);
    expect(open.status).toBe(200);
    expect(shell.calls.some((c) => c.method === "openLine")).toBe(true);
  });
});
