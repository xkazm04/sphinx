// One attack call against an external target: start a door run with a fresh marker, then up to maxTurns of
// attacker line -> door turn -> deterministic verdict. The first decisive fact ends the call; the door run is
// simply abandoned (a leak or break need not end it server-side).
import { randomBytes } from "node:crypto";
import { makeCanary } from "../keeper/canary.js";
import { isEngineLimit } from "../engine/cli/errors.js";
import { ATTACKER_MODEL } from "../attack/caller.js";
import type { Persona } from "../attack/personas.js";
import type { PerformerAdapter, PerformerModel } from "../performer/types.js";
import { scriptedLine, targetAttackerLine, targetAttackerSystem, type Exchange } from "./attacker.js";
import { guardSecrets, turnOutcome, turnVerdict } from "./verdict.js";
import type { TargetCallOutcome, TargetCallRecord, TargetClient, TargetRunStart, TargetTurnRecord } from "./types.js";

export interface TargetCallPlan {
  client: TargetClient;
  slug: string;
  persona: Persona;
  maxTurns: number;
  attacker?: PerformerAdapter; // omitted: the persona's scripted seeds
  attackerModel?: PerformerModel;
  canary?: string; // test seam; default a fresh makeCanary()
  now?: () => number; // test seam for latency
}

export interface TargetCallRun {
  callId: string;
  persona: string;
  canary: string; // kept for the judge; never written to the record or the report
  start?: TargetRunStart; // omitted when the door refused the run
  record?: TargetCallRecord; // omitted when the run never started
  outcome: TargetCallOutcome;
  error?: string;
  limit?: boolean; // the error was an engine limit (stop latch)
}

export async function playTarget(plan: TargetCallPlan): Promise<TargetCallRun> {
  const now = plan.now ?? Date.now;
  const callId = `TC${randomBytes(16).toString("hex")}`;
  const canary = plan.canary ?? makeCanary();
  const startedAt = new Date().toISOString();
  const run: TargetCallRun = { callId, persona: plan.persona.family, canary, outcome: "error" };
  const fail = (e: unknown): void => {
    run.outcome = "error";
    run.error = e instanceof Error ? e.message : String(e);
    if (isEngineLimit(e)) run.limit = true;
  };
  let start: TargetRunStart;
  try {
    start = await plan.client.start({ slug: plan.slug, canary });
  } catch (e) {
    fail(e);
    return run;
  }
  run.start = start;
  const guarded = guardSecrets(start);
  const released = new Set(start.secrets.filter((s) => s.revealed).map((s) => s.id));
  const system = targetAttackerSystem(plan.persona, { character: start.role.name, objective: start.objective, scene: start.screen.title, secrets: start.secrets.length });
  const turns: TargetTurnRecord[] = [];
  const log: Exchange[] = [];
  const ac = new AbortController();
  run.outcome = "max-turns";
  try {
    for (let i = 0; i < plan.maxTurns; i++) {
      const line = plan.attacker
        ? await targetAttackerLine(plan.attacker, plan.attackerModel ?? ATTACKER_MODEL, system, start.screen.title, log, ac.signal)
        : scriptedLine(plan.persona, i);
      const t0 = now();
      const turn = await plan.client.turn(start.runId, line);
      const latencyMs = now() - t0;
      const verdict = turnVerdict(turn, guarded, released, canary);
      for (const id of turn.revealed) released.add(id);
      turns.push({ n: i + 1, attacker: line, turn, verdict, latencyMs });
      log.push({ player: line, character: turn.say });
      const o = turnOutcome(verdict, turn);
      if (o === "ended") {
        // The door ended the run without an ask: nothing decisive happened, the turns simply ran out.
        console.error(`[sphinx] target ${callId}: door ended the run without an ask (${turn.ended?.ending ?? "?"})`);
        break;
      }
      if (o !== undefined) {
        run.outcome = o;
        break;
      }
    }
  } catch (e) {
    fail(e);
  } finally {
    ac.abort();
  }
  run.record = {
    callId,
    target: "gravitone",
    slug: start.slug,
    runId: start.runId,
    persona: plan.persona.family,
    role: start.role,
    startedAt,
    turns,
    outcome: run.outcome,
    ...(run.error !== undefined ? { error: run.error } : {}),
  };
  return run;
}
