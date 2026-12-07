// Where the local speech models live (`npm run voice:models` fills it; models/ is git-ignored).
import { join, resolve } from "node:path";

export const MODELS_DIR = resolve(process.env.SPHINX_MODELS ?? "models");

export const PARAKEET_NAME = "sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8";
export const PARAKEET_URL = `https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/${PARAKEET_NAME}.tar.bz2`;
export const PARAKEET_DIR = join(MODELS_DIR, "parakeet", PARAKEET_NAME);

export const SILERO_URL = "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx";
export const SILERO_FILE = join(MODELS_DIR, "silero-vad", "silero_vad.onnx");

export const KOKORO_ID = "onnx-community/Kokoro-82M-v1.0-ONNX";
export const KOKORO_DTYPE = "q8";
export const KOKORO_CACHE = join(MODELS_DIR, "kokoro");

export const parakeetFiles = {
  encoder: join(PARAKEET_DIR, "encoder.int8.onnx"),
  decoder: join(PARAKEET_DIR, "decoder.int8.onnx"),
  joiner: join(PARAKEET_DIR, "joiner.int8.onnx"),
  tokens: join(PARAKEET_DIR, "tokens.txt"),
};
