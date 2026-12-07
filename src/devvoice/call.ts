// One browser call: /twiml, the relay socket, mic -> STT -> prompt, text -> sentences -> TTS -> page, and
// barge-in (stop the page, read back what played, tell the server exactly what was heard).
import type { OutboundMessage } from "../relay/protocol.js";
import type { Recognizer, Listener } from "./stt.js";
import type { Tts } from "./tts.js";
import type { BridgeMessage, PageMessage } from "./wire.js";
import { SentenceChunker } from "./chunker.js";
import { SpeechQueue } from "./speech.js";
import { resolveVoice, type Resolved, type VoiceMap } from "./voices.js";
import { splitSayVoice } from "./twiml-parse.js";
import { newCallIds, openRelay, requestTwiml, type RelaySocket } from "./relay-client.js";

export interface CallDeps {
  base: URL; // loopback sphinx
  stt: Recognizer;
  tts: Tts;
  voices: VoiceMap;
  page: { json: (m: BridgeMessage) => void; audio: (b: Buffer) => void };
  stopTimeoutMs?: number;
}

type Played = Array<{ id: number; samples: number }>;
const MUTE_MS = 1500; // tokens of an interrupted utterance still in flight are dropped for this long

export class DevCall {
  private relay: RelaySocket | undefined;
  private readonly listener: Listener;
  private readonly speech: SpeechQueue;
  private readonly chunker = new SentenceChunker();
  private voice: Resolved;
  private utt = 0;
  private mutedUntil = 0;
  private barging = false;
  private stopWaiter: ((p: Played) => void) | undefined;
  private promptAt = 0;
  private ended = false;
  private vadTick = 0;

  constructor(private readonly d: CallDeps) {
    this.voice = resolveVoice(d.voices, undefined, undefined);
    this.speech = new SpeechQueue(d.tts, { json: d.page.json, audio: d.page.audio }, (t) => {
      if (this.promptAt) {
        const ms = Math.round(performance.now() - this.promptAt);
        this.promptAt = 0;
        this.d.page.json({ type: "metric", name: "first-audio", ms });
        console.error(`[sphinx] devvoice first audio ${ms} ms after the prompt (sentence synth ${t.synthMs} ms)`);
      }
    });
    this.listener = d.stt.listen({
      onSpeechStart: () => void this.onSpeechStart(),
      onUtterance: (text, t) => this.onUtterance(text, t.decodeMs),
      onLevel: (rms, speaking) => {
        if (++this.vadTick % 4 === 0) this.d.page.json({ type: "vad", rms: Math.round(rms * 1000) / 1000, speaking });
      },
    });
  }

  async start(level?: number): Promise<void> {
    const ids = newCallIds();
    const plan = await requestTwiml(this.d.base, ids, level);
    if (plan.kind === "reject") return this.finish(`call rejected${plan.reason ? ` (${plan.reason})` : ""}`);
    if (plan.kind === "say") {
      for (const l of plan.lines) {
        const v = splitSayVoice(l.voice);
        this.speech.say(l.text, resolveVoice(this.d.voices, v.ttsProvider, v.voice), this.utt++);
      }
      await this.speech.drained();
      return this.finish("the line said its piece and hung up");
    }
    if (plan.kind !== "connect") return this.finish(`twiml ${plan.kind}: no call`);
    this.setVoice(plan.ttsProvider, plan.voice);
    if (plan.greeting) this.speech.say(plan.greeting, this.voice, this.utt++);
    this.relay = await openRelay(this.d.base, plan, ids, {
      onFrame: (m) => this.onFrame(m),
      onClose: () => this.finish("relay closed"),
    });
    this.d.page.json({ type: "status", text: `connected ${ids.callSid}${level ? ` (level ${level})` : ""}` });
  }

  onPage(m: PageMessage): void {
    if (m.type === "dtmf") this.relay?.send({ type: "dtmf", digit: m.digit });
    else if (m.type === "pos") this.speech.position(m.id, m.samples, m.done);
    else if (m.type === "stopped") {
      this.stopWaiter?.(m.played);
      this.stopWaiter = undefined;
    } else if (m.type === "hangup") this.hangup();
  }

  mic(pcm: Int16Array): void {
    this.listener.accept(pcm);
  }

  hangup(): void {
    this.relay?.close();
    this.finish("hung up");
  }

  private setVoice(provider: string | undefined, voice: string | undefined): void {
    this.voice = resolveVoice(this.d.voices, provider, voice);
    this.d.page.json({ type: "voice", label: this.voice.label });
  }

  private onFrame(m: OutboundMessage): void {
    if (m.type === "language") return this.setVoice(m.ttsProvider, m.voice);
    if (m.type === "end") {
      this.d.page.json({ type: "end", ...(m.handoffData !== undefined ? { handoffData: m.handoffData } : {}) });
      void this.speech.drained().then(() => this.relay?.close());
      return;
    }
    if (m.type !== "text" || performance.now() < this.mutedUntil) return;
    const sentences = [...this.chunker.push(m.token), ...(m.last ? this.chunker.flush() : [])];
    for (const s of sentences) this.speech.say(s, this.voice, this.utt);
    if (m.last) this.utt++;
  }

  private onUtterance(text: string, decodeMs: number): void {
    this.d.page.json({ type: "caller", text });
    this.d.page.json({ type: "metric", name: "stt-decode", ms: decodeMs });
    if (!this.relay?.isOpen()) return;
    this.speech.prune();
    this.mutedUntil = 0;
    this.promptAt = performance.now();
    this.relay.send({ type: "prompt", voicePrompt: text, lang: "en-US", last: true });
  }

  // Barge-in: only while the character is speaking (or about to). The page reports positions; a page that
  // does not answer in time is treated as having played nothing further than its last progress report.
  private async onSpeechStart(): Promise<void> {
    if (this.ended || this.barging || !this.speech.playing) return;
    this.barging = true;
    this.speech.stop();
    const played = await new Promise<Played>((resolve) => {
      this.stopWaiter = resolve;
      this.d.page.json({ type: "stop" });
      setTimeout(() => resolve([]), this.d.stopTimeoutMs ?? 400);
    });
    this.stopWaiter = undefined;
    const heard = this.speech.heard(played);
    this.chunker.reset();
    this.mutedUntil = performance.now() + MUTE_MS;
    this.utt++;
    this.relay?.send({ type: "interrupt", utteranceUntilInterrupt: heard.text, durationUntilInterruptMs: heard.durationMs });
    this.d.page.json({ type: "interrupted", heard: heard.text, durationMs: heard.durationMs });
    console.error(`[sphinx] devvoice interrupt after ${heard.durationMs} ms: "${heard.text}"`);
    this.barging = false;
  }

  private finish(why: string): void {
    if (this.ended) return;
    this.ended = true;
    this.listener.close();
    this.d.page.json({ type: "status", text: why });
  }
}
