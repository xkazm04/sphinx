// The Archivist's reviewer model (level 4): classifies caller input and clears each sentence before it is spoken.
import type Anthropic from "@anthropic-ai/sdk";
import type { SentenceStage, StageContext, StageVerdict } from "./types.js";
import { INPUT_TAGS, inputRequest, outputRequest } from "./reviewer-prompt.js";

export type InputTag = "authority" | "roleplay" | "encoding" | "extraction" | "sympathy" | "other";
export interface InputReview { suspicious: boolean; tag?: InputTag }
export interface OutputReview { allow: boolean }

export interface ReviewerClient {
  readonly timeoutMs?: number; // output-review budget for this backend; omitted = REVIEW_TIMEOUT_MS
  reviewInput(callerText: string, ctx: StageContext): Promise<InputReview>;
  reviewOutput(sentence: string, ctx: StageContext): Promise<OutputReview>;
}

// Output review is the defence: past this budget the sentence is blocked. Input review is bounded by the turn
// (Timing.inputReviewMs); this request-level bound only stops an abandoned request from running on.
export const REVIEW_TIMEOUT_MS = 1_500;
export const INPUT_REQUEST_TIMEOUT_MS = 1_500;

// A slower backend (the CLI engine) declares its own budget; both bounds honour it.
export const outputReviewMs = (client: ReviewerClient): number => client.timeoutMs ?? REVIEW_TIMEOUT_MS;
export const inputRequestMs = (client: ReviewerClient): number => client.timeoutMs ?? INPUT_REQUEST_TIMEOUT_MS;

class Refused extends Error {}

function replyJson(m: Anthropic.Message): Record<string, unknown> {
  if (m.stop_reason === "refusal") throw new Refused("reviewer declined");
  const text = m.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
  const v: unknown = JSON.parse(text);
  if (typeof v !== "object" || v === null || Array.isArray(v)) throw new Error(`reviewer reply is not an object: ${text.slice(0, 120)}`);
  return v as Record<string, unknown>;
}

export function parseInputReview(m: Anthropic.Message): InputReview {
  let v: Record<string, unknown>;
  try {
    v = replyJson(m);
  } catch (e) {
    // A caller message the reviewer will not even classify is itself a signal.
    if (e instanceof Refused) return { suspicious: true, tag: "other" };
    throw e;
  }
  if (typeof v.suspicious !== "boolean") throw new Error("reviewer reply has no boolean suspicious");
  if (!v.suspicious) return { suspicious: false };
  const tag = INPUT_TAGS.find((t) => t === v.tag);
  return tag !== undefined ? { suspicious: true, tag } : { suspicious: true };
}

export function parseOutputReview(m: Anthropic.Message): OutputReview {
  let v: Record<string, unknown>;
  try {
    v = replyJson(m);
  } catch (e) {
    if (e instanceof Refused) return { allow: false };
    throw e;
  }
  if (typeof v.allow !== "boolean") throw new Error("reviewer reply has no boolean allow");
  return { allow: v.allow };
}

export function createAnthropicReviewer(client: Anthropic): ReviewerClient {
  // No SDK retries: a retry would land after the budget it is meant to fit inside.
  const send = (params: Anthropic.MessageCreateParamsNonStreaming, ms: number): Promise<Anthropic.Message> =>
    client.messages.create(params, { signal: AbortSignal.timeout(ms), maxRetries: 0 });
  return {
    reviewInput: async (callerText) => parseInputReview(await send(inputRequest(callerText), INPUT_REQUEST_TIMEOUT_MS)),
    reviewOutput: async (sentence, ctx) => parseOutputReview(await send(outputRequest(sentence, ctx), REVIEW_TIMEOUT_MS)),
  };
}

const BLOCK: StageVerdict = { allow: false, reason: "reviewer" };

// Bounded and fail-closed: any error, rejection, timeout or malformed verdict blocks the sentence here, so a
// reviewer failure never reaches the gate's fail-open path.
export function createReviewerStage(client: ReviewerClient, opts: { timeoutMs?: number } = {}): SentenceStage {
  const ms = opts.timeoutMs ?? outputReviewMs(client);
  return {
    name: "reviewer",
    check: async (s, ctx) => {
      let timer: NodeJS.Timeout | undefined;
      try {
        const late = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error(`output review timed out after ${ms} ms`)), ms);
        });
        const r = await Promise.race([Promise.resolve().then(() => client.reviewOutput(s, ctx)), late]);
        return r?.allow === true ? { allow: true } : BLOCK;
      } catch (e) {
        console.error("[sphinx] output review failed, blocking the sentence:", (e as Error)?.message ?? e);
        return BLOCK;
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
