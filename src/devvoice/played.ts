// What the caller actually heard when they barged in: the full sentences played, plus a character-
// proportional prefix of the sentence that was cut. The server rewrites the character's memory to exactly
// this, so the character remembers only what was heard.

export interface SentencePlay {
  id: number;
  text: string;
  sampleRate: number;
  totalSamples: number;
  playedSamples: number;
}

export interface Heard { text: string; durationMs: number }

export function heardText(sentences: readonly SentencePlay[]): Heard {
  const parts: string[] = [];
  let samplesMs = 0;
  for (const s of [...sentences].sort((a, b) => a.id - b.id)) {
    const played = Math.max(0, Math.min(s.playedSamples, s.totalSamples));
    if (played === 0) continue;
    samplesMs += (played / s.sampleRate) * 1000;
    if (played >= s.totalSamples) {
      parts.push(s.text);
      continue;
    }
    const chars = Math.floor((s.text.length * played) / s.totalSamples);
    const prefix = s.text.slice(0, chars).trimEnd();
    if (prefix) parts.push(prefix);
    break; // nothing after the cut sentence was heard
  }
  return { text: parts.join(" "), durationMs: Math.round(samplesMs) };
}
