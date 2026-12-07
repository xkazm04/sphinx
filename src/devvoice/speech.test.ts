import { describe, expect, it } from "vitest";
import { SpeechQueue } from "./speech.js";
import type { BridgeMessage } from "./wire.js";

// A fake synth: 10 samples per character at 1 kHz, so positions are easy to reason about.
function rig(): { q: SpeechQueue; said: Array<{ id: number; text: string }>; frames: Buffer[]; release: () => void } {
  const said: Array<{ id: number; text: string }> = [];
  const frames: Buffer[] = [];
  let gate: (() => void) | undefined;
  let blocked = false;
  const synth = async (text: string): Promise<{ samples: Float32Array; sampleRate: number }> => {
    if (blocked) await new Promise<void>((r) => (gate = r));
    return { samples: new Float32Array(text.length * 10), sampleRate: 1000 };
  };
  const q = new SpeechQueue({ synth }, {
    json: (m: BridgeMessage) => {
      if (m.type === "say") said.push({ id: m.id, text: m.text });
    },
    audio: (b) => frames.push(b),
  });
  return {
    q,
    said,
    frames,
    release: () => {
      blocked = !blocked;
      gate?.();
    },
  };
}
const voice = { kokoro: "af_heart", label: "t" };

describe("speech queue barge-in", () => {
  it("reports full sentences plus a proportional prefix of the cut one", async () => {
    const { q, said } = rig();
    q.say("One two.", voice, 1);
    q.say("Three four five.", voice, 1);
    await q.drained();
    expect(said.map((s) => s.text)).toEqual(["One two.", "Three four five."]);
    q.position(1, 80, true);
    q.position(2, 40, false);
    expect(q.playing).toBe(true);
    q.stop();
    const h = q.heard([{ id: 2, samples: 80 }]); // 80 of 160 samples
    expect(h.text).toBe("One two. Three fo");
    expect(h.durationMs).toBe(160);
    expect(q.playing).toBe(false);
  });

  it("drops sentences queued after the stop", async () => {
    const { q, said, release } = rig();
    q.say("Heard.", voice, 1);
    await q.drained();
    release(); // block the next synth
    q.say("Rendering when cut.", voice, 1);
    q.stop();
    release();
    await q.drained();
    expect(said.map((s) => s.text)).toEqual(["Heard."]);
    expect(q.heard([{ id: 1, samples: 30 }]).text).toBe("Hea");
  });

  it("a barge-in during synthesis of a new utterance reports nothing heard of it", async () => {
    const { q, release } = rig();
    q.say("Old line.", voice, 1);
    await q.drained();
    q.position(1, 90, true);
    release();
    q.say("New line that never played.", voice, 2);
    expect(q.playing).toBe(true);
    q.stop();
    release();
    expect(q.heard([])).toEqual({ text: "", durationMs: 0 });
  });

  it("is not playing once every sentence reported done", async () => {
    const { q } = rig();
    q.say("Hi.", voice, 1);
    await q.drained();
    q.position(1, 30, true);
    expect(q.playing).toBe(false);
  });
});
