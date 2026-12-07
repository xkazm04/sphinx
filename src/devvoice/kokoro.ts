// Kokoro-82M (kokoro-js) loader. The model files are cached under models/kokoro; the bridge never downloads
// (allowRemote: false) so a missing model fails loudly with the command that fetches it.
// `@huggingface/transformers` is kokoro-js's own dependency: imported only to point its cache at models/.
import { KokoroTTS } from "kokoro-js";
import { env } from "@huggingface/transformers";
import { KOKORO_CACHE, KOKORO_DTYPE, KOKORO_ID } from "./paths.js";

// onnxruntime-node's GPU path on Windows is DirectML ("dml"); "cuda" ships only for Linux x64.
export type TtsDevice = "cpu" | "dml" | "cuda";

export interface KokoroLoad {
  device?: TtsDevice;
  allowRemote?: boolean;
  onProgress?: (p: { status: string; file?: string; progress?: number }) => void;
}

export async function loadKokoro(opts: KokoroLoad = {}): Promise<KokoroTTS> {
  env.cacheDir = KOKORO_CACHE;
  env.allowRemoteModels = opts.allowRemote ?? false;
  // The cache layout is <cacheDir>/<model id>/..., which is also a local-model layout: read it as one.
  env.allowLocalModels = true;
  env.localModelPath = `${KOKORO_CACHE}/`;
  try {
    return await KokoroTTS.from_pretrained(KOKORO_ID, {
      dtype: KOKORO_DTYPE,
      // kokoro-js types the device narrowly; transformers.js accepts "dml"/"cuda" in Node.
      device: (opts.device ?? "cpu") as "cpu",
      ...(opts.onProgress ? { progress_callback: opts.onProgress as never } : {}),
    });
  } catch (e) {
    if (!opts.allowRemote) {
      throw new Error(`Kokoro load failed (${(e as Error).message}). Run \`npm run voice:models\` first.`);
    }
    throw e;
  }
}

export type { KokoroTTS };
