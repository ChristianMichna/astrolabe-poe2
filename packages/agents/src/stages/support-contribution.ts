import { z } from "zod";
import type { BuildState, CalcOutcome, Finding, GearPlan } from "@astrolabe/contracts/build";
import { CalcId, type CalcProfileId, type JsonValue } from "@astrolabe/contracts/common";
import { Gem } from "@astrolabe/contracts/catalog";
import type { StageConfig } from "../config.js";
import { highestUsableGemLevel } from "../gem-levels.js";
import type { PipelineContext, PlanStep } from "../pipeline.js";
import type { CalcPort, CatalogPort } from "../ports.js";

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
  /** Position of the setup and of the support in it, for the finding path. */
  skillIndex: z.int().nonnegative(),
  supportIndex: z.int().nonnegative(),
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
  /** Outcomes of `state` the caller already has; calculated here when absent. */
  fullOutcomes?: Readonly<Record<string, CalcOutcome>>,
): Promise<SupportContribution[]> {
  const full = fullOutcomes ?? (await calc.calculate({ state, profiles }));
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
        } else if (!cfg.metrics.some((m) => m in a.stats || m in b.stats)) {
          // The engine reported none of the tracked stats: nothing was measured, not "no change".
          measured.push({
            status: "unmeasured",
            profile: p,
            reason: `the engine reported none of the tracked stats (${cfg.metrics.join(", ")})`,
          });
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
      out.push({
        skill: setup.key,
        skillIndex: i,
        supportIndex: j,
        gemId: support.gemId,
        profiles: measured,
      });
    }
  }
  return out;
}

/**
 * A support that changes none of the configured metrics in any measured profile does nothing the
 * engine can see: it goes back. Only skills with one of the configured roles are held to this (a
 * utility skill moves no tracked stat). A support of such a skill that could not be measured in
 * some profile is never sent back on a guess; it gets a warning that names the reason.
 */
export function noEffectFindings(
  contributions: readonly SupportContribution[],
  state: BuildState,
  roles: SupportCheckConfig["roles"],
): Finding[] {
  const findings: Finding[] = [];
  for (const c of contributions) {
    const role = state.skills[c.skillIndex]?.role;
    if (role === undefined || !roles.includes(role)) continue;
    const path = `/skills/${c.skillIndex}/supports/${c.supportIndex}/gemId`;
    const unmeasured = c.profiles.filter((p) => p.status === "unmeasured");
    if (unmeasured.length > 0) {
      findings.push({
        gate: "G3",
        severity: "warning",
        code: "support_unmeasured",
        message: `The effect of this support could not be measured: ${unmeasured
          .map((p) => `${p.profile}: ${p.reason}`)
          .join("; ")}`,
        path,
        entity: { kind: "gem", id: c.gemId },
      });
      continue;
    }
    if (c.profiles.some((p) => p.status === "measured" && p.changed.length > 0)) continue;
    findings.push({
      gate: "G3",
      severity: "error",
      code: "support_no_effect",
      message:
        "Path of Building measures no change in any tracked damage or defence stat when this support is removed. Replace it with a support that measurably helps the setup, and say in the rationale what it adds.",
      path,
      entity: { kind: "gem", id: c.gemId },
    });
  }
  return findings;
}

/** A gem name ends in a roman numeral when the release sells it in tiers ("Brutality I", "Brutality II"). */
const TIER_SUFFIX = /^(.*\S)\s+(?:I|II|III|IV|V|VI|VII|VIII|IX|X)$/;

/**
 * The other tiers of a support gem: catalog gems of the same kind whose name differs only in the
 * trailing roman numeral. Tiers are separate catalog entries and the catalog does not say which
 * is stronger, so the names are the only link. Empty for a gem without a tier suffix.
 */
export function tierSiblings(catalog: Pick<CatalogPort, "get" | "list">, gemId: string): Gem[] {
  const own = catalog.get({ kind: "gem", id: gemId });
  if (own === undefined) return [];
  const gem = Gem.parse(own.entity);
  const base = TIER_SUFFIX.exec(gem.name)?.[1];
  if (base === undefined) return [];
  return catalog
    .list("gem")
    .map((e) => Gem.parse(e.entity))
    .filter(
      (g) => g.id !== gem.id && g.kind === gem.kind && TIER_SUFFIX.exec(g.name)?.[1] === base,
    );
}

/**
 * A support whose other tier measures better goes back by name. The setup is measured again with
 * each sibling tier in its place (at the highest level the character can use); a sibling is better
 * when, in every profile, a tracked metric rises by more than the configured share and none falls
 * by more than that. A tier that is worse or only different (say, a trade-off with less damage)
 * does not count, so the finding names only a tier the engine measures as an upgrade. A failed
 * calculation is skipped, never read as "no better".
 */
export async function betterTierFindings(
  calc: CalcPort,
  catalog: Pick<CatalogPort, "get" | "list">,
  state: BuildState,
  profiles: readonly CalcProfileId[],
  cfg: SupportCheckConfig,
  characterLevel: number,
  maxGemLevel: number,
  fullOutcomes: Readonly<Record<string, CalcOutcome>>,
): Promise<Finding[]> {
  const base = new Map<string, Stats>();
  for (const p of profiles) {
    const s = await statsOf(calc, fullOutcomes[p]);
    // The setup itself failed to measure: the caller already reports that, so no tier is compared.
    if (typeof s === "string") return [];
    base.set(p, s.stats);
  }
  const findings: Finding[] = [];
  for (const [i, setup] of state.skills.entries()) {
    if (!cfg.roles.includes(setup.role)) continue;
    for (const [j, support] of setup.supports.entries()) {
      const better: Gem[] = [];
      for (const sibling of tierSiblings(catalog, support.gemId)) {
        const level = highestUsableGemLevel(sibling, characterLevel, maxGemLevel);
        const swapped: BuildState = {
          ...state,
          skills: state.skills.map((x, xi) =>
            xi === i
              ? {
                  ...x,
                  supports: x.supports.map((g, gi) =>
                    gi === j ? { ...g, gemId: sibling.id, level } : g,
                  ),
                }
              : x,
          ),
        };
        const out = await calc.calculate({ state: swapped, profiles });
        let wins = true;
        for (const p of profiles) {
          const now = base.get(p);
          const measured = await statsOf(calc, out[p]);
          if (now === undefined || typeof measured === "string") {
            wins = false;
            break;
          }
          const next = measured.stats;
          const rises = cfg.metrics.filter(
            (m) =>
              changedMetrics(now, next, [m], cfg.minRelativeChange).length > 0 &&
              (next[m] ?? 0) > (now[m] ?? 0),
          );
          const falls = cfg.metrics.filter(
            (m) =>
              changedMetrics(now, next, [m], cfg.minRelativeChange).length > 0 &&
              (next[m] ?? 0) < (now[m] ?? 0),
          );
          if (rises.length === 0 || falls.length > 0) {
            wins = false;
            break;
          }
        }
        if (wins) better.push(sibling);
      }
      if (better.length === 0) continue;
      const names = better.map((g) => g.name).join(", ");
      findings.push({
        gate: "G3",
        severity: "error",
        code: "support_tier_better",
        message: `Path of Building measures this setup better with another tier of the same support: ${names}. Use the strongest tier the measurement shows.`,
        path: `/skills/${i}/supports/${j}/gemId`,
        entity: { kind: "gem", id: support.gemId },
      });
    }
  }
  return findings;
}

/** The endgame build with the gear of the highest tier: what the writers describe. */
export function gearedEndgame(state: BuildState, gear: GearPlan): BuildState | undefined {
  const last = gear.tiers.at(-1);
  if (last === undefined) return undefined;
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
  /** The geared endgame build; undefined when the gear plan has no tier (the report says so). */
  state: BuildState | undefined,
): PlanStep | undefined {
  if (cfg === undefined || profiles === undefined || stored !== undefined) return undefined;
  return {
    kind: "job",
    key: S9_SUPPORTS_KEY,
    type: "S9.supports",
    label: "measuring what each support gem adds to the endgame build",
    run: async (ctx: PipelineContext): Promise<JsonValue> => {
      if (state === undefined) {
        const none: SupportReport = {
          status: "unavailable",
          reason: "the gear plan has no tier to dress the endgame build in",
        };
        return JSON.parse(JSON.stringify(none)) as JsonValue;
      }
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
