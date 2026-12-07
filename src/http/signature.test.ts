import { afterEach, describe, expect, it } from "vitest";
import twilio from "twilio";
import type { AddressInfo } from "node:net";
import WebSocket from "ws";
import { checkSignature, relayUrls } from "./signature.js";
import { createSphinxServer } from "./server.js";
import { connectTwiml, hangupTwiml } from "./twiml.js";
import { loadConfig, loadLevels } from "../config.js";
import { openDb } from "../store/db.js";
import { attachScoring } from "../scoring/index.js";
import { FakePerformer } from "../performer/fake.js";
import { NARRATOR_DISCLOSURE } from "../relay/narrator.js";
import type { AppContext } from "../context.js";

const TOKEN = "test-auth-token";
const HOST = "sphinx.example.test";
const enforce = { signatureMode: "enforce" as const, twilioAuthToken: TOKEN };
const sign = (url: string, params: Record<string, string> = {}) => twilio.getExpectedTwilioSignature(TOKEN, url, params);

describe("checkSignature", () => {
  it("accepts the wss:// form of the relay URL", () => {
    const r = checkSignature(enforce, sign(`wss://${HOST}/relay`), relayUrls(HOST, "/relay"), {});
    expect(r).toMatchObject({ ok: true, matched: `wss://${HOST}/relay` });
  });
  it("accepts the https:// form of the relay URL", () => {
    const r = checkSignature(enforce, sign(`https://${HOST}/relay`), relayUrls(HOST, "/relay"), {});
    expect(r).toMatchObject({ ok: true, matched: `https://${HOST}/relay` });
  });
  it("rejects a wrong signature, a missing one, and a missing auth token", () => {
    expect(checkSignature(enforce, sign(`wss://evil.test/relay`), relayUrls(HOST, "/relay"), {}).ok).toBe(false);
    expect(checkSignature(enforce, undefined, relayUrls(HOST, "/relay"), {}).ok).toBe(false);
    expect(checkSignature({ signatureMode: "enforce" }, sign(`wss://${HOST}/relay`), relayUrls(HOST, "/relay"), {}).ok).toBe(false);
  });
  it("is bypassed only by SIGNATURE_MODE=off", () => {
    expect(checkSignature({ signatureMode: "off" }, undefined, [], {}).ok).toBe(true);
  });
});

describe("TwiML", () => {
  it("connects ConversationRelay with the disclosure and no hints", () => {
    const x = connectTwiml(HOST);
    expect(x).toContain(`<Connect action="https://${HOST}/connect-action">`);
    expect(x).toContain(`url="wss://${HOST}/relay"`);
    expect(x).toContain(`welcomeGreeting="${NARRATOR_DISCLOSURE}"`);
    expect(x).toContain(`dtmfDetection="true"`);
    expect(x).toContain(`interruptible="any"`);
    expect(x).toMatch(/ttsProvider="Google" voice="en-US-Chirp3-HD-Aoede"/);
    expect(x).not.toMatch(/hints=/i);
    expect(x).not.toContain("<Parameter");
  });
  it("passes ?level=N as a Parameter", () => {
    expect(connectTwiml(HOST, 3)).toContain(`<Parameter name="level" value="3"/></ConversationRelay>`);
  });
  it("hangs up on the connect action", () => {
    expect(hangupTwiml()).toContain("<Response><Hangup/></Response>");
  });
});

describe("server signature enforcement", () => {
  let close: () => Promise<void> = async () => {};
  afterEach(() => close());

  async function start(): Promise<string> {
    const ctx: AppContext = {
      config: { ...loadConfig({ CALLER_HASH_SALT: "s", PUBLIC_HOST: HOST, TWILIO_AUTH_TOKEN: TOKEN }) },
      db: openDb(":memory:"),
      levels: loadLevels("config"),
      secrets: { words: ["marmalade"], riddles: [] },
    };
    const server = createSphinxServer({ ctx, hooks: attachScoring(ctx), performer: new FakePerformer(["hi"]) });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    close = () => new Promise((r) => (server.closeAllConnections(), server.close(() => r())));
    return `127.0.0.1:${(server.address() as AddressInfo).port}`;
  }

  const form = { CallSid: "CA123", From: "+15550000000", To: "+15551112222" };
  const post = (addr: string, path: string, sig: string) =>
    fetch(`http://${addr}${path}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", "x-twilio-signature": sig },
      body: new URLSearchParams(form).toString(),
    });

  it("POST /twiml accepts a valid form signature and rejects a bad one", async () => {
    const addr = await start();
    const ok = await post(addr, "/twiml?level=2", sign(`https://${HOST}/twiml?level=2`, form));
    expect(ok.status).toBe(200);
    expect(await ok.text()).toContain(`<Parameter name="level" value="2"/>`);
    const bad = await post(addr, "/twiml?level=2", sign(`https://${HOST}/twiml?level=2`, { ...form, From: "+1999" }));
    expect(bad.status).toBe(403);
  });

  it("serves /healthz and 404s unknown routes", async () => {
    const addr = await start();
    expect((await fetch(`http://${addr}/healthz`)).status).toBe(200);
    expect((await fetch(`http://${addr}/nope`)).status).toBe(404);
  });

  it("WS upgrade on /relay needs a valid signature", async () => {
    const addr = await start();
    const attempt = (sig: string) =>
      new Promise<string>((resolve) => {
        const ws = new WebSocket(`ws://${addr}/relay`, { headers: { "x-twilio-signature": sig } });
        ws.on("open", () => (ws.close(), resolve("open")));
        ws.on("unexpected-response", (_req, res) => resolve(String(res.statusCode)));
        ws.on("error", () => resolve("error"));
      });
    expect(await attempt(sign(`wss://${HOST}/relay`))).toBe("open");
    expect(await attempt(sign(`https://${HOST}/relay`))).toBe("open");
    expect(await attempt("bogus")).toBe("403");
  });
});
