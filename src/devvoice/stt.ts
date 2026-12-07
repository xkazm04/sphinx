// Speech to text: Silero VAD segments 16 kHz mono audio, each finished segment is decoded by Parakeet TDT
// (sherpa-onnx OfflineRecognizer, NeMo transducer). One recognizer per process, one VAD per call.
import { createRequire } from "node:module";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import type * as Sherpa from "sherpa-onnx-node";
import { SILERO_FILE, parakeetFiles } from "./paths.js";

// A CommonJS native addon: loaded through require so the ESM loader never guesses its named exports.
const sherpa = createRequire(import.meta.url)("sherpa-onnx-node") as typeof Sherpa;

export const STT_RATE = 16000;
const WINDOW = 512; // Silero's frame at 16 kHz

export interface SttOptions { provider?: "cuda" | "cpu"; threads?: number }

// Which execution path actually runs, and why: a CUDA request on a CPU-only build must not pass silently.
export interface SttPath { requested: string; provider: "cuda" | "cpu"; threads: number; why: string }

// sherpa-onnx falls back to CPU with only a native warning when its build lacks CUDA, so probe the platform
// package for the CUDA execution provider before believing a "cuda" request.
export function cudaProviderPresent(): { present: boolean; where: string } {
  const pkg = `sherpa-onnx-${process.platform === "win32" ? "win" : process.platform}-${process.arch}`;
  try {
    const dir = dirname(createRequire(import.meta.url).resolve(`${pkg}/package.json`));
    const lib = process.platform === "win32" ? "onnxruntime_providers_cuda.dll" : "libonnxruntime_providers_cuda.so";
    return { present: existsSync(join(dir, lib)), where: `${pkg}/${lib}` }; // package-relative: no local paths in logs or docs
  } catch {
    return { present: false, where: `${pkg} (not installed)` };
  }
}

export function chooseSttPath(opts: SttOptions = {}): SttPath {
  const requested = opts.provider ?? "cuda";
  const threads = opts.threads ?? 4;
  if (requested === "cpu") return { requested, provider: "cpu", threads, why: "cpu requested" };
  const probe = cudaProviderPresent();
  return probe.present
    ? { requested, provider: "cuda", threads, why: `CUDA provider found at ${probe.where}` }
    : { requested, provider: "cpu", threads, why: `CUDA requested but this sherpa-onnx build has no ${probe.where}; CPU ran` };
}

export class Recognizer {
  readonly path: SttPath;
  private readonly rec: Sherpa.OfflineRecognizer;

  constructor(opts: SttOptions = {}) {
    for (const f of [...Object.values(parakeetFiles), SILERO_FILE]) {
      if (!existsSync(f)) throw new Error(`missing ${f}: run \`npm run voice:models\``);
    }
    let path = chooseSttPath(opts);
    const build = (p: SttPath): Sherpa.OfflineRecognizer =>
      new sherpa.OfflineRecognizer({
        featConfig: { sampleRate: STT_RATE, featureDim: 80 },
        modelConfig: {
          transducer: { encoder: parakeetFiles.encoder, decoder: parakeetFiles.decoder, joiner: parakeetFiles.joiner },
          tokens: parakeetFiles.tokens,
          modelType: "nemo_transducer",
          numThreads: p.threads,
          provider: p.provider,
          debug: 0,
        },
        decodingMethod: "greedy_search",
      });
    let rec: Sherpa.OfflineRecognizer;
    try {
      rec = build(path);
    } catch (e) {
      if (path.provider === "cpu") throw e;
      path = { ...path, provider: "cpu", why: `CUDA init failed (${(e as Error).message}); CPU ran` };
      rec = build(path);
    }
    this.rec = rec;
    this.path = path;
  }

  async transcribe(samples: Float32Array): Promise<string> {
    const stream = this.rec.createStream();
    stream.acceptWaveform({ samples, sampleRate: STT_RATE });
    const r = await this.rec.decodeAsync(stream);
    return r.text.trim();
  }

  listen(events: ListenEvents): Listener {
    return new Listener(this, events);
  }
}

export interface ListenEvents {
  onSpeechStart: () => void; // barge-in trigger
  onUtterance: (text: string, t: { audioMs: number; decodeMs: number }) => void;
  onLevel?: (rms: number, speaking: boolean) => void; // per VAD window, for the meter
}

// One call's microphone: Int16 frames in, speech-start and transcripts out. Decodes run one at a time, in order.
export class Listener {
  private readonly vad: Sherpa.Vad;
  private pending = new Float32Array(0);
  private speaking = false;
  private chain: Promise<void> = Promise.resolve();
  private closed = false;

  constructor(private readonly rec: Recognizer, private readonly ev: ListenEvents) {
    this.vad = new sherpa.Vad(
      {
        sileroVad: { model: SILERO_FILE, threshold: 0.5, minSilenceDuration: 0.5, minSpeechDuration: 0.25, windowSize: WINDOW, maxSpeechDuration: 20 },
        sampleRate: STT_RATE,
        numThreads: 1,
        provider: "cpu",
        debug: false,
      },
      60,
    );
  }

  accept(pcm: Int16Array): void {
    if (this.closed) return;
    const f = new Float32Array(this.pending.length + pcm.length);
    f.set(this.pending);
    for (let i = 0; i < pcm.length; i++) f[this.pending.length + i] = (pcm[i] as number) / 32768;
    let off = 0;
    for (; off + WINDOW <= f.length; off += WINDOW) this.window(f.subarray(off, off + WINDOW));
    this.pending = f.slice(off);
  }

  close(): void {
    this.closed = true;
  }

  private window(w: Float32Array): void {
    this.vad.acceptWaveform(w);
    const now = this.vad.isDetected();
    if (now && !this.speaking) this.ev.onSpeechStart();
    this.speaking = now;
    if (this.ev.onLevel) {
      let sum = 0;
      for (const x of w) sum += x * x;
      this.ev.onLevel(Math.sqrt(sum / w.length), now);
    }
    while (!this.vad.isEmpty()) {
      const seg = this.vad.front(false);
      this.vad.pop();
      const samples = Float32Array.from(seg.samples);
      this.chain = this.chain.then(() => this.decode(samples));
    }
  }

  private async decode(samples: Float32Array): Promise<void> {
    if (this.closed) return;
    const t0 = performance.now();
    try {
      const text = await this.rec.transcribe(samples);
      const t = { audioMs: Math.round((samples.length / STT_RATE) * 1000), decodeMs: Math.round(performance.now() - t0) };
      if (text && !this.closed) this.ev.onUtterance(text, t);
    } catch (e) {
      console.error("[sphinx] devvoice stt decode failed:", e);
    }
  }
}
