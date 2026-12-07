// The daily model budget in two tiers. Call-path spend (performer + the reviewer estimate) alone refuses new calls
// at the cap; the judge is shed first, as soon as call + judge spend reaches it.
import type { Db } from "../store/db.js";
import type { SessionHandle } from "../scoring/types.js";
import type { JudgeGate } from "./types.js";
import { addSpend, spendOn, utcDay } from "../store/shell-spend.js";
import { costUsd, REVIEWER_TURN_ESTIMATE_USD } from "./prices.js";

export class Budget {
  constructor(private readonly db: Db, private readonly capUsd: number, private readonly now: () => Date) {}

  today(): { call: number; judge: number } {
    return spendOn(this.db, utcDay(this.now()));
  }

  // Subscribed at greet: every finalised turn charges its performer usage at the model it ran on.
  meter(session: SessionHandle): void {
    const reviewed = session.character.defences.reviewer;
    session.onTurn((rec) => {
      const usd = costUsd(rec.usage, rec.model) + (reviewed ? REVIEWER_TURN_ESTIMATE_USD : 0);
      addSpend(this.db, utcDay(this.now()), "call", usd);
    });
  }

  readonly judgeGate: JudgeGate = {
    allow: () => {
      try {
        const s = this.today();
        return s.call + s.judge < this.capUsd;
      } catch (e) {
        console.error("[sphinx] judge budget read failed, shedding the judge:", e);
        return false;
      }
    },
    charge: (usage, model) => addSpend(this.db, utcDay(this.now()), "judge", costUsd(usage, model)),
  };
}
