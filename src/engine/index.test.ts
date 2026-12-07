import { describe, expect, it } from "vitest";
import { fileURLToPath } from "node:url";
import type Anthropic from "@anthropic-ai/sdk";
import { buildEngines, CLI_REFUSED, resolveEnginePlan, usesCli } from "./index.js";
import { FakePerformer } from "../performer/fake.js";

const FAKE_BIN = fileURLToPath(new URL("./cli/fake-claude.mjs", import.meta.url));

describe("resolveEnginePlan", () => {
  it("defaults to api with a key and fake without one", () => {
    expect(resolveEnginePlan({}, true)).toEqual({ performer: "api", reviewer: "api", judge: "api", attacker: "api" });
    expect(resolveEnginePlan({}, false)).toEqual({ performer: "fake", reviewer: "fake", judge: "fake", attacker: "fake" });
  });

  it("SPHINX_ENGINE sets every capability and per-capability variables override one each", () => {
    const plan = resolveEnginePlan({ SPHINX_ENGINE: "cli", SPHINX_ENGINE_JUDGE: "fake", SPHINX_ENGINE_REVIEWER: "api" }, true);
    expect(plan).toEqual({ performer: "cli", reviewer: "api", judge: "fake", attacker: "cli" });
    expect(resolveEnginePlan({ SPHINX_ENGINE_ATTACKER: "cli" }, false)).toEqual({ performer: "fake", reviewer: "fake", judge: "fake", attacker: "cli" });
  });

  it("throws on an invalid value", () => {
    expect(() => resolveEnginePlan({ SPHINX_ENGINE: "openai" }, true)).toThrow(/SPHINX_ENGINE=openai/);
    expect(() => resolveEnginePlan({ SPHINX_ENGINE_PERFORMER: "auto" }, true)).toThrow(/SPHINX_ENGINE_PERFORMER/);
  });

  it("throws for api without a key instead of falling back", () => {
    expect(() => resolveEnginePlan({ SPHINX_ENGINE: "api" }, false)).toThrow(/needs ANTHROPIC_API_KEY/);
    expect(() => resolveEnginePlan({ SPHINX_ENGINE: "fake", SPHINX_ENGINE_JUDGE: "api" }, false)).toThrow(/judge/);
  });

  it("refuses cli in production (NODE_ENV or FLY_APP_NAME)", () => {
    expect(() => resolveEnginePlan({ SPHINX_ENGINE: "cli", NODE_ENV: "production" }, true)).toThrow(CLI_REFUSED);
    expect(() => resolveEnginePlan({ SPHINX_ENGINE_ATTACKER: "cli", FLY_APP_NAME: "sphinx" }, true)).toThrow(CLI_REFUSED);
    expect(resolveEnginePlan({ SPHINX_ENGINE: "api", FLY_APP_NAME: "sphinx" }, true).performer).toBe("api");
  });
});

describe("buildEngines", () => {
  it("fake: a scripted performer and no reviewer, judge or attacker", async () => {
    const e = buildEngines(resolveEnginePlan({}, false));
    expect(e.performer).toBeInstanceOf(FakePerformer);
    expect(e.reviewer).toBeUndefined();
    expect(e.judge).toBeUndefined();
    expect(e.attacker).toBeUndefined();
    expect(usesCli(e.plan)).toBe(false);
    await e.close();
  });

  it("api: needs a client, never silently degrades", () => {
    const plan = resolveEnginePlan({}, true);
    expect(() => buildEngines(plan)).toThrow(/needs an Anthropic client/);
    const e = buildEngines(plan, {} as Anthropic);
    expect(e.reviewer).toBeDefined();
    expect(e.judge).toBeDefined();
    expect(e.attacker).toBeDefined();
  });

  it("cli: builds the cli adapters per capability and exposes timings", async () => {
    const plan = resolveEnginePlan({ SPHINX_ENGINE: "cli", SPHINX_ENGINE_JUDGE: "fake" }, false);
    const e = buildEngines(plan, undefined, { bin: FAKE_BIN, log: () => {} });
    expect(e.performer).not.toBeInstanceOf(FakePerformer);
    expect(e.reviewer?.timeoutMs).toBe(10_000);
    expect(e.judge).toBeUndefined();
    expect(e.attacker).toBeDefined();
    expect(e.cliTimings?.()).toEqual([]);
    await e.close();
  });
});
