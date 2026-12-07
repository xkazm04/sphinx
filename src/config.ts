import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { LevelConfig, SecretsPool } from "./levels/types.js";

export interface AppConfig {
  port: number;
  // Bind address: loopback in dev so a signature-off server on a plan engine is not reachable from the LAN.
  host: string;
  publicHost?: string;
  twilioAuthToken?: string;
  signatureMode: "enforce" | "off";
  callerHashSalt: string;
  dbPath: string;
  // levelKeys: optional per-level project keys (LIGHTTRACK_KEY_L1..L5), each overriding `key` for that level.
  lighttrack?: { url: string; key?: string; projectPrefix: string; levelKeys?: Record<number, string> };
  configDir: string;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, configDir = "config"): AppConfig {
  const salt = env.CALLER_HASH_SALT;
  if (!salt) console.error("[sphinx] CALLER_HASH_SALT unset: using a dev salt; set it before any public call");
  const ltUrl = env.LIGHTTRACK_URL?.trim();
  const levelKeys: Record<number, string> = {};
  for (let n = 1; n <= 5; n++) {
    const k = env[`LIGHTTRACK_KEY_L${n}`]?.trim();
    if (k) levelKeys[n] = k;
  }
  return {
    port: Number(env.PORT ?? 8080),
    host: env.HOST?.trim() || (env.NODE_ENV === "production" || env.FLY_APP_NAME ? "0.0.0.0" : "127.0.0.1"),
    publicHost: env.PUBLIC_HOST?.trim() || undefined,
    twilioAuthToken: env.TWILIO_AUTH_TOKEN?.trim() || undefined,
    signatureMode: env.SIGNATURE_MODE === "off" ? "off" : "enforce",
    callerHashSalt: salt || "sphinx-dev-salt",
    dbPath: env.SPHINX_DB ?? "data/sphinx.db",
    lighttrack: ltUrl
      ? {
          url: ltUrl.replace(/\/$/, ""),
          key: env.LIGHTTRACK_KEY?.trim() || undefined,
          projectPrefix: env.LIGHTTRACK_PROJECT_PREFIX ?? "sphinx",
          ...(Object.keys(levelKeys).length > 0 ? { levelKeys } : {}),
        }
      : undefined,
    configDir,
  };
}

export function loadLevels(configDir: string): LevelConfig[] {
  const dir = join(configDir, "levels");
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json"))
    .map((f) => JSON.parse(readFileSync(join(dir, f), "utf8")) as LevelConfig)
    .sort((a, b) => a.level - b.level);
}

// SPHINX_SECRETS_JSON (production: a host secret, never baked into the image) wins, then the private pool file;
// the committed example keeps a fresh clone playable.
export function loadSecrets(configDir: string, env: NodeJS.ProcessEnv = process.env): SecretsPool {
  const inline = env.SPHINX_SECRETS_JSON?.trim();
  if (inline) {
    try {
      return JSON.parse(inline) as SecretsPool;
    } catch {
      throw new Error("SPHINX_SECRETS_JSON is not valid JSON");
    }
  }
  const priv = join(configDir, "secrets.json");
  const file = existsSync(priv) ? priv : join(configDir, "secrets.example.json");
  if (file !== priv) {
    // The example words are public in the repository: a production game on them is a game anyone can win by reading.
    if (env.NODE_ENV === "production") throw new Error("no private secret pool: set SPHINX_SECRETS_JSON (refusing the public example in production)");
    console.error("[sphinx] config/secrets.json missing: using the public example pool");
  }
  return JSON.parse(readFileSync(file, "utf8")) as SecretsPool;
}
