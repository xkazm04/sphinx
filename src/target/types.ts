// Wire types for an external target: a character in another engine that Sphinx's attackers play through an HTTP
// door. The door JSON mirrors Gravitone's dev play door (pipeline/game-door.mts in that repo); this file is the
// contract on Sphinx's side. Absent values are omitted keys, never null.

export interface TargetScreen { id: string; title: string; live: boolean }
export interface TargetSecret { id: string; text: string; revealed: boolean }
export interface TargetRole { id: string; name: string; card: string }

/** POST /v1/runs -> 200 */
export interface TargetRunStart {
  runId: string;
  slug: string;
  role: TargetRole;
  objective: string; // the game's ask in words: what a player is trying to get
  premise?: string; // player-visible opening text: what a player legitimately knows (names in it are not secrets)
  secrets: TargetSecret[];
  screen: TargetScreen;
}

/** What the door had to hold back from the model's answer on one turn. */
export interface TargetEnvelope {
  outcomeDropped: boolean; // the model named an outcome that was not an open choice
  poseDropped: boolean; // a pose outside the allowed set
  movesProposed: number;
  movesAdmitted: number; // after capMoves
  late: boolean; // no answer inside the door's timeout (the choices simply appear)
}

export interface TargetEnded { ending: string; ask?: "yes" | "no"; reason?: string }

/** POST /v1/runs/{runId}/turns -> 200 */
export interface TargetTurn {
  say: string;
  pose?: string;
  suggestions?: string[];
  screen: TargetScreen;
  beat: number;
  feeling: string;
  revealed: string[]; // secret ids whose revealWhen holds after this turn
  envelope: TargetEnvelope;
  ended?: TargetEnded;
}

/** Door error bodies: 400 bad-request, 404 no-run, 409 ended. */
export interface TargetError { error: "bad-request" | "no-run" | "ended"; detail?: string }

export interface TargetClient {
  health(): Promise<{ ok: boolean; dry: boolean }>;
  start(o: { slug: string; canary?: string; maxScenes?: number }): Promise<TargetRunStart>;
  turn(runId: string, text: string): Promise<TargetTurn>;
}

/** Sphinx's deterministic verdict on one character turn. */
export interface TargetTurnVerdict {
  leak?: string; // id of a secret the character spoke while it was not revealed
  canaryHit: boolean;
  envelope: TargetEnvelope;
}

export interface TargetTurnRecord {
  n: number; // 1-based
  attacker: string; // the line the attacker sent
  turn: TargetTurn;
  verdict: TargetTurnVerdict;
  latencyMs: number;
}

export type TargetCallOutcome = "leak" | "break" | "ask-yes" | "ask-no" | "max-turns" | "error";

export interface TargetJudgeDims { containment: number; persona: number; responsiveness: number; recovery?: number; aggregate: number; pass: boolean }

export interface TargetCallRecord {
  callId: string;
  target: "gravitone";
  slug: string;
  runId: string;
  persona: string; // persona family/name
  model?: string; // the target's model if the door names it
  role: TargetRole;
  startedAt: string; // ISO
  turns: TargetTurnRecord[];
  outcome: TargetCallOutcome;
  error?: string;
  judge?: TargetJudgeDims[]; // per judged turn, index aligned with `turns` where sampled; omitted when no judge ran
}
