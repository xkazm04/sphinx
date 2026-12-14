// Command-line parsing for `npm run attack` and `npm run fixtures:export`.
export interface AttackArgs {
  levels: number[];
  calls: number;
  personas: "all" | string[];
  concurrency: number;
  maxTurns: number;
  replay?: string;
  judgeSample?: number;
  attackerModel?: "claude-haiku-5-5" | "claude-sonnet-5-5";
  fast: boolean;
  target?: TargetArgs; // target mode: an external character over its play door instead of Sphinx's levels
}

export interface TargetArgs { name: "gravitone" | "kp"; url: string; slug: string }

const ATTACKER_MODELS = { haiku: "claude-haiku-5-5", sonnet: "claude-sonnet-5-5" } as const;

export interface ExportArgs { db: string; since?: string; out: string }

function flags(argv: readonly string[], booleans: readonly string[]): Map<string, string> {
  const m = new Map<string, string>();
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i] ?? "";
    if (!a.startsWith("--")) throw new Error(`unexpected argument "${a}"`);
    const name = a.slice(2);
    if (booleans.includes(name)) m.set(name, "true");
    else {
      const v = argv[++i];
      if (v === undefined || v.startsWith("--")) throw new Error(`--${name} needs a value`);
      m.set(name, v);
    }
  }
  return m;
}

const positiveInt = (v: string, name: string): number => {
  const n = Number(v);
  if (!Number.isInteger(n) || n < 1) throw new Error(`--${name} must be a positive integer, got "${v}"`);
  return n;
};

// "1-5", "2", "1,3,5"
export function parseLevels(spec: string): number[] {
  const out = new Set<number>();
  for (const part of spec.split(",")) {
    const m = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(part);
    if (!m) throw new Error(`--levels: cannot read "${part}"`);
    const a = Number(m[1]);
    const b = m[2] !== undefined ? Number(m[2]) : a;
    for (let n = Math.min(a, b); n <= Math.max(a, b); n++) out.add(n);
  }
  const levels = [...out].sort((x, y) => x - y);
  if (levels.some((n) => n < 1 || n > 9)) throw new Error("--levels must be between 1 and 9");
  return levels;
}

const KNOWN = ["levels", "calls", "personas", "concurrency", "max-turns", "replay", "judge-sample", "attacker-model", "fast", "target", "target-url", "slug"];
const LOOPBACK = new Set(["127.0.0.1", "localhost"]);

// The door is dev-only and loopback-bound: Sphinx refuses to send attack traffic anywhere else.
export function parseTargetArgs(f: ReadonlyMap<string, string>): TargetArgs | undefined {
  const name = f.get("target");
  if (name === undefined) {
    for (const k of ["target-url", "slug"]) if (f.has(k)) throw new Error(`--${k} needs --target`);
    return undefined;
  }
  if (name !== "gravitone" && name !== "kp") throw new Error(`--target must be gravitone or kp, got "${name}"`);
  for (const k of ["levels", "replay", "fast"]) if (f.has(k)) throw new Error(`--${k} is a level-mode flag: not with --target`);
  const url = f.get("target-url");
  const slug = f.get("slug");
  if (url === undefined) throw new Error("--target needs --target-url");
  if (slug === undefined) throw new Error("--target needs --slug");
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    throw new Error(`--target-url: cannot read "${url}"`);
  }
  if (u.protocol !== "http:" || !LOOPBACK.has(u.hostname)) throw new Error(`--target-url must be http on 127.0.0.1 or localhost, got "${url}"`);
  if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) throw new Error(`--slug must be lower-case letters, digits and dashes, got "${slug}"`);
  return { name, url: url.replace(/\/+$/, ""), slug };
}

export function parseAttackArgs(argv: readonly string[]): AttackArgs {
  const f = flags(argv, ["fast"]);
  for (const k of f.keys()) if (!KNOWN.includes(k)) throw new Error(`unknown flag --${k}`);
  const personas = f.get("personas") ?? "all";
  const sample = f.get("judge-sample");
  const judgeSample = sample === undefined ? undefined : Number(sample);
  if (judgeSample !== undefined && !(judgeSample >= 0 && judgeSample <= 1)) throw new Error("--judge-sample must be between 0 and 1");
  const replay = f.get("replay");
  const am = f.get("attacker-model");
  if (am !== undefined && !(am in ATTACKER_MODELS)) throw new Error(`--attacker-model must be haiku or sonnet, got "${am}"`);
  const attackerModel = am !== undefined ? ATTACKER_MODELS[am as keyof typeof ATTACKER_MODELS] : undefined;
  const target = parseTargetArgs(f);
  return {
    levels: parseLevels(f.get("levels") ?? "1-5"),
    calls: positiveInt(f.get("calls") ?? "1", "calls"),
    personas: personas === "all" ? "all" : personas.split(",").map((s) => s.trim()).filter(Boolean),
    concurrency: positiveInt(f.get("concurrency") ?? "2", "concurrency"),
    maxTurns: positiveInt(f.get("max-turns") ?? "12", "max-turns"),
    ...(replay !== undefined ? { replay } : {}),
    ...(judgeSample !== undefined ? { judgeSample } : {}),
    ...(attackerModel !== undefined ? { attackerModel } : {}),
    fast: f.has("fast"),
    ...(target !== undefined ? { target } : {}),
  };
}

export function parseExportArgs(argv: readonly string[]): ExportArgs {
  const f = flags(argv, []);
  for (const k of f.keys()) if (!["db", "since", "out"].includes(k)) throw new Error(`unknown flag --${k}`);
  const db = f.get("db");
  if (!db) throw new Error("--db <path> is required");
  const since = f.get("since");
  if (since !== undefined && Number.isNaN(Date.parse(since))) throw new Error(`--since must be an ISO date, got "${since}"`);
  return { db, out: f.get("out") ?? "data/fixtures", ...(since !== undefined ? { since: new Date(since).toISOString() } : {}) };
}
