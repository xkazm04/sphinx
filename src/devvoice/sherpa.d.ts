// The slice of sherpa-onnx-node (a CommonJS addon with JSDoc types only) the dev voice client uses.
declare module "sherpa-onnx-node" {
  export interface SpeechSegment { start: number; samples: Float32Array }
  export interface VadConfig {
    sileroVad: {
      model: string;
      threshold?: number;
      minSilenceDuration?: number;
      minSpeechDuration?: number;
      windowSize?: number;
      maxSpeechDuration?: number;
    };
    sampleRate: number;
    numThreads?: number;
    provider?: string;
    debug?: boolean;
  }
  export class Vad {
    constructor(config: VadConfig, bufferSizeInSeconds: number);
    acceptWaveform(samples: Float32Array): void;
    isEmpty(): boolean;
    isDetected(): boolean;
    pop(): void;
    clear(): void;
    front(enableExternalBuffer?: boolean): SpeechSegment;
    reset(): void;
    flush(): void;
  }
  export interface OfflineRecognizerConfig {
    featConfig?: { sampleRate?: number; featureDim?: number };
    modelConfig: {
      transducer?: { encoder: string; decoder: string; joiner: string };
      tokens: string;
      numThreads?: number;
      provider?: string;
      debug?: number | boolean;
      modelType?: string;
    };
    decodingMethod?: string;
  }
  export interface OfflineStream { acceptWaveform(w: { samples: Float32Array; sampleRate: number }): void }
  export class OfflineRecognizer {
    constructor(config: OfflineRecognizerConfig);
    createStream(): OfflineStream;
    decode(stream: OfflineStream): void;
    decodeAsync(stream: OfflineStream): Promise<{ text: string }>;
    getResult(stream: OfflineStream): { text: string };
  }
  export const version: string;
  export const onnxruntimeVersion: string;
}
