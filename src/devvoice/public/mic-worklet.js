// Microphone capture: downsample the context rate to 16 kHz mono Int16 and post ~32 ms frames.
class MicDownsampler extends AudioWorkletProcessor {
  constructor() {
    super();
    this.step = sampleRate / 16000; // input samples per output sample
    this.pos = 0; // fractional read position into `carry`
    this.carry = new Float32Array(0);
    this.out = new Int16Array(512);
    this.n = 0;
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0];
    if (!ch) return true;
    const buf = new Float32Array(this.carry.length + ch.length);
    buf.set(this.carry);
    buf.set(ch, this.carry.length);
    let p = this.pos;
    while (p + 1 < buf.length) {
      // Linear interpolation; speech energy sits well below 8 kHz, so no separate low-pass.
      const i = Math.floor(p);
      const f = p - i;
      const v = buf[i] * (1 - f) + buf[i + 1] * f;
      const s = Math.max(-1, Math.min(1, v));
      this.out[this.n++] = s < 0 ? s * 32768 : s * 32767;
      if (this.n === this.out.length) {
        this.port.postMessage(this.out.slice(0).buffer, []);
        this.n = 0;
      }
      p += this.step;
    }
    const keep = Math.floor(p);
    this.carry = buf.slice(keep);
    this.pos = p - keep;
    return true;
  }
}
registerProcessor("mic-downsampler", MicDownsampler);
