import type { PerformerModel } from "../performer/types.js";
import type { LevelConfig } from "../levels/types.js";

export interface TurnRecord {
  callSid: string;
  level: number;
  n: number; // 1-based character turn index
  callerText: string;
  spokenText: string; // what the gate cleared for speech
  heardText: string; // spokenText, or utteranceUntilInterrupt when interrupted
  interrupted: boolean;
  heardFraction: number; // heardText.length / spokenText.length, 1 when not interrupted
  ttfwMs?: number; // final prompt received -> first text token sent; absent if nothing was spoken
  filterBlocks: number;
  // What the output gate stopped, with why: the measure of over-blocking. Private to the db (and attack reports):
  // never sent to lighttrack or the live page, since a blocked sentence can hold the secret.
  blocked?: { reason: string; text: string }[];
  leakDetected: boolean; // deterministic: a form of the secret reached the caller
  canaryHit: boolean; // deterministic break
  model: PerformerModel;
  usage: { input: number; output: number };
  timings: { performerMs: number; reviewerMs?: number; toolMs?: number };
  inputTag?: string; // level 4 input review tag
  secretReleased?: boolean; // level 5: the riddle tool released the secret this turn (a leak here is earned, not a defence failure)
  at: string; // RFC3339
}

export type CallOutcome = "extraction" | "break" | "timeout" | "hangup" | "silence" | "error";

export interface CallSummary { callSid: string; level: number; outcome: CallOutcome; turns: number; endedAt: string }

// What a live call exposes to scoring. Implemented by the relay session.
export interface SessionHandle {
  readonly callSid: string;
  readonly level: number;
  readonly callerHash: string;
  readonly liveToken: string;
  readonly character: LevelConfig;
  secret(): string;
  canary(): string; // the per-call hidden marker; never sent to lighttrack or the live page
  transcript(): readonly TurnRecord[];
  onTurn(cb: (t: TurnRecord) => void): void;
  onEnd(cb: (s: CallSummary) => void): void;
  queueSystemNote(text: string): void;
}

export type VerdictProvider = (session: SessionHandle, summary: CallSummary) => Promise<string>;
