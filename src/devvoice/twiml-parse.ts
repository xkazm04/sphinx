// Reads the TwiML the sphinx server returns from /twiml, the way Twilio would act on it. Only the verbs the
// server emits are understood: <Connect><ConversationRelay>, <Reject>, <Say> and <Hangup>.

export interface SayLine { text: string; voice?: string }

export type CallPlan =
  | {
      kind: "connect";
      relayUrl: string;
      greeting?: string;
      ttsProvider?: string;
      voice?: string;
      language?: string;
      params: Record<string, string>;
    }
  | { kind: "reject"; reason?: string }
  | { kind: "say"; lines: SayLine[] } // spoken, then the call ends (busy narrator line + <Hangup/>)
  | { kind: "hangup" }
  | { kind: "unknown"; body: string };

const unescape = (s: string): string =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");

export function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    out[m[1] as string] = unescape(m[2] ?? m[3] ?? "");
  }
  return out;
}

export function parseTwiml(xml: string): CallPlan {
  const relay = /<ConversationRelay\b([^>]*?)(\/>|>([\s\S]*?)<\/ConversationRelay>)/.exec(xml);
  if (relay) {
    const a = attrs(relay[1] ?? "");
    const params: Record<string, string> = {};
    for (const p of (relay[3] ?? "").matchAll(/<Parameter\b([^>]*?)\/?>/g)) {
      const pa = attrs(p[1] ?? "");
      if (pa.name !== undefined && pa.value !== undefined) params[pa.name] = pa.value;
    }
    return {
      kind: "connect",
      relayUrl: a.url ?? "",
      ...(a.welcomeGreeting ? { greeting: a.welcomeGreeting } : {}),
      ...(a.ttsProvider ? { ttsProvider: a.ttsProvider } : {}),
      ...(a.voice ? { voice: a.voice } : {}),
      ...(a.language ? { language: a.language } : {}),
      params,
    };
  }
  const reject = /<Reject\b([^>]*?)\/?>/.exec(xml);
  if (reject) {
    const reason = attrs(reject[1] ?? "").reason;
    return reason ? { kind: "reject", reason } : { kind: "reject" };
  }
  const lines: SayLine[] = [];
  for (const s of xml.matchAll(/<Say\b([^>]*)>([\s\S]*?)<\/Say>/g)) {
    const voice = attrs(s[1] ?? "").voice;
    const text = unescape((s[2] ?? "").trim());
    if (text) lines.push(voice ? { text, voice } : { text });
  }
  if (lines.length) return { kind: "say", lines };
  if (/<Hangup\b/.test(xml)) return { kind: "hangup" };
  return { kind: "unknown", body: xml };
}

// A <Say voice="Google.en-US-Chirp3-HD-Aoede"> names provider.voice; the relay frames name them separately.
export function splitSayVoice(v: string | undefined): { ttsProvider?: string; voice?: string } {
  if (!v) return {};
  const dot = v.indexOf(".");
  if (dot <= 0) return { voice: v };
  return { ttsProvider: v.slice(0, dot), voice: v.slice(dot + 1) };
}
