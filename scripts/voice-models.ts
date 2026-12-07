// Downloads the local speech models into models/ (git-ignored): `npm run voice:models`. Idempotent.
//   Parakeet TDT 0.6B v2 int8 (sherpa-onnx), Silero VAD, Kokoro-82M ONNX q8 (kokoro-js cache).
// Nothing downloaded is ever executed: archives are unpacked with the system tar, models are loaded as data.
import { createWriteStream, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { execFileSync } from "node:child_process";
import {
  KOKORO_CACHE,
  MODELS_DIR,
  PARAKEET_DIR,
  PARAKEET_URL,
  SILERO_FILE,
  SILERO_URL,
  parakeetFiles,
} from "../src/devvoice/paths.js";
import { loadKokoro } from "../src/devvoice/kokoro.js";

const mb = (n: number): string => `${(n / 1048576).toFixed(1)} MB`;

async function download(url: string, dest: string): Promise<void> {
  mkdirSync(dirname(dest), { recursive: true });
  const res = await fetch(url, { redirect: "follow" });
  if (!res.ok || !res.body) throw new Error(`${url}: HTTP ${res.status}`);
  const total = Number(res.headers.get("content-length") ?? 0);
  let got = 0;
  let lastPct = -1;
  const tmp = `${dest}.part`;
  const body = Readable.fromWeb(res.body as never);
  body.on("data", (c: Buffer) => {
    got += c.length;
    const pct = total ? Math.floor((got / total) * 100) : -1;
    if (pct !== lastPct && pct % 5 === 0) {
      lastPct = pct;
      process.stderr.write(`\r  ${dest.split(/[\\/]/).pop()}: ${pct}% (${mb(got)}${total ? ` / ${mb(total)}` : ""})`);
    }
  });
  await pipeline(body, createWriteStream(tmp));
  process.stderr.write("\n");
  renameSync(tmp, dest);
}

function dirSize(p: string): number {
  if (!existsSync(p)) return 0;
  const s = statSync(p);
  if (!s.isDirectory()) return s.size;
  return readdirSync(p).reduce((n, f) => n + dirSize(join(p, f)), 0);
}

async function parakeet(): Promise<void> {
  if (Object.values(parakeetFiles).every((f) => existsSync(f))) return void console.error("[voice] parakeet: present");
  const parent = dirname(PARAKEET_DIR);
  const archive = join(parent, "parakeet.tar.bz2");
  if (!existsSync(archive)) {
    console.error(`[voice] parakeet: downloading ${PARAKEET_URL}`);
    await download(PARAKEET_URL, archive);
  }
  console.error("[voice] parakeet: extracting with the system tar");
  // Relative names + cwd: GNU tar (Git Bash) reads "C:\..." as a remote host.
  execFileSync("tar", ["-xjf", "parakeet.tar.bz2"], { cwd: parent, stdio: "inherit" });
  rmSync(archive);
  const missing = Object.values(parakeetFiles).filter((f) => !existsSync(f));
  if (missing.length) throw new Error(`parakeet archive lacks ${missing.join(", ")}`);
}

async function silero(): Promise<void> {
  if (existsSync(SILERO_FILE)) return void console.error("[voice] silero vad: present");
  console.error(`[voice] silero vad: downloading ${SILERO_URL}`);
  await download(SILERO_URL, SILERO_FILE);
}

async function kokoro(): Promise<void> {
  console.error("[voice] kokoro: loading through kokoro-js (downloads into the cache on first run)");
  let last = "";
  await loadKokoro({
    allowRemote: true,
    onProgress: (p) => {
      if (p.status !== "progress" || !p.file) return;
      const line = `  ${p.file}: ${Math.floor(p.progress ?? 0)}%`;
      if (line !== last) process.stderr.write(`\r${(last = line)}`);
    },
  });
  if (last) process.stderr.write("\n");
}

await parakeet();
await silero();
await kokoro();
console.error(`[voice] models in ${MODELS_DIR}:`);
for (const [name, p] of [["parakeet", PARAKEET_DIR], ["silero-vad", SILERO_FILE], ["kokoro", KOKORO_CACHE]] as const) {
  console.error(`  ${name.padEnd(11)} ${mb(dirSize(p)).padStart(10)}  ${p}`);
}
