// Where the Claude Code binary lives and how it is invoked. Never through a shell: a shell drops empty-string
// arguments such as `--tools ""`, and the npm .cmd/.ps1 shims cannot take quote-heavy arguments.
import { existsSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";

export interface CliOptions {
  bin: string; // claude.exe / claude, or a .js/.mjs test double run with this node
  cwd?: string; // default: os.tmpdir()/sphinx-cli, so the repo's hooks and .mcp.json never load
  env?: NodeJS.ProcessEnv; // default: process.env minus API credentials
  log?: (line: string) => void; // default: stderr
}

export function resolveClaudeBin(env: NodeJS.ProcessEnv = process.env, platform: NodeJS.Platform = process.platform): string {
  const explicit = env.CLAUDE_BIN?.trim();
  if (explicit) return explicit;
  const names = platform === "win32" ? ["claude.exe"] : ["claude"];
  for (const dir of (env.PATH ?? env.Path ?? "").split(delimiter)) {
    if (!dir) continue;
    for (const n of names) {
      const p = join(dir, n);
      if (existsSync(p)) return p;
    }
  }
  throw new Error("claude binary not found: set CLAUDE_BIN or put claude.exe/claude on PATH");
}

// A .js/.mjs "binary" is a test double: run it with this node, still without a shell.
export function commandFor(bin: string, args: readonly string[]): { file: string; args: string[] } {
  return /\.(c|m)?js$/i.test(bin) ? { file: process.execPath, args: [bin, ...args] } : { file: bin, args: [...args] };
}

export function scratchCwd(): string {
  const dir = join(tmpdir(), "sphinx-cli");
  mkdirSync(dir, { recursive: true });
  return dir;
}

// cli means the operator's plan: an API key in the environment would silently bill the API instead.
export function childEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = { ...env };
  for (const k of ["ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT"]) delete out[k];
  return out;
}

// The measured base command (2026-12-07): headless, no tools, no MCP, user settings only, nothing persisted.
export function baseArgs(model: string, system: string): string[] {
  return [
    "-p",
    "--output-format", "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--model", model,
    "--tools", "",
    "--disallowedTools", "mcp__*",
    "--strict-mcp-config",
    "--setting-sources", "user",
    "--no-session-persistence",
    "--system-prompt", system,
  ];
}
