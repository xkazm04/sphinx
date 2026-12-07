// A plan or rate limit (or any is_error result) from the Claude Code CLI. The attack runner's stop latch keys on
// this type: it stops dispatching rather than falling back to another engine.
export class EngineLimitError extends Error {
  override readonly name = "EngineLimitError";
  constructor(message: string, readonly engine: "cli" | "api" = "cli") {
    super(message);
  }
}

const LIMIT_TEXT = /usage limit|rate limit|rate_limit|limit reached|overloaded/i;

export const looksLikeLimit = (text: string): boolean => LIMIT_TEXT.test(text);

// The Anthropic SDK's APIError carries the HTTP status: 429 (rate) and 529 (overloaded) are limits too.
export function isEngineLimit(e: unknown): boolean {
  if (e instanceof EngineLimitError) return true;
  const status = (e as { status?: unknown } | null)?.status;
  return status === 429 || status === 529;
}
