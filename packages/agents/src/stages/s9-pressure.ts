import { z } from "zod";
import { type CalcOutcome, type GearPlan, type ProgressionPlan } from "@astrolabe/contracts/build";
import { CalcId, type JsonValue } from "@astrolabe/contracts/common";
import type { StageConfig } from "../config.js";
import type { PipelineContext, PlanStep } from "../pipeline.js";

/** Result key of the pressure scan. */
export const S9_PRESSURE_KEY = "S9.pressure";

/** One place where the build is short of, or close to, what it needs, as two citable PoB stats. */
export const PressurePoint = z.object({
  kind: z.enum(["attribute", "spirit", "resistance", "mana"]),
  /** short: the build does not meet the need; tight: it meets it with a margin at or below the configured one. */
  status: z.enum(["short", "tight"]),
  calcId: CalcId,
  /** PoB stat of what the build has (Str, SpiritUnreserved, ManaRegenRecovery …). */
  have: z.string().min(1),
  /** PoB stat of what it needs; absent when `have` alone says it (a missing resistance). */
  need: z.string().min(1).optional(),
});
export type PressurePoint = z.infer<typeof PressurePoint>;

export const PressureEntry = z.object({
  /** Progression stage key or gear tier id. */
  key: z.string().min(1),
  scope: z.enum(["stage", "gearTier"]),
  /**
   * False for progression stages: S6 measures them on the passive tree without gear, so their
   * points say what the tree alone gives (gear must make up the rest). Resistances, spirit and mana
   * are left out there: without gear they are always missing, which says nothing about the build.
   */
  withGear: z.boolean(),
  points: z.array(PressurePoint),
  /** Why this entry could not be measured (no calc, failed calc, unknown result); absent when measured. */
  unmeasured: z.string().min(1).optional(),
});
export type PressureEntry = z.infer<typeof PressureEntry>;

export const PressureReport = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("measured"),
    calcProfile: z.string().min(1),
    entries: z.array(PressureEntry),
  }),
  z.object({ status: z.literal("unavailable"), reason: z.string().min(1) }),
]);
export type PressureReport = z.infer<typeof PressureReport>;

type PressureConfig = NonNullable<NonNullable<StageConfig["s9"]>["pressure"]>;
type Stats = Readonly<Record<string, number>>;

/** The pressure points of one PoB result; stats PoB did not report are skipped, never read as zero. */
export function pressurePoints(
  calcId: z.infer<typeof CalcId>,
  stats: Stats,
  cfg: PressureConfig,
  withGear = true,
): PressurePoint[] {
  const points: PressurePoint[] = [];
  const num = (stat: string): number | undefined =>
    typeof stats[stat] === "number" ? stats[stat] : undefined;
  for (const a of cfg.attributes) {
    const have = num(a.have);
    const need = num(a.need);
    if (have === undefined || need === undefined || need <= 0) continue;
    const margin = have - need;
    if (margin < 0)
      points.push({ kind: "attribute", status: "short", calcId, have: a.have, need: a.need });
    else if (margin <= cfg.attributeTightMargin)
      points.push({ kind: "attribute", status: "tight", calcId, have: a.have, need: a.need });
  }
  const spirit = withGear ? num(cfg.spiritFree) : undefined;
  if (spirit !== undefined && spirit < 0)
    points.push({ kind: "spirit", status: "short", calcId, have: cfg.spiritFree });
  for (const stat of withGear ? cfg.resistMissing : []) {
    const missing = num(stat);
    if (missing !== undefined && missing > 0)
      points.push({ kind: "resistance", status: "short", calcId, have: stat });
  }
  if (withGear && cfg.mana !== undefined) {
    const cost = num(cfg.mana.cost);
    const regen = num(cfg.mana.regen);
    if (cost !== undefined && regen !== undefined && cost > 0 && cost > regen)
      points.push({
        kind: "mana",
        status: "short",
        calcId,
        have: cfg.mana.regen,
        need: cfg.mana.cost,
      });
  }
  return points;
}

/**
 * S9 part 0: where each progression stage and gear tier is short of, or barely meets, its
 * attributes, spirit, resistances and mana, read from the stored PoB results. Deterministic; the
 * writers get the points as citable stat pairs so a guide can warn about the build's own pitfalls
 * with measured numbers instead of generic advice. A missing or failed calc is named per entry.
 */
export function pressureJob(
  cfg: PressureConfig,
  plans: { progression: ProgressionPlan; gear: GearPlan },
): PlanStep {
  return {
    kind: "job",
    key: S9_PRESSURE_KEY,
    type: "S9.pressure",
    label: "reading where each stage is short of attributes, spirit, resistances or mana",
    run: async (ctx: PipelineContext): Promise<JsonValue> => {
      const profile = cfg.calcProfile;
      const entry = async (
        key: string,
        scope: PressureEntry["scope"],
        calcs: Readonly<Record<string, CalcOutcome>>,
      ): Promise<PressureEntry> => {
        const outcome = calcs[profile];
        if (outcome === undefined)
          return {
            key,
            scope,
            withGear: scope === "gearTier",
            points: [],
            unmeasured: `no calculation for profile ${profile}`,
          };
        if (outcome.status === "failed")
          return {
            key,
            scope,
            withGear: scope === "gearTier",
            points: [],
            unmeasured: `the calculation failed: ${outcome.error.message}`,
          };
        const result = await ctx.calc.getResult(outcome.calcId);
        if (result === undefined)
          return {
            key,
            scope,
            withGear: scope === "gearTier",
            points: [],
            unmeasured: `result ${outcome.calcId} is not stored`,
          };
        const withGear = scope === "gearTier";
        return {
          key,
          scope,
          withGear,
          points: pressurePoints(outcome.calcId, result.stats, cfg, withGear),
        };
      };
      const entries: PressureEntry[] = [];
      for (const s of plans.progression.stages) entries.push(await entry(s.key, "stage", s.calcs));
      for (const t of plans.gear.tiers)
        entries.push(await entry(t.budgetTier, "gearTier", t.calcs));
      const report: PressureReport = { status: "measured", calcProfile: profile, entries };
      return JSON.parse(JSON.stringify(report)) as JsonValue;
    },
  };
}

/**
 * The pressure step of S9: the scan when it is configured and has no stored result yet, else
 * nothing. planGuide asks for it before the first research or writer task, so every writer sees
 * the report, and a stored result (or a run without the setting) skips it.
 */
export function pressureStep(
  cfg: PressureConfig | undefined,
  stored: JsonValue | undefined,
  plans: { progression: ProgressionPlan; gear: GearPlan },
): PlanStep | undefined {
  if (cfg === undefined || stored !== undefined) return undefined;
  return pressureJob(cfg, plans);
}

/**
 * The stored report for the writers; an unreadable or missing one says so instead of an empty list.
 * With `only`, just the entry of that stage or gear tier: a stage key and a tier id can be equal
 * (both may be `endgame`), so the scope is part of the filter.
 */
export function pressureContext(
  stored: JsonValue | undefined,
  only?: { key: string; scope: PressureEntry["scope"] },
): JsonValue {
  const parsed = PressureReport.safeParse(stored);
  if (!parsed.success)
    return { status: "unavailable", reason: "the pressure scan has no readable result" };
  if (parsed.data.status === "unavailable" || only === undefined)
    return JSON.parse(JSON.stringify(parsed.data)) as JsonValue;
  return JSON.parse(
    JSON.stringify({
      ...parsed.data,
      entries: parsed.data.entries.filter((e) => e.key === only.key && e.scope === only.scope),
    }),
  ) as JsonValue;
}
