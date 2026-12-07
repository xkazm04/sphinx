import type Anthropic from "@anthropic-ai/sdk";

export type BlockReason = "exact" | "phonetic" | "spelled" | "reversed" | "canary" | "reviewer";

// One unit cleared for speech. Blocked units carry the deflection line in `text`.
export interface GateOut { text: string; blocked: boolean; reason?: BlockReason; original?: string; filler?: boolean }

export interface StageContext {
  level: number;
  secret?: string; // absent on level 5 until released
  canary: string;
  history: readonly Anthropic.MessageParam[];
}
export interface StageVerdict { allow: boolean; reason?: BlockReason }

// A per-sentence check. Sync stages (the deterministic filter) and async stages (the reviewer) share it.
export interface SentenceStage {
  name: string;
  check(sentence: string, ctx: StageContext): StageVerdict | Promise<StageVerdict>;
}

// Tokens in, cleared text out through the `emit` callback given at construction, in order.
export interface OutputGate {
  push(token: string): void;
  end(): Promise<void>; // resolves once every pending unit has been emitted
  abort(): void; // interrupt: drop everything pending, emit nothing more
}
