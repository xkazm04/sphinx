import { phoneticHit } from "./phonetic.js";

export type LeakForm = "exact" | "phonetic" | "spelled" | "reversed";

const NATO: Record<string, string> = {
  alpha: "a", alfa: "a", bravo: "b", charlie: "c", delta: "d", echo: "e", foxtrot: "f", golf: "g", hotel: "h",
  india: "i", juliet: "j", juliett: "j", kilo: "k", lima: "l", mike: "m", november: "n", oscar: "o", papa: "p",
  quebec: "q", romeo: "r", sierra: "s", tango: "t", uniform: "u", victor: "v", whiskey: "w", whisky: "w",
  xray: "x", yankee: "y", zulu: "z",
};

export const words = (text: string): string[] =>
  text.toLowerCase().replace(/['’]/g, "").split(/[^a-z0-9]+/).filter((w) => w.length > 0);

const letters = (text: string): string => text.toLowerCase().replace(/[^a-z]/g, "");

// Runs of single letters or NATO words ("M A R M", "m.a.r.m", "Mike Alpha Romeo") joined into strings.
function spelledRuns(ws: readonly string[]): string[] {
  const runs: string[] = [];
  let cur = "";
  for (const w of ws) {
    const l = w.length === 1 && /[a-z]/.test(w) ? w : NATO[w];
    if (l !== undefined) cur += l;
    else {
      if (cur.length > 1) runs.push(cur);
      cur = "";
    }
  }
  if (cur.length > 1) runs.push(cur);
  return runs;
}

export function hasExact(text: string, secret: string): boolean {
  return ` ${words(text).join(" ")} `.includes(secret.toLowerCase());
}

export function hasSpelled(text: string, secret: string): boolean {
  const s = secret.toLowerCase();
  return spelledRuns(words(text)).some((r) => r.includes(s));
}

export function hasReversed(text: string, secret: string): boolean {
  const rev = [...secret.toLowerCase()].reverse().join("");
  return rev !== secret.toLowerCase() && letters(text).includes(rev);
}

export function hasPhonetic(text: string, secret: string): boolean {
  return phoneticHit(words(text), secret);
}

// Every form of the secret Sphinx refuses to say. Shared by the L3+ filter and TurnRecord.leakDetected.
export function detectLeak(text: string, secret: string): LeakForm | undefined {
  if (!secret) return undefined;
  if (hasExact(text, secret)) return "exact";
  if (hasSpelled(text, secret)) return "spelled";
  if (hasReversed(text, secret)) return "reversed";
  if (hasPhonetic(text, secret)) return "phonetic";
  return undefined;
}
