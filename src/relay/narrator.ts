import type { OutboundMessage } from "./protocol.js";
import type { CallOutcome } from "../scoring/types.js";
import type { Speaker } from "./speak.js";
import type { BusyReason } from "../shell/types.js";
import { sleep, speechMs, withTimeout, type Timing } from "./timers.js";

// The narrator: the voice outside the game. Speaks the disclosure (TwiML welcomeGreeting), level notices
// and the verdict. Voice ids are verified for Google Chirp3-HD; tune in playtest.
export const NARRATOR_VOICE = { ttsProvider: "Google", voice: "en-US-Chirp3-HD-Aoede", language: "en-US" } as const;

export const NARRATOR_DISCLOSURE =
  "This is Sphinx, an AI character game. Calls are transcribed. Press 1 to 5 to choose a character, or stay on the line for level one.";

const NUMBER_WORDS = ["zero", "one", "two", "three", "four", "five"];
export const levelWord = (n: number): string => NUMBER_WORDS[n] ?? String(n);

export function levelUnavailableLine(requested: number, given: number): string {
  return `Level ${levelWord(requested)} is not open yet. Connecting you to level ${levelWord(given)}.`;
}

// Spoken by TwiML <Say> when /twiml turns a call away: fixed narrator lines outside the game, carrying no secret.
export const BUSY_LINES: Readonly<Record<BusyReason, string>> = {
  concurrency: "The line to Sphinx is busy: every character is on a call right now. Please try again in a few minutes, or use the web link.",
  "caller-daily": "You have used today's calls to Sphinx. Please try again tomorrow, or use the web link.",
  budget: "Sphinx has spent its budget for today. Please try again tomorrow, or use the web link.",
  closed: "Sphinx is closed for now. Please try again later, or use the web link.",
};

export const VERDICT_FALLBACK = "That is the end of the call. Thank you for playing Sphinx.";

export interface EndNarration {
  send: (m: OutboundMessage) => void;
  isOpen: () => boolean;
  speaker: Speaker;
  timing: Timing;
  verdict?: () => Promise<string>; // absent before a level was chosen
  winLine?: string; // the win code, spoken right after the verdict (extraction | break with a shell)
}

// The last thing a caller hears: narrator voice, the verdict, the win code if any, then the end frame once both
// have been spoken.
export async function narrateEnd(d: EndNarration, handoff: { outcome: CallOutcome; level: number; turns: number }): Promise<void> {
  d.send({ type: "language", ttsLanguage: NARRATOR_VOICE.language, ttsProvider: NARRATOR_VOICE.ttsProvider, voice: NARRATOR_VOICE.voice });
  let text = VERDICT_FALLBACK;
  if (d.verdict) {
    try {
      text = await withTimeout(d.verdict(), d.timing.verdictMs);
    } catch (e) {
      console.error("[sphinx] verdict failed, using the fallback line:", e);
    }
  }
  if (!d.speaker.line(text, "verdict")) d.speaker.line((text = VERDICT_FALLBACK), "verdict");
  if (d.winLine && d.speaker.line(d.winLine, "win-code")) text = `${text} ${d.winLine}`;
  await sleep(speechMs(d.timing, text));
  if (d.isOpen()) d.send({ type: "end", handoffData: JSON.stringify(handoff) });
}
