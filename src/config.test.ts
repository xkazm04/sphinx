import { describe, expect, it, vi } from "vitest";
import { loadSecrets } from "./config.js";

describe("loadSecrets", () => {
  it("prefers SPHINX_SECRETS_JSON over the files, so production never bakes the pool into the image", () => {
    const pool = { words: ["envword"], riddles: [{ question: "q", answers: ["a"] }] };
    expect(loadSecrets("config", { SPHINX_SECRETS_JSON: JSON.stringify(pool) })).toEqual(pool);
  });

  it("falls back to the files when unset, and refuses malformed JSON without echoing it", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(loadSecrets("config", {}).words.length).toBeGreaterThan(0);
    expect(() => loadSecrets("config", { SPHINX_SECRETS_JSON: "{secretword" })).toThrow(/^SPHINX_SECRETS_JSON is not valid JSON$/);
    vi.restoreAllMocks();
  });
});

describe("loadSecrets in production", () => {
  it("refuses the public example pool when NODE_ENV=production and no private pool exists", async () => {
    const { mkdtempSync, mkdirSync, copyFileSync } = await import("node:fs");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = mkdtempSync(join(tmpdir(), "sphinx-cfg-"));
    mkdirSync(dir, { recursive: true });
    copyFileSync(join("config", "secrets.example.json"), join(dir, "secrets.example.json"));
    expect(() => loadSecrets(dir, { NODE_ENV: "production" })).toThrow(/SPHINX_SECRETS_JSON/);
    expect(loadSecrets(dir, {}).words.length).toBeGreaterThan(0);
  });
});
