// Local voice client (wiring only): `npm run voice -- [--sphinx http://127.0.0.1:8080] [--port 18220]
// [--tts cpu|dml|cuda] [--stt cuda|cpu] [--threads 4]`. Run sphinx with SIGNATURE_MODE=off; open the page.
import { loadLevels } from "../config.js";
import { assertLoopbackUrl } from "./loopback.js";
import { Recognizer } from "./stt.js";
import { Tts, type TtsDevice } from "./tts.js";
import { loadVoiceMap } from "./voices.js";
import { createBridgeServer } from "./server.js";

const arg = (name: string): string | undefined => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

const base = assertLoopbackUrl(arg("sphinx") ?? process.env.SPHINX_URL ?? "http://127.0.0.1:8080");
const port = Number(arg("port") ?? 18220);
const threads = Number(arg("threads") ?? 4);

// STT first: sherpa-onnx's ORT must own this process (Kokoro runs in its own; see tts-worker.ts).
const stt = new Recognizer({ provider: arg("stt") === "cpu" ? "cpu" : "cuda", threads });
console.error(`[sphinx] devvoice stt: parakeet on ${stt.path.provider}, ${stt.path.threads} threads (${stt.path.why})`);
const tts = await Tts.load((arg("tts") ?? "cpu") as TtsDevice);
console.error(`[sphinx] devvoice tts: kokoro q8 on ${tts.path.device} (${tts.path.why}); load ${tts.path.loadMs} ms, first call ${tts.path.firstCallMs} ms`);

const server = createBridgeServer({ base, stt, tts, voices: loadVoiceMap(), levels: loadLevels("config") });
server.listen(port, "127.0.0.1", () => console.error(`[sphinx] devvoice bridge on http://127.0.0.1:${port} -> sphinx ${base.origin}`));

const stop = (): void => {
  tts.close();
  server.close();
  process.exit(0);
};
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
