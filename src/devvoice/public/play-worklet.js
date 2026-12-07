// Playback: a ring buffer of sentences that reports how many samples of each sentence have been played.
//   in:  {type:"push", id, pcm: Float32Array}  {type:"stop"}
//   out: {type:"pos", id, samples, done}       {type:"stopped", played:[{id, samples}]}
const CAPACITY = 1 << 22; // ~175 s at 24 kHz
const REPORT_EVERY = 2400; // ~100 ms at 24 kHz

class RingPlayer extends AudioWorkletProcessor {
  constructor() {
    super();
    this.ring = new Float32Array(CAPACITY);
    this.read = 0; // absolute sample counters
    this.write = 0;
    this.segs = []; // {id, start, len, reported}
    this.port.onmessage = (e) => this.onMessage(e.data);
  }

  onMessage(m) {
    if (m.type === "push") {
      const pcm = m.pcm;
      if (this.write - this.read + pcm.length > CAPACITY) return; // overflow: drop rather than corrupt
      for (let i = 0; i < pcm.length; i++) this.ring[(this.write + i) % CAPACITY] = pcm[i];
      this.segs.push({ id: m.id, start: this.write, len: pcm.length, reported: 0 });
      this.write += pcm.length;
    } else if (m.type === "stop") {
      const played = this.segs.map((s) => ({ id: s.id, samples: Math.max(0, Math.min(s.len, this.read - s.start)) }));
      this.segs = [];
      this.read = this.write;
      this.port.postMessage({ type: "stopped", played });
    }
  }

  process(_inputs, outputs) {
    const out = outputs[0][0];
    for (let i = 0; i < out.length; i++) {
      if (this.read < this.write) out[i] = this.ring[this.read++ % CAPACITY];
      else out[i] = 0;
    }
    for (let k = outputs[0].length - 1; k > 0; k--) outputs[0][k].set(out);
    while (this.segs.length) {
      const s = this.segs[0];
      const pos = Math.max(0, Math.min(s.len, this.read - s.start));
      if (pos >= s.len) {
        this.port.postMessage({ type: "pos", id: s.id, samples: s.len, done: true });
        this.segs.shift();
        continue;
      }
      if (pos - s.reported >= REPORT_EVERY || (pos > 0 && s.reported === 0)) {
        s.reported = pos;
        this.port.postMessage({ type: "pos", id: s.id, samples: pos, done: false });
      }
      break;
    }
    return true;
  }
}
registerProcessor("ring-player", RingPlayer);
