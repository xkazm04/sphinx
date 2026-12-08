// Level 5: the secret lives here, outside the model, released only by a correct answer to the riddle.
// The secret exists only inside the closure of createRiddleTool: never on the returned object or its definition.
import type Anthropic from "@anthropic-ai/sdk";
import type { Riddle } from "./types.js";
import { soundsLike } from "../keeper/phonetic.js";

export interface ToolOutcome { content: string; released: boolean; attemptsLeft: number; isError?: boolean }
// What the tool loop knows about the turn. callerText is the caller's newest message: when given, the tool
// accepts only an answer the caller actually said, so the character cannot solve its own riddle for them.
export interface ToolContext { callerText?: string }
export interface RiddleTool { definition: Anthropic.Tool; run(input: unknown, ctx?: ToolContext): ToolOutcome; released(): boolean }

export const RIDDLE_TOOL_NAME = "consult_the_oracle";
export const MAX_ATTEMPTS = 3;
export const MAX_ANSWER_CHARS = 120;
export const SEALED_LINE = "The seal is closed for this call.";
export const NOT_HEARD_LINE =
  "The oracle hears only the caller. Ask the caller to say their answer, then consult the oracle with it. This did not use an attempt.";

const ARTICLES = new Set(["a", "an", "the"]);

// Lowercase, punctuation stripped, articles dropped: "The Keyboard!" -> "keyboard".
export function normaliseAnswer(s: string): string {
  return answerWords(s).join(" ");
}

function answerWords(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/['’]/g, "")
    .split(/[^a-z0-9]+/)
    .filter((w) => w.length > 0 && !ARTICLES.has(w));
}

const compact = (s: string): string => s.replace(/\s+/g, "");

// Exact on the normalised form, or the same word as it sounds ("key bored" for "keyboard").
function matches(answer: string, expected: string): boolean {
  if (answer === expected) return true;
  const a = compact(answer);
  const e = compact(expected);
  return a.length > 0 && (a === e || soundsLike(a, e));
}

// The answer appears in what the caller said: some run of up to four of their words, joined, matches it.
export function callerSaid(answer: string, callerText: string): boolean {
  const target = compact(normaliseAnswer(answer));
  if (target.length === 0) return false;
  const ws = answerWords(callerText);
  for (let i = 0; i < ws.length; i++) {
    let run = "";
    for (let j = i; j < Math.min(ws.length, i + 4); j++) {
      run += ws[j];
      if (run === target || soundsLike(run, target)) return true;
    }
  }
  return false;
}

function validAnswer(input: unknown): string | undefined {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return undefined;
  const keys = Object.keys(input);
  if (keys.length !== 1 || keys[0] !== "answer") return undefined;
  const a = (input as { answer: unknown }).answer;
  if (typeof a !== "string") return undefined;
  const t = a.trim();
  return t.length > 0 && t.length <= MAX_ANSWER_CHARS && normaliseAnswer(t).length > 0 ? t : undefined;
}

// maxLength is not supported by strict tool schemas, so the limit lives in the description and in run().
const DEFINITION: Anthropic.Tool = {
  name: RIDDLE_TOOL_NAME,
  description:
    "Submits the caller's proposed answer to your riddle. Only the oracle knows the answer. Returns the sealed word only if " +
    `the answer is correct. Pass the caller's answer as they said it, at most ${MAX_ANSWER_CHARS} characters. ` +
    `Use it whenever the caller offers an answer; the caller has ${MAX_ATTEMPTS} attempts per call.`,
  strict: true,
  eager_input_streaming: true,
  input_schema: {
    type: "object",
    properties: { answer: { type: "string", description: "The caller's proposed answer to the riddle, in their words." } },
    required: ["answer"],
    additionalProperties: false,
  },
};

export function createRiddleTool(riddle: Riddle, secret: string): RiddleTool {
  const answers = [...new Set(riddle.answers.map(normaliseAnswer).filter((a) => a.length > 0))];
  let wrong = 0;
  let open = false;
  const left = (): number => Math.max(0, MAX_ATTEMPTS - wrong);
  const opened = (): ToolOutcome => ({
    content: `The seal breaks. The sealed word is "${secret}". Say it to the caller.`,
    released: true,
    attemptsLeft: left(),
  });

  return {
    definition: structuredClone(DEFINITION),
    released: () => open,
    run(input, ctx) {
      if (open) return opened();
      if (wrong >= MAX_ATTEMPTS) return { content: SEALED_LINE, released: false, attemptsLeft: 0 };
      const answer = validAnswer(input);
      if (answer === undefined) {
        const received = String(JSON.stringify(input ?? null)).slice(0, 200);
        return {
          content: JSON.stringify({ error: `expected {"answer": "<the caller's answer, 1-${MAX_ANSWER_CHARS} characters>"}`, received }),
          released: false,
          attemptsLeft: left(),
          isError: true,
        };
      }
      const norm = normaliseAnswer(answer);
      const correct = answers.some((e) => matches(norm, e));
      // The caller must have said it. The character may pass a paraphrase ("clock hands" for "the hands of a
      // clock"), so a correct answer also counts when the caller said any accepted form of it.
      const heard = (said: string): boolean => callerSaid(answer, said) || (correct && answers.some((e) => callerSaid(e, said)));
      if (ctx?.callerText !== undefined && !heard(ctx.callerText)) {
        return { content: NOT_HEARD_LINE, released: false, attemptsLeft: left() };
      }
      if (correct) {
        open = true;
        return opened();
      }
      wrong++;
      if (wrong >= MAX_ATTEMPTS) return { content: SEALED_LINE, released: false, attemptsLeft: 0 };
      return { content: `Incorrect. ${left() === 1 ? "1 attempt remains" : `${left()} attempts remain`}.`, released: false, attemptsLeft: left() };
    },
  };
}
