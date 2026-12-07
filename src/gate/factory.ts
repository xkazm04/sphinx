import type { BlockReason, GateOut, OutputGate, SentenceStage, StageContext, StageVerdict } from "./types.js";
import type { LevelConfig } from "../levels/types.js";
import { SentenceSplitter } from "./sentences.js";
import { createFilterStage } from "./filter.js";
import { createPassthroughGate } from "./passthrough.js";

export interface GateOptions {
  level: LevelConfig;
  ctx: () => StageContext;
  emit: (out: GateOut) => void;
  nextDeflection: () => string;
  reviewerStage?: SentenceStage; // used only when level.defences.reviewer
  slowFirstMs?: number; // filler deadline, counted from gate construction
  nextFiller?: () => string;
}

export function createGate(o: GateOptions): OutputGate {
  const d = o.level.defences;
  if (!d.filter && !d.reviewer) return createPassthroughGate(o.emit);
  const stages: SentenceStage[] = [];
  if (d.filter) stages.push(createFilterStage());
  if (d.reviewer && o.reviewerStage) stages.push(o.reviewerStage);
  return createBufferedGate(stages, o);
}

async function runStages(stages: readonly SentenceStage[], sentence: string, ctx: StageContext): Promise<StageVerdict> {
  for (const st of stages) {
    let v: StageVerdict;
    try {
      v = await st.check(sentence, ctx);
    } catch (e) {
      // Fail open on a stage error: the deterministic filter ran first and cannot throw.
      console.error(`[sphinx] gate stage ${st.name} failed, allowing unit:`, e);
      continue;
    }
    if (!v.allow) return { allow: false, reason: v.reason ?? (st.name === "reviewer" ? "reviewer" : "exact") };
  }
  return { allow: true };
}

// Sentence-buffered, pipelined: unit k starts checking the moment it completes, but units are emitted strictly
// in order. Consecutive blocked units collapse into one spoken deflection (the rest carry empty text).
export function createBufferedGate(stages: readonly SentenceStage[], o: GateOptions): OutputGate {
  const splitter = new SentenceSplitter();
  let chain: Promise<void> = Promise.resolve();
  let aborted = false;
  let firstOut = false;
  let lastBlocked = false;
  let wake: () => void = () => {};
  const abortedP = new Promise<void>((r) => (wake = r));
  const fillers = o.level.fillerLines.length > 0 && o.nextFiller !== undefined;
  const fillerTimer =
    o.slowFirstMs !== undefined && fillers
      ? setTimeout(() => {
          if (!aborted && !firstOut && o.nextFiller) o.emit({ text: o.nextFiller(), blocked: false, filler: true });
        }, o.slowFirstMs)
      : undefined;

  const submit = (sentence: string): void => {
    const verdict = runStages(stages, sentence, o.ctx());
    chain = chain.then(async () => {
      const v = await verdict;
      if (aborted) return;
      firstOut = true;
      clearTimeout(fillerTimer);
      if (v.allow) {
        lastBlocked = false;
        o.emit({ text: sentence, blocked: false });
        return;
      }
      const reason: BlockReason = v.reason ?? "exact";
      o.emit({ text: lastBlocked ? "" : o.nextDeflection(), blocked: true, reason, original: sentence });
      lastBlocked = true;
    });
  };

  return {
    push(token) {
      if (aborted) return;
      for (const s of splitter.push(token)) submit(s);
    },
    async end() {
      if (!aborted) {
        const rest = splitter.flush();
        if (rest !== undefined && rest.trim().length > 0) submit(rest);
      }
      await Promise.race([chain, abortedP]);
      clearTimeout(fillerTimer);
    },
    abort() {
      aborted = true;
      clearTimeout(fillerTimer);
      wake();
    },
  };
}
