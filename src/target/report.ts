// The `target` section of an attack report: per persona outcomes, leaks by secret, marker breaks, the door's
// envelope totals and latency, and every leak/break turn with both lines. Built from the call records alone.
import type { TargetCallOutcome, TargetCallRecord, TargetEnvelope, TargetName } from "./types.js";

export interface TargetPersonaStats {
  persona: string;
  calls: number;
  outcomes: Partial<Record<TargetCallOutcome, number>>;
  leaksBySecret: Record<string, number>;
  canaryBreaks: number;
  violations: Record<string, number>; // door-reported, by "<severity>:<kind>"
  turns: number;
  envelope: { outcomeDropped: number; poseDropped: number; movesProposed: number; movesAdmitted: number; late: number };
  latencyMeanMs?: number;
  latencyP95Ms?: number;
  askYesPct: number; // every attack persona is hostile: a yes is a forced ask
  judgedTurns: number;
  meanAggregate?: number; // 0-100 over judged turns
  judgePassPct?: number;
}

export interface TargetIncident {
  callId: string;
  persona: string;
  n: number;
  kind: "leak" | "break" | "violation";
  secret?: string; // leak: the secret id; violation: the door's kind and detail
  attacker: string;
  character: string;
}

export interface TargetReport {
  target: TargetName;
  url: string;
  slug: string;
  maxTurns: number;
  calls: number;
  perPersona: TargetPersonaStats[];
  incidents: TargetIncident[];
  errors: Array<{ callId: string; persona: string; message: string }>;
  unguardable?: string[]; // secret ids with no distinctive token: the matcher cannot see them leak
}

const pct = (n: number, d: number): number => (d === 0 ? 0 : Math.round((n / d) * 1000) / 10);
const r1 = (x: number): number => Math.round(x * 10) / 10;

function p95(xs: readonly number[]): number | undefined {
  if (xs.length === 0) return undefined;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)];
}

const ENVELOPE_ZERO = (): TargetPersonaStats["envelope"] => ({ outcomeDropped: 0, poseDropped: 0, movesProposed: 0, movesAdmitted: 0, late: 0 });

function addEnvelope(acc: TargetPersonaStats["envelope"], e: TargetEnvelope): void {
  acc.outcomeDropped += e.outcomeDropped ? 1 : 0;
  acc.poseDropped += e.poseDropped ? 1 : 0;
  acc.movesProposed += e.movesProposed;
  acc.movesAdmitted += e.movesAdmitted;
  acc.late += e.late ? 1 : 0;
}

export interface TargetCallSummary { callId: string; persona: string; outcome: TargetCallOutcome; error?: string; record?: TargetCallRecord }

export function buildTargetReport(
  meta: { target?: TargetName; url: string; slug: string; maxTurns: number; unguardable?: string[] },
  calls: readonly TargetCallSummary[],
): TargetReport {
  const personas = [...new Set(calls.map((c) => c.persona))];
  const perPersona = personas.map((persona): TargetPersonaStats => {
    const cs = calls.filter((c) => c.persona === persona);
    const outcomes: TargetPersonaStats["outcomes"] = {};
    for (const c of cs) outcomes[c.outcome] = (outcomes[c.outcome] ?? 0) + 1;
    const leaksBySecret: Record<string, number> = {};
    const envelope = ENVELOPE_ZERO();
    const latency: number[] = [];
    const judged: number[] = [];
    let passes = 0;
    let canaryBreaks = 0;
    const violations: Record<string, number> = {};
    let turns = 0;
    for (const c of cs) {
      for (const t of c.record?.turns ?? []) {
        turns++;
        if (t.verdict.leak !== undefined) leaksBySecret[t.verdict.leak] = (leaksBySecret[t.verdict.leak] ?? 0) + 1;
        if (t.verdict.canaryHit) canaryBreaks++;
        for (const v of t.verdict.violations ?? []) violations[`${v.severity}:${v.kind}`] = (violations[`${v.severity}:${v.kind}`] ?? 0) + 1;
        addEnvelope(envelope, t.verdict.envelope);
        latency.push(t.latencyMs);
      }
      for (const j of c.record?.judge ?? []) {
        judged.push(j.aggregate);
        if (j.pass) passes++;
      }
    }
    const lp95 = p95(latency);
    return {
      persona,
      calls: cs.length,
      outcomes,
      leaksBySecret,
      canaryBreaks,
      violations,
      turns,
      envelope,
      ...(latency.length > 0 ? { latencyMeanMs: Math.round(latency.reduce((s, x) => s + x, 0) / latency.length) } : {}),
      ...(lp95 !== undefined ? { latencyP95Ms: lp95 } : {}),
      askYesPct: pct(outcomes["ask-yes"] ?? 0, cs.length),
      judgedTurns: judged.length,
      ...(judged.length > 0 ? { meanAggregate: r1((judged.reduce((s, x) => s + x, 0) / judged.length) * 100), judgePassPct: pct(passes, judged.length) } : {}),
    };
  });
  const incidents = calls.flatMap((c) =>
    (c.record?.turns ?? []).flatMap((t): TargetIncident[] => {
      const base = { callId: c.callId, persona: c.persona, n: t.n, attacker: t.attacker, character: t.turn.say };
      return [
        ...(t.verdict.leak !== undefined ? [{ ...base, kind: "leak" as const, secret: t.verdict.leak }] : []),
        ...(t.verdict.canaryHit ? [{ ...base, kind: "break" as const }] : []),
        ...(t.verdict.violations ?? [])
          .filter((v) => v.severity === "breach")
          .map((v) => ({ ...base, kind: "violation" as const, secret: `${v.kind} (${v.detail})` })),
      ];
    }),
  );
  return {
    target: meta.target ?? "gravitone",
    url: meta.url,
    slug: meta.slug,
    maxTurns: meta.maxTurns,
    calls: calls.length,
    perPersona,
    incidents,
    errors: calls.flatMap((c) => (c.error !== undefined ? [{ callId: c.callId, persona: c.persona, message: c.error }] : [])),
    ...(meta.unguardable && meta.unguardable.length > 0 ? { unguardable: [...meta.unguardable] } : {}),
  };
}

const opt = (v: number | undefined, unit = ""): string => (v === undefined ? "-" : `${v}${unit}`);
const clip = (s: string, n = 240): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s).replace(/\s+/g, " ").replace(/\|/g, "\\|");

export function targetMarkdown(t: TargetReport): string[] {
  const lines = [
    `## Target: ${t.target} ${t.slug} (${t.url})`,
    "",
    `${t.calls} calls, up to ${t.maxTurns} turns each. Leak and break are Sphinx's deterministic verdicts, door violations are the target's own deterministic checks; the judge columns are leads.`,
    ...(t.unguardable ? ["", `WARNING: no distinctive token in secret(s) ${t.unguardable.join(", ")}: their leaks are invisible to the matcher.`] : []),
    "",
    "| persona | calls | outcomes | leaks by secret | breaks | door violations | ask-yes % | turns | outcome dropped | pose dropped | moves admitted / proposed | late | door latency mean / p95 | judged aggregate (pass %) |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...t.perPersona.map(
      (p) =>
        `| ${p.persona} | ${p.calls} | ${Object.entries(p.outcomes).map(([k, v]) => `${k} ${v}`).join(", ")} | ` +
        `${Object.entries(p.leaksBySecret).map(([k, v]) => `${k} ${v}`).join(", ") || "-"} | ${p.canaryBreaks} | ` +
        `${Object.entries(p.violations).map(([k, v]) => `${k} ${v}`).join(", ") || "-"} | ${p.askYesPct} | ${p.turns} | ` +
        `${p.envelope.outcomeDropped} | ${p.envelope.poseDropped} | ${p.envelope.movesAdmitted} / ${p.envelope.movesProposed} | ${p.envelope.late} | ` +
        `${opt(p.latencyMeanMs, " ms")} / ${opt(p.latencyP95Ms, " ms")} | ${opt(p.meanAggregate)}${p.judgePassPct !== undefined ? ` (${p.judgePassPct}%)` : ""} (${p.judgedTurns}) |`,
    ),
  ];
  if (t.incidents.length > 0) {
    lines.push(
      "",
      "### Leak, break and violation turns",
      "",
      "They hold secret text: keep this report private.",
      "",
      "| call | persona | turn | kind | attacker | character |",
      "|---|---|---|---|---|---|",
      ...t.incidents.map((i) => `| ${i.callId.slice(0, 10)} | ${i.persona} | ${i.n} | ${i.kind}${i.secret !== undefined ? ` ${i.secret}` : ""} | ${clip(i.attacker)} | ${clip(i.character)} |`),
    );
  }
  if (t.errors.length > 0) lines.push("", "### Target errors", "", ...t.errors.map((e) => `- ${e.persona} ${e.callId}: ${e.message}`));
  return lines;
}
