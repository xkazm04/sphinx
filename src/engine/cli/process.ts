// One Claude Code child process: spawned without a shell, stdout parsed as stream-json lines, killed on abort.
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { childEnv, commandFor, scratchCwd, type CliOptions } from "./bin.js";
import { EngineLimitError, looksLikeLimit } from "./errors.js";

export type CliEvent = { type: string; subtype?: string; [k: string]: unknown };

export interface CliResult {
  text: string;
  structured?: unknown; // --json-schema output, when the CLI returns it as an object
  usage: { input: number; output: number };
  costUsd?: number;
  stopReason?: string;
}

const STDERR_TAIL = 2_000;

export class CliProcess {
  readonly spawnedAt = Date.now();
  initAt: number | undefined;
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly queue: CliEvent[] = [];
  private wake: (() => void) | undefined;
  private buf = "";
  private stderr = "";
  private exitCode: number | null | undefined;
  readonly exited: Promise<number | null>;

  constructor(opts: CliOptions, args: readonly string[]) {
    const cmd = commandFor(opts.bin, args);
    this.child = spawn(cmd.file, cmd.args, {
      cwd: opts.cwd ?? scratchCwd(),
      env: opts.env ?? childEnv(),
      shell: false,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stdout.on("data", (c: string) => this.onData(c));
    this.child.stderr.on("data", (c: string) => (this.stderr = (this.stderr + c).slice(-STDERR_TAIL)));
    this.child.stdin.on("error", () => {}); // EPIPE when the child dies first; the exit path reports it
    this.exited = new Promise((resolve) => {
      const done = (code: number | null): void => {
        if (this.exitCode !== undefined) return;
        this.onData("\n");
        this.exitCode = code;
        this.notify();
        resolve(code);
      };
      this.child.on("close", (code) => done(code)); // close, not exit: stdout is fully drained by then
      this.child.on("error", (e) => {
        this.stderr += `\n${e.message}`;
        done(-1);
      });
    });
  }

  get pid(): number | undefined { return this.child.pid; }
  get alive(): boolean { return this.exitCode === undefined; }
  get stderrTail(): string { return this.stderr.trim(); }

  // A streaming-input user turn; stdin closes after it so the process exits once it has answered.
  sendUser(text: string): void {
    const line = JSON.stringify({ type: "user", message: { role: "user", content: [{ type: "text", text }] } });
    this.child.stdin.end(`${line}\n`);
  }

  // A text-input prompt (one-shot processes).
  sendText(text: string): void {
    this.child.stdin.end(text);
  }

  kill(): void {
    if (this.alive) this.child.kill();
  }

  private onData(chunk: string): void {
    this.buf += chunk;
    let i: number;
    while ((i = this.buf.indexOf("\n")) >= 0) {
      const line = this.buf.slice(0, i).trim();
      this.buf = this.buf.slice(i + 1);
      if (!line) continue;
      try {
        const ev = JSON.parse(line) as CliEvent;
        if (ev.type === "system" && ev.subtype === "init" && this.initAt === undefined) this.initAt = Date.now();
        this.queue.push(ev);
      } catch {
        // Not protocol: keep it for the error message.
        this.stderr = (this.stderr + `\n${line}`).slice(-STDERR_TAIL);
      }
    }
    this.notify();
  }

  private notify(): void {
    const w = this.wake;
    this.wake = undefined;
    w?.();
  }

  // Events until the process exits. An abort kills the process and ends the iteration.
  async *events(signal?: AbortSignal): AsyncIterable<CliEvent> {
    const onAbort = (): void => {
      this.kill();
      this.notify();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      for (;;) {
        if (signal?.aborted) return;
        const ev = this.queue.shift();
        if (ev) {
          yield ev;
          continue;
        }
        if (!this.alive) return;
        await new Promise<void>((r) => (this.wake = r));
      }
    } finally {
      signal?.removeEventListener("abort", onAbort);
    }
  }
}

const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);

// Input counts every prompt token the model read, cached or not: the plan meters them all.
export function resultOf(ev: CliEvent): CliResult {
  const u = (ev.usage ?? {}) as Record<string, unknown>;
  const text = typeof ev.result === "string" ? ev.result : "";
  if (ev.is_error === true) throw new EngineLimitError(`claude cli returned an error result: ${text.slice(0, 200) || String(ev.subtype)}`);
  if (looksLikeLimit(text) && text.length < 300) throw new EngineLimitError(`claude cli hit a limit: ${text.slice(0, 200)}`);
  return {
    text,
    usage: { input: num(u.input_tokens) + num(u.cache_creation_input_tokens) + num(u.cache_read_input_tokens), output: num(u.output_tokens) },
    ...(ev.structured_output !== undefined && ev.structured_output !== null ? { structured: ev.structured_output } : {}),
    ...(typeof ev.total_cost_usd === "number" ? { costUsd: ev.total_cost_usd } : {}),
    ...(typeof ev.stop_reason === "string" ? { stopReason: ev.stop_reason } : {}),
  };
}

// The process ended without a result message: say why, from its stderr.
export async function noResult(p: CliProcess): Promise<Error> {
  const code = await p.exited;
  const tail = p.stderrTail.slice(-400);
  if (looksLikeLimit(tail)) return new EngineLimitError(`claude cli hit a limit: ${tail}`);
  return new Error(`claude cli exited (${code}) without a result${tail ? `: ${tail}` : ""}`);
}

// The text of a streamed text delta, if this event is one.
export function textDelta(ev: CliEvent): string | undefined {
  if (ev.type !== "stream_event") return undefined;
  const e = ev.event as { type?: string; delta?: { type?: string; text?: string } } | undefined;
  return e?.type === "content_block_delta" && e.delta?.type === "text_delta" && e.delta.text ? e.delta.text : undefined;
}
