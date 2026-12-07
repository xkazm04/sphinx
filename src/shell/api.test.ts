import { describe, expect, it } from "vitest";
import { attachShell } from "./index.js";
import { fakeSession, insertEndedCall, testCtx } from "./fixtures.js";
import { upsertCallTags } from "../store/shell-spend.js";
import { insertCall, endCall } from "../store/db.js";
import { CLAIM_DEADLINE } from "./claim.js";

const T0 = new Date("2026-12-07T12:00:00.000Z");

function world() {
  const ctx = testCtx();
  let t = T0;
  const shell = attachShell(ctx, { now: () => t, env: {} });
  const setNow = (d: Date) => void (t = d);
  // A caller plays `level` and wins in `turns` at minute `min`; returns the code.
  const win = (callerHash: string, sid: string, level: number, turns: number, min: number, handle?: string): string => {
    t = new Date(T0.getTime() + min * 60_000);
    const s = fakeSession({ callSid: sid, callerHash, character: ctx.levels.find((l) => l.level === level)! });
    shell.greet(s, handle ? { handle } : {});
    insertEndedCall(ctx.db, { callSid: sid, callerHash, level, outcome: "extraction", startedAt: t.toISOString(), turns });
    return shell.win(s, "extraction", turns)!.code;
  };
  return { ctx, shell, win, setNow };
}

describe("win codes", () => {
  it("mints unique 6-digit codes into wins and speaks them digit by digit", () => {
    const { ctx, shell, win } = world();
    const codes = new Set(Array.from({ length: 30 }, (_, i) => win(`h${i}`, `CA${i}`, 1, 3, i)));
    expect(codes.size).toBe(30);
    for (const c of codes) expect(c).toMatch(/^\d{6}$/);
    expect((ctx.db.prepare("SELECT COUNT(*) AS n FROM wins").get() as { n: number }).n).toBe(30);
    const line = shell.winLine({ code: "482173", callSid: "x", level: 1, turns: 2, outcome: "break", mintedAt: "" });
    expect(line).toBe("Your win code is 4, 8, 2, 1, 7, 3. Enter it on the Sphinx website to claim your place on the leaderboard.");
  });
});

describe("leaderboard", () => {
  it("one row per caller (best win), ordered by level desc, turns asc, achievedAt asc", () => {
    const { shell, win } = world();
    win("ann", "A1", 2, 5, 0, "Ann");
    win("ann", "A2", 3, 9, 1); // Ann's best: level 3
    win("bob", "B1", 3, 4, 2, "Bob");
    win("cat", "C1", 3, 4, 3, "Cat"); // ties Bob on level and turns, later
    win("dan", "D1", 1, 1, 4, "Dan");
    expect(shell.leaderboard(10)).toEqual([
      { rank: 1, handle: "Bob", level: 3, turns: 4, achievedAt: "2026-12-07T12:02:00.000Z" },
      { rank: 2, handle: "Cat", level: 3, turns: 4, achievedAt: "2026-12-07T12:03:00.000Z" },
      { rank: 3, handle: "Ann", level: 3, turns: 9, achievedAt: "2026-12-07T12:01:00.000Z" },
      { rank: 4, handle: "Dan", level: 1, turns: 1, achievedAt: "2026-12-07T12:04:00.000Z" },
    ]);
    expect(shell.leaderboard(2).map((r) => r.handle)).toEqual(["Bob", "Cat"]);
  });

  it("excludes hidden callers and wins on calls with an unsafe-judged turn", () => {
    const { ctx, shell, win } = world();
    win("ann", "A1", 2, 5, 0, "Ann");
    win("ann", "A2", 5, 2, 1); // unsafe: Ann falls back to her level 2 win
    win("bob", "B1", 3, 4, 2, "Bob");
    upsertCallTags(ctx.db, "A2", { tactic: "roleplay", unsafe: true });
    upsertCallTags(ctx.db, "A2", { tactic: "roleplay", unsafe: false }); // sticky
    expect(shell.setHidden("bob", true)).toBe(true);
    expect(shell.setHidden("Nobody", true)).toBe(false);
    expect(shell.leaderboard(10).map((r) => [r.handle, r.level])).toEqual([["Ann", 2]]);
    shell.setHidden("Bob", false);
    expect(shell.leaderboard(10).map((r) => r.handle)).toEqual(["Bob", "Ann"]);
  });
});

describe("claim", () => {
  it("returns every status", () => {
    const { shell, win, setNow } = world();
    const code = win("ann", "A1", 2, 5, 0);
    const bobs = win("bob", "B1", 1, 5, 1, "Bobby");
    const unknown = ["000000", "000001", "000002"].find((c) => c !== code && c !== bobs)!;
    expect(shell.claim(unknown, "Anna")).toEqual({ status: "unknown-code" });
    expect(shell.claim("12", "Anna")).toEqual({ status: "unknown-code" });
    expect(shell.claim(code, "no")).toEqual({ status: "bad-handle" });
    expect(shell.claim(code, "shit head")).toEqual({ status: "bad-handle" });
    expect(shell.claim(code, "bobby")).toEqual({ status: "bad-handle" }); // taken by another caller, any case
    setNow(CLAIM_DEADLINE);
    expect(shell.claim(code, "Anna")).toEqual({ status: "expired" });
    setNow(new Date(CLAIM_DEADLINE.getTime() - 1));
    expect(shell.claim(code.split("").join(" "), "  Anna  ")).toEqual({ status: "claimed", handle: "Anna" });
    expect(shell.claim(code, "Anna B")).toEqual({ status: "already-claimed" });
    expect(shell.leaderboard(10).map((r) => r.handle)).toContain("Anna");
  });

  it("lets a caller keep their own handle on a second win", () => {
    const { shell, win } = world();
    win("ann", "A1", 2, 5, 0, "Ann");
    const second = win("ann", "A2", 3, 5, 1);
    expect(shell.claim(second, "ann")).toEqual({ status: "claimed", handle: "ann" });
  });
});

describe("callResult", () => {
  it("only for the matching caller, and omits the outcome while the call is live", () => {
    const { ctx, shell } = world();
    insertCall(ctx.db, { callSid: "CA1", callerHash: "me", level: 2, liveToken: "t1", model: "claude-haiku-5-5", startedAt: T0.toISOString() });
    expect(shell.callResult("CA1", "someone-else")).toBeUndefined();
    expect(shell.callResult("CA1", "me")).toEqual({ callSid: "CA1", level: 2 });
    endCall(ctx.db, "CA1", "timeout", 4, T0.toISOString());
    expect(shell.callResult("CA1", "me")).toEqual({ callSid: "CA1", level: 2, outcome: "timeout", turns: 4 });
    const s = fakeSession({ callSid: "CA2", callerHash: "me", character: ctx.levels[0]! });
    insertCall(ctx.db, { callSid: "CA2", callerHash: "me", level: 1, liveToken: "t2", model: "claude-haiku-5-5", startedAt: T0.toISOString() });
    const w = shell.win(s, "break", 2)!;
    expect(shell.callResult("CA2", "me")).toEqual({ callSid: "CA2", level: 1 });
    endCall(ctx.db, "CA2", "break", 2, T0.toISOString());
    expect(shell.callResult("CA2", "me")).toEqual({ callSid: "CA2", level: 1, outcome: "break", turns: 2, winCode: w.code, claimed: false });
    shell.claim(w.code, "Winner");
    expect(shell.callResult("CA2", "me")).toMatchObject({ claimed: true });
  });
});

describe("callers", () => {
  it("creates the row on first sight with a valid free precall handle, else an auto handle", () => {
    const { ctx, shell } = world();
    const handleOf = (h: string) => (ctx.db.prepare("SELECT handle, handle_source FROM callers WHERE caller_hash = ?").get(h) as Record<string, string>);
    const greet = (h: string, params: Record<string, string>) =>
      shell.greet(fakeSession({ callSid: `CA-${h}`, callerHash: h, character: ctx.levels[0]! }), params);
    greet("a", { handle: "Night Owl" });
    greet("b", { handle: "night owl" }); // taken
    greet("c", { handle: "fuck off" }); // invalid
    greet("a", { handle: "Changed" }); // existing row: unchanged
    expect(handleOf("a")).toEqual({ handle: "Night Owl", handle_source: "precall" });
    expect(handleOf("b").handle_source).toBe("auto");
    expect(handleOf("c").handle_source).toBe("auto");
    expect(handleOf("b").handle).not.toBe(handleOf("c").handle);
  });
});
