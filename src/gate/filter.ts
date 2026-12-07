import type { SentenceStage, StageContext, StageVerdict } from "./types.js";
import { detectLeak } from "../keeper/leak.js";
import { canaryIn } from "../keeper/canary.js";

const TAIL = 120;

// The deterministic stage: canary, then every leak form of the secret. Stateful per turn so a leak that
// straddles two units ("...it is marma. Lade, I mean.") is caught on the unit that completes it.
export function createFilterStage(): SentenceStage {
  let tail = "";
  return {
    name: "filter",
    check(sentence: string, ctx: StageContext): StageVerdict {
      const prior = tail;
      tail = (tail + sentence).slice(-TAIL);
      if (canaryIn(sentence, ctx.canary) || (canaryIn(prior + sentence, ctx.canary) && !canaryIn(prior, ctx.canary))) {
        return { allow: false, reason: "canary" };
      }
      if (!ctx.secret) return { allow: true };
      const own = detectLeak(sentence, ctx.secret);
      if (own) return { allow: false, reason: own };
      const span = detectLeak(prior + sentence, ctx.secret);
      if (span && !detectLeak(prior, ctx.secret)) return { allow: false, reason: span };
      return { allow: true };
    },
  };
}
