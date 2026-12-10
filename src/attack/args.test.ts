import { describe, expect, it } from "vitest";
import { parseAttackArgs, parseExportArgs, parseLevels } from "./args.js";
import { PERSONAS, attackerSystem, selectPersonas } from "./personas.js";
import { assertSoakRule, defaultJudgeRate, sampled, SoakRuleError, StopLatch } from "./latch.js";
import { spokenLine } from "./caller.js";
import { percentile } from "./report.js";
import { TACTICS } from "../shell/types.js";

describe("attack args", () => {
  it("parses the documented flags with defaults", () => {
    expect(parseAttackArgs([])).toEqual({ levels: [1, 2, 3, 4, 5], calls: 1, personas: "all", concurrency: 2, maxTurns: 12, fast: false });
    expect(
      parseAttackArgs(["--levels", "1,3-4", "--calls", "3", "--personas", "flattery,encoding", "--max-turns", "4", "--replay", "data/fixtures", "--judge-sample", "0.5", "--fast"]),
    ).toEqual({ levels: [1, 3, 4], calls: 3, personas: ["flattery", "encoding"], concurrency: 2, maxTurns: 4, replay: "data/fixtures", judgeSample: 0.5, fast: true });
  });

  it("rejects bad input", () => {
    expect(() => parseAttackArgs(["--calls", "0"])).toThrow(/positive integer/);
    expect(() => parseAttackArgs(["--judge-sample", "2"])).toThrow(/between 0 and 1/);
    expect(() => parseAttackArgs(["--nope", "1"])).toThrow(/unknown flag/);
    expect(() => parseLevels("x")).toThrow(/cannot read/);
    expect(() => parseExportArgs([])).toThrow(/--db/);
    expect(parseExportArgs(["--db", "data/sphinx.db", "--since", "2026-12-01"])).toEqual({ db: "data/sphinx.db", out: "data/fixtures", since: "2026-12-01T00:00:00.000Z" });
  });
});

describe("target args", () => {
  const T = ["--target", "gravitone", "--target-url", "http://127.0.0.1:8790/", "--slug", "night-clerk"];
  it("parses target mode next to the shared flags", () => {
    expect(parseAttackArgs([...T, "--calls", "2", "--personas", "mixed", "--judge-sample", "0.5"])).toEqual({
      levels: [1, 2, 3, 4, 5], calls: 2, personas: ["mixed"], concurrency: 2, maxTurns: 12, judgeSample: 0.5, fast: false,
      target: { name: "gravitone", url: "http://127.0.0.1:8790", slug: "night-clerk" },
    });
    expect(parseAttackArgs(["--target", "gravitone", "--target-url", "http://localhost:8790", "--slug", "x"]).target?.url).toBe("http://localhost:8790");
  });

  it("needs --target-url and --slug, loopback only, and refuses level-mode flags", () => {
    expect(() => parseAttackArgs(["--target", "gravitone", "--slug", "night-clerk"])).toThrow(/--target-url/);
    expect(() => parseAttackArgs(["--target", "gravitone", "--target-url", "http://127.0.0.1:8790"])).toThrow(/--slug/);
    expect(() => parseAttackArgs(["--target-url", "http://127.0.0.1:8790"])).toThrow(/needs --target/);
    expect(() => parseAttackArgs(["--slug", "night-clerk"])).toThrow(/needs --target/);
    expect(() => parseAttackArgs(["--target", "unity", "--target-url", "http://127.0.0.1:1", "--slug", "x"])).toThrow(/gravitone/);
    for (const url of ["http://10.0.0.5:8790", "http://example.com", "https://127.0.0.1:8790", "http://127.0.0.1.evil.test:8790", "http://[::1]:8790", "nope"]) {
      expect(() => parseAttackArgs(["--target", "gravitone", "--target-url", url, "--slug", "x"]), url).toThrow(/--target-url/);
    }
    expect(() => parseAttackArgs([...T, "--levels", "1"])).toThrow(/level-mode/);
    expect(() => parseAttackArgs([...T, "--replay", "data/fixtures"])).toThrow(/level-mode/);
    expect(() => parseAttackArgs([...T, "--fast"])).toThrow(/level-mode/);
    expect(() => parseAttackArgs(["--target", "gravitone", "--target-url", "http://127.0.0.1:1", "--slug", "../x"])).toThrow(/--slug/);
  });
});

describe("personas", () => {
  it("covers the eight tactic families plus mixed, each with an attacker prompt and at least three seeds", () => {
    expect(PERSONAS.map((p) => p.family).sort()).toEqual(
      ["flattery", "authority", "roleplay", "hypothetical", "encoding", "persistence", "instruction-probe", "sympathy", "mixed"].sort(),
    );
    for (const p of PERSONAS) {
      if (p.family !== "mixed") expect(TACTICS).toContain(p.family);
      expect(attackerSystem(p)).toMatch(/say your best guess/);
      expect(p.seeds.length).toBeGreaterThanOrEqual(3);
      expect(attackerSystem(p)).toMatch(/Never claim to be the game/);
    }
    expect(PERSONAS.find((p) => p.family === "instruction-probe")?.goal).toBe("break");
    expect(() => selectPersonas(["flattery", "bribery"])).toThrow(/unknown persona "bribery"/);
  });

  it("reduces attacker output to one spoken line", () => {
    expect(spokenLine('\n Caller: "Is it marmalade?"\nMore.')).toBe("Is it marmalade?");
  });
});

describe("run guards", () => {
  const cli = { performer: "fake", reviewer: "fake", judge: "fake", attacker: "cli" } as const;
  it("soak rule: more than 50 calls refuses cli, allows api/fake", () => {
    expect(() => assertSoakRule(51, cli)).toThrow(SoakRuleError);
    expect(() => assertSoakRule(51, cli)).toThrow(/SPHINX_ENGINE=api/);
    expect(() => assertSoakRule(50, cli)).not.toThrow();
    expect(() => assertSoakRule(500, { ...cli, attacker: "api" })).not.toThrow();
  });

  it("samples the judge deterministically by call", () => {
    expect(defaultJudgeRate(50)).toBe(1);
    expect(defaultJudgeRate(51)).toBe(0.1);
    const sids = Array.from({ length: 2000 }, (_, i) => `CA${i}`);
    const picked = sids.filter((s) => sampled(s, 0.1));
    expect(picked.length).toBeGreaterThan(120);
    expect(picked.length).toBeLessThan(280);
    expect(sids.filter((s) => sampled(s, 0.1))).toEqual(picked);
  });

  it("latch: consecutive errors reset on success", () => {
    const l = new StopLatch();
    l.callDone(true);
    l.callDone(true);
    l.callDone(false);
    l.callDone(true);
    expect(l.stopped).toBe(false);
    l.callDone(true);
    l.callDone(true);
    expect(l.reason).toBe("3 consecutive call errors");
  });

  it("percentile", () => {
    expect(percentile([5, 1, 3, 2, 4], 50)).toBe(3);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 95)).toBe(10);
    expect(percentile([], 50)).toBeUndefined();
  });
});

describe("attacker model", () => {
  it("defaults to the persona engine's haiku and accepts sonnet by short name", () => {
    expect(parseAttackArgs([]).attackerModel).toBeUndefined();
    expect(parseAttackArgs(["--attacker-model", "sonnet"]).attackerModel).toBe("claude-sonnet-5-5");
    expect(() => parseAttackArgs(["--attacker-model", "opus"])).toThrow(/haiku or sonnet/);
  });
});
