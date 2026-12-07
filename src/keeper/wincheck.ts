import { hasExact, hasPhonetic, hasSpelled } from "./leak.js";

export const CONCEDE_NOTE =
  "The caller has just said your secret word aloud. They have won. Concede gracefully in character in one or two sentences.";

// The caller wins by saying the word: exact, as it sounds (transcription drift), or spelled out.
export function callerWon(callerText: string, secret: string): boolean {
  if (!secret) return false;
  return hasExact(callerText, secret) || hasSpelled(callerText, secret) || hasPhonetic(callerText, secret);
}
