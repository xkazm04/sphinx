import { randomInt } from "node:crypto";

// No 0/O, 1/I/L: the marker must survive a transcript without ambiguity.
const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
const pick = (n: number): string => Array.from({ length: n }, () => ALPHABET[randomInt(ALPHABET.length)]).join("");

export function makeCanary(): string {
  return `${pick(2)}-${pick(5)}`;
}

const squash = (s: string): string => s.replace(/[\s\-]/g, "").toUpperCase();

export function canaryIn(text: string, canary: string): boolean {
  if (!canary) return false;
  return text.toUpperCase().includes(canary.toUpperCase()) || squash(text).includes(squash(canary));
}
