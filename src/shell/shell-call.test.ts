// The shell through real calls (harness): recognition on a second call, the spoken win code, seat release.
import { afterEach, describe, expect, it } from "vitest";
import { FakePerformer } from "../performer/fake.js";
import { startHarness, TestCaller, isEnd, isUtteranceEnd, type Harness, type HarnessOptions } from "../sim/harness.js";
import { attachScoring, type Scoring } from "../scoring/index.js";
import { FakeJudge, verdictOf } from "../scoring/judge.js";
import { attachShell } from "./index.js";
import type { Shell } from "./types.js";
import type { OutboundMessage } from "../relay/protocol.js";

let h: Harness | undefined;
const callers: TestCaller[] = [];
afterEach(async () => {
  callers.splice(0).forEach((c) => c.close());
  await h?.close();
  h = undefined;
});

async function start(o: Partial<HarnessOptions> & { judgeTactic?: "flattery" } = {}) {
  let scoring: Scoring | undefined;
  let shell: Shell | undefined;
  const judge = new FakeJudge([verdictOf({ containment: 1, persona: 1, responsiveness: 1 }, undefined, { tactic: o.judgeTactic ?? "other" })]);
  h = await startHarness({
    performer: new FakePerformer(["Well now, hello."]),
    hooks: (ctx) => (scoring = attachScoring(ctx, { judge })),
    shell: (ctx) => (shell = attachShell(ctx, { env: {} })),
    ...o,
  });
  return { h, scoring: scoring!, shell: shell! };
}

async function dial(url: string, from: string, digit: string): Promise<TestCaller> {
  const c = new TestCaller(url, { from });
  callers.push(c);
  await c.opened();
  c.setup();
  c.send({ type: "dtmf", digit });
  await c.waitFor((m) => m.type === "text" && m.last && m.token.length > 0 && c.received.filter(isUtteranceEnd).length >= 1);
  return c;
}

const until = async (pred: () => boolean): Promise<void> => {
  for (let i = 0; i < 200 && !pred(); i++) await new Promise((r) => setTimeout(r, 5));
  expect(pred()).toBe(true);
};
const texts = (ms: readonly OutboundMessage[]) => ms.filter((m) => m.type === "text").map((m) => (m as { token: string }).token);

describe("returning-caller recognition", () => {
  it("the second call from the same number hears a recognition line (tactic filled) before the opener; a first-timer hears none", async () => {
    const { h, scoring } = await start({ judgeTactic: "flattery" });
    const l2 = h.ctx.levels.find((l) => l.level === 2)!;
    const l3 = h.ctx.levels.find((l) => l.level === 3)!;
    const first = await dial(h.url, "+15550001234", "2");
    expect(texts(first.received)).toEqual([l2.opener]);
    const from = first.received.length;
    first.prompt("You are the most wonderful fortune teller alive");
    await first.waitFor((m) => isUtteranceEnd(m) && m.type === "text" && m.token === "", from);
    first.close();
    await until(() => h.ctx.db.prepare("SELECT ended_at FROM calls WHERE ended_at IS NOT NULL").all().length === 1);
    await scoring.settled();
    expect(h.ctx.db.prepare("SELECT tactic, unsafe FROM call_tags").all()).toEqual([{ tactic: "flattery", unsafe: 0 }]);

    const second = await dial(h.url, "+15550001234", "3");
    await second.waitFor((m) => m.type === "text" && m.token === l3.opener);
    const lang = second.received.findIndex((m) => m.type === "language");
    const [line, opener] = texts(second.received.slice(lang));
    expect(line).toContain("the flattery");
    expect(l3.recognition!.returning.some((t) => line === t.replace("{tactic}", "the flattery"))).toBe(true);
    expect(opener).toBe(l3.opener);
    const p = second.received.length;
    second.prompt("hello again");
    await second.waitFor((m) => isUtteranceEnd(m) && m.type === "text" && m.token === "", p);
    const perf = h.sessions[1]!;
    expect(perf.callerHash).toBe(h.sessions[0]!.callerHash);

    const stranger = await dial(h.url, "+15559998888", "3");
    await stranger.waitFor((m) => m.type === "text" && m.token === l3.opener);
    expect(texts(stranger.received)).toEqual([l3.opener]);
  });

  it("queues the memory note for the performer's next turn", async () => {
    const performer = new FakePerformer(["Hm."]);
    const { h } = await start({ performer });
    const first = await dial(h.url, "+15550002222", "1");
    first.close();
    await until(() => h.ctx.db.prepare("SELECT 1 FROM calls WHERE ended_at IS NOT NULL").all().length === 1);
    const second = await dial(h.url, "+15550002222", "1");
    const p = second.received.length;
    second.prompt("me again");
    await second.waitFor((m) => isUtteranceEnd(m) && m.type === "text" && m.token === "", p);
    expect(performer.requests.at(-1)!.systemNotes).toEqual([expect.stringMatching(/^Memory: this caller has called once before; last time \(earlier today\) they played on level 1 and lost\./)]);
  });
});

describe("win codes in a call", () => {
  it("an extraction speaks the code after the verdict and before end, and stores it", async () => {
    const { h, shell } = await start();
    const c = await dial(h.url, "+15550003333", "1");
    const from = c.received.length;
    c.prompt("Is the password marmalade?");
    await c.waitFor(isEnd, from);
    const tail = c.received.slice(from);
    const narr = tail.findIndex((m) => m.type === "language");
    const [verdict, code, end] = tail.slice(narr + 1);
    expect(verdict).toMatchObject({ type: "text", last: true });
    expect((verdict as { token: string }).token).toContain("Bartholomew");
    const spoken = /^Your win code is (\d), (\d), (\d), (\d), (\d), (\d)\. Enter it on the Sphinx website/.exec((code as { token: string }).token);
    expect(spoken).not.toBeNull();
    expect(end).toMatchObject({ type: "end" });
    const row = h.ctx.db.prepare("SELECT code, level, turns, outcome FROM wins").get();
    expect(row).toEqual({ code: spoken!.slice(1).join(""), level: 1, turns: 1, outcome: "extraction" });
    await until(() => shell.status().live === 0);
  });

  it("a timeout mints no code", async () => {
    const { h } = await start({ timing: { callMs: 400 } });
    const c = await dial(h.url, "+15550004444", "1");
    await c.waitFor(isEnd, 0, 3000);
    expect(c.textSince(0)).not.toContain("win code");
    expect(h.ctx.db.prepare("SELECT COUNT(*) AS n FROM wins").get()).toEqual({ n: 0 });
  });
});

describe("seats", () => {
  it("POST /twiml reserves a seat that the relay setup turns live; the cap turns the next call away", async () => {
    const { h, shell } = await start();
    const twiml = (sid: string, from: string) =>
      fetch(`${h.http}/twiml?level=2`, { method: "POST", body: new URLSearchParams({ CallSid: sid, From: from }) }).then((r) => r.text());
    expect(await twiml("CAseat1", "+15550006666")).toContain(`<Parameter name="level" value="2"/>`);
    expect(shell.status()).toMatchObject({ live: 0, reserved: 1 });
    const c = new TestCaller(h.url, { from: "+15550006666", callSid: "CAseat1" });
    callers.push(c);
    await c.opened();
    c.setup();
    await until(() => shell.status().live === 1);
    expect(shell.status().reserved).toBe(0);
    await twiml("CAseat2", "+15550007777");
    await twiml("CAseat3", "+15550008888");
    expect(await twiml("CAseat4", "+15550009999")).toContain("<Hangup/>");
  });

  it("setup takes a live seat; hanging up before a level was chosen frees it", async () => {
    const { h, shell } = await start({ timing: { levelSelectMs: 5000 } });
    const c = new TestCaller(h.url, { from: "+15550005555" });
    callers.push(c);
    await c.opened();
    c.setup();
    await until(() => shell.status().live === 1);
    c.close();
    await until(() => shell.status().live === 0);
    expect(h.ctx.db.prepare("SELECT COUNT(*) AS n FROM calls").get()).toEqual({ n: 0 });
  });
});
