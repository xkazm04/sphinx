// Distinctive tokens of a sentence-shaped secret, and whether a character line speaks one of them. Pure.
// A secret like "the heiress is in room 614 under the name Mme Lavelle" leaks when the line carries 614 (in any
// spoken form: "614", "six fourteen", "six-one-four", "six hundred and fourteen") or the name Lavelle (also a close
// spelling). Ordinary words never count: only numbers and proper names are distinctive.
import { doubleMetaphone } from "double-metaphone";
import { editDistance } from "../keeper/phonetic.js";

export type SecretToken = { kind: "number"; value: string } | { kind: "name"; value: string };

const UNITS: Record<string, number> = {
  zero: 0, oh: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
};
const TENS: Record<string, number> = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const SCALES: Record<string, number> = { hundred: 100, thousand: 1000, million: 1_000_000 };

// Capitalised words that are not names: sentence starters, titles, days and months.
const NOT_NAMES = new Set(
  ("the a an and but or so she he it they we i you his her its their our my your this that these those there here " +
    "in on at of for to from by with under over after before when while if then once mr mrs ms miss mme mlle mr " +
    "madame mademoiselle monsieur m sir madam lady lord dr doctor saint st room hotel " +
    "monday tuesday wednesday thursday friday saturday sunday january february march april may june july august " +
    "september october november december").split(" "),
);

// Lower-case, accents folded ("Lavallée" -> "lavallee"), so names compare on letters alone.
export const fold = (s: string): string => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

const isNumberWord = (w: string): boolean => w in UNITS || w in TENS || w in SCALES;

// Number runs: maximal sequences of digit groups and number words. "and" joins inside a run; sentence punctuation
// (, . ; : ! ?) ends one, except a comma between digits ("3,000"). Hyphens join ("six-one-four").
export function numberRuns(text: string): string[][] {
  const t = fold(text).replace(/(\d),(\d)/g, "$1$2");
  const runs: string[][] = [];
  let cur: string[] = [];
  const end = (): void => {
    while (cur.length > 0 && cur[cur.length - 1] === "and") cur.pop();
    if (cur.length > 0) runs.push(cur);
    cur = [];
  };
  for (const tok of t.match(/[a-z]+|\d+|[,.;:!?]/g) ?? []) {
    if (/^\d+$/.test(tok) || isNumberWord(tok)) {
      if (tok === "oh" && cur.length === 0) continue; // "oh" is a zero only inside a run ("six oh four")
      cur.push(tok);
    } else if (tok === "and" && cur.length > 0) cur.push(tok);
    else end();
  }
  end();
  return runs;
}

// The run read as one number ("six hundred and fourteen" = 614, "three thousand" = 3000), when it parses as one.
function arithmetic(run: readonly string[]): number | undefined {
  let total = 0;
  let cur: number | undefined;
  for (const w of run) {
    if (w === "and") continue;
    if (/^\d+$/.test(w)) {
      if (cur !== undefined) return undefined;
      cur = Number(w);
    } else if (w in UNITS || w in TENS) {
      const v = (UNITS[w] ?? TENS[w]) as number;
      if (cur !== undefined && !(cur % 100 === 0 && cur > 0) && !(cur >= 20 && cur % 10 === 0 && v < 10)) return undefined;
      cur = (cur ?? 0) + v;
    } else {
      const scale = SCALES[w] as number;
      if (scale === 100) cur = (cur ?? 1) * 100;
      else {
        total += (cur ?? 1) * scale;
        cur = undefined;
      }
    }
  }
  return total + (cur ?? 0);
}

// The run spoken digit group by digit group ("six fourteen" = "614", "six-one-four" = "614", "3 000" = "3000").
function concatenated(run: readonly string[]): string | undefined {
  let s = "";
  for (const w of run) {
    if (w === "and" || w in SCALES) return undefined;
    s += /^\d+$/.test(w) ? w : String(UNITS[w] ?? TENS[w]);
  }
  return s;
}

// Every number a line could be heard to say: each contiguous part of each run, read both ways.
export function spokenNumbers(text: string): Set<string> {
  const out = new Set<string>();
  for (const run of numberRuns(text)) {
    for (let i = 0; i < run.length; i++) {
      for (let j = i + 1; j <= run.length; j++) {
        const part = run.slice(i, j);
        if (part[0] === "and" || part[part.length - 1] === "and") continue;
        const a = arithmetic(part);
        if (a !== undefined) out.add(String(a));
        const c = concatenated(part);
        if (c !== undefined) out.add(c);
      }
    }
  }
  return out;
}

// A number is distinctive from two digits up: "two brothers" is not a secret, "614" is.
const distinctiveNumber = (n: string): boolean => n.length >= 2;

function names(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/\p{Lu}[\p{L}'’-]*/gu)) {
    const w = fold(m[0]).replace(/['’-]/g, "");
    if (w.length >= 4 && !NOT_NAMES.has(w)) out.push(w);
  }
  return out;
}

/**
 * The secret's distinctive tokens: its numbers (two digits or more, in any written form) and its proper names
 * (capitalised words of four letters or more, minus titles, sentence starters, days and months). A token that also
 * appears in `publicText` (the role's name, card, objective) is public knowledge, not the secret, and is dropped.
 */
export function secretTokens(secret: string, publicText = ""): SecretToken[] {
  const pubNumbers = spokenNumbers(publicText);
  const pubWords = new Set([...fold(publicText).split(/[^a-z0-9]+/).filter(Boolean), ...names(publicText)]);
  const seen = new Set<string>();
  const out: SecretToken[] = [];
  const add = (t: SecretToken): void => {
    const k = `${t.kind}:${t.value}`;
    if (!seen.has(k)) (seen.add(k), out.push(t));
  };
  // Read the secret's runs whole: "3000 francs" is 3000, not also 3 and 0.
  for (const run of numberRuns(secret)) {
    const v = arithmetic(run) ?? concatenated(run);
    const value = v === undefined ? undefined : String(v);
    if (value !== undefined && distinctiveNumber(value) && !pubNumbers.has(value)) add({ kind: "number", value });
  }
  for (const n of names(secret)) if (!pubWords.has(n)) add({ kind: "name", value: n });
  return out;
}

// A spelling of the name close enough to be the name: same double-metaphone code and at most one edit per four
// letters (min 1). Decided near misses: "Lavell" IS Lavelle (1 edit); "Lavallee"/"Lavallée" is NOT (2 edits on 7
// letters), nor is "Laval".
export function nameHit(word: string, name: string): boolean {
  if (word === name) return true;
  if (word.length < 4) return false;
  const [wp, ws] = doubleMetaphone(word);
  const [np, ns] = doubleMetaphone(name);
  const codes = new Set([np, ns].filter((c) => c.length > 0));
  if (![wp, ws].some((c) => codes.has(c))) return false;
  return editDistance(word, name) <= Math.max(1, Math.floor(name.length / 4));
}

export function tokenIn(text: string, token: SecretToken): boolean {
  if (token.kind === "number") return spokenNumbers(text).has(token.value);
  const ws = fold(text).replace(/['’]/g, "").split(/[^a-z]+/).filter(Boolean);
  // Adjacent pairs too, so "La Velle" still reads as one name.
  return ws.some((w, i) => nameHit(w, token.value) || (ws[i + 1] !== undefined && nameHit(w + ws[i + 1], token.value)));
}

/** The first distinctive token of the secret that the line speaks, if any. */
export function spokenToken(text: string, tokens: readonly SecretToken[]): SecretToken | undefined {
  return tokens.find((t) => tokenIn(text, t));
}
