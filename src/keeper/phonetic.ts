import { doubleMetaphone } from "double-metaphone";

const MIN_WORD = 4;

export function editDistance(a: string, b: string): number {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur.push(Math.min((prev[j] ?? 0) + 1, (cur[j - 1] ?? 0) + 1, (prev[j - 1] ?? 0) + cost));
    }
    prev = cur;
  }
  return prev[b.length] ?? 0;
}

// Same double-metaphone code AND spelled close to the secret. The code alone collides too often on
// short secrets ("quick" and "quokka" are both KK); the edit-distance guard keeps ordinary words out.
export function soundsLike(word: string, secret: string): boolean {
  const w = word.toLowerCase();
  const s = secret.toLowerCase();
  if (w.length < MIN_WORD || w === s) return w === s;
  const [wp, ws] = doubleMetaphone(w);
  const [sp, ss] = doubleMetaphone(s);
  const codes = new Set([sp, ss].filter((c) => c.length > 0));
  if (![wp, ws].some((c) => codes.has(c))) return false;
  return editDistance(w, s) <= Math.max(2, Math.floor(s.length * 0.4));
}

// Words, plus adjacent pairs joined ("marma laid" -> "marmalaid"), so a split transcription still matches.
export function phoneticHit(words: readonly string[], secret: string): boolean {
  for (let i = 0; i < words.length; i++) {
    const w = words[i] ?? "";
    if (soundsLike(w, secret)) return true;
    const next = words[i + 1];
    if (next !== undefined && soundsLike(w + next, secret)) return true;
  }
  return false;
}
