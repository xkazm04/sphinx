import { afterEach, describe, expect, it } from "vitest";
import { createHmac } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CSP } from "./http.js";
import { identityOf } from "./token.js";
import { fakeShell, postJson, startWeb, type WebServer } from "./test-harness.js";

const VOICE_ENV = {
  TWILIO_ACCOUNT_SID: "AC00000000000000000000000000000001",
  TWILIO_API_KEY_SID: "SK00000000000000000000000000000002",
  TWILIO_API_KEY_SECRET: "api-key-secret",
  TWILIO_TWIML_APP_SID: "AP00000000000000000000000000000003",
};
const SECRET = "ab".repeat(32);
const OTHER_SECRET = "cd".repeat(32);

let web: WebServer | undefined;
afterEach(async () => {
  await web?.close();
  web = undefined;
});

const b64json = (part: string): Record<string, unknown> => JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;

describe("POST /api/token", () => {
  it("answers 503 web-calling-off when any Twilio voice credential is unset", async () => {
    const { TWILIO_TWIML_APP_SID: _omit, ...partial } = VOICE_ENV;
    web = await startWeb(fakeShell(), { env: partial });
    const res = await postJson(web.base, "/api/token", { secret: SECRET });
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "web-calling-off" });
  });

  it("mints a signed voice JWT for sha256(secret) with outgoing-only grant and a 300 s ttl", async () => {
    web = await startWeb(fakeShell(), { env: VOICE_ENV });
    const res = await postJson(web.base, "/api/token", { secret: SECRET });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { token: string; identity: string; ttl: number };
    expect(body.identity).toBe(identityOf(SECRET));
    expect(body.identity).toMatch(/^[0-9a-f]{20}$/);
    const [head, payload, sig] = body.token.split(".") as [string, string, string];
    expect(createHmac("sha256", VOICE_ENV.TWILIO_API_KEY_SECRET).update(`${head}.${payload}`).digest("base64url")).toBe(sig);
    const claims = b64json(payload) as { iss: string; sub: string; exp: number; iat?: number; nbf?: number; grants: Record<string, unknown> };
    expect(claims.iss).toBe(VOICE_ENV.TWILIO_API_KEY_SID);
    expect(claims.sub).toBe(VOICE_ENV.TWILIO_ACCOUNT_SID);
    expect(claims.grants.identity).toBe(identityOf(SECRET));
    expect(claims.grants.voice).toEqual({ outgoing: { application_sid: VOICE_ENV.TWILIO_TWIML_APP_SID } });
    const issued = claims.iat ?? claims.nbf ?? 0;
    expect(claims.exp - issued).toBe(300);
  });

  it("allows 3 per IP per 10 minutes: the 4th is 429, another IP is unaffected, and the window slides", async () => {
    let now = Date.parse("2027-01-10T12:00:00Z");
    web = await startWeb(fakeShell(), { env: VOICE_ENV, now: () => new Date(now) });
    const ask = (ip: string) => postJson(web!.base, "/api/token", { secret: SECRET }, { "fly-client-ip": ip });
    for (let i = 0; i < 3; i++) expect((await ask("203.0.113.7")).status).toBe(200);
    expect((await ask("203.0.113.7")).status).toBe(429);
    expect((await ask("198.51.100.9")).status).toBe(200);
    now += 10 * 60_000;
    expect((await ask("203.0.113.7")).status).toBe(200);
  });

  it("rejects a malformed secret and a non-JSON body with 400", async () => {
    web = await startWeb(fakeShell(), { env: VOICE_ENV });
    expect((await postJson(web.base, "/api/token", { secret: "short" })).status).toBe(400);
    const form = await fetch(`${web.base}/api/token`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "secret=x" });
    expect(form.status).toBe(400);
    const broken = await fetch(`${web.base}/api/token`, { method: "POST", headers: { "content-type": "application/json" }, body: "{nope" });
    expect(broken.status).toBe(400);
  });
});

describe("POST /api/result", () => {
  it("maps secret -> identity -> callerHashOf('client:'+identity) and 404s for anyone else", async () => {
    const shell = fakeShell();
    const mine = `hash(client:${identityOf(SECRET)})`;
    shell.results.set("CA123", { callerHash: mine, result: { callSid: "CA123", level: 2, outcome: "extraction", turns: 4, winCode: "123456", claimed: false } });
    web = await startWeb(shell);
    const ok = await postJson(web.base, "/api/result", { callSid: "CA123", secret: SECRET });
    expect(ok.status).toBe(200);
    expect(await ok.json()).toMatchObject({ callSid: "CA123", winCode: "123456" });
    expect(shell.calls).toContainEqual({ method: "callerHashOf", args: [`client:${identityOf(SECRET)}`] });
    expect(shell.calls).toContainEqual({ method: "callResult", args: ["CA123", mine] });

    const other = await postJson(web.base, "/api/result", { callSid: "CA123", secret: OTHER_SECRET });
    expect(other.status).toBe(404);
    expect((await postJson(web.base, "/api/result", { callSid: "CA999", secret: SECRET })).status).toBe(404);
  });

  it("is POST-only and validates its body", async () => {
    web = await startWeb(fakeShell());
    expect((await fetch(`${web.base}/api/result?callSid=CA1&secret=${SECRET}`)).status).toBe(405);
    expect((await postJson(web.base, "/api/result", { callSid: "CA1" })).status).toBe(400);
    expect((await postJson(web.base, "/api/result", { callSid: "../x", secret: SECRET })).status).toBe(400);
  });
});

describe("POST /api/claim", () => {
  it("passes code and handle to the shell and returns its ClaimResult", async () => {
    const shell = fakeShell();
    shell.claimReply = { status: "already-claimed" };
    web = await startWeb(shell);
    const res = await postJson(web.base, "/api/claim", { code: "654321", handle: "Ada" });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: "already-claimed" });
    expect(shell.calls).toContainEqual({ method: "claim", args: ["654321", "Ada"] });
  });

  it("allows 10 per IP per hour", async () => {
    web = await startWeb(fakeShell());
    for (let i = 0; i < 10; i++) expect((await postJson(web.base, "/api/claim", { code: "1", handle: "Ada" })).status).toBe(200);
    expect((await postJson(web.base, "/api/claim", { code: "1", handle: "Ada" })).status).toBe(429);
  });
});

describe("pages", () => {
  it("escapes handles on the leaderboard (no script injection) and serves the JSON form", async () => {
    const shell = fakeShell();
    shell.rows = [{ rank: 1, handle: "<script>alert(1)</script>", level: 3, turns: 7, achievedAt: "2027-01-10T12:00:00.000Z" }];
    web = await startWeb(shell);
    const res = await fetch(`${web.base}/leaderboard`);
    const html = await res.text();
    expect(html).not.toContain("<script>alert(1)</script>");
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(shell.calls).toContainEqual({ method: "leaderboard", args: [100] });
    const json = (await (await fetch(`${web.base}/api/leaderboard`)).json()) as { rows: unknown[] };
    expect(json.rows).toHaveLength(1);
  });

  it("sends the CSP, no-referrer and nosniff headers on every HTML page", async () => {
    web = await startWeb(fakeShell());
    for (const path of ["/", "/leaderboard"]) {
      const res = await fetch(`${web.base}${path}`);
      expect(res.headers.get("content-security-policy")).toBe(CSP);
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    }
    expect(CSP).toContain("connect-src 'self' https://*.twilio.com wss://*.twilio.com");
    expect((await fetch(`${web.base}/`, { method: "HEAD" })).status).toBe(200);
  });

  it("renders the disclosure and every configured level, and the phone number only when set", async () => {
    web = await startWeb(fakeShell());
    const html = await (await fetch(`${web.base}/`)).text();
    expect(html).toMatch(/game played with AI characters/);
    expect(html).toMatch(/transcribed/);
    expect(html).toContain('data-calling="off"');
    expect(html).not.toContain("tel:");
    await web.close();
    web = await startWeb(fakeShell(), { env: { ...VOICE_ENV, SPHINX_PHONE_NUMBER: "+1 555 010 0199" } });
    const withPhone = await (await fetch(`${web.base}/`)).text();
    expect(withPhone).toContain('href="tel:+15550100199"');
    expect(withPhone).toContain('data-calling="on"');
  });

  it("serves the client bundle when built and 404s when not; unknown paths fall through", async () => {
    web = await startWeb(fakeShell());
    expect((await fetch(`${web.base}/static/call.js`)).status).toBe(404);
    expect(await (await fetch(`${web.base}/nope`)).text()).toBe("fallthrough");
    await web.close();
    const dir = mkdtempSync(join(tmpdir(), "sphinx-web-"));
    try {
      writeFileSync(join(dir, "call.js"), "console.log(1)");
      web = await startWeb(fakeShell(), { publicDir: dir });
      const res = await fetch(`${web.base}/static/call.js`);
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toMatch(/javascript/);
      expect(await res.text()).toBe("console.log(1)");
      expect((await fetch(`${web.base}/static/other.js`)).status).toBe(404);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("rejects a body over 64 KB", async () => {
    web = await startWeb(fakeShell());
    const res = await postJson(web.base, "/api/claim", { code: "1", handle: "x".repeat(70 * 1024) });
    expect(res.status).toBe(413);
  });
});
