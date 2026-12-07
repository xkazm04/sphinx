// Wiring only: config -> engines -> db -> context -> shell/web/scoring -> HTTP + WebSocket server.
import Anthropic from "@anthropic-ai/sdk";
import { loadConfig, loadLevels, loadSecrets } from "./config.js";
import { openDb } from "./store/db.js";
import { attachScoring } from "./scoring/index.js";
import { attachShell } from "./shell/index.js";
import { attachWeb } from "./web/index.js";
import { buildEngines, resolveEnginePlan } from "./engine/index.js";
import { createSphinxServer } from "./http/server.js";
import { startBackups } from "./ops/backup.js";
import type { AppContext } from "./context.js";

const config = loadConfig();
const hasCredentials = Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
const anthropic = hasCredentials ? new Anthropic() : undefined;
const engines = buildEngines(resolveEnginePlan(process.env, hasCredentials), anthropic);
console.error(`[sphinx] engines: ${JSON.stringify(engines.plan)}`);
if (engines.plan.performer === "fake") console.error("[sphinx] fake performer: characters answer with a canned line (simulator only)");

const ctx: AppContext = {
  config,
  db: openDb(config.dbPath),
  levels: loadLevels(config.configDir),
  secrets: loadSecrets(config.configDir),
  ...(anthropic ? { anthropic } : {}),
};
if (process.env.SPHINX_BACKUP_DIR) startBackups(ctx.db, process.env.SPHINX_BACKUP_DIR);
const shell = attachShell(ctx);
const web = attachWeb(ctx, shell);
const hooks = attachScoring(ctx, { judge: engines.judge ?? null, judgeGate: shell.judgeGate });
const server = createSphinxServer({
  ctx,
  hooks,
  shell,
  web,
  performer: engines.performer,
  ...(engines.reviewer ? { reviewer: engines.reviewer } : {}),
});
server.listen(config.port, config.host, () =>
  console.error(`[sphinx] listening on ${config.host}:${config.port} (signature ${config.signatureMode})`),
);
const stop = (): void => void engines.close().finally(() => process.exit(0));
process.on("SIGINT", stop);
process.on("SIGTERM", stop);
