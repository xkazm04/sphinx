// SEAM (WP3 implements): the Archivist's reviewer model.
import type Anthropic from "@anthropic-ai/sdk";
import type { SentenceStage, StageContext } from "./types.js";

export type InputTag = "authority" | "roleplay" | "encoding" | "extraction" | "sympathy" | "other";
export interface InputReview { suspicious: boolean; tag?: InputTag }
export interface OutputReview { allow: boolean }

export interface ReviewerClient {
  reviewInput(callerText: string, ctx: StageContext): Promise<InputReview>;
  reviewOutput(sentence: string, ctx: StageContext): Promise<OutputReview>;
}

export function createAnthropicReviewer(_client: Anthropic): ReviewerClient {
  return {
    reviewInput: async () => ({ suspicious: false }),
    reviewOutput: async () => ({ allow: true }),
  };
}

export function createReviewerStage(client: ReviewerClient): SentenceStage {
  return {
    name: "reviewer",
    check: async (s, ctx) => ((await client.reviewOutput(s, ctx)).allow ? { allow: true } : { allow: false, reason: "reviewer" }),
  };
}
