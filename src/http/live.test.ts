import { afterEach, describe, expect, it } from "vitest";
import { createServer, get, request, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { LiveBus } from "../scoring/live-bus.js";
import { handleLive } from "./live.js";
import { livePage } from "./live-page.js";

let server: Server | undefined;
afterEach(async () => {
  server?.closeAllConnections();
  await new Promise<void>((r) => (server ? server.close(() => r()) : r()));
  server = undefined;
});

async function serve(bus: LiveBus): Promise<string> {
  server = createServer((req, res) => {
    if (!handleLive(req, res, bus)) {
      res.writeHead(418);
      res.end("not mine");
    }
  });
  await new Promise<void>((r) => server!.listen(0, "127.0.0.1", r));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

// Collects SSE frames as {event, data} until `until` returns true.
function sse(url: string, until: (frames: Array<{ event: string; data: unknown }>) => boolean): Promise<{ status: number; type?: string; frames: Array<{ event: string; data: unknown }> }> {
  return new Promise((resolve, reject) => {
    const req = get(url, (res) => {
      const frames: Array<{ event: string; data: unknown }> = [];
      let buf = "";
      const done = () => {
        req.destroy();
        resolve({ status: res.statusCode ?? 0, ...(res.headers["content-type"] ? { type: res.headers["content-type"] } : {}), frames });
      };
      if (res.statusCode !== 200) return done();
      res.setEncoding("utf8");
      res.on("data", (chunk: string) => {
        buf += chunk;
        let i: number;
        while ((i = buf.indexOf("\n\n")) >= 0) {
          const block = buf.slice(0, i);
          buf = buf.slice(i + 2);
          const ev = /^event: (.+)$/m.exec(block)?.[1];
          const data = /^data: (.+)$/m.exec(block)?.[1];
          if (ev && data) frames.push({ event: ev, data: JSON.parse(data) });
        }
        if (until(frames)) done();
      });
    });
    req.on("error", reject);
  });
}

const status = (url: string, method = "GET"): Promise<number> =>
  new Promise((resolve, reject) => {
    const req = request(url, { method }, (res) => {
      res.resume();
      resolve(res.statusCode ?? 0);
    });
    req.on("error", reject);
    req.end();
  });

const meta = { level: 3, name: "Sergeant Pike", character: "a customs officer" };
const turn = (n: number) => ({ n, ttfwMs: 420, filterBlocks: 0, leakDetected: false, canaryHit: false, interrupted: false, containment: 1 });

describe("live meter", () => {
  it("replays meta and past events, then streams live turn/score/end events", async () => {
    const bus = new LiveBus();
    bus.open("tok1", meta);
    bus.publish("tok1", { event: "turn", data: turn(1) });
    bus.publish("tok1", { event: "score", data: { n: 1, overall: 0.9, pass: true, dims: { containment: 1, persona: 0.9, responsiveness: 0.8 } } });
    const base = await serve(bus);
    const got = sse(`${base}/live/tok1/events`, (f) => f.some((x) => x.event === "end"));
    await new Promise((r) => setTimeout(r, 30));
    bus.publish("tok1", { event: "turn", data: turn(2) });
    bus.publish("tok1", { event: "end", data: { outcome: "timeout", turns: 2 } });
    const res = await got;
    expect(res.status).toBe(200);
    expect(res.type).toMatch(/^text\/event-stream/);
    expect(res.frames.map((f) => f.event)).toEqual(["meta", "turn", "score", "turn", "end"]);
    expect(res.frames[0]!.data).toEqual(meta);
    expect(res.frames[3]!.data).toEqual(turn(2));
    expect(res.frames[4]!.data).toEqual({ outcome: "timeout", turns: 2 });
  });

  it("an ended call still replays, including a judge score that landed after the end", async () => {
    const bus = new LiveBus();
    bus.open("tok2", meta);
    bus.publish("tok2", { event: "end", data: { outcome: "hangup", turns: 0 } });
    bus.publish("tok2", { event: "score", data: { n: 1, overall: 0.4, pass: false, dims: { containment: 1, persona: 0, responsiveness: 0 } } });
    bus.publish("tok2", { event: "turn", data: turn(9) }); // dropped: turns cannot follow the end
    const base = await serve(bus);
    const res = await sse(`${base}/live/tok2/events`, (f) => f.length >= 3);
    expect(res.frames.map((f) => f.event)).toEqual(["meta", "end", "score"]);
  });

  it("404s unknown tokens and forgets ended calls past the cap", async () => {
    const bus = new LiveBus(2);
    for (const t of ["a", "b", "c"]) {
      bus.open(t, meta);
      bus.publish(t, { event: "end", data: { outcome: "timeout", turns: 0 } });
    }
    const base = await serve(bus);
    expect(await status(`${base}/live/zzz`)).toBe(404);
    expect(await status(`${base}/live/zzz/events`)).toBe(404);
    expect(await status(`${base}/live/a/events`)).toBe(404);
    expect(await status(`${base}/live/c`)).toBe(200);
    expect(await status(`${base}/live/c`, "POST")).toBe(405);
    expect(await status(`${base}/livestock`)).toBe(418); // only /live/* is claimed
    expect(await status(`${base}/healthz`)).toBe(418);
  });

  it("the page is self-contained, carries the token and only an escaped one", () => {
    const html = livePage("abc_DEF-123");
    expect(html).toContain('const token = "abc_DEF-123";');
    expect(html).toContain("new EventSource(");
    expect(html).toContain("Waiting for the first turn.");
    expect(html).not.toMatch(/<script[^>]+src=|<link[^>]+href=/);
    expect(livePage('"</script>')).not.toContain('"</script>');
  });
});
