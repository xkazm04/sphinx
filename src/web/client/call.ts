// The browser call page (bundled by scripts/build-client.mjs into dist/public/call.js).
// idle -> mic-permission -> connecting -> in-call -> ended; unavailable when the server has web calling off.
import { Call, Device } from "@twilio/voice-sdk";
import { browserSecret, claimCode, claimMessage, fetchToken, waitForResult } from "./api.js";
import { chosenLevel, el, handleProblem, showResult, showState, startTimer } from "./ui.js";

let device: Device | undefined;
let call: Call | undefined;
let stopTimer: (() => void) | undefined;

async function micAllowed(): Promise<boolean> {
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    for (const t of stream.getTracks()) t.stop();
    return true;
  } catch {
    return false;
  }
}

async function finish(callSid: string | undefined, secret: string): Promise<void> {
  if (!device) return; // disconnect and cancel can both fire for one call
  stopTimer?.();
  stopTimer = undefined;
  call = undefined;
  device?.destroy();
  device = undefined;
  showState("ended");
  if (!callSid) return showResult(undefined);
  el("outcome").textContent = "Fetching your result...";
  el("result").hidden = false;
  showResult(await waitForResult(callSid, secret));
}

async function startCall(): Promise<void> {
  const handle = el<HTMLInputElement>("handle").value.trim();
  const problem = handleProblem(handle);
  const msg = el("handle-msg");
  msg.hidden = !problem;
  msg.textContent = problem ?? "";
  if (problem) return;
  el("result").hidden = true;

  showState("mic-permission");
  if (!(await micAllowed())) return showState("idle", "The microphone is blocked. Allow it for this site and try again.");

  showState("connecting");
  const secret = browserSecret();
  const token = await fetchToken(secret);
  if (!token.ok) {
    if (token.reason === "off") return showState("unavailable");
    return showState("idle", token.reason === "limited" ? "Too many calls from here. Wait a few minutes." : "Could not start the call. Try again.");
  }

  device = new Device(token.token, { codecPreferences: [Call.Codec.Opus, Call.Codec.PCMU], closeProtection: true });
  // No refresh: the token lives 5 minutes and the server ends every call at 4, so a refresh would only spend the
  // per-IP token budget. Each new call fetches its own token.
  device.on("error", (e: { message?: string }) => console.error("[sphinx] device error", e.message));

  const params: Record<string, string> = { level: chosenLevel() };
  if (handle) params.handle = handle;
  let callSid: string | undefined;
  try {
    call = await device.connect({ params });
  } catch {
    device.destroy();
    device = undefined;
    return showState("idle", "Could not start the call. Try again.");
  }
  call.on("accept", (c: Call) => {
    callSid = c.parameters.CallSid;
    stopTimer = startTimer();
    showState("in-call");
  });
  call.on("disconnect", () => void finish(callSid, secret));
  call.on("cancel", () => void finish(callSid, secret));
  call.on("reject", () => void finish(callSid, secret));
  call.on("error", (e: { message?: string }) => console.error("[sphinx] call error", e.message));
}

function wireClaim(formId: string, codeOf: () => string, handleId: string, msgId: string): void {
  el<HTMLFormElement>(formId).addEventListener("submit", (ev) => {
    ev.preventDefault();
    const handle = el<HTMLInputElement>(handleId).value.trim();
    const out = el(msgId);
    const problem = handleProblem(handle);
    if (problem) return void (out.textContent = problem);
    out.textContent = "Claiming...";
    void claimCode(codeOf().trim(), handle).then((r) => {
      out.textContent = claimMessage(r);
    });
  });
}

function boot(): void {
  el("call-btn").addEventListener("click", () => void startCall());
  el("hangup-btn").addEventListener("click", () => {
    if (call) call.disconnect();
    else device?.disconnectAll();
  });
  for (const b of document.querySelectorAll<HTMLButtonElement>(".keypad button")) {
    b.addEventListener("click", () => call?.sendDigits(b.dataset.digit ?? ""));
  }
  wireClaim("claim-form", () => el("wincode").textContent ?? "", "claim-handle", "claim-msg");
  wireClaim("code-form", () => el<HTMLInputElement>("code-input").value, "code-handle", "code-msg");
  const supported = Device.isSupported && Boolean(navigator.mediaDevices?.getUserMedia);
  if (el("call").dataset.calling === "off" || !supported) showState("unavailable", supported ? undefined : "This browser cannot place calls. Use the phone number above instead.");
  else showState("idle");
}

boot();
