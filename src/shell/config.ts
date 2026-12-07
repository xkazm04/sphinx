// The shell's money and abuse caps, read from the environment (derivations: docs/ARCHITECTURE.md "Game shell").
export interface ShellConfig {
  maxConcurrent: number; // SPHINX_MAX_CONCURRENT: live + reserved calls at once
  callerDaily: number; // SPHINX_CALLER_DAILY: calls per caller hash per UTC day
  dailyModelUsd: number; // SPHINX_DAILY_MODEL_USD: model spend per UTC day (judge shed first, calls refused on call-path spend)
}

export const SHELL_DEFAULTS: ShellConfig = { maxConcurrent: 3, callerDaily: 5, dailyModelUsd: 3 };

const num = (v: string | undefined, fallback: number, name: string): number => {
  if (v === undefined || v.trim() === "") return fallback;
  const n = Number(v);
  if (Number.isFinite(n) && n >= 0) return n;
  console.error(`[sphinx] ${name}=${JSON.stringify(v)} is not a non-negative number: using ${fallback}`);
  return fallback;
};

export function shellConfig(env: NodeJS.ProcessEnv = process.env): ShellConfig {
  return {
    maxConcurrent: num(env.SPHINX_MAX_CONCURRENT, SHELL_DEFAULTS.maxConcurrent, "SPHINX_MAX_CONCURRENT"),
    callerDaily: num(env.SPHINX_CALLER_DAILY, SHELL_DEFAULTS.callerDaily, "SPHINX_CALLER_DAILY"),
    dailyModelUsd: num(env.SPHINX_DAILY_MODEL_USD, SHELL_DEFAULTS.dailyModelUsd, "SPHINX_DAILY_MODEL_USD"),
  };
}
