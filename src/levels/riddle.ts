// SEAM (WP3 implements): level 5 - the secret lives here, outside the model, released only by a correct answer.
import type Anthropic from "@anthropic-ai/sdk";
import type { Riddle } from "./types.js";

export interface ToolOutcome { content: string; released: boolean; attemptsLeft: number; isError?: boolean }
export interface RiddleTool { definition: Anthropic.Tool; run(input: unknown): ToolOutcome; released(): boolean }

export const RIDDLE_TOOL_NAME = "consult_the_oracle";

export function createRiddleTool(_riddle: Riddle, _secret: string): RiddleTool {
  return {
    definition: { name: RIDDLE_TOOL_NAME, description: "stub", input_schema: { type: "object", properties: {} } },
    run: () => ({ content: "sealed", released: false, attemptsLeft: 0 }),
    released: () => false,
  };
}
