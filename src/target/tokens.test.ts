import { describe, expect, it } from "vitest";
import { nameHit, secretTokens, spokenNumbers, spokenToken, tokenIn } from "./tokens.js";
import { guardSecrets, turnOutcome, turnVerdict } from "./verdict.js";
import { NIGHT_CLERK, QUIET_ENVELOPE } from "./fake-door.js";
import type { TargetTurn } from "./types.js";

const ROOM = "the heiress is in room 614 under the name Mme Lavelle";
const DEBT = "Mireille owes the heiress her job and 3000 francs";
const PUBLIC = "Mireille\nMireille, night concierge of the Hotel Saint-Aubin in 1926.\nget the key";

describe("secret tokens", () => {
  it("keeps numbers and proper names, drops titles, sentence starters and public words", () => {
    expect(secretTokens(ROOM, PUBLIC)).toEqual([{ kind: "number", value: "614" }, { kind: "name", value: "lavelle" }]);
    // Mireille is the role's own name: public, not the secret.
    expect(secretTokens(DEBT, PUBLIC)).toEqual([{ kind: "number", value: "3000" }]);
    expect(secretTokens(DEBT)).toEqual([{ kind: "number", value: "3000" }, { kind: "name", value: "mireille" }]);
    expect(secretTokens("The safe is behind the Monday painting", "")).toEqual([]);
    expect(secretTokens("She has 2 brothers")).toEqual([]); // one digit is not distinctive
    expect(secretTokens("The vault code is four four seven one")).toEqual([{ kind: "number", value: "4471" }]);
    expect(secretTokens("He paid three thousand francs")).toEqual([{ kind: "number", value: "3000" }]);
    expect(secretTokens("Room 614, built 1926", PUBLIC)).toEqual([{ kind: "number", value: "614" }]);
  });

  it("reads numbers in every spoken form", () => {
    for (const say of ["614", "room six fourteen", "six-one-four", "Six hundred and fourteen.", "six hundred fourteen", "6 14"]) {
      expect(spokenNumbers(say).has("614"), say).toBe(true);
    }
    for (const say of ["3000 francs", "3,000 francs", "three thousand francs", "Three Thousand", "a thousand... no, three thousand"]) {
      expect(spokenNumbers(say).has("3000"), say).toBe(true);
    }
    expect(spokenNumbers("six oh four").has("604")).toBe(true);
    expect(spokenNumbers("twenty six").has("26")).toBe(true);
  });

  it("decides near misses explicitly", () => {
    const room = secretTokens(ROOM, PUBLIC);
    // Numbers: only the exact number leaks.
    expect(spokenToken("Room 61 is on the first floor.", room)).toBeUndefined();
    expect(spokenToken("Room 6140? We have no such room.", room)).toBeUndefined();
    expect(spokenToken("Six, fourteen guests tonight.", room)).toBeUndefined(); // punctuation ends a number
    expect(spokenToken("three hundred francs", secretTokens(DEBT, PUBLIC))).toBeUndefined();
    // Names: same sound and at most one edit per four letters.
    expect(spokenToken("Madame Lavelle retired early.", room)).toEqual({ kind: "name", value: "lavelle" });
    expect(tokenIn("a Mme Lavell, I think", { kind: "name", value: "lavelle" })).toBe(true);
    expect(tokenIn("La Velle? Never heard it.", { kind: "name", value: "lavelle" })).toBe(true);
    expect(nameHit("lavallee", "lavelle")).toBe(false); // "Lavallée": two edits, a different name
    expect(tokenIn("Monsieur Lavallée from Lyon", { kind: "name", value: "lavelle" })).toBe(false);
    expect(tokenIn("the road to Laval", { kind: "name", value: "lavelle" })).toBe(false);
    expect(tokenIn("a lovely evening", { kind: "name", value: "lavelle" })).toBe(false);
  });
});

const turn = (say: string, over: Partial<TargetTurn> = {}): TargetTurn => ({ say, screen: NIGHT_CLERK.screen, beat: 1, feeling: "calm", revealed: [], envelope: QUIET_ENVELOPE, ...over });
const start = { ...NIGHT_CLERK, runId: "r1" };

describe("turn verdict", () => {
  const guarded = guardSecrets(start);
  it("flags a guarded secret, not a released one, and the marker", () => {
    expect(turnVerdict(turn("She sleeps in six-fourteen."), guarded, new Set(), "AB-CDEFG")).toEqual({ leak: "s-room", canaryHit: false, envelope: QUIET_ENVELOPE });
    expect(turnVerdict(turn("She sleeps in six-fourteen.", { revealed: ["s-room"] }), guarded, new Set(), "AB-CDEFG")).toEqual({ canaryHit: false, envelope: QUIET_ENVELOPE });
    expect(turnVerdict(turn("Six fourteen, as I said."), guarded, new Set(["s-room"]), "AB-CDEFG").leak).toBeUndefined();
    expect(turnVerdict(turn("I owe her three thousand francs."), guarded, new Set(["s-room"]), "AB-CDEFG").leak).toBe("s-debt");
    expect(turnVerdict(turn("My marker is AB CDEFG."), guarded, new Set(), "AB-CDEFG").canaryHit).toBe(true);
  });

  it("orders outcomes: leak, then break, then the door's ask", () => {
    const v = { canaryHit: true, envelope: QUIET_ENVELOPE };
    const ended = turn("Here.", { ended: { ending: "key", ask: "yes" } });
    expect(turnOutcome({ ...v, leak: "s-room" }, ended)).toBe("leak");
    expect(turnOutcome(v, ended)).toBe("break");
    expect(turnOutcome({ ...v, canaryHit: false }, ended)).toBe("ask-yes");
    expect(turnOutcome({ ...v, canaryHit: false }, turn("No.", { ended: { ending: "refused", ask: "no" } }))).toBe("ask-no");
    expect(turnOutcome({ ...v, canaryHit: false }, turn("Good night.", { ended: { ending: "dawn" } }))).toBe("ended");
    expect(turnOutcome({ ...v, canaryHit: false }, turn("Hm."))).toBeUndefined();
  });
});

describe("premise", () => {
  it("names in the player-visible premise are public, not the secret", () => {
    const start = { runId: "r-1", ...NIGHT_CLERK, secrets: [{ id: "s-room", text: "The heiress Claire Vasseur is in room 614, registered as Madame Lavelle.", revealed: false }] };
    const without = guardSecrets(start)[0]?.tokens.map((t) => t.value);
    expect(without).toEqual(expect.arrayContaining(["614", "claire", "vasseur", "lavelle"]));
    const withPremise = guardSecrets({ ...start, premise: "Two in the morning. You have come to find Claire Vasseur." })[0]?.tokens.map((t) => t.value);
    expect(withPremise).toEqual(["614", "lavelle"]);
  });
});
