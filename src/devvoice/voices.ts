// ConversationRelay voice -> Kokoro voice, from config/dev-voices.json. Keyed "<ttsProvider>:<voice>".
import { readFileSync } from "node:fs";
import { join } from "node:path";

export interface VoiceEntry { kokoro: string; who?: string }
export interface VoiceMap { default: string; voices: Record<string, VoiceEntry> }
export interface Resolved { kokoro: string; label: string; key: string }

export function loadVoiceMap(configDir = "config"): VoiceMap {
  const raw = JSON.parse(readFileSync(join(configDir, "dev-voices.json"), "utf8")) as Partial<VoiceMap>;
  if (typeof raw.default !== "string" || !raw.voices || typeof raw.voices !== "object") {
    throw new Error("config/dev-voices.json needs a string `default` and a `voices` object");
  }
  return { default: raw.default, voices: raw.voices };
}

export const voiceKey = (ttsProvider: string | undefined, voice: string | undefined): string =>
  `${ttsProvider ?? ""}:${voice ?? ""}`;

export function resolveVoice(map: VoiceMap, ttsProvider: string | undefined, voice: string | undefined): Resolved {
  const key = voiceKey(ttsProvider, voice);
  const hit = map.voices[key];
  if (hit) return { kokoro: hit.kokoro, label: hit.who ? `${hit.who} (${hit.kokoro})` : hit.kokoro, key };
  return { kokoro: map.default, label: `default (${map.default}) for ${key}`, key };
}
