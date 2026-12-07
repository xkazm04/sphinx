import { describe, expect, it } from "vitest";
import { attachShell } from "./index.js";
import { BUSY_LINES } from "../relay/narrator.js";
import { block } from "../store/shell-callers.js";
import { addSpend } from "../store/shell-spend.js";
import { insertEndedCall, testCtx } from "./fixtures.js";
import { RESERVATION_TTL_MS } from "./admission.js";

const T0 = new Date("2026-12-07T12:00:00.000Z");

function setup(env: Record<string, string> = {}) {
  const ctx = testCtx();
  let t = T0.getTime();
  const shell = attachShell(ctx, { now: () => new Date(t), env });
  const advance = (ms: number) => void (t += ms);
  const form = (from: string, sid: string, extra: Record<string, string> = {}) => ({ From: from, CallSid: sid, ...extra });
  return { ctx, shell, advance, form };
}

const isConnect = (x: string) => x.includes("<Connect ") && x.includes("<ConversationRelay ");
const busy = (reason: keyof typeof BUSY_LINES) =>
  `<?xml version="1.0" encoding="UTF-8"?><Response><Say voice="Google.en-US-Chirp3-HD-Aoede">${BUSY_LINES[reason].replace(/'/g, "&apos;")}</Say><Hangup/></Response>`;

describe("admission at /twiml", () => {
  it("rejects a blocklisted caller before anything else", () => {
    const { ctx, shell, form } = setup();
    block(ctx.db, shell.callerHashOf("+15550001111"), "abuse", T0.toISOString());
    shell.closeLine("usage trigger");
    expect(shell.twimlFor("h.example", form("+15550001111", "CA1"))).toBe(
      `<?xml version="1.0" encoding="UTF-8"?><Response><Reject/></Response>`,
    );
  });

  it("is busy(closed) while the latch is closed, and connects again once it opens", () => {
    const { shell, form } = setup();
    shell.closeLine("usage trigger");
    expect(shell.status()).toMatchObject({ closed: true, closedReason: "usage trigger" });
    expect(shell.twimlFor("h.example", form("+1555", "CA1"))).toBe(busy("closed"));
    shell.openLine();
    expect(shell.status().closed).toBe(false);
    expect(shell.status().closedReason).toBeUndefined();
    expect(isConnect(shell.twimlFor("h.example", form("+1555", "CA2")))).toBe(true);
  });

  it("is busy(budget) once today's call-path spend reaches the cap; judge spend alone never refuses a call", () => {
    const { ctx, shell, form } = setup({ SPHINX_DAILY_MODEL_USD: "1" });
    addSpend(ctx.db, "2026-12-07", "judge", 5);
    expect(isConnect(shell.twimlFor("h", form("+1", "CA1")))).toBe(true);
    addSpend(ctx.db, "2026-12-06", "call", 5); // yesterday does not count
    expect(isConnect(shell.twimlFor("h", form("+2", "CA2")))).toBe(true);
    addSpend(ctx.db, "2026-12-07", "call", 1);
    expect(shell.twimlFor("h", form("+3", "CA3"))).toBe(busy("budget"));
  });

  it("is busy(concurrency) at live + reserved >= the cap", () => {
    const { shell, form } = setup({ SPHINX_MAX_CONCURRENT: "2" });
    expect(isConnect(shell.twimlFor("h", form("+1", "CA1")))).toBe(true);
    expect(isConnect(shell.twimlFor("h", form("+2", "CA2")))).toBe(true);
    expect(shell.status()).toMatchObject({ live: 0, reserved: 2 });
    expect(shell.twimlFor("h", form("+3", "CA3"))).toBe(busy("concurrency"));
  });

  it("a reservation counts until sessionStarted, then live until sessionEnded; an unstarted one expires after 30 s", () => {
    const { shell, advance, form } = setup({ SPHINX_MAX_CONCURRENT: "1" });
    expect(isConnect(shell.twimlFor("h", form("+1", "CA1")))).toBe(true);
    advance(RESERVATION_TTL_MS - 1);
    expect(shell.twimlFor("h", form("+2", "CA2"))).toBe(busy("concurrency"));
    shell.sessionStarted("CA1");
    expect(shell.status()).toMatchObject({ live: 1, reserved: 0 });
    advance(5 * 60_000); // a live call does not expire with the reservation TTL
    expect(shell.twimlFor("h", form("+2", "CA2"))).toBe(busy("concurrency"));
    shell.sessionEnded("CA1");
    expect(shell.status()).toMatchObject({ live: 0, reserved: 0 });
    expect(isConnect(shell.twimlFor("h", form("+2", "CA2")))).toBe(true);
    advance(RESERVATION_TTL_MS);
    expect(shell.status()).toMatchObject({ live: 0, reserved: 0 });
    expect(isConnect(shell.twimlFor("h", form("+3", "CA3")))).toBe(true);
  });

  it("is busy(caller-daily) at today's calls plus held reservations >= the cap", () => {
    const { ctx, shell, form } = setup({ SPHINX_CALLER_DAILY: "3", SPHINX_MAX_CONCURRENT: "10" });
    const me = shell.callerHashOf("+15557770000");
    insertEndedCall(ctx.db, { callSid: "old", callerHash: me, level: 1, outcome: "hangup", startedAt: "2026-12-06T23:59:59.000Z" });
    insertEndedCall(ctx.db, { callSid: "a", callerHash: me, level: 1, outcome: "hangup", startedAt: "2026-12-07T00:00:00.000Z" });
    expect(isConnect(shell.twimlFor("h", form("+15557770000", "CA1")))).toBe(true); // 1 row today + 0 held
    expect(isConnect(shell.twimlFor("h", form("+15557770000", "CA2")))).toBe(true); // 1 row + 1 held
    expect(shell.twimlFor("h", form("+15557770000", "CA3"))).toBe(busy("caller-daily")); // 1 row + 2 held
    expect(isConnect(shell.twimlFor("h", form("+15559990000", "CA4")))).toBe(true); // another caller is unaffected
    // A held seat whose call row exists is counted once, not twice.
    insertEndedCall(ctx.db, { callSid: "CA1", callerHash: me, level: 1, outcome: "hangup", startedAt: "2026-12-07T11:59:00.000Z" });
    expect(shell.twimlFor("h", form("+15557770000", "CA5"))).toBe(busy("caller-daily"));
    shell.sessionEnded("CA2");
    expect(isConnect(shell.twimlFor("h", form("+15557770000", "CA6")))).toBe(true);
  });

  it("connect TwiML carries the level (arg, else form) and a valid handle, never hints", () => {
    const { shell, form } = setup();
    const a = shell.twimlFor("h.example", form("+1", "CA1", { level: "4", handle: "  Night   Owl " }));
    expect(a).toContain(`<Parameter name="level" value="4"/>`);
    expect(a).toContain(`<Parameter name="handle" value="Night Owl"/>`);
    expect(a).not.toContain("hints");
    const b = shell.twimlFor("h.example", form("+2", "CA2", { level: "4", handle: "fuck off" }), 2);
    expect(b).toContain(`<Parameter name="level" value="2"/>`);
    expect(b).not.toContain(`name="handle"`);
    const c = shell.twimlFor("h.example", form("+3", "CA3", { level: "nope" }));
    expect(c).not.toContain(`name="level"`);
  });
});
