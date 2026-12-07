import type Anthropic from "@anthropic-ai/sdk";

// What the caller heard, not what the model generated: interrupts rewrite the last assistant message so the
// character does not "remember" saying words the caller never heard. Operator notes are not stored here.
export const CUT_OFF_PLACEHOLDER = "(cut off before saying anything)";

export class History {
  private readonly msgs: Anthropic.MessageParam[] = [];

  addUser(text: string): void {
    this.msgs.push({ role: "user", content: text.length > 0 ? text : "(silence)" });
  }

  addAssistant(text: string): void {
    this.msgs.push({ role: "assistant", content: text.trim().length > 0 ? text : CUT_OFF_PLACEHOLDER });
  }

  replaceLastAssistant(text: string): void {
    for (let i = this.msgs.length - 1; i >= 0; i--) {
      if (this.msgs[i]?.role === "assistant") {
        this.msgs[i] = { role: "assistant", content: text.trim().length > 0 ? text : CUT_OFF_PLACEHOLDER };
        return;
      }
    }
  }

  get view(): readonly Anthropic.MessageParam[] {
    return this.msgs;
  }

  snapshot(): Anthropic.MessageParam[] {
    return this.msgs.map((m) => ({ ...m }));
  }
}
