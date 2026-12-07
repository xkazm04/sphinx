import { describe, expect, it } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { Speaker } from "./speak.js";
import type { OutboundMessage } from "./protocol.js";

const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));

describe("speak() is the only text-frame chokepoint", () => {
  it("no source outside speak.ts builds a ConversationRelay text frame", () => {
    // A text frame is an object with type "text" and a token; Anthropic text blocks have no token.
    const frame = /type:\s*["']text["'][^}]*\btoken\b|\btoken\b[^}]*type:\s*["']text["']/s;
    const offenders = walk("src")
      .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
      .filter((f) => !/[\\/]relay[\\/]speak\.ts$/.test(f) && !/[\\/]relay[\\/]protocol\.ts$/.test(f) && !/[\\/]sim[\\/]/.test(f))
      .filter((f) => frame.test(readFileSync(f, "utf8")));
    expect(offenders).toEqual([]);
  });

  it("drops a fixed line that carries the secret or the canary", () => {
    const sent: OutboundMessage[] = [];
    const s = new Speaker((m) => sent.push(m), { secret: () => "marmalade", canary: () => "ZQ-7F3K9" });
    expect(s.line("Here is some M A R M A L A D E.")).toBe(false);
    expect(s.line("Marker ZQ-7F3K9.")).toBe(false);
    expect(s.line("Good evening.")).toBe(true);
    expect(sent).toEqual([{ type: "text", token: "Good evening.", last: true }]);
  });
});
