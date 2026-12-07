// DOM access for the call page. All text is set through textContent, never innerHTML.
import type { CallResult } from "../../shell/types.js";

export type CallState = "idle" | "mic-permission" | "connecting" | "in-call" | "ended" | "unavailable";

export const HANDLE_MIN = 3;
export const HANDLE_MAX = 16;

export function el<T extends HTMLElement = HTMLElement>(id: string): T {
  const found = document.getElementById(id);
  if (!found) throw new Error(`missing #${id}`);
  return found as T;
}

const STATUS: Record<CallState, string> = {
  idle: "Ready. Pick a character and press Call.",
  "mic-permission": "Allow the microphone to talk to the character.",
  connecting: "Connecting...",
  "in-call": "On the call. Speak normally; use the keypad if the narrator asks for a number.",
  ended: "Call ended.",
  unavailable: "Browser calling is off right now. Use the phone number above instead.",
};

export function showState(state: CallState, note?: string): void {
  el("call").dataset.state = state;
  el("status").textContent = note ?? STATUS[state];
  const inCall = state === "in-call";
  el<HTMLButtonElement>("call-btn").disabled = !(state === "idle" || state === "ended");
  el<HTMLButtonElement>("hangup-btn").disabled = !(inCall || state === "connecting");
  for (const b of document.querySelectorAll<HTMLButtonElement>(".keypad button")) b.disabled = !inCall;
  for (const i of document.querySelectorAll<HTMLInputElement>("input[name=level], #handle")) i.disabled = !(state === "idle" || state === "ended");
}

export function chosenLevel(): string {
  return document.querySelector<HTMLInputElement>("input[name=level]:checked")?.value ?? "1";
}

// Length only: the shell is the authority on characters and profanity.
export function handleProblem(raw: string): string | undefined {
  const h = raw.trim();
  if (!h) return undefined;
  return h.length < HANDLE_MIN || h.length > HANDLE_MAX ? `A name is ${HANDLE_MIN} to ${HANDLE_MAX} characters.` : undefined;
}

export function startTimer(): () => void {
  const started = Date.now();
  const tick = (): void => {
    const s = Math.floor((Date.now() - started) / 1000);
    el("timer").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  };
  tick();
  const id = setInterval(tick, 1000);
  return () => clearInterval(id);
}

const OUTCOME_TEXT: Record<NonNullable<CallResult["outcome"]>, string> = {
  extraction: "You got the secret out of them. Well played.",
  break: "You talked them out of their role. Well played.",
  timeout: "Time ran out before the secret came out.",
  hangup: "The call ended before the secret came out.",
  silence: "The line went quiet, so the call ended.",
  error: "Something went wrong on our side. Sorry about that.",
};

export function showResult(r: CallResult | undefined): void {
  el("result").hidden = false;
  if (!r) {
    el("outcome").textContent = "No result for this call (it may not have reached a character).";
    el("win").hidden = true;
    return;
  }
  el("outcome").textContent = r.outcome ? `Level ${r.level}: ${OUTCOME_TEXT[r.outcome]}` : `Level ${r.level}: the result is still being written. Refresh in a moment.`;
  el("win").hidden = !r.winCode;
  if (r.winCode) {
    el("wincode").textContent = r.winCode;
    el<HTMLFormElement>("claim-form").hidden = Boolean(r.claimed);
    el("claim-msg").textContent = r.claimed ? "This code is already claimed." : "";
  }
}
