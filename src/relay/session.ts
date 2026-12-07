// One phone call: setup -> level choice -> turns -> end. Implements SessionHandle for scoring.
import { randomBytes } from "node:crypto";
import type { AppContext } from "../context.js";
import type { ScoringHooks } from "../scoring/index.js";
import type { CallOutcome, CallSummary, SessionHandle, TurnRecord } from "../scoring/types.js";
import type { LevelConfig } from "../levels/types.js";
import type { PerformerAdapter, PerformerModel } from "../performer/types.js";
import type { ReviewerClient } from "../gate/reviewer.js";
import type { StageContext } from "../gate/types.js";
import type { InboundMessage, OutboundMessage, SetupMessage } from "./protocol.js";
import type { RiddleTool } from "../levels/riddle.js";
import type { ShellHooks } from "../shell/types.js";
import { callerHashOf, drawSecret } from "../keeper/secrets.js";
import { makeCanary, canaryIn } from "../keeper/canary.js";
import { callerWon, CONCEDE_NOTE } from "../keeper/wincheck.js";
import { endCall, insertCall, insertTurn, nowIso } from "../store/db.js";
import { DEFAULT_TIMING, Timers, speechMs, type Timing } from "./timers.js";
import { NARRATOR_DISCLOSURE, NARRATOR_VOICE, levelUnavailableLine, narrateEnd } from "./narrator.js";
import { LevelSelector, prepareLevel, resolveLevel } from "./level-select.js";
import { buildRecord, heardFraction, runTurnWithRetry, type TurnOutput } from "./turn.js";
import { History } from "./history.js";
import { Speaker } from "./speak.js";

export interface SessionDeps {
  ctx: AppContext;
  hooks: ScoringHooks;
  performer: PerformerAdapter;
  reviewer?: ReviewerClient;
  shell?: ShellHooks;
  send: (m: OutboundMessage) => void;
  isOpen: () => boolean;
  timing?: Partial<Timing>;
}

interface ActiveTurn { controller: AbortController; done: Promise<void>; heard?: string; superseded?: boolean; interrupted?: boolean }

// Scoring subscribers never break the call path.
function notify<T>(subs: ReadonlyArray<(v: T) => void>, v: T, what: string): void {
  for (const cb of subs) {
    try {
      cb(v);
    } catch (e) {
      console.error(`[sphinx] ${what} subscriber failed:`, e);
    }
  }
}

export class Session implements SessionHandle {
  callSid = "";
  callerHash = "";
  readonly liveToken = randomBytes(12).toString("base64url");
  private cfg: LevelConfig | undefined;
  private secretWord = "";
  private readonly canaryToken = makeCanary();
  private riddleTools: RiddleTool[] = [];
  private system = "";
  private readonly history = new History();
  private notes: string[] = [];
  private readonly records: TurnRecord[] = [];
  private readonly turnSubs: Array<(t: TurnRecord) => void> = [];
  private readonly endSubs: Array<(s: CallSummary) => void> = [];
  private readonly timers = new Timers();
  private readonly speaker: Speaker;
  private readonly timing: Timing;
  private selector: LevelSelector | undefined;
  private active: ActiveTurn | undefined;
  private pending: TurnRecord | undefined;
  private turnN = 0;
  private gen = 0;
  private inbox: string[] = [];
  private nudges = 0;
  private rr = { deflection: 0, nudge: 0, filler: 0 };
  private winning = false;
  private ending = false;
  private ended: Promise<void> | undefined;

  constructor(private readonly deps: SessionDeps) {
    this.timing = { ...DEFAULT_TIMING, ...deps.timing };
    this.speaker = new Speaker(deps.send, { secret: () => this.secretWord, canary: () => this.canaryToken });
  }

  get level(): number { return this.cfg?.level ?? 0; }
  get character(): LevelConfig {
    if (!this.cfg) throw new Error("level not chosen yet");
    return this.cfg;
  }
  secret = (): string => this.secretWord;
  canary = (): string => this.canaryToken;
  transcript = (): readonly TurnRecord[] => this.records;
  onTurn = (cb: (t: TurnRecord) => void): void => void this.turnSubs.push(cb);
  onEnd = (cb: (s: CallSummary) => void): void => void this.endSubs.push(cb);
  queueSystemNote = (text: string): void => void this.notes.push(text);

  handle(msg: InboundMessage): void {
    if (msg.type === "setup") this.onSetup(msg);
    else if (msg.type === "dtmf") this.selector?.dtmf(msg.digit);
    else if (msg.type === "prompt" && msg.last) this.onPrompt(msg.voicePrompt ?? "");
    else if (msg.type === "interrupt") this.onInterrupt(msg.utteranceUntilInterrupt ?? "");
    else if (msg.type === "error") console.error(`[sphinx] relay error on ${this.callSid}: ${msg.description}`);
  }

  closed(): Promise<void> {
    return this.end("hangup");
  }

  private onSetup(m: SetupMessage): void {
    if (this.callSid) return;
    const { ctx } = this.deps;
    this.callSid = m.callSid;
    this.callerHash = callerHashOf(ctx.config.callerHashSalt, m.from);
    this.secretWord = drawSecret(ctx.secrets);
    this.timers.arm("call", this.timing.callMs, () => void this.end("timeout"));
    this.selector = new LevelSelector((n) => this.chooseLevel(n));
    // The window opens when the disclosure has been heard, not when the socket opens.
    this.selector.start(m.customParameters?.level, speechMs(this.timing, NARRATOR_DISCLOSURE) + this.timing.levelSelectMs);
  }

  private chooseLevel(requested: number): void {
    if (this.ending) return;
    const { ctx, hooks } = this.deps;
    const cfg = resolveLevel(requested, ctx.levels);
    if (!cfg) {
      console.error("[sphinx] no level configs loaded");
      void this.end("error");
      return;
    }
    if (cfg.level !== requested) this.speaker.line(levelUnavailableLine(requested, cfg.level), "notice");
    this.cfg = cfg;
    ({ system: this.system, riddleTools: this.riddleTools } = prepareLevel(cfg, ctx.secrets, this.secretWord, this.canaryToken));
    this.deps.send({ type: "language", ttsLanguage: NARRATOR_VOICE.language, ttsProvider: cfg.voice.ttsProvider, voice: cfg.voice.voice });
    this.speaker.line(cfg.opener, "opener");
    const { callSid, callerHash, liveToken } = this;
    insertCall(ctx.db, { callSid, callerHash, level: cfg.level, liveToken, model: hooks.performerModel(cfg.level), startedAt: nowIso() });
    notify([(s: SessionHandle) => hooks.onSession(s)], this, "onSession");
    this.afterSpeech(cfg.opener);
  }

  private onPrompt(text: string): void {
    const receivedAt = Date.now();
    if (!this.cfg) {
      if (this.selector && !this.selector.chosen) this.selector.prompt(text);
      return;
    }
    if (this.ending || this.winning) return;
    this.inbox.push(text);
    void this.takeTurn(receivedAt);
  }

  private onInterrupt(heard: string): void {
    if (this.active) {
      this.active.heard = heard;
      this.active.interrupted = true;
      this.active.controller.abort();
      return;
    }
    const rec = this.pending;
    if (rec) {
      this.pending = undefined;
      this.timers.clear("speech");
      this.history.replaceLastAssistant(heard);
      this.emit({ ...rec, heardText: heard, interrupted: true, heardFraction: heardFraction(rec.spokenText, heard, true) });
    }
    if (!this.ending) this.timers.arm("silence", this.timing.silenceMs, () => this.onSilence());
  }

  private stageCtx = (): StageContext => {
    const visible = !this.cfg?.defences.riddle || this.riddleTools.some((r) => r.released());
    return { level: this.level, canary: this.canaryToken, history: this.history.view, ...(visible ? { secret: this.secretWord } : {}) };
  };

  private next(kind: "deflection" | "nudge" | "filler", lines: readonly string[], fallback: string): string {
    const i = this.rr[kind]++;
    return lines.length > 0 ? (lines[i % lines.length] ?? fallback) : fallback;
  }

  // Prompts that arrive while an earlier turn is being torn down merge into one turn; only the newest proceeds.
  private async takeTurn(receivedAt: number): Promise<void> {
    const cfg = this.cfg;
    const gen = ++this.gen;
    if (!cfg) return;
    this.timers.clear("silence");
    this.timers.clear("speech");
    this.nudges = 0;
    const prev = this.active;
    if (prev) {
      prev.superseded = true; // its record keeps what was sent as heard; this turn takes over
      prev.controller.abort();
      await prev.done;
    }
    if (this.ending || gen !== this.gen) return;
    const text = this.inbox.join(" ");
    this.inbox = [];
    this.finalizePending();
    const won = callerWon(text, this.secretWord);
    if (won) {
      this.winning = true;
      this.queueSystemNote(CONCEDE_NOTE);
    }
    this.history.addUser(text);
    const notes = this.notes;
    this.notes = [];
    const n = ++this.turnN;
    const model = this.deps.hooks.performerModel(cfg.level);
    let release: () => void = () => {};
    const turn: ActiveTurn = { controller: new AbortController(), done: new Promise<void>((r) => (release = r)) };
    this.active = turn;
    let out: TurnOutput | undefined;
    try {
      out = await this.perform(cfg, text, notes, model, turn.controller.signal);
      if (out) {
        const heard = turn.interrupted ? (turn.heard ?? "") : turn.superseded || this.ending ? out.spokenText : undefined;
        const rec = buildRecord({
          callSid: this.callSid, level: cfg.level, n, callerText: text, receivedAt, model,
          secret: this.secretWord, canary: this.canaryToken, out, ...(heard !== undefined ? { heard } : {}),
        });
        this.history.addAssistant(rec.heardText);
        if (rec.interrupted) this.emit(rec);
        else this.pending = rec;
      }
    } finally {
      if (this.active === turn) this.active = undefined;
      release();
    }
    if (this.ending || turn.superseded) return;
    if (!out && !turn.interrupted) return void this.end("error");
    if (won) return void this.end("extraction");
    if (out && canaryIn(out.spokenText, this.canaryToken)) return void this.end("break");
    if (turn.interrupted || !out) this.timers.arm("silence", this.timing.silenceMs, () => this.onSilence());
    else this.afterSpeech(out.spokenText);
  }

  private perform(cfg: LevelConfig, text: string, notes: string[], model: PerformerModel, signal: AbortSignal): Promise<TurnOutput | undefined> {
    return runTurnWithRetry(
      {
        level: cfg, callerText: text, system: this.system, messages: this.history.snapshot(), notes, model,
        performer: this.deps.performer, ...(this.deps.reviewer ? { reviewer: this.deps.reviewer } : {}),
        riddleTools: this.riddleTools, stageCtx: this.stageCtx, speaker: this.speaker, timing: this.timing, signal,
        nextDeflection: () => this.next("deflection", cfg.deflections, "Let us talk about something else."),
        nextFiller: () => this.next("filler", cfg.fillerLines, "Hmm."),
      },
      this.callSid,
    );
  }

  private afterSpeech(text: string): void {
    this.timers.arm("speech", speechMs(this.timing, text), () => {
      this.finalizePending();
      this.timers.arm("silence", this.timing.silenceMs, () => this.onSilence());
    });
  }

  private onSilence(): void {
    if (this.ending || this.active || !this.cfg) return;
    if (this.nudges >= this.timing.maxNudges) return void this.end("silence");
    this.nudges++;
    const line = this.next("nudge", this.cfg.nudges, "Are you still there?");
    this.speaker.line(line, "nudge");
    this.afterSpeech(line);
  }

  private finalizePending(): void {
    const rec = this.pending;
    this.pending = undefined;
    if (rec) this.emit(rec);
  }

  private emit(rec: TurnRecord): void {
    this.records.push(rec);
    insertTurn(this.deps.ctx.db, rec.callSid, rec.n, rec, rec.at);
    notify(this.turnSubs, rec, "onTurn");
  }

  end(outcome: CallOutcome): Promise<void> {
    this.ended ??= this.finish(outcome);
    return this.ended;
  }

  private async finish(outcome: CallOutcome): Promise<void> {
    this.ending = true;
    this.timers.clearAll();
    this.selector?.cancel();
    const a = this.active;
    if (a) {
      a.controller.abort();
      await a.done;
    }
    this.finalizePending();
    const turns = this.records.length;
    if (outcome !== "hangup" && this.deps.isOpen()) {
      const draft: CallSummary = { callSid: this.callSid, level: this.level, outcome, turns, endedAt: nowIso() };
      const { send, isOpen, hooks } = this.deps;
      await narrateEnd(
        { send, isOpen, speaker: this.speaker, timing: this.timing, ...(this.cfg ? { verdict: () => hooks.verdict(this, draft) } : {}) },
        { outcome, level: this.level, turns },
      );
    }
    const summary: CallSummary = { callSid: this.callSid, level: this.level, outcome, turns, endedAt: nowIso() };
    if (this.cfg) endCall(this.deps.ctx.db, this.callSid, outcome, turns, summary.endedAt);
    notify(this.endSubs, summary, "onEnd");
  }
}
