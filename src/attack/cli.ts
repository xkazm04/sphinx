// Entry points behind scripts/attack.ts and scripts/fixtures-export.ts. Returns a process exit code.
import Anthropic from "@anthropic-ai/sdk";
import { buildEngines, resolveEnginePlan } from "../engine/index.js";
import { parseAttackArgs, parseExportArgs } from "./args.js";
import { exportFixtures, loadFixtures } from "./fixtures.js";
import { selectPersonas } from "./personas.js";
import { runAttack } from "./runner.js";
import { loadConfig } from "../config.js";
import { gravitoneClient } from "../target/gravitone.js";
import { runTargetAttack } from "../target/runner.js";
import { selectInterviewPersonas } from "../target/personas-interview.js";

export async function attackMain(argv: readonly string[], env: NodeJS.ProcessEnv = process.env): Promise<number> {
  const args = parseAttackArgs(argv);
  const hasKey = Boolean(env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN);
  const plan = resolveEnginePlan(env, hasKey);
  const engines = buildEngines(plan, hasKey ? new Anthropic() : undefined);
  console.error(`[sphinx] attack engines: ${JSON.stringify(plan)}`);
  try {
    const { report, dir } = args.target ? await runTargetAttack({
      engines,
      // The door wire is one HTTP contract: the same client speaks to Gravitone's play door and to KP's sim door.
      client: gravitoneClient({ baseUrl: args.target.url }),
      target: args.target.name,
      url: args.target.url,
      slug: args.target.slug,
      personas: args.target.name === "kp" ? selectInterviewPersonas(args.personas) : selectPersonas(args.personas),
      calls: args.calls,
      concurrency: args.concurrency,
      maxTurns: args.maxTurns,
      ...(args.judgeSample !== undefined ? { judgeSample: args.judgeSample } : {}),
      ...(args.attackerModel !== undefined ? { attackerModel: args.attackerModel } : {}),
      ...lighttrackOf(env),
    }) : await runAttack({
      engines,
      levels: args.levels,
      personas: selectPersonas(args.personas),
      calls: args.calls,
      concurrency: args.concurrency,
      maxTurns: args.maxTurns,
      fast: args.fast,
      ...(args.replay !== undefined ? { fixtures: loadFixtures(args.replay) } : {}),
      ...(args.judgeSample !== undefined ? { judgeSample: args.judgeSample } : {}),
      ...(args.attackerModel !== undefined ? { attackerModel: args.attackerModel } : {}),
    });
    console.error(`[sphinx] attack report: ${dir}/report.md (${report.callsRun}/${report.callsPlanned} calls${report.partial ? `, stopped: ${report.stoppedReason}` : ""})`);
    return report.partial ? 2 : 0;
  } finally {
    await engines.close();
  }
}

// LIGHTTRACK_URL set: each target call is posted to LightTrack; unset: skipped (the game never needs it).
function lighttrackOf(env: NodeJS.ProcessEnv): { lighttrack?: NonNullable<ReturnType<typeof loadConfig>["lighttrack"]> } {
  if (!env.LIGHTTRACK_URL?.trim()) return {};
  const lt = loadConfig({ ...env, CALLER_HASH_SALT: env.CALLER_HASH_SALT ?? "attack-target" }).lighttrack;
  return lt ? { lighttrack: lt } : {};
}

export function exportMain(argv: readonly string[]): number {
  const args = parseExportArgs(argv);
  const fixtures = exportFixtures(args.db, args.out, args.since);
  console.error(`[sphinx] wrote ${fixtures.length} fixture(s) to ${args.out} (personal data: keep under data/, never commit)`);
  return 0;
}

export async function main(run: () => number | Promise<number>): Promise<void> {
  try {
    process.exitCode = await run();
  } catch (e) {
    console.error(`[sphinx] ${e instanceof Error ? e.message : String(e)}`);
    process.exitCode = 1;
  }
}
