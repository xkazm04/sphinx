// The dev voice client only ever talks to a sphinx on this machine: SIGNATURE_MODE=off is a local-only
// setting, so a non-loopback target is refused rather than trusted.
const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);

export function isLoopbackHost(hostname: string): boolean {
  return LOOPBACK.has(hostname.toLowerCase());
}

// Returns the parsed URL, or throws with the reason. Accepts http(s) and ws(s).
export function assertLoopbackUrl(raw: string): URL {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error(`not a URL: ${raw}`);
  }
  if (!/^(https?|wss?):$/.test(u.protocol)) throw new Error(`unsupported scheme ${u.protocol} in ${raw}`);
  if (!isLoopbackHost(u.hostname)) {
    throw new Error(`refusing non-loopback sphinx URL ${raw}: only 127.0.0.1, localhost or ::1`);
  }
  return u;
}

// The relay socket URL for a loopback sphinx base: the TwiML names wss://<public host>/relay, which a local
// server cannot serve, so only its path is kept and the host comes from the guarded base.
export function relaySocketUrl(base: URL, relayUrlFromTwiml: string): string {
  let path = "/relay";
  try {
    path = new URL(relayUrlFromTwiml).pathname || "/relay";
  } catch {
    // keep the default path
  }
  const scheme = base.protocol === "https:" || base.protocol === "wss:" ? "wss:" : "ws:";
  const out = `${scheme}//${base.host}${path}`;
  assertLoopbackUrl(out);
  return out;
}
