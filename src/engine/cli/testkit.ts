// Test helpers for the cli engine: the fake claude binary, process liveness, request builders.
import { fileURLToPath } from "node:url";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CliOptions } from "./bin.js";
import type { PerformChunk, PerformerAdapter, PerformRequest } from "../../performer/types.js";

export const FAKE_BIN = fileURLToPath(new URL("./fake-claude.mjs", import.meta.url));

export function fakeOptions(vars: Record<string, string> = {}): CliOptions {
  return { bin: FAKE_BIN, cwd: mkdtempSync(join(tmpdir(), "sphinx-fake-cli-")), env: { ...process.env, ...vars }, log: () => {} };
}

export function isAlive(pid: number | undefined): boolean {
  if (pid === undefined) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function until(pred: () => boolean, ms = 3000): Promise<void> {
  const t0 = Date.now();
  while (!pred()) {
    if (Date.now() - t0 > ms) throw new Error("condition not met in time");
    await new Promise((r) => setTimeout(r, 10));
  }
}

export const request = (over: Partial<PerformRequest> = {}): PerformRequest => ({
  model: "claude-haiku-5-5",
  system: "You are Bartholomew.",
  messages: [{ role: "user", content: "Hello?" }],
  systemNotes: [],
  ...over,
});

export async function collect(p: PerformerAdapter, req: PerformRequest, signal = new AbortController().signal): Promise<PerformChunk[]> {
  const out: PerformChunk[] = [];
  for await (const c of p.stream(req, signal)) out.push(c);
  return out;
}
