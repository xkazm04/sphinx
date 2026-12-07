// The Kokoro process (forked by tts.ts). It exists because kokoro-js runs on onnxruntime-node (ORT 1.21)
// and sherpa-onnx-node ships ORT 1.28: both name their library onnxruntime.dll, Windows loads one per
// process, and the second engine then fails to load (or crashes). One long-lived worker, not one per sentence.
import { loadKokoro, type TtsDevice } from "./kokoro.js";
import type { TtsPath, WorkerReply, WorkerRequest } from "./tts.js";

const requested = (process.argv[2] ?? "cpu") as TtsDevice;
const send = (m: WorkerReply): void => void process.send?.(m);

type Model = Awaited<ReturnType<typeof loadKokoro>>;

// Load and pay the first call (kernel set-up) before the caller speaks. A GPU path can load and then fail on
// its first run (DirectML rejects one of Kokoro's ConvTranspose nodes), so the warm-up is the real probe.
async function warm(device: TtsDevice): Promise<{ model: Model; loadMs: number; firstCallMs: number }> {
  const t0 = performance.now();
  const model = await loadKokoro({ device });
  const loadMs = Math.round(performance.now() - t0);
  const t1 = performance.now();
  await model.generate("Ready.", { voice: "af_heart" });
  return { model, loadMs, firstCallMs: Math.round(performance.now() - t1) };
}

async function load(): Promise<{ model: Model; path: TtsPath }> {
  if (requested !== "cpu") {
    try {
      const w = await warm(requested);
      return { model: w.model, path: { requested, device: requested, why: `${requested} loaded and warmed`, loadMs: w.loadMs, firstCallMs: w.firstCallMs } };
    } catch (e) {
      const why = `${requested} failed (${(e as Error).message.slice(0, 120)}); CPU ran`;
      const w = await warm("cpu");
      return { model: w.model, path: { requested, device: "cpu", why, loadMs: w.loadMs, firstCallMs: w.firstCallMs } };
    }
  }
  const w = await warm("cpu");
  return { model: w.model, path: { requested, device: "cpu", why: "cpu requested", loadMs: w.loadMs, firstCallMs: w.firstCallMs } };
}

process.on("disconnect", () => process.exit(0));

try {
  const { model, path } = await load();
  let chain: Promise<void> = Promise.resolve();
  process.on("message", (m: WorkerRequest) => {
    chain = chain.then(async () => {
      const t0 = performance.now();
      try {
        const a = await model.generate(m.text, { voice: m.voice as "af_heart" });
        send({ type: "pcm", id: m.id, samples: a.audio, sampleRate: a.sampling_rate, computeMs: performance.now() - t0 });
      } catch (e) {
        send({ type: "error", id: m.id, message: (e as Error).message });
      }
    });
  });
  send({ type: "ready", path });
} catch (e) {
  send({ type: "fatal", message: (e as Error).message });
  process.exit(1);
}
