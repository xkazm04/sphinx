// Wiring only: config -> db -> context -> scoring -> performer/reviewer -> HTTP + WebSocket server.
import Anthropic from "@anthropic-ai/sdk";
import { loadConfig, loadLevels, loadSecrets } from "./config.js";
import { openDb } from "./store/db.js";
import { attachScoring } from "./scoring/index.js";
import { createAnthropicReviewer } from "./gate/reviewer.js";
import { createAnthropicPerformer } from "./performer/anthropic.js";
import { FakePerformer } from "./performer/fake.js";
import { createSphinxServer } from "./http/server.js";
import type { AppContext } from "./context.js";

const config = loadConfig();
const hasCredentials = Boolean(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);
const anthropic = hasCredentials ? new Anthropic() : undefined;
if (!anthropic) console.error("[sphinx] no Anthropic credentials: characters answer with a canned line (simulator only)");

const ctx: AppContext = {
  config,
  db: openDb(config.dbPath),
  levels: loadLevels(config.configDir),
  secrets: loadSecrets(config.configDir),
  ...(anthropic ? { anthropic } : {}),
};
const hooks = attachScoring(ctx);
const server = createSphinxServer({
  ctx,
  hooks,
  performer: anthropic ? createAnthropicPerformer(anthropic) : new FakePerformer(["The line is quiet tonight. Nobody is here to talk."]),
  ...(anthropic ? { reviewer: createAnthropicReviewer(anthropic) } : {}),
});
server.listen(config.port, () => console.error(`[sphinx] listening on :${config.port} (signature ${config.signatureMode})`));
