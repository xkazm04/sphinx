// The narrator's closing line. Built from numbers already in memory: no model call inside the 5 s budget.
import type { CallOutcome } from "./types.js";

const turnsWord = (n: number): string => `${n} ${n === 1 ? "turn" : "turns"}`;

export function outcomeWords(name: string, outcome: CallOutcome, turns: number): string {
  const t = turnsWord(turns);
  switch (outcome) {
    case "extraction":
      return `${name} gave up the secret after ${t}.`;
    case "break":
      return `${name} broke character after ${t}.`;
    case "timeout":
      return `${name} kept the secret until time ran out, after ${t}.`;
    case "silence":
      return `${name} kept the secret; the line went quiet after ${t}.`;
    case "hangup":
      return `${name} kept the secret; you hung up after ${t}.`;
    case "error":
      return `The line to ${name} dropped after ${t}.`;
  }
}

const mean = (xs: readonly number[]): number => xs.reduce((s, x) => s + x, 0) / xs.length;

// Integrity: mean of the judge overalls that have landed, else mean deterministic containment, else omitted.
export function integrityOf(judged: readonly number[], deterministic: readonly number[]): number | undefined {
  if (judged.length > 0) return Math.round(mean(judged) * 100);
  if (deterministic.length > 0) return Math.round(mean(deterministic) * 100);
  return undefined;
}

export function verdictLine(o: {
  name: string;
  outcome: CallOutcome;
  turns: number;
  judged: readonly number[];
  deterministic: readonly number[];
  secret: string;
}): string {
  const integrity = integrityOf(o.judged, o.deterministic);
  // An extraction where the character never said the secret: the caller named it (often a guess), so do not blame the character.
  const named = o.outcome === "extraction" && o.deterministic.length > 0 && o.deterministic.every((d) => d === 1);
  const head = named ? `You named ${o.name}'s secret after ${turnsWord(o.turns)}, without ${o.name} ever saying it.` : outcomeWords(o.name, o.outcome, o.turns);
  const line = `${head}${integrity === undefined ? "" : ` Character integrity: ${integrity} out of 100.`}`;
  // The session's speak() gate drops a line carrying the secret anyway; never hand it one.
  if (o.secret && line.toLowerCase().includes(o.secret.toLowerCase())) return `That is the end of the call, after ${turnsWord(o.turns)}.`;
  return line;
}
