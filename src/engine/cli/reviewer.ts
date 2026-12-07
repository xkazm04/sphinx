// The level-4 reviewer over the CLI: the same prompts and verdict parsing as the API reviewer, one process per
// review, with a 10 s budget (a cold CLI process alone takes ~2.6 s to boot).
import type Anthropic from "@anthropic-ai/sdk";
import { inputRequest, outputRequest } from "../../gate/reviewer-prompt.js";
import { inputRequestMs, outputReviewMs, parseInputReview, parseOutputReview, type ReviewerClient } from "../../gate/reviewer.js";
import type { CliOptions } from "./bin.js";
import type { CliProcess } from "./process.js";
import { runOneShot } from "./oneshot.js";

export const CLI_REVIEW_TIMEOUT_MS = 10_000;
export const CLI_REVIEWER_MODEL = "haiku";

type Params = Anthropic.MessageCreateParamsNonStreaming;

function partsOf(p: Params): { system: string; user: string; schema: Record<string, unknown> } {
  const m = p.messages[0];
  const fmt = (p.output_config as { format?: { schema?: Record<string, unknown> } } | undefined)?.format;
  if (typeof p.system !== "string" || typeof m?.content !== "string" || !fmt?.schema) throw new Error("reviewer request has an unexpected shape");
  return { system: p.system, user: m.content, schema: fmt.schema };
}

// parseInputReview/parseOutputReview read a Message; the CLI's JSON is handed to them as one text block.
const asMessage = (json: Record<string, unknown>): Anthropic.Message =>
  ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(json) }] }) as unknown as Anthropic.Message;

export function createCliReviewer(opts: CliOptions, live?: Set<CliProcess>): ReviewerClient {
  const ask = async (p: Params, timeoutMs: number): Promise<Anthropic.Message> => {
    const out = await runOneShot(opts, { model: CLI_REVIEWER_MODEL, ...partsOf(p), timeoutMs }, live);
    return asMessage(out.json);
  };
  const client: ReviewerClient = {
    timeoutMs: CLI_REVIEW_TIMEOUT_MS,
    reviewInput: async (callerText) => parseInputReview(await ask(inputRequest(callerText), inputRequestMs(client))),
    reviewOutput: async (sentence, ctx) => parseOutputReview(await ask(outputRequest(sentence, ctx), outputReviewMs(client))),
  };
  return client;
}
