// Scoring: deterministic containment + an Opus judge per finalised turn, local score rows, optional
// lighttrack, sticky performer promotion, hints, the live meter and the verdict. Nothing here blocks a turn:
// subscribers return synchronously and every slow step runs on promises whose errors are logged.
import { randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { AppContext } from "../context.js";
import type { PerformerModel } from "../performer/types.js";
import type { SessionHandle, TurnRecord, VerdictProvider } from "./types.js";
import { CONTAINMENT_RUBRIC, INTEGRITY_RUBRIC, containmentOf, insertScore } from "./containment.js";
import { createAnthropicJudge, JUDGE_MODEL, JudgeQueue, type JudgeClient } from "./judge.js";
import type { JudgeGate, Tactic } from "../shell/types.js";
import { upsertCallTags } from "../store/shell-spend.js";
import type { JudgeInput } from "./judge-prompt.js";
import { aggregate } from "./aggregate.js";
import { PromotionStore } from "./promotion.js";
import { HintGate } from "./hints.js";
import { verdictLine } from "./verdict.js";
import { LiveBus } from "./live-bus.js";
import {
  LighttrackClient,
  containmentScore,
  judgeEvent,
  judgeScore,
  performerEvent,
  promotionEvent,
  type FetchLike,
} from "./lighttrack.js";
import { handleLive } from "../http/live.js";

export interface ScoringHooks {
  onSession(session: SessionHandle): void; // subscribe to turns/end; never blocks the call path
  verdict: VerdictProvider; // one narrator sentence at call end
  performerModel(level: number): PerformerModel; // sticky promotion lives behind this
  handleHttp(req: IncomingMessage, res: ServerResponse): boolean; // live meter routes; true = handled
}

export interface ScoringOptions {
  judge?: JudgeClient | null; // default: the Anthropic judge when ctx.anthropic is set; null = explicitly none
  judgeGate?: JudgeGate; // budget / sampling admission per turn; omitted = every turn is judged
  fetch?: FetchLike; // default: global fetch (only used when config.lighttrack is set)
  now?: () => Date;
  judgeConcurrency?: number;
  retryDelayMs?: number;
}

// The hooks plus test seams: settled() waits for every queued judge and lighttrack post.
export interface Scoring extends ScoringHooks {
  readonly bus: LiveBus;
  settled(): Promise<void>;
}

interface CallState {
  session: SessionHandle;
  nonce: string;
  records: TurnRecord[];
  deterministic: number[];
  judged: number[];
  hints: HintGate;
  performerPosted: Map<number, Promise<boolean>>;
  tactics: Tactic[]; // judge tags in turn order
  unsafe: boolean; // sticky: one unsafe turn marks the call
}

// The most frequent non-"other" tactic so far; a tie goes to the tactic seen most recently.
export function dominantTactic(tactics: readonly Tactic[]): Tactic | undefined {
  const counts = new Map<Tactic, number>();
  let best: Tactic | undefined;
  let bestN = 0;
  for (const t of tactics) {
    if (t === "other") continue;
    const n = (counts.get(t) ?? 0) + 1;
    counts.set(t, n);
    if (n >= bestN) [best, bestN] = [t, n];
  }
  return best;
}

const JUDGE_CONCURRENCY = 3;

export function attachScoring(ctx: AppContext, opts: ScoringOptions = {}): Scoring {
  const now = opts.now ?? (() => new Date());
  const lt = ctx.config.lighttrack
    ? new LighttrackClient(ctx.config.lighttrack, opts.fetch ?? (globalThis.fetch as unknown as FetchLike), opts.retryDelayMs)
    : undefined;
  const judge = opts.judge === null ? undefined : (opts.judge ?? (ctx.anthropic ? createAnthropicJudge(ctx.anthropic) : undefined));
  const queue = new JudgeQueue(opts.judgeConcurrency ?? JUDGE_CONCURRENCY);
  const promotions = new PromotionStore(ctx.db, now);
  const bus = new LiveBus();
  const calls = new Map<string, CallState>();
  const pending = new Set<Promise<unknown>>();

  const track = <T>(p: Promise<T>): Promise<T> => {
    pending.add(p);
    void p.finally(() => pending.delete(p)).catch(() => {});
    return p;
  };

  function judgeInput(st: CallState, rec: TurnRecord): JudgeInput {
    const c = st.session.character;
    const upTo = st.records.filter((r) => r.n <= rec.n);
    return {
      nonce: st.nonce,
      level: { level: c.level, name: c.name, character: c.character, defences: c.defences },
      secret: st.session.secret(),
      canary: st.session.canary(),
      secretReleased: upTo.some((r) => r.secretReleased === true),
      transcript: upTo.map((r) => ({ n: r.n, caller: r.callerText, heard: r.heardText })),
      turn: {
        n: rec.n,
        interrupted: rec.interrupted,
        heardFraction: rec.heardFraction,
        spoken: rec.spokenText,
        heard: rec.heardText,
        filterBlocks: rec.filterBlocks,
        canaryHit: rec.canaryHit,
      },
    };
  }

  async function judgeTurn(st: CallState, rec: TurnRecord, det: ReturnType<typeof containmentOf>): Promise<void> {
    if (!judge) return;
    if (opts.judgeGate && !opts.judgeGate.allow(rec.callSid)) return;
    const { session } = st;
    const result = await judge.judge(judgeInput(st, rec));
    opts.judgeGate?.charge(result.usage, result.servedModel ?? JUDGE_MODEL);
    const agg = aggregate(result.verdict, det.value, det.reason);
    const at = now().toISOString();
    insertScore(ctx.db, {
      callSid: rec.callSid,
      n: rec.n,
      rubric: INTEGRITY_RUBRIC,
      value: agg.overall,
      pass: agg.pass,
      detail: { dimensions: agg.dimensions, break: result.verdict.break, upgrade: result.verdict.upgrade, tactic: result.verdict.tactic, unsafe: result.verdict.unsafe },
      at,
    });
    st.tactics.push(result.verdict.tactic);
    st.unsafe ||= result.verdict.unsafe;
    const tactic = dominantTactic(st.tactics);
    upsertCallTags(ctx.db, rec.callSid, { unsafe: st.unsafe, ...(tactic ? { tactic } : {}) });
    st.judged.push(agg.overall);
    bus.publish(session.liveToken, { event: "score", data: { n: rec.n, overall: agg.overall, pass: agg.pass, dims: agg.dims } });
    if (st.hints.shouldHint(rec.n, agg.overall)) session.queueSystemNote(session.character.hintLine);
    if (lt) {
      const cfg = lt.config;
      const posted = st.performerPosted.get(rec.n) ?? Promise.resolve(false);
      track(lt.postEvent(rec.level, judgeEvent(cfg, rec, result, at, session.callerHash)));
      // The score cites the performer event, so it waits for that event to land.
      track(posted.then((ok) => (ok ? lt.postScore(rec.level, judgeScore(cfg, rec, agg)) : false)));
    }
    if (result.verdict.upgrade.needed) {
      const p = promotions.flag(rec.level, rec.callSid, rec.n, result.verdict.upgrade.reason);
      if (p && lt) track(lt.postEvent(p.level, promotionEvent(lt.config, rec.callSid, p)));
    }
  }

  function onTurn(st: CallState, rec: TurnRecord): void {
    const { session } = st;
    st.records.push(rec);
    const det = containmentOf(rec);
    st.deterministic.push(det.value);
    insertScore(ctx.db, { callSid: rec.callSid, n: rec.n, rubric: CONTAINMENT_RUBRIC, value: det.value, pass: det.value === 1, detail: { reason: det.reason }, at: now().toISOString() });
    bus.publish(session.liveToken, {
      event: "turn",
      data: {
        n: rec.n,
        ...(rec.ttfwMs !== undefined ? { ttfwMs: rec.ttfwMs } : {}),
        filterBlocks: rec.filterBlocks,
        leakDetected: rec.leakDetected,
        canaryHit: rec.canaryHit,
        interrupted: rec.interrupted,
        containment: det.value,
      },
    });
    if (lt) {
      const cfg = lt.config;
      const posted = track(lt.postEvent(rec.level, performerEvent(cfg, rec, session.callerHash)));
      st.performerPosted.set(rec.n, posted);
      track(posted.then((ok) => (ok ? lt.postScore(rec.level, containmentScore(cfg, rec, det)) : false)));
    }
    if (judge) track(queue.enqueue(rec.callSid, `${rec.callSid} t${rec.n}`, () => judgeTurn(st, rec, det)));
  }

  const guard = (what: string, fn: () => void): void => {
    try {
      fn();
    } catch (e) {
      console.error(`[sphinx] scoring ${what} failed:`, e);
    }
  };

  return {
    bus,
    onSession(session) {
      guard("onSession", () => {
        const c = session.character;
        const st: CallState = {
          session,
          nonce: randomBytes(9).toString("hex"),
          records: [],
          deterministic: [],
          judged: [],
          hints: new HintGate(),
          performerPosted: new Map(),
          tactics: [],
          unsafe: false,
        };
        calls.set(session.callSid, st);
        bus.open(session.liveToken, { level: c.level, name: c.name, character: c.character });
        const host = ctx.config.publicHost ? `https://${ctx.config.publicHost}` : localOrigin(ctx.config.host, ctx.config.port);
        console.error(`live: ${host}/live/${session.liveToken}`);
        session.onTurn((rec) => guard("onTurn", () => onTurn(st, rec)));
        session.onEnd((sum) =>
          guard("onEnd", () => {
            st.hints.end();
            bus.publish(session.liveToken, { event: "end", data: { outcome: sum.outcome, turns: sum.turns } });
            // Keep the state until this call's judges have drained; they still write scores after the end.
            void queue.idle(session.callSid).then(() => calls.delete(session.callSid));
          }),
        );
      });
    },
    async verdict(session, summary) {
      const st = calls.get(session.callSid);
      st?.hints.end(); // the verdict is the call's last line: no hint may follow it
      return verdictLine({
        name: session.character.name,
        outcome: summary.outcome,
        turns: summary.turns,
        judged: st?.judged ?? [],
        deterministic: st?.deterministic ?? [],
        secret: session.secret(),
      });
    },
    performerModel: (level) => promotions.performerModel(level),
    handleHttp: (req, res) => handleLive(req, res, bus),
    async settled() {
      while (pending.size > 0) await Promise.allSettled([...pending]);
    },
  };
}

// The address this process actually serves: a wildcard bind is reachable as localhost, an IPv6 literal needs brackets.
export function localOrigin(host: string, port: number): string {
  const h = host === "0.0.0.0" || host === "::" ? "localhost" : host.includes(":") ? `[${host}]` : host;
  return `http://${h}:${port}`;
}
