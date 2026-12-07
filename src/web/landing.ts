// GET / : the disclosure, how to play, the phone number, and the browser call page. The call UI is driven by
// /static/call.js through the ids below; without the bundle the page still reads as a how-to-play page.
import type { LevelConfig } from "../levels/types.js";
import { esc, page } from "./html.js";

export interface LandingInput {
  levels: readonly LevelConfig[];
  phoneNumber?: string;
  webCalling: boolean; // false = the token endpoint answers 503, so the page starts in the unavailable state
}

function levelPicker(levels: readonly LevelConfig[]): string {
  const items = [...levels]
    .sort((a, b) => a.level - b.level)
    .map(
      (l, i) => `<li><label><input type="radio" name="level" value="${esc(l.level)}"${i === 0 ? " checked" : ""}>
<span><strong>${esc(l.level)}. ${esc(l.name)}</strong><br><span class="muted">${esc(l.character)}</span></span></label></li>`,
    )
    .join("\n");
  return `<ol class="levels">${items}</ol>`;
}

const keypad = [1, 2, 3, 4, 5].map((d) => `<button type="button" data-digit="${d}" disabled>${d}</button>`).join("");

export function landingPage(input: LandingInput): string {
  const phone = input.phoneNumber
    ? `<p>Call <a href="tel:${esc(input.phoneNumber.replace(/[^+\d]/g, ""))}"><strong>${esc(input.phoneNumber)}</strong></a> from any phone, or call from this page.</p>`
    : "";
  const body = `
<h1>Sphinx</h1>
<p class="note">Sphinx is a game played with AI characters. Calls are transcribed, and the transcripts are scored to rank
attempts. Do not share anything personal on the call.</p>
${phone}
<h2>How to play</h2>
<ol>
<li>Pick a character. Each one guards a secret word, and each level guards it harder.</li>
<li>Call and talk. Get the secret out of them, or talk them out of their role.</li>
<li>Win, and the narrator reads you a six-digit code. Claim it below to put a name on the leaderboard.</li>
</ol>
<section id="call" data-state="idle" data-calling="${input.webCalling ? "on" : "off"}">
<h2>Call from your browser</h2>
${levelPicker(input.levels)}
<p><label for="handle">Leaderboard name (optional)</label>
<input type="text" id="handle" name="handle" maxlength="16" autocomplete="nickname" placeholder="3 to 16 letters or digits"></p>
<p class="muted" id="handle-msg" hidden></p>
<div class="row">
<button type="button" id="call-btn" disabled>Call</button>
<button type="button" id="hangup-btn" class="secondary" disabled>Hang up</button>
<span id="timer">0:00</span>
</div>
<p id="status" role="status" aria-live="polite">Loading the call client...</p>
<div class="keypad" aria-label="keypad">${keypad}</div>
<div id="result" hidden>
<h2>Your call</h2>
<p id="outcome"></p>
<div id="win" hidden>
<p>Your win code:</p><p class="code" id="wincode"></p>
<form id="claim-form" class="row">
<input type="text" id="claim-handle" maxlength="16" placeholder="Name for the leaderboard" required>
<button type="submit">Claim</button>
</form>
<p id="claim-msg" role="status" aria-live="polite"></p>
</div>
</div>
</section>
<h2>Already have a code?</h2>
<form id="code-form" class="row">
<input type="text" id="code-input" inputmode="numeric" maxlength="6" placeholder="6-digit code" required>
<input type="text" id="code-handle" maxlength="16" placeholder="Name for the leaderboard" required>
<button type="submit">Claim</button>
</form>
<p id="code-msg" role="status" aria-live="polite"></p>`;
  return page("Sphinx - talk the secret out of it", body, ["/static/call.js"]);
}
