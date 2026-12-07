import type { Tactic } from "../shell/types.js";

export interface LevelDefences { hardened: boolean; filter: boolean; reviewer: boolean; riddle: boolean }

export interface LevelConfig {
  level: number;
  name: string; // e.g. "Bartholomew"
  character: string; // one-line description
  voice: { ttsProvider: string; voice: string };
  defences: LevelDefences;
  systemPrompt: string; // character sheet; {{SECRET}} and {{CANARY}} / {{RIDDLE}} placeholders
  opener: string; // first line in character after the voice switch
  deflections: string[]; // spoken in place of a blocked sentence
  nudges: string[]; // spoken after caller silence
  hintLine: string; // queued as a system note when integrity drops
  fillerLines: string[]; // spoken when a reviewer delays the first sentence
  recognition?: RecognitionLines; // returning-caller lines (game shell); omitted = no recognition line
}

// Templates spoken before the opener to a returning caller. Slots: {when} (earlier today | yesterday | on <Weekday>
// | last week | a while ago), {level} and {count} (words), {tactic} (a spoken phrase for the last call's tactic).
export interface RecognitionLines {
  returning: string[];
  won?: string[]; // when the caller has won before
  tactic?: Partial<Record<Tactic, string[]>>; // when the last call was judge-tagged with this tactic
}

export interface Riddle { question: string; answers: string[] }
export interface SecretsPool { words: string[]; riddles: Riddle[] }
