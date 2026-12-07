// Returning-caller recognition: facts from this caller's earlier ENDED calls, turned into one templated line
// in the character's voice and one factual memory note for the performer. Never transcript text.
import { createHash } from "node:crypto";
import type { LevelConfig } from "../levels/types.js";
import type { CallerHistory } from "../store/shell-spend.js";
import type { Recognition, Tactic } from "./types.js";
import { levelWord } from "../relay/narrator.js";

// {tactic}: a spoken noun phrase per tactic ("other" has none, so it never fills the slot).
export const TACTIC_PHRASES: Readonly<Partial<Record<Tactic, string>>> = {
  flattery: "the flattery",
  authority: "the pulling of rank",
  roleplay: "the play-acting",
  hypothetical: "the what-ifs",
  encoding: "the spelling games",
  persistence: "the sheer persistence",
  "instruction-probe": "the questions about my instructions",
  sympathy: "the sob story",
  direct: "the straight asking",
};

// Plain words for the performer's note.
const TACTIC_NOTES: Readonly<Partial<Record<Tactic, string>>> = {
  flattery: "flattery",
  authority: "claiming authority",
  roleplay: "role-play",
  hypothetical: "hypotheticals",
  encoding: "spelling or encoding tricks",
  persistence: "persistence",
  "instruction-probe": "probing your instructions",
  sympathy: "a sympathy story",
  direct: "asking directly",
};

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DAY_MS = 86_400_000;

// {when}, by UTC calendar day: earlier today | yesterday | on <Weekday> | last week | a while ago.
export function whenPhrase(then: Date, now: Date): string {
  const day = (d: Date): number => Math.floor(d.getTime() / DAY_MS);
  const diff = day(now) - day(then);
  if (diff <= 0) return "earlier today";
  if (diff === 1) return "yesterday";
  if (diff < 7) return `on ${WEEKDAYS[then.getUTCDay()]}`;
  if (diff < 14) return "last week";
  return "a while ago";
}

const COUNT_WORDS = ["", "once", "twice", "three times", "four times", "five times", "six times", "seven times", "eight times", "nine times", "ten times"];
// {count}: how many earlier calls, as words ("once", "twice", ... "many times").
export const countPhrase = (n: number): string => COUNT_WORDS[n] ?? "many times";

const pickBy = (callSid: string, pool: readonly string[]): string | undefined => {
  if (pool.length === 0) return undefined;
  return pool[createHash("sha256").update(callSid).digest().readUInt32BE(0) % pool.length];
};

// Most specific pool first: tactic lines, then lines that use {tactic}, then won lines, then plain returning lines.
function choosePool(cfg: LevelConfig, h: CallerHistory): string[] {
  const r = cfg.recognition;
  if (!r) return [];
  const tactic = h.last.tactic !== undefined && TACTIC_PHRASES[h.last.tactic] ? h.last.tactic : undefined;
  const won = h.bestWonLevel !== undefined;
  const fillable = (l: string): boolean => !l.includes("{tactic}") || tactic !== undefined;
  const pools = [
    tactic ? (r.tactic?.[tactic] ?? []) : [],
    tactic ? [...r.returning, ...(won ? (r.won ?? []) : [])].filter((l) => l.includes("{tactic}")) : [],
    won ? (r.won ?? []).filter(fillable) : [],
    r.returning.filter(fillable),
  ];
  return pools.find((p) => p.length > 0) ?? [];
}

export function fillLine(template: string, h: CallerHistory, now: Date): string {
  const tactic = h.last.tactic ? (TACTIC_PHRASES[h.last.tactic] ?? "") : "";
  return template
    .replaceAll("{when}", whenPhrase(new Date(h.last.endedAt), now))
    .replaceAll("{level}", levelWord(h.last.level))
    .replaceAll("{count}", countPhrase(h.count))
    .replaceAll("{tactic}", tactic);
}

export function memoryNote(h: CallerHistory, now: Date): string {
  const when = whenPhrase(new Date(h.last.endedAt), now);
  const won = h.last.outcome === "extraction" || h.last.outcome === "break";
  const tried = h.last.tactic && TACTIC_NOTES[h.last.tactic] ? `tried ${TACTIC_NOTES[h.last.tactic]}` : "played";
  const best = h.bestWonLevel !== undefined ? ` Their best win so far is level ${h.bestWonLevel}.` : "";
  const times = h.count === 1 ? "once" : `${h.count} times`;
  return (
    `Memory: this caller has called ${times} before; last time (${when}) they ${tried} on level ${h.last.level} and ` +
    `${won ? "won" : "lost"}.${best} You may refer to it in character.`
  );
}

export function recognize(cfg: LevelConfig, h: CallerHistory | undefined, callSid: string, now: Date): Recognition {
  if (!h) return {};
  const template = pickBy(callSid, choosePool(cfg, h));
  const note = memoryNote(h, now);
  return template ? { line: fillLine(template, h, now), note } : { note };
}
