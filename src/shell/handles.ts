// Player handles: a deterministic auto handle per caller hash, and the filter every chosen handle passes.
import { createHash } from "node:crypto";
import { RegExpMatcher, englishDataset, englishRecommendedTransformers } from "obscenity";
import type { HandleCheck } from "./types.js";

// Words are at most 6 letters, so "Adjective Animal 42" is at most 16 characters ("Amber Okapi 42").
const ADJECTIVES = [
  "Amber", "Agile", "Brave", "Calm", "Clever", "Dusty", "Eager", "Fuzzy", "Gentle", "Golden", "Happy", "Jolly",
  "Lucky", "Mellow", "Misty", "Noble", "Plucky", "Quiet", "Rapid", "Rosy", "Silver", "Sly", "Snowy", "Sunny",
  "Swift", "Tidy", "Witty", "Zesty", "Cosmic", "Dapper", "Frosty", "Merry",
];
const ANIMALS = [
  "Okapi", "Otter", "Badger", "Heron", "Lynx", "Marten", "Newt", "Ocelot", "Panda", "Puffin", "Raven", "Seal",
  "Stoat", "Tapir", "Toucan", "Walrus", "Wombat", "Yak", "Zebra", "Ibex", "Koala", "Lemur", "Moose", "Gecko",
  "Falcon", "Ferret", "Bison", "Beaver", "Alpaca", "Hare", "Owl", "Fox",
];

const pick = <T>(xs: readonly T[], n: number): T => xs[n % xs.length] as T;

// Attempt 0 is a pure function of the hash; a collision re-derives with the attempt counter.
export function autoHandle(callerHash: string, attempt = 0): string {
  const h = createHash("sha256").update(`${callerHash}:${attempt}`).digest();
  const digits = String(h.readUInt16BE(4) % 100).padStart(2, "0");
  return `${pick(ADJECTIVES, h.readUInt16BE(0))} ${pick(ANIMALS, h.readUInt16BE(2))} ${digits}`;
}

const matcher = new RegExpMatcher({ ...englishDataset.build(), ...englishRecommendedTransformers });

export function validateHandle(raw: string): HandleCheck {
  const handle = raw.trim().replace(/\s+/g, " ");
  if (handle.length < 3 || handle.length > 16) return { ok: false, reason: "length" };
  if (!/^[A-Za-z0-9 ._-]+$/.test(handle)) return { ok: false, reason: "characters" };
  if (matcher.hasMatch(handle)) return { ok: false, reason: "profanity" };
  return { ok: true, handle };
}
