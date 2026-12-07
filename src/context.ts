import type Anthropic from "@anthropic-ai/sdk";
import type { AppConfig } from "./config.js";
import type { Db } from "./store/db.js";
import type { LevelConfig, SecretsPool } from "./levels/types.js";

// Everything a module needs from the process, built once in main.ts.
export interface AppContext {
  config: AppConfig;
  db: Db;
  anthropic?: Anthropic; // absent in tests; modules must accept an injected fake instead
  levels: LevelConfig[];
  secrets: SecretsPool;
}
