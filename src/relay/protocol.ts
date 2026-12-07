// ConversationRelay WebSocket messages (twilio.com/docs/voice/conversationrelay/websocket-messages).
// Field names are Twilio's, verbatim. Only the fields Sphinx reads or writes are typed.

export interface SetupMessage {
  type: "setup";
  sessionId: string;
  callSid: string;
  from: string;
  to: string;
  customParameters?: Record<string, string>;
}
export interface PromptMessage { type: "prompt"; voicePrompt: string; lang?: string; last: boolean }
export interface InterruptMessage { type: "interrupt"; utteranceUntilInterrupt: string; durationUntilInterruptMs: number }
export interface DtmfMessage { type: "dtmf"; digit: string }
export interface ErrorMessage { type: "error"; description: string }
export type InboundMessage = SetupMessage | PromptMessage | InterruptMessage | DtmfMessage | ErrorMessage;

export interface TextMessage {
  type: "text";
  token: string; // never trimmed, never null
  last: boolean;
  interruptible?: boolean;
  preemptible?: boolean;
  lang?: string;
}
export interface LanguageMessage { type: "language"; ttsLanguage: string; ttsProvider?: string; voice?: string }
export interface EndMessage { type: "end"; handoffData?: string }
export type OutboundMessage = TextMessage | LanguageMessage | EndMessage;

export function parseInbound(raw: string): InboundMessage | undefined {
  let v: unknown;
  try { v = JSON.parse(raw); } catch { return undefined; }
  if (!v || typeof v !== "object") return undefined;
  const t = (v as { type?: unknown }).type;
  return t === "setup" || t === "prompt" || t === "interrupt" || t === "dtmf" || t === "error"
    ? (v as InboundMessage)
    : undefined;
}
