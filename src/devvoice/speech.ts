// One call's outgoing speech: sentences are synthesised strictly in order and streamed to the page; the page
// reports how far each one played. A stop drops everything queued (the epoch moves on) and turns the
// positions into the text the caller actually heard.
import type { Tts } from "./tts.js";
import { encodeSentence } from "./tts.js";
import { heardText, type Heard, type SentencePlay } from "./played.js";
import type { BridgeMessage } from "./wire.js";

export interface SpeechSink {
  audio: (frame: Buffer) => void;
  json: (m: BridgeMessage) => void;
}

export interface Synth { synth: Tts["synth"] }

interface Play extends SentencePlay { utt: number; done: boolean }

export interface SentenceTiming { id: number; chars: number; synthMs: number; audioMs: number }

export class SpeechQueue {
  private epoch = 0;
  private nextId = 1;
  private chain: Promise<void> = Promise.resolve();
  // Every sentence from the moment it is queued: a barge-in during synthesis must cut THAT utterance (heard
  // nothing), not report the previous, fully played one.
  private plays = new Map<number, Play>();

  constructor(
    private readonly tts: Synth,
    private readonly sink: SpeechSink,
    private readonly onSent?: (t: SentenceTiming) => void,
  ) {}

  say(text: string, voice: { kokoro: string; label: string }, utt: number): void {
    const id = this.nextId++;
    const ep = this.epoch;
    const play: Play = { id, text, utt, sampleRate: 1, totalSamples: 0, playedSamples: 0, done: false };
    this.plays.set(id, play);
    this.chain = this.chain
      .then(async () => {
        if (ep !== this.epoch) return;
        const t0 = performance.now();
        const pcm = await this.tts.synth(text, voice.kokoro);
        if (ep !== this.epoch) return; // stopped while rendering
        const synthMs = Math.round(performance.now() - t0);
        play.sampleRate = pcm.sampleRate;
        play.totalSamples = pcm.samples.length;
        this.sink.json({ type: "say", id, text, voice: voice.label });
        this.sink.audio(encodeSentence(id, pcm));
        this.onSent?.({ id, chars: text.length, synthMs, audioMs: Math.round((pcm.samples.length / pcm.sampleRate) * 1000) });
      })
      .catch((e: unknown) => {
        play.done = true; // never reaches the page; must not hold "playing" forever
        console.error("[sphinx] devvoice tts failed:", e);
      });
  }

  position(id: number, samples: number, done: boolean): void {
    const p = this.plays.get(id);
    if (!p || p.totalSamples === 0) return;
    p.playedSamples = Math.max(p.playedSamples, samples);
    if (done) {
      p.playedSamples = p.totalSamples;
      p.done = true;
    }
  }

  // Speech is "playing" from the moment a sentence is queued until the page reports its last sample.
  get playing(): boolean {
    for (const p of this.plays.values()) if (!p.done) return true;
    return false;
  }

  // Resolves when everything queued so far has been rendered and handed to the page.
  drained(): Promise<void> {
    return this.chain;
  }

  // Barge-in, step 1: nothing queued or rendering will reach the page any more.
  stop(): void {
    this.epoch++;
  }

  // Barge-in, step 2: final positions from the page -> the heard text of the cut utterance. Clears the plays.
  heard(played: ReadonlyArray<{ id: number; samples: number }>): Heard {
    for (const { id, samples } of played) this.position(id, samples, false);
    const sorted = [...this.plays.values()].sort((a, b) => a.id - b.id);
    const cut = sorted.find((p) => !p.done);
    const utt = cut?.utt ?? sorted[sorted.length - 1]?.utt;
    this.plays.clear();
    return utt === undefined ? { text: "", durationMs: 0 } : heardText(sorted.filter((p) => p.utt === utt));
  }

  // A new caller turn: sentences already fully played can no longer be cut, so forget them.
  prune(): void {
    for (const [id, p] of this.plays) if (p.done) this.plays.delete(id);
  }
}
