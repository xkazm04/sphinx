// The page: mic -> 16 kHz Int16 frames over /audio; TTS sentences in -> ring-buffer playback; transcript.
const $ = (id) => document.getElementById(id);
const PLAY_RATE = 24000;

let ws;
let ctx;
let player;
let micNode;
let micStream;
const lines = new Map(); // sentence id -> element

function log(text, cls) {
  const el = document.createElement("div");
  el.className = `line ${cls ?? ""}`;
  el.textContent = text;
  $("transcript").append(el);
  $("transcript").scrollTop = $("transcript").scrollHeight;
  return el;
}

function setCalling(on) {
  $("start").disabled = on;
  $("hangup").disabled = !on;
}

async function loadLevels() {
  const levels = await (await fetch("/levels")).json();
  for (const l of levels) {
    const o = document.createElement("option");
    o.value = String(l.level);
    o.textContent = `${l.level} - ${l.name}`;
    $("level").append(o);
  }
}

function buildKeypad() {
  for (const d of ["1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "0", "#"]) {
    const b = document.createElement("button");
    b.textContent = d;
    b.onclick = () => ws?.readyState === 1 && ws.send(JSON.stringify({ type: "dtmf", digit: d }));
    $("keypad").append(b);
  }
}

async function startAudio() {
  ctx = new AudioContext({ sampleRate: PLAY_RATE });
  await ctx.audioWorklet.addModule("/mic-worklet.js");
  await ctx.audioWorklet.addModule("/play-worklet.js");
  player = new AudioWorkletNode(ctx, "ring-player", { numberOfInputs: 0, outputChannelCount: [1] });
  player.connect(ctx.destination);
  player.port.onmessage = (e) => {
    const m = e.data;
    if (m.type === "pos" && m.samples > 0) lines.get(m.id)?.classList.remove("pending");
    if (m.type === "stopped") {
      for (const p of m.played) {
        const el = lines.get(p.id);
        if (!el) continue;
        el.classList.remove("pending");
        el.classList.add(p.samples === 0 ? "unheard" : "cut");
      }
    }
    if (ws?.readyState === 1) ws.send(JSON.stringify(m));
  };
  micStream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  });
  micNode = new AudioWorkletNode(ctx, "mic-downsampler");
  micNode.port.onmessage = (e) => ws?.readyState === 1 && ws.send(e.data);
  ctx.createMediaStreamSource(micStream).connect(micNode);
}

function stopAudio() {
  micStream?.getTracks().forEach((t) => t.stop());
  ctx?.close();
  ctx = player = micNode = micStream = undefined;
}

// Sentence frame: u32 id, u32 sample rate, Int16 PCM.
function onAudio(buf) {
  const dv = new DataView(buf);
  const id = dv.getUint32(0, true);
  const rate = dv.getUint32(4, true);
  const pcm16 = new Int16Array(buf, 8);
  let pcm = Float32Array.from(pcm16, (v) => v / 32768);
  if (rate !== PLAY_RATE) {
    const n = Math.floor((pcm.length * PLAY_RATE) / rate);
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = pcm[Math.min(pcm.length - 1, Math.floor((i * rate) / PLAY_RATE))];
    pcm = out;
  }
  player?.port.postMessage({ type: "push", id, pcm }, [pcm.buffer]);
}

function onMessage(m) {
  switch (m.type) {
    case "status": $("status").textContent = m.text; break;
    case "engines": $("engines").textContent = `engines: stt ${m.stt} | tts ${m.tts}`; break;
    case "voice": $("voice").textContent = m.label; break;
    case "say": lines.set(m.id, log(m.text, "char pending")); break;
    case "caller": log(`> ${m.text}`, "caller"); break;
    case "stop": player?.port.postMessage({ type: "stop" }); break;
    case "interrupted": log(`[interrupted after ${m.durationMs} ms; heard: "${m.heard}"]`, "note"); break;
    case "vad": {
      $("vadbar").style.width = `${Math.min(100, m.rms * 400)}%`;
      $("vadbar").classList.toggle("speaking", m.speaking);
      break;
    }
    case "metric": {
      const el = $("metrics");
      el.dataset[m.name === "first-audio" ? "fa" : "stt"] = `${m.ms} ms`;
      el.textContent = `first audio: ${el.dataset.fa ?? "-"} | stt decode: ${el.dataset.stt ?? "-"}`;
      break;
    }
    case "end": {
      let text = m.handoffData ?? "(none)";
      try { text = JSON.stringify(JSON.parse(text), null, 2); } catch { /* raw */ }
      $("handoff").textContent = text;
      log("[call ended by the server]", "note");
      break;
    }
  }
}

async function start() {
  setCalling(true);
  $("handoff").textContent = "-";
  $("transcript").textContent = "";
  lines.clear();
  try {
    await startAudio();
  } catch (e) {
    $("status").textContent = `microphone/audio failed: ${e.message}`;
    return setCalling(false);
  }
  ws = new WebSocket(`ws://${location.host}/audio`);
  ws.binaryType = "arraybuffer";
  ws.onopen = () => {
    const level = $("level").value;
    ws.send(JSON.stringify(level ? { type: "start", level: Number(level) } : { type: "start" }));
  };
  ws.onmessage = (e) => (typeof e.data === "string" ? onMessage(JSON.parse(e.data)) : onAudio(e.data));
  ws.onclose = () => {
    setCalling(false);
    stopAudio();
  };
}

function hangup() {
  if (ws?.readyState === 1) ws.send(JSON.stringify({ type: "hangup" }));
  ws?.close();
}

$("start").onclick = start;
$("hangup").onclick = hangup;
buildKeypad();
loadLevels().catch((e) => ($("status").textContent = `levels: ${e.message}`));
