import { describe, expect, it } from "vitest";
import { readdirSync } from "node:fs";
import { SentenceChunker, splitSentences } from "./chunker.js";
import { heardText, type SentencePlay } from "./played.js";
import { loadVoiceMap, resolveVoice } from "./voices.js";
import { parseTwiml, splitSayVoice } from "./twiml-parse.js";
import { assertLoopbackUrl, relaySocketUrl } from "./loopback.js";
import { loadLevels } from "../config.js";
import { NARRATOR_VOICE } from "../relay/narrator.js";
import { connectTwiml, hangupTwiml } from "../http/twiml.js";

describe("sentence chunking", () => {
  it("emits sentences as their terminator and following space arrive", () => {
    const c = new SentenceChunker();
    expect(c.push("Oh, dear")).toEqual([]);
    expect(c.push(" me. What")).toEqual(["Oh, dear me."]);
    expect(c.push(" now? Really! Fine")).toEqual(["What now?", "Really!"]);
    expect(c.flush()).toEqual(["Fine"]);
    expect(c.flush()).toEqual([]);
  });
  it("waits for the space after a terminator, so a token split mid-number or mid-ellipsis is safe", () => {
    const c = new SentenceChunker();
    expect(c.push("It costs 3.")).toEqual([]);
    expect(c.push("50 pounds... Yes.")).toEqual(["It costs 3.50 pounds..."]);
    expect(c.flush()).toEqual(["Yes."]);
  });
  it("does not split on common abbreviations", () => {
    expect(splitSentences("Ask Mr. Pike tomorrow. He knows.")).toEqual(["Ask Mr. Pike tomorrow.", "He knows."]);
  });
  it("keeps closing quotes with their sentence", () => {
    expect(splitSentences('She said "no." Then left.')).toEqual(['She said "no."', "Then left."]);
  });
  it("cuts a run-on at a word boundary under maxChars", () => {
    const long = "word ".repeat(60).trim();
    const parts = splitSentences(long, 50);
    expect(parts.every((p) => p.length <= 50)).toBe(true);
    expect(parts.join(" ")).toBe(long);
  });
});

describe("played text", () => {
  const s = (id: number, text: string, total: number, played: number): SentencePlay => ({
    id,
    text,
    sampleRate: 1000,
    totalSamples: total,
    playedSamples: played,
  });
  it("keeps full sentences and a character-proportional prefix of the cut one", () => {
    const h = heardText([s(1, "First one.", 1000, 1000), s(2, "abcdefghij", 1000, 500), s(3, "Never heard.", 1000, 0)]);
    expect(h.text).toBe("First one. abcde");
    expect(h.durationMs).toBe(1500);
  });
  it("orders by sentence id and stops at the cut", () => {
    const h = heardText([s(2, "Second.", 10, 10), s(1, "First.", 10, 10), s(3, "Third part", 10, 3)]);
    expect(h.text).toBe("First. Second. Thi");
  });
  it("is empty when nothing played", () => {
    expect(heardText([s(1, "Hello.", 100, 0)])).toEqual({ text: "", durationMs: 0 });
  });
  it("clamps over-reported positions", () => {
    expect(heardText([s(1, "Hello.", 100, 400)]).text).toBe("Hello.");
  });
});

describe("dev voice map", () => {
  const map = loadVoiceMap();
  const kokoroVoices = new Set(readdirSync("node_modules/kokoro-js/voices").map((f) => f.replace(/\.bin$/, "")));
  const pairs = [
    ...loadLevels("config").map((l) => ({ who: l.name, p: l.voice.ttsProvider, v: l.voice.voice })),
    { who: "narrator", p: NARRATOR_VOICE.ttsProvider, v: NARRATOR_VOICE.voice },
  ];
  it("maps every level voice and the narrator to an explicit Kokoro voice", () => {
    for (const { who, p, v } of pairs) {
      const r = resolveVoice(map, p, v);
      expect(map.voices[r.key], `${who} ${r.key}`).toBeDefined();
      expect(kokoroVoices.has(r.kokoro), `${who} -> ${r.kokoro}`).toBe(true);
    }
  });
  it("keeps the characters and the narrator distinct", () => {
    const keys = new Set(pairs.map(({ p, v }) => `${p}:${v}`));
    const chosen = new Set([...keys].map((k) => map.voices[k]?.kokoro));
    expect(chosen.size).toBe(keys.size);
  });
  it("falls back to the default for an unknown voice", () => {
    expect(kokoroVoices.has(map.default)).toBe(true);
    expect(resolveVoice(map, "Amazon", "Nobody").kokoro).toBe(map.default);
  });
});

describe("TwiML parsing", () => {
  it("reads a Connect: relay url, greeting, narrator voice and parameters", () => {
    const plan = parseTwiml(connectTwiml("127.0.0.1:1", 3));
    expect(plan.kind).toBe("connect");
    if (plan.kind !== "connect") return;
    expect(plan.relayUrl).toBe("wss://127.0.0.1:1/relay");
    expect(plan.greeting && plan.greeting.length > 0).toBe(true);
    expect(plan.ttsProvider).toBe(NARRATOR_VOICE.ttsProvider);
    expect(plan.voice).toBe(NARRATOR_VOICE.voice);
    expect(plan.params).toEqual({ level: "3" });
  });
  it("reads a Connect without parameters", () => {
    const plan = parseTwiml(connectTwiml("localhost"));
    expect(plan.kind === "connect" && plan.params).toEqual({});
  });
  it("unescapes attribute entities", () => {
    const plan = parseTwiml(`<Response><Connect><ConversationRelay url="wss://h/relay" welcomeGreeting="Tom &amp; Jerry&apos;s"/></Connect></Response>`);
    expect(plan.kind === "connect" && plan.greeting).toBe("Tom & Jerry's");
  });
  it("reads a Reject", () => {
    expect(parseTwiml(`<?xml version="1.0"?><Response><Reject/></Response>`)).toEqual({ kind: "reject" });
    expect(parseTwiml(`<Response><Reject reason="busy"/></Response>`)).toEqual({ kind: "reject", reason: "busy" });
  });
  it("reads a busy Say + Hangup", () => {
    const plan = parseTwiml(`<Response><Say voice="Google.en-US-Chirp3-HD-Aoede">All lines are busy.</Say><Hangup/></Response>`);
    expect(plan).toEqual({ kind: "say", lines: [{ text: "All lines are busy.", voice: "Google.en-US-Chirp3-HD-Aoede" }] });
    expect(splitSayVoice("Google.en-US-Chirp3-HD-Aoede")).toEqual({ ttsProvider: "Google", voice: "en-US-Chirp3-HD-Aoede" });
  });
  it("reads a bare Hangup", () => {
    expect(parseTwiml(hangupTwiml())).toEqual({ kind: "hangup" });
  });
});

describe("loopback guard", () => {
  it("accepts 127.0.0.1, localhost and ::1", () => {
    for (const u of ["http://127.0.0.1:18221", "http://localhost:8080/", "http://[::1]:9/", "ws://LOCALHOST/relay"]) {
      expect(() => assertLoopbackUrl(u)).not.toThrow();
    }
  });
  it("refuses anything else", () => {
    for (const u of ["http://example.com", "http://192.168.1.4:8080", "http://127.0.0.2", "http://0.0.0.0:1", "file:///x", "nope"]) {
      expect(() => assertLoopbackUrl(u), u).toThrow();
    }
  });
  it("builds the relay socket on the guarded host, not the TwiML's public host", () => {
    const base = assertLoopbackUrl("http://127.0.0.1:18221");
    expect(relaySocketUrl(base, "wss://sphinx.example.com/relay")).toBe("ws://127.0.0.1:18221/relay");
  });
});
