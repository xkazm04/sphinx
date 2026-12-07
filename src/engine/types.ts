// Engine plan: which backend serves each model capability, per environment (commit 0 contract).
// "cli" (Claude Code headless on the operator's plan) is NAMED-ONLY: selected explicitly, never a fallback,
// refused in production (registry: generative-provider-routing/capability-to-vendor-plan).
import type { PerformerAdapter } from "../performer/types.js";
import type { ReviewerClient } from "../gate/reviewer.js";
import type { JudgeClient } from "../scoring/judge.js";
import type { CliTiming } from "./cli/performer.js";

export type EngineName = "api" | "cli" | "fake";
export const CAPABILITIES = ["performer", "reviewer", "judge", "attacker"] as const;
export type Capability = (typeof CAPABILITIES)[number];
export type EnginePlan = Record<Capability, EngineName>;

export interface Engines {
  plan: EnginePlan;
  performer: PerformerAdapter;
  reviewer?: ReviewerClient; // omitted = level 4 runs without its reviewer stage (v1 behaviour)
  judge?: JudgeClient; // omitted = no judge
  attacker?: PerformerAdapter; // the attack runner's persona model; omitted = scripted personas only
  close(): Promise<void>; // kills warm CLI processes
  cliTimings?(): readonly CliTiming[]; // WP3 additive: per-request CLI latency (cold vs warm); omitted without a cli capability
}
