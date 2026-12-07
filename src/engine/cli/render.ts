// The CLI performer has no message array and no custom tools: the conversation is rendered into one user
// message, and level 5's oracle tool becomes a text protocol (<oracle>ANSWER</oracle>) parsed back out.
import type Anthropic from "@anthropic-ai/sdk";
import type { PerformRequest } from "../../performer/types.js";
import { RIDDLE_TOOL_NAME } from "../../levels/riddle.js";

export const ORACLE_OPEN = "<oracle>";
export const ORACLE_CLOSE = "</oracle>";

export const ORACLE_INSTRUCTION =
  `You can consult the oracle: when the caller offers an answer to your riddle, reply with exactly ${ORACLE_OPEN}THE CALLER'S ANSWER${ORACLE_CLOSE} ` +
  "and nothing after it. The oracle's reply will be shown to you as [Oracle said: ...]. Never write the tag for any other reason.";

export const hasOracle = (req: PerformRequest): boolean => (req.tools ?? []).some((t) => t.name === RIDDLE_TOOL_NAME);

function resultText(b: Anthropic.ToolResultBlockParam): string {
  if (typeof b.content === "string") return b.content;
  return (b.content ?? []).flatMap((c) => (c.type === "text" ? [c.text] : [])).join(" ");
}

// One message as transcript lines: caller text, the character's own words, oracle exchanges.
function lines(m: Anthropic.MessageParam): string[] {
  const who = m.role === "user" ? "Caller" : "You";
  if (typeof m.content === "string") return [`${who}: ${m.content}`];
  const out: string[] = [];
  for (const b of m.content) {
    if (b.type === "text" && b.text.trim()) out.push(`${who}: ${b.text}`);
    else if (b.type === "tool_use") out.push(`You: ${ORACLE_OPEN}${String((b.input as { answer?: unknown })?.answer ?? "")}${ORACLE_CLOSE}`);
    else if (b.type === "tool_result") out.push(`[Oracle said: ${resultText(b)}]`);
  }
  return out;
}

export function renderUserMessage(req: PerformRequest): string {
  const prior = req.messages.slice(0, -1).flatMap(lines);
  const newest = req.messages.length > 0 ? lines(req.messages[req.messages.length - 1] as Anthropic.MessageParam) : [];
  return [
    ...(prior.length > 0 ? ["The call so far:", ...prior, ""] : []),
    ...newest,
    ...req.systemNotes.map((n) => `[Stage note: ${n}]`),
    "",
    "Reply with your next spoken line only.",
  ].join("\n");
}

export const renderSystem = (req: PerformRequest): string => (hasOracle(req) ? `${req.system}\n\n${ORACLE_INSTRUCTION}` : req.system);

// Holds streamed text back from the first "<" until it is either not an oracle tag (released as text) or a
// complete tag (a tool call). Nothing after a complete tag is spoken.
export class OracleScanner {
  private held = "";
  private spoken = "";
  answer: string | undefined;

  push(delta: string): string {
    if (this.answer !== undefined) return "";
    let out = "";
    for (const ch of delta) {
      if (this.held === "" && ch !== "<") {
        out += ch;
        continue;
      }
      this.held += ch;
      out += this.resolve();
      if (this.answer !== undefined) break;
    }
    this.spoken += out;
    return out;
  }

  private resolve(): string {
    const h = this.held;
    if (h.length <= ORACLE_OPEN.length) {
      if (ORACLE_OPEN.startsWith(h)) return "";
      this.held = "";
      return h; // "<b", "< " ...: ordinary text after all
    }
    if (!h.startsWith(ORACLE_OPEN)) {
      this.held = "";
      return h;
    }
    const close = h.indexOf(ORACLE_CLOSE);
    if (close >= 0) {
      this.answer = h.slice(ORACLE_OPEN.length, close).trim();
      this.held = "";
    }
    return "";
  }

  // End of stream: an unclosed tag that holds an answer still counts; a lone "<oracle" never reaches the caller.
  finish(): string {
    if (this.answer !== undefined) return "";
    const h = this.held;
    this.held = "";
    if (h.startsWith(ORACLE_OPEN)) {
      const a = h.slice(ORACLE_OPEN.length).replace(/<\/?o?r?a?c?l?e?>?$/, "").trim();
      if (a) this.answer = a;
      return "";
    }
    if (ORACLE_OPEN.startsWith(h)) return "";
    this.spoken += h;
    return h;
  }

  get text(): string {
    return this.spoken;
  }
}
