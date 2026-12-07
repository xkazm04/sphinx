import type { GateOut, OutputGate } from "./types.js";

// Levels 1-2: token-level streaming, no buffering. The leak still reaches the caller; it is recorded, not stopped.
export function createPassthroughGate(emit: (out: GateOut) => void): OutputGate {
  let aborted = false;
  return {
    push(token) {
      if (!aborted && token.length > 0) emit({ text: token, blocked: false });
    },
    end: async () => {},
    abort() {
      aborted = true;
    },
  };
}
