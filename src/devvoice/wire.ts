// The page <-> bridge socket (/audio). Binary frames: page -> bridge is 16 kHz mono Int16 microphone audio;
// bridge -> page is one TTS sentence (u32 id, u32 sample rate, Int16 PCM; see tts.encodeSentence).

export type PageMessage =
  | { type: "start"; level?: number } // level omitted = choose by keypad / speech
  | { type: "dtmf"; digit: string }
  | { type: "hangup" }
  | { type: "pos"; id: number; samples: number; done: boolean } // playback progress of one sentence
  | { type: "stopped"; played: Array<{ id: number; samples: number }> }; // reply to "stop"

export type BridgeMessage =
  | { type: "status"; text: string }
  | { type: "engines"; stt: string; tts: string }
  | { type: "say"; id: number; text: string; voice: string } // the sentence whose audio frame follows
  | { type: "caller"; text: string }
  | { type: "stop" } // barge-in: stop playback now and report positions
  | { type: "interrupted"; heard: string; durationMs: number }
  | { type: "voice"; label: string }
  | { type: "vad"; rms: number; speaking: boolean }
  | { type: "metric"; name: string; ms: number }
  | { type: "end"; handoffData?: string };

export function parsePageMessage(raw: string): PageMessage | undefined {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return undefined;
  }
  if (!v || typeof v !== "object") return undefined;
  const t = (v as { type?: unknown }).type;
  return t === "start" || t === "dtmf" || t === "hangup" || t === "pos" || t === "stopped" ? (v as PageMessage) : undefined;
}
