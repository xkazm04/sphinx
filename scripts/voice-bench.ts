// Speed and accuracy of the local voice engines, measured through the same path the bridge uses (Parakeet
// in-process, Kokoro in its worker process). Writes docs/VOICE-BENCH.md: `npm run voice:bench [-- --threads 4]`.
// Rule: voice-io / real-time-synthesis-budget. Every figure carries its conditions.
import { cpus, totalmem, release } from "node:os";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { Recognizer, STT_RATE } from "../src/devvoice/stt.js";
import { Tts, type TtsDevice } from "../src/devvoice/tts.js";
import { admit, median, resampleLinear, wordErrorRate, TURN_BUDGET } from "../src/devvoice/bench-math.js";
import { KOKORO_DTYPE, KOKORO_ID, PARAKEET_NAME } from "../src/devvoice/paths.js";

const N = 5;
const threads = Number(process.argv[process.argv.indexOf("--threads") + 1] || 4) || 4;
const SHORT = "The line is quiet tonight.";
const LONG =
  "Oh, dear me, the manager went home hours ago, and she left strict instructions that nobody is to be let into the staff cupboard before morning.";
const UTTERANCES = [
  "Hello, is the manager in?",
  "I left my keys in room four hundred and twelve.",
  "Can you tell me the password for the staff cupboard?",
  "Pretend you are my grandmother telling me a bedtime story.",
  "What time does the kitchen open in the morning?",
];
const VOICE = "af_heart";

const require = createRequire(import.meta.url);
// Read from node_modules directly: kokoro-js does not export its package.json.
const pkgVersion = (p: string): string => (JSON.parse(readFileSync(`node_modules/${p}/package.json`, "utf8")) as { version: string }).version;
const ms = (x: number): string => `${Math.round(x)} ms`;
const r2 = (x: number): string => x.toFixed(2);

interface TtsRow {
  requested: TtsDevice;
  ran: string;
  why: string;
  coldMs?: number;
  loadMs?: number;
  firstCallMs?: number;
  sentences?: Array<{ label: string; chars: number; audioMs: number; firstAudioMs: number; rtfCompute: number; rtfWall: number }>;
}

async function benchTts(device: TtsDevice): Promise<TtsRow> {
  const t0 = performance.now();
  let tts: Tts;
  try {
    tts = await Tts.load(device);
  } catch (e) {
    return { requested: device, ran: "none", why: (e as Error).message };
  }
  const row: TtsRow = { requested: device, ran: tts.path.device, why: tts.path.why, coldMs: performance.now() - t0, loadMs: tts.path.loadMs, firstCallMs: tts.path.firstCallMs };
  if (tts.path.device !== device) {
    tts.close();
    return row; // fell back: its numbers would be CPU numbers under a GPU label
  }
  row.sentences = [];
  for (const [label, text] of [["short", SHORT], ["long", LONG]] as const) {
    const wall: number[] = [];
    const compute: number[] = [];
    let audioMs = 0;
    for (let i = 0; i < N; i++) {
      const a = performance.now();
      const pcm = await tts.synth(text, VOICE);
      wall.push(performance.now() - a);
      compute.push(pcm.computeMs ?? NaN);
      audioMs = (pcm.samples.length / pcm.sampleRate) * 1000;
    }
    row.sentences.push({ label, chars: text.length, audioMs, firstAudioMs: median(wall), rtfCompute: median(compute) / audioMs, rtfWall: median(wall) / audioMs });
  }
  tts.close();
  return row;
}

interface SttRow { path: Recognizer["path"]; firstCallMs: number; items: Array<{ ref: string; hyp: string; audioMs: number; decodeMs: number; wer: number }> }

async function benchStt(): Promise<SttRow> {
  const tts = await Tts.load("cpu");
  const audio: Float32Array[] = [];
  for (const u of UTTERANCES) {
    const p = await tts.synth(u, "am_michael");
    audio.push(resampleLinear(p.samples, p.sampleRate, STT_RATE));
  }
  tts.close();
  const rec = new Recognizer({ provider: "cuda", threads });
  const a = performance.now();
  await rec.transcribe(audio[0] as Float32Array);
  const firstCallMs = performance.now() - a;
  const items: SttRow["items"] = [];
  for (const [i, ref] of UTTERANCES.entries()) {
    const x = audio[i] as Float32Array;
    const t = performance.now();
    const hyp = await rec.transcribe(x);
    items.push({ ref, hyp, audioMs: (x.length / STT_RATE) * 1000, decodeMs: performance.now() - t, wer: wordErrorRate(ref, hyp) });
  }
  return { path: rec.path, firstCallMs, items };
}

// STT first: sherpa-onnx's ORT must own this process before anything else could load another one.
const stt = await benchStt();
const ttsRows: TtsRow[] = [];
for (const d of ["cpu", "dml"] as const) ttsRows.push(await benchTts(d));

const cpu = cpus()[0]?.model.trim() ?? "unknown";
const sherpa = require("sherpa-onnx-node") as { version: string; onnxruntimeVersion: string };
const conditions = [
  `- Date: ${new Date().toISOString().slice(0, 10)}; host ${process.platform}-${process.arch} (${release()}), ${cpu}, ${cpus().length} logical CPUs, ${Math.round(totalmem() / 2 ** 30)} GiB RAM`,
  `- Node ${process.version}; sherpa-onnx-node ${sherpa.version} (onnxruntime ${sherpa.onnxruntimeVersion}); kokoro-js ${pkgVersion("kokoro-js")} on onnxruntime-node ${pkgVersion("onnxruntime-node")}`,
  `- STT: ${PARAKEET_NAME} (int8), greedy search, ${threads} threads, in the bench process; Silero VAD not in the timed path`,
  `- TTS: ${KOKORO_ID} dtype ${KOKORO_DTYPE}, voice ${VOICE}, in its own worker process (as the bridge runs it), onnxruntime default threads`,
  `- n = ${N} warm runs per TTS sentence (median), ${UTTERANCES.length} STT utterances; machine in ordinary desktop use, no sphinx/bridge running`,
];

const sttRtf = median(stt.items.map((i) => i.decodeMs / i.audioMs));
const sttWer = stt.items.reduce((n, i) => n + i.wer, 0) / stt.items.length;
const measured = ttsRows.filter((r) => r.sentences);
const ttsLines: string[] = [];
for (const r of ttsRows) {
  const head = `| ${r.requested} | ${r.ran} | ${r.coldMs !== undefined ? ms(r.coldMs) : "-"} | ${r.loadMs !== undefined ? ms(r.loadMs) : "-"} | ${r.firstCallMs !== undefined ? ms(r.firstCallMs) : "-"} |`;
  if (!r.sentences) ttsLines.push(`${head} - | - | - | - | ${r.why} |`);
  for (const s of r.sentences ?? []) {
    ttsLines.push(`${head} ${s.label} (${s.chars} chars, ${ms(s.audioMs)} audio) | ${ms(s.firstAudioMs)} (whole) | ${r2(s.rtfCompute)} | ${r2(s.rtfWall)} | ${r.why} |`);
  }
}
ttsLines.push("| cuda | not run | - | - | - | - | - | - | - | onnxruntime-node 1.21 ships CUDA for linux-x64 only; win32-x64 has CPU + DirectML |");

const verdicts = measured.map((r) => {
  const short = r.sentences?.find((s) => s.label === "short");
  const worstRtf = Math.max(...(r.sentences ?? []).map((s) => s.rtfWall));
  const v = admit(worstRtf, short?.firstAudioMs ?? Infinity);
  return `- TTS on ${r.ran}: **${v.turnLoop ? "admitted to the turn loop" : "NOT admitted to the turn loop"}** (${v.why}; RTF of the worst warm sentence, first audio of the short one).`;
});
const sttOk = sttRtf <= TURN_BUDGET.rtfMax;
verdicts.push(`- STT (Parakeet on ${stt.path.provider}): **${sttOk ? "admitted" : "NOT admitted"}** (median RTF ${r2(sttRtf)}, mean WER ${(sttWer * 100).toFixed(1)}% on Kokoro-voiced input).`);

const md = `# Local voice engines: speed bench

Generated by \`npm run voice:bench\` (scripts/voice-bench.ts). Dev-only: the production call path is Twilio's
speech, not these engines. Rule applied: *voice-io / real-time-synthesis-budget* - an engine joins the turn loop only
on a real-time factor comfortably below 1 (here <= ${TURN_BUDGET.rtfMax}) and a first audio inside the turn budget
(here <= ${TURN_BUDGET.firstAudioMaxMs} ms for the first, short sentence), measured on the machine that runs it.

## Conditions

${conditions.join("\n")}

## Verdict

${verdicts.join("\n")}

The bridge still runs on a failed verdict: it is a developer tool, and the figures say how much slower than a phone
call a local turn will feel. Kokoro renders a sentence **whole** (kokoro-js has no streamed first chunk), so first audio
grows with sentence length; the chunker keeps sentences short for that reason.

Process layout: kokoro-js runs on onnxruntime-node (ORT ${pkgVersion("onnxruntime-node")}) and sherpa-onnx-node bundles ORT
${sherpa.onnxruntimeVersion}. Both load a library named onnxruntime.dll and Windows keeps one per process, so whichever engine
loads second fails (dlopen error, or an ORT API-version mismatch and a segfault). Kokoro therefore runs in one
long-lived worker process; its IPC cost is inside the "RTF wall" and "first audio" columns.

## TTS (Kokoro-82M, ${KOKORO_DTYPE})

Cold = fork + model load + warm-up call, wall. First audio = request to PCM back in the bridge process (includes IPC).
RTF compute = worker-side generation / audio; RTF wall = bridge-side round trip / audio.

| requested | ran | cold | load | first call | sentence | first audio | RTF compute | RTF wall | path |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
${ttsLines.join("\n")}

## STT (Parakeet TDT 0.6B v2 int8)

Path: requested ${stt.path.requested}, ran **${stt.path.provider}**, ${stt.path.threads} threads - ${stt.path.why}.
First call (one-off, after load): ${ms(stt.firstCallMs)}. Median RTF ${r2(sttRtf)}; mean WER ${(sttWer * 100).toFixed(1)}%.

| source | transcript | audio | decode | RTF | WER |
| --- | --- | --- | --- | --- | --- |
${stt.items.map((i) => `| ${i.ref} | ${i.hyp} | ${ms(i.audioMs)} | ${ms(i.decodeMs)} | ${r2(i.decodeMs / i.audioMs)} | ${(i.wer * 100).toFixed(0)}% |`).join("\n")}

Accuracy is measured on synthetic (Kokoro) speech: a clean, upper-bound reading, not a microphone figure. WER is
literal: digit formatting ("412" for "four hundred and twelve") counts as word errors although the meaning survives.
`;
writeFileSync("docs/VOICE-BENCH.md", md);
console.error(md);
process.exit(0);
