// The single chokepoint for speech: the ONLY module that builds ConversationRelay text frames.
// Generated tokens arrive here already cleared by the gate; fixed lines get the keeper check here.
import type { OutboundMessage } from "./protocol.js";
import type { GateOut } from "../gate/types.js";
import { detectLeak } from "../keeper/leak.js";
import { canaryIn } from "../keeper/canary.js";

export interface SpeakGuard { secret(): string; canary(): string }

export class Speaker {
  private turnFirstAt: number | undefined;
  private turnText = "";
  lastSentAt = 0;

  constructor(private readonly send: (m: OutboundMessage) => void, private readonly guard: SpeakGuard) {}

  // Fixed lines (opener, nudges, deflections, filler, verdict, notices). One that carries the secret or the
  // canary is a config bug: log it and say nothing rather than leak.
  private cleared(text: string, kind: string): boolean {
    const secret = this.guard.secret();
    const leak = secret ? detectLeak(text, secret) : undefined;
    if (leak || canaryIn(text, this.guard.canary())) {
      console.error(`[sphinx] dropped a ${kind} line that would leak (${leak ?? "canary"}): fix the level config`);
      return false;
    }
    return true;
  }

  line(text: string, kind = "fixed"): boolean {
    if (text.length === 0 || !this.cleared(text, kind)) return false;
    this.frame({ type: "text", token: text, last: true });
    return true;
  }

  // Turn streaming: units from the gate. Blocked units carry a deflection and filler is a fixed line.
  beginTurn(): void {
    this.turnFirstAt = undefined;
    this.turnText = "";
  }

  unit(out: GateOut): void {
    if (out.text.length === 0) return;
    if ((out.blocked || out.filler) && !this.cleared(out.text, out.filler ? "filler" : "deflection")) return;
    if (this.turnFirstAt === undefined) this.turnFirstAt = Date.now();
    this.turnText += out.text;
    this.frame({ type: "text", token: out.text, last: false });
  }

  endTurn(): { text: string; firstAt?: number } {
    this.frame({ type: "text", token: "", last: true });
    return this.turnFirstAt === undefined ? { text: this.turnText } : { text: this.turnText, firstAt: this.turnFirstAt };
  }

  get turnSpoken(): string {
    return this.turnText;
  }

  private frame(m: OutboundMessage): void {
    this.lastSentAt = Date.now();
    this.send(m);
  }
}
