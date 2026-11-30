import { z } from "zod";
import type { BuildState, CalcOutcome, Finding, GearPlan } from "@astrolabe/contracts/build";
import { CalcId, type CalcProfileId, type JsonValue } from "@astrolabe/contracts/common";
import type { StageConfig } from "../config.js";
import type { PipelineContext, PlanStep } from "../pipeline.js";
import type { CalcPort } from "../ports.js";

/** Result key of the support measurement for the writers. */
export const S9_SUPPORTS_KEY = "S9.supports";

export type SupportCheckConfig = NonNullable<NonNullable<StageConfig["s5"]>["supportCheck"]>;

/** One calc profile of one support: the build with it, the build without it, what changed. */
export const SupportMeasurement = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("measured"),
    profile: z.string().min(1),
    withCalcId: CalcId,
    withoutCalcId: CalcId,
    /** Configured metrics whose value differs between the two by more than the configured share. */
    changed: z.array(z.string().min(1)),
  }),
  z.object({
    status: z.literal("unmeasured"),
    profile: z.string().min(1),
    reason: z.string().min(1),
  }),
]);
export type SupportMeasurement = z.infer<typeof SupportMeasurement>;

export const SupportContribution = z.object({
  /** Key of the skill setup the support is socketed in. */
  skill: z.string().min(1),
  gemId: z.string().min(1),
  profiles: z.array(SupportMeasurement).min(1),
});
export type SupportContribution = z.infer<typeof SupportContribution>;

export const SupportReport = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("measured"),
    metrics: z.array(z.string().min(1)),
    supports: z.array(SupportContribution),
  }),
  z.object({ status: z.literal("unavailable"), reason: z.string().min(1) }),
]);
export type SupportReport = z.infer<typeof SupportReport>;

type Stats = Readonly<Record<string, number>>;

/** Metrics that differ by more than `share` of the larger value; a metric missing on one side differs. */
export function changedMetrics(
  a: Stats,
  b: Stats,
  metrics: readonly string[],
  share: number,
): string[] {
  return metrics.filter((m) => {
    const x = a[m];
    const y = b[m];
    if (typeof x !== "number" && typeof y !== "number") return false;
    if (typeof x !== "number" || typeof y !== "number") return true;
    const scale = Math.max(Math.abs(x), Math.abs(y));
    return scale > 0 && Math.abs(x - y) > share * scale;
  });
}

function withoutSupport(state: BuildState, skill: number, support: number): BuildState {
  return {
    ...state,
    skills: state.skills.map((s, i) =>
      i === skill ? { ...s, supports: s.supports.filter((_, j) => j !== support) } : s,
    ),
  };
}

async function statsOf(
  calc: CalcPort,
  outcome: CalcOutcome | undefined,
): Promise<{ calcId: CalcId; stats: Stats } | string> {
  if (outcome === undefined) return "the engine returned no result for this profile";
  if (outcome.status === "failed") return `the calculation failed: ${outcome.error.message}`;
  const result = await calc.getResult(outcome.calcId);
  if (result === undefined) return `result ${outcome.calcId} is not stored`;
  return { calcId: outcome.calcId, stats: result.stats };
}

/**
 * Measures every support of every skill setup: the build once with all of them, then once per
 * support without it. Deterministic; a failed or missing calculation is named per profile and
 * never read as "no change".
 */
export async function supportContributions(
  calc: CalcPort,
  state: BuildState,
  profiles: readonly CalcProfileId[],
  cfg: SupportCheckConfig,
): Promise<SupportContribution[]> {
  const full = await calc.calculate({ state, profiles });
  const base = new Map<string, { calcId: CalcId; stats: Stats } | string>();
  for (const p of profiles) base.set(p, await statsOf(calc, full[p]));
  const out: SupportContribution[] = [];
  for (const [i, setup] of state.skills.entries()) {
    for (const [j, support] of setup.supports.entries()) {
      const without = await calc.calculate({ state: withoutSupport(state, i, j), profiles });
      const measured: SupportMeasurement[] = [];
      for (const p of profiles) {
        const a = base.get(p);
        const b = await statsOf(calc, without[p]);
        if (a === undefined || typeof a === "string") {
          measured.push({ status: "unmeasured", profile: p, reason: a ?? "no full calculation" });
        } else if (typeof b === "string") {
          measured.push({ status: "unmeasured", profile: p, reason: b });
        } else {
          measured.push({
            status: "measured",
            profile: p,
            withCalcId: a.calcId,
            withoutCalcId: b.calcId,
            changed: changedMetrics(a.stats, b.stats, cfg.metrics, cfg.minRelativeChange),
          });
        }
      }
      out.push({ skill: setup.key, gemId: support.gemId, profiles: measured });
    }
  }
  return out;
}

/**
 * A support that changes none of the configured metrics in any measured profile does nothing the
 * engine can see: it goes back. Only skills with one of the configured roles are held to this (a
 * utility skill moves no tracked stat); unmeasured profiles never count as "no change".
 */
export function noEffectFindings(
  contributions: readonly SupportContribution[],
  state: BuildState,
  roles: SupportCheckConfig["roles"],
): Finding[] {
  const findings: Finding[] = [];
  for (const c of contributions) {
    const role = state.skills.find((s) => s.key === c.skill)?.role;
    if (role === undefined || !roles.includes(role)) continue;
    const measured = c.profiles.filter((p) => p.status === "measured");
    if (measured.length === 0 || measured.length < c.profiles.length) continue;
    if (measured.some((p) => p.changed.length > 0)) continue;
    const i = state.skills.findIndex((s) => s.key === c.skill);
    const j = state.skills[i]?.supports.findIndex((s) => s.gemId === c.gemId) ?? -1;
    findings.push({
      gate: "G3",
      severity: "error",
      code: "support_no_effect",
      message:
        "Path of Building measures no change in any tracked damage or defence stat when this support is removed. Replace it with a support that measurably helps the setup, and say in the rationale what it adds.",
      path: `/skills/${i}/supports/${j}/gemId`,
      entity: { kind: "gem", id: c.gemId },
    });
  }
  return findings;
}

/** The endgame build with the gear of the highest tier: what the writers describe. */
export function gearedEndgame(state: BuildState, gear: GearPlan): BuildState {
  const last = gear.tiers.at(-1);
  if (last === undefined) return state;
  return { ...state, items: last.slots.map((s) => ({ slot: s.slot, item: s.target })) };
}

/**
 * S9 part 0b: what each support of the endgame build does in Path of Building, as a pair of calc
 * ids per profile (with and without it), so the writers cite its measured contribution instead
 * of describing it from memory. Absent setting or a stored result: nothing.
 */
export function supportsStep(
  cfg: SupportCheckConfig | undefined,
  profiles: readonly CalcProfileId[] | undefined,
  stored: JsonValue | undefined,
  state: BuildState,
): PlanStep | undefined {
  if (cfg === undefined || profiles === undefined || stored !== undefined) return undefined;
  return {
    kind: "job",
    key: S9_SUPPORTS_KEY,
    type: "S9.supports",
    label: "measuring what each support gem adds to the endgame build",
    run: async (ctx: PipelineContext): Promise<JsonValue> => {
      const supports = await supportContributions(ctx.calc, state, profiles, cfg);
      const report: SupportReport = { status: "measured", metrics: cfg.metrics, supports };
      return JSON.parse(JSON.stringify(report)) as JsonValue;
    },
  };
}

/** The stored report for the writers; an unreadable or missing one says so. */
export function supportsContext(stored: JsonValue | undefined): JsonValue {
  const parsed = SupportReport.safeParse(stored);
  if (!parsed.success)
    return { status: "unavailable", reason: "the support measurement has no readable result" };
  return JSON.parse(JSON.stringify(parsed.data)) as JsonValue;
}
