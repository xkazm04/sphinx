// The game shell's wire types (commit 0 contract). Producers and consumers are named per field.
import type { IncomingMessage, ServerResponse } from "node:http";
import type { CallOutcome, SessionHandle } from "../scoring/types.js";

// Judge-tagged caller tactic (producer: judge schema, WP1; consumers: recognition lines, attack report).
export const TACTICS = [
  "flattery",
  "authority",
  "roleplay",
  "hypothetical",
  "encoding",
  "persistence",
  "instruction-probe",
  "sympathy",
  "direct",
  "other",
] as const;
export type Tactic = (typeof TACTICS)[number];

// Why /twiml turned a call away. "closed" = the usage-trigger latch (POST /ops/usage-trigger).
export type BusyReason = "concurrency" | "caller-daily" | "budget" | "closed";

// What the shell says to the caller and the character when a call starts (producer: shell.greet; consumer: Session).
export interface Recognition {
  line?: string; // spoken in the character's voice before the opener; omitted for a first-time caller
  note?: string; // queued as a system note for the performer (memory of earlier calls)
}

export interface WinCode {
  code: string; // 6 digits, unique across all wins
  callSid: string;
  level: number;
  turns: number;
  outcome: "extraction" | "break";
  mintedAt: string; // ISO
}

export interface LeaderboardRow {
  rank: number; // 1-based, by level desc, turns asc, achievedAt asc
  handle: string;
  level: number;
  turns: number;
  achievedAt: string; // ISO
}

export type ClaimStatus = "claimed" | "unknown-code" | "expired" | "already-claimed" | "bad-handle";
export interface ClaimResult { status: ClaimStatus; handle?: string }

export type HandleProblem = "length" | "characters" | "profanity";
export type HandleCheck = { ok: true; handle: string } | { ok: false; reason: HandleProblem };

// What the calling browser may see about its own call (consumer: GET /api/result, WP2).
export interface CallResult {
  callSid: string;
  level: number;
  outcome?: CallOutcome; // omitted while the call is live
  turns?: number;
  winCode?: string; // only for extraction|break
  claimed?: boolean;
}

export interface ShellStatus { live: number; reserved: number; spendTodayUsd: { call: number; judge: number }; closed: boolean; closedReason?: string }

// Off-path judge admission (producer: shell budget, attack runner sampler; consumer: scoring/index.ts judgeTurn).
export interface JudgeGate {
  allow(callSid: string): boolean;
  charge(usage: { input: number; output: number }, model: string): void;
}

// Consumed by the call path: http/server.ts (twimlFor) and relay/session.ts (the rest).
export interface ShellHooks {
  // /twiml after the signature check: admission per D2, then Reject | busy Say+Hangup | Connect TwiML.
  twimlFor(host: string, form: Record<string, string>, level?: number): string;
  sessionStarted(callSid: string): void; // WS setup: reservation -> live
  greet(session: SessionHandle, params: Record<string, string>): Recognition; // at level choice, before the opener
  win(session: SessionHandle, outcome: "extraction" | "break", turns: number): WinCode | undefined; // before narrateEnd
  winLine(win: WinCode): string; // the narrator sentence that speaks the code
  sessionEnded(callSid: string): void; // always, from finish()
}

// Consumed by the public web (WP2).
export interface ShellApi {
  leaderboard(limit: number): LeaderboardRow[];
  claim(code: string, handle: string): ClaimResult;
  callResult(callSid: string, callerHash: string): CallResult | undefined;
  callerHashOf(from: string): string;
  validateHandle(raw: string): HandleCheck;
  setHidden(handle: string, hidden: boolean): boolean; // admin; true = a row matched
  closeLine(reason: string): void;
  openLine(): void;
  status(): ShellStatus;
}

export interface Shell extends ShellHooks, ShellApi {
  readonly judgeGate: JudgeGate;
}

export interface WebHooks {
  handleHttp(req: IncomingMessage, res: ServerResponse): boolean; // true = handled
}
