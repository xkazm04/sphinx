// One-shot structured generations (reviewer, judge): a fresh process per request, the prompt on stdin, the
// --json-schema output read from the result message (structured_output, else the result text).
import { baseArgs, type CliOptions } from "./bin.js";
import { CliProcess, noResult, resultOf, type CliResult } from "./process.js";

export interface OneShot {
  model: string;
  system: string;
  user: string;
  schema: Record<string, unknown>;
  effort?: string;
  timeoutMs?: number;
}

export interface OneShotOut { json: Record<string, unknown>; result: CliResult; latencyMs: number; initMs?: number }

// Models sometimes wrap JSON in a code fence even under a schema.
export function jsonOf(r: CliResult): Record<string, unknown> {
  const v: unknown =
    r.structured !== undefined
      ? typeof r.structured === "string"
        ? JSON.parse(r.structured)
        : r.structured
      : JSON.parse(r.text.trim().replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/, ""));
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error(`cli reply is not a JSON object: ${r.text.slice(0, 120)}`);
  return v as Record<string, unknown>;
}

export function oneShotArgs(o: OneShot): string[] {
  return [...baseArgs(o.model, o.system), "--json-schema", JSON.stringify(o.schema), ...(o.effort ? ["--effort", o.effort] : [])];
}

export async function runOneShot(opts: CliOptions, o: OneShot, live?: Set<CliProcess>): Promise<OneShotOut> {
  const t0 = Date.now();
  const proc = new CliProcess(opts, oneShotArgs(o));
  live?.add(proc);
  const signal = o.timeoutMs !== undefined ? AbortSignal.timeout(o.timeoutMs) : undefined;
  try {
    proc.sendText(o.user);
    for await (const ev of proc.events(signal)) {
      if (ev.type !== "result") continue;
      const result = resultOf(ev);
      return {
        json: jsonOf(result),
        result,
        latencyMs: Date.now() - t0,
        ...(proc.initAt !== undefined ? { initMs: proc.initAt - t0 } : {}),
      };
    }
    if (signal?.aborted) throw new Error(`cli request timed out after ${o.timeoutMs} ms`);
    throw await noResult(proc);
  } finally {
    proc.kill();
    live?.delete(proc);
  }
}
