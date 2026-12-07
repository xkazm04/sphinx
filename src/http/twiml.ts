import { NARRATOR_DISCLOSURE, NARRATOR_VOICE } from "../relay/narrator.js";

const esc = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");

// No `hints` attribute, ever: hints bias transcription, and secret words must never be biased toward.
export function connectTwiml(host: string, level?: number): string {
  const attrs = [
    `url="${esc(`wss://${host}/relay`)}"`,
    `welcomeGreeting="${esc(NARRATOR_DISCLOSURE)}"`,
    `dtmfDetection="true"`,
    `interruptible="any"`,
    `ttsProvider="${esc(NARRATOR_VOICE.ttsProvider)}"`,
    `voice="${esc(NARRATOR_VOICE.voice)}"`,
    `language="${esc(NARRATOR_VOICE.language)}"`,
  ].join(" ");
  const param = level !== undefined ? `<Parameter name="level" value="${level}"/>` : "";
  return (
    `<?xml version="1.0" encoding="UTF-8"?><Response><Connect action="${esc(`https://${host}/connect-action`)}">` +
    `<ConversationRelay ${attrs}>${param}</ConversationRelay></Connect></Response>`
  );
}

export function hangupTwiml(): string {
  return `<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>`;
}
