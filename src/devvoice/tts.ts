// Text to speech: Kokoro-82M (kokoro-js) in a long-lived child process (see tts-worker.ts for why), one
// sentence per request. kokoro-js renders a sentence whole, so first audio = that sentence's generation time.
import { fork, type ChildProcess } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { TtsDevice } from "./kokoro.js";

export type { TtsDevice };

export interface Pcm { samples: Float32Array; sampleRate: number; computeMs?: number }

// The path actually taken: a GPU request that fell back must not be reported as a GPU figure.
export interface TtsPath { requested: TtsDevice; device: TtsDevice; why: string; loadMs: number; firstCallMs: number }

export interface WorkerRequest { id: number; text: string; voice: string }
export type WorkerReply =
  | { type: "ready"; path: TtsPath }
  | { type: "fatal"; message: string }
  | { type: "pcm"; id: number; samples: Float32Array; sampleRate: number; computeMs: number }
  | { type: "error"; id: number; message: string };

interface Waiter { resolve: (p: Pcm) => void; reject: (e: Error) => void }

export class Tts {
  private seq = 0;
  private readonly waiting = new Map<number, Waiter>();

  private constructor(private readonly child: ChildProcess, readonly path: TtsPath) {
    child.on("message", (m: WorkerReply) => {
      if (m.type !== "pcm" && m.type !== "error") return;
      const w = this.waiting.get(m.id);
      this.waiting.delete(m.id);
      if (m.type === "pcm") w?.resolve({ samples: m.samples, sampleRate: m.sampleRate, computeMs: m.computeMs });
      else w?.reject(new Error(m.message));
    });
    child.on("exit", (code) => {
      for (const w of this.waiting.values()) w.reject(new Error(`tts worker exited (${code})`));
      this.waiting.clear();
    });
  }

  static load(requested: TtsDevice = "cpu"): Promise<Tts> {
    const ext = import.meta.url.endsWith(".ts") ? ".ts" : ".js";
    const entry = fileURLToPath(new URL(`./tts-worker${ext}`, import.meta.url));
    // Inherits execArgv, so under tsx the worker runs through the same loader. Advanced serialization
    // carries the Float32Array PCM without a JSON round trip.
    const child = fork(entry, [requested], { serialization: "advanced", stdio: ["ignore", "ignore", "inherit", "ipc"] });
    return new Promise((resolve, reject) => {
      const onMsg = (m: WorkerReply): void => {
        if (m.type === "ready") {
          child.off("message", onMsg);
          resolve(new Tts(child, m.path));
        } else if (m.type === "fatal") reject(new Error(`tts worker: ${m.message}`));
      };
      child.on("message", onMsg);
      child.once("exit", (code) => reject(new Error(`tts worker exited before ready (${code})`)));
    });
  }

  synth(text: string, voice: string): Promise<Pcm> {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.child.send({ id, text, voice } satisfies WorkerRequest);
    });
  }

  close(): void {
    if (this.child.connected) this.child.disconnect();
    this.child.kill();
  }
}

// Float [-1, 1] -> Int16 PCM behind an 8-byte header (sentence id, sample rate; both u32 LE): one binary
// WebSocket frame per sentence.
export function encodeSentence(id: number, pcm: Pcm): Buffer {
  const out = Buffer.alloc(8 + pcm.samples.length * 2);
  out.writeUInt32LE(id, 0);
  out.writeUInt32LE(pcm.sampleRate, 4);
  for (let i = 0; i < pcm.samples.length; i++) {
    const v = Math.max(-1, Math.min(1, pcm.samples[i] as number));
    out.writeInt16LE(Math.round(v * 32767), 8 + i * 2);
  }
  return out;
}
