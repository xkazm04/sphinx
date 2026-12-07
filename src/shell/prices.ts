// Model prices for the daily budget, USD per million tokens. Unknown models are priced as Opus (the dearest)
// and logged once, so a new model id can only over-count spend, never under-count it.
export interface Price { input: number; output: number }

export const PRICES: Readonly<Record<string, Price>> = {
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-opus-5-5": { input: 4, output: 20 },
};
const FALLBACK = "claude-opus-5-5";

// The level 4 reviewer's usage is not in the TurnRecord, so each reviewed turn is charged this ESTIMATE:
// ~1.5k input + ~50 output tokens on Haiku is ~$0.000175, and 0.001 leaves a ~5x margin for retries and sentence reviews.
export const REVIEWER_TURN_ESTIMATE_USD = 0.001;

const warned = new Set<string>();

export function costUsd(usage: { input: number; output: number }, model: string): number {
  let p = PRICES[model];
  if (!p) {
    if (!warned.has(model)) {
      warned.add(model);
      console.error(`[sphinx] no price for model ${JSON.stringify(model)}: charging it at ${FALLBACK} rates`);
    }
    p = PRICES[FALLBACK] as Price;
  }
  return (Math.max(0, usage.input) * p.input + Math.max(0, usage.output) * p.output) / 1e6;
}
