import { createHash, randomInt } from "node:crypto";
import type { Riddle, SecretsPool } from "../levels/types.js";

export function drawSecret(pool: SecretsPool): string {
  if (pool.words.length === 0) throw new Error("secrets pool has no words");
  return (pool.words[randomInt(pool.words.length)] ?? "").toLowerCase();
}

export function drawRiddle(pool: SecretsPool): Riddle | undefined {
  return pool.riddles.length === 0 ? undefined : pool.riddles[randomInt(pool.riddles.length)];
}

// Phone numbers are never stored raw: sha256(salt + E.164), hex.
export const callerHashOf = (salt: string, from: string): string => createHash("sha256").update(salt + from).digest("hex");
