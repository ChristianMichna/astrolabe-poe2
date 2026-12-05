import { z } from "zod";
import type { BuildState, CalcOutcome, Finding, GearPlan } from "@astrolabe/contracts/build";
import { CalcId, type CalcProfileId, type JsonValue } from "@astrolabe/contracts/common";
import { Gem } from "@astrolabe/contracts/catalog";
import type { StageConfig } from "../config.js";
import { gemLevelFits, highestUsableGemLevel } from "../gem-levels.js";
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

/** The setup key PoB measures as main skill for this setup's supports; undefined: the build's own. */
export function measuredAsMain(
  setup: Pick<BuildState["skills"][number], "key" | "role">,
  cfg: Pick<SupportCheckConfig, "measureAsMain">,
): string | undefined {
  return setup.role !== "main" && (cfg.measureAsMain ?? []).includes(setup.role)
    ? setup.key
    : undefined;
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
  const bases = new Map<string, Map<string, { calcId: CalcId; stats: Stats } | string>>();
  /** The build measured with `mainSkill` as PoB's main skill ("" = the build's own). */
  const baseFor = async (mainSkill: string) => {
    const known = bases.get(mainSkill);
    if (known !== undefined) return known;
    const outcomes = mainSkill === "" ? full : await calc.calculate({ state, profiles, mainSkill });
    const base = new Map<string, { calcId: CalcId; stats: Stats } | string>();
    for (const p of profiles) base.set(p, await statsOf(calc, outcomes[p]));
    bases.set(mainSkill, base);
    return base;
  };
  const out: SupportContribution[] = [];
  for (const [i, setup] of state.skills.entries()) {
    // A boss skill's supports change its own damage: it is measured as the main skill.
    const mainSkill = measuredAsMain(setup, cfg);
    const base = await baseFor(mainSkill ?? "");
    for (const [j, support] of setup.supports.entries()) {
      const without = await calc.calculate({
        state: withoutSupport(state, i, j),
        profiles,
        ...(mainSkill === undefined ? {} : { mainSkill }),
      });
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

/** Tier settings of the support check (absent: tiers are not compared). */
export type TierConfig = NonNullable<SupportCheckConfig["tiers"]>;

/**
 * The other tiers of a support gem among `gems`: gems of the same kind whose name matches the
 * configured pattern with the same first group (the name without the tier mark). Tiers are separate
 * catalog entries and the catalog does not say which is stronger, so the names are the only link.
 * Empty for a gem the pattern does not match.
 */
export function tierSiblings(gems: readonly Gem[], gemId: string, tiers: TierConfig): Gem[] {
  const gem = gems.find((g) => g.id === gemId);
  if (gem === undefined) return [];
  const pattern = new RegExp(tiers.namePattern);
  const base = pattern.exec(gem.name)?.[1];
  if (base === undefined) return [];
  return gems.filter(
    (g) => g.id !== gem.id && g.kind === gem.kind && pattern.exec(g.name)?.[1] === base,
  );
}

/**
 * Whether two support gems are the same support: the same gem, or tiers of each other by the
 * configured name pattern (without tier settings only the same gem). Unknown gems are only equal
 * to themselves.
 */
export function sameSupportOf(
  catalog: Pick<CatalogPort, "get">,
  tiers: TierConfig | undefined,
): (a: string, b: string) => boolean {
  const pattern = tiers === undefined ? undefined : new RegExp(tiers.namePattern);
  const base = (id: string): string | undefined => {
    const entry = catalog.get({ kind: "gem", id });
    if (entry === undefined || pattern === undefined) return undefined;
    const gem = Gem.parse(entry.entity);
    const name = pattern.exec(gem.name)?.[1];
    return name === undefined ? undefined : `${gem.kind}:${name}`;
  };
  return (a, b) => {
    if (a === b) return true;
    const x = base(a);
    return x !== undefined && x === base(b);
  };
}

function swapSupport(state: BuildState, skill: number, support: number, gem: Gem, level: number) {
  return {
    ...state,
    skills: state.skills.map((x, xi) =>
      xi === skill
        ? {
            ...x,
            supports: x.supports.map((g, gi) =>
              gi === support ? { ...g, gemId: gem.id, level } : g,
            ),
          }
        : x,
    ),
  };
}

type TierVerdict = "better" | "not better" | { unmeasured: string };

/** Whether `next` is better than `now`: a tracked metric rises by more than `share`, none falls by it. */
function isBetter(now: Stats, next: Stats, metrics: readonly string[], share: number): boolean {
  const moved = metrics.filter((m) => changedMetrics(now, next, [m], share).length > 0);
  const rises = moved.filter((m) => (next[m] ?? 0) > (now[m] ?? 0));
  return rises.length > 0 && rises.length === moved.length;
}

/**
 * A support whose other tier measures better goes back by name. The setup is measured again with
 * each sibling tier in its place (at the highest level the character can use; a tier it cannot
 * use at all is not offered); a sibling is better when, in every profile, a tracked metric rises
 * by more than the configured tier share and none falls by that much. A tier that is worse or only
 * different (say, a trade-off with less damage) does not count, so the finding names only a tier
 * the engine measures as an upgrade. A calculation that failed for a tier gives a warning with the
 * reason, never "no better". The base setup is measured by the caller; when it failed, the caller
 * already reports that and nothing is compared.
 */
export async function betterTierFindings(
  calc: CalcPort,
  catalog: Pick<CatalogPort, "list">,
  state: BuildState,
  profiles: readonly CalcProfileId[],
  cfg: SupportCheckConfig,
  characterLevel: number,
  maxGemLevel: number,
  fullOutcomes: Readonly<Record<string, CalcOutcome>>,
): Promise<Finding[]> {
  const tiers = cfg.tiers;
  if (tiers === undefined) return [];
  const bases = new Map<string, Map<string, Stats> | undefined>();
  /** Stats of the build with `mainSkill` as main skill ("" = its own); undefined when unmeasured. */
  const baseFor = async (mainSkill: string): Promise<Map<string, Stats> | undefined> => {
    if (bases.has(mainSkill)) return bases.get(mainSkill);
    const outcomes =
      mainSkill === "" ? fullOutcomes : await calc.calculate({ state, profiles, mainSkill });
    let base: Map<string, Stats> | undefined = new Map<string, Stats>();
    for (const p of profiles) {
      const s = await statsOf(calc, outcomes[p]);
      if (typeof s === "string") {
        base = undefined;
        break;
      }
      base.set(p, s.stats);
    }
    bases.set(mainSkill, base);
    return base;
  };
  if ((await baseFor("")) === undefined) return [];
  const gems = catalog.list("gem").map((e) => {
    try {
      return Gem.parse(e.entity);
    } catch (cause) {
      throw new Error(`Catalog gem ${e.id} does not match the gem contract`, { cause });
    }
  });
  const findings: Finding[] = [];
  for (const [i, setup] of state.skills.entries()) {
    if (!cfg.roles.includes(setup.role)) continue;
    const mainSkill = measuredAsMain(setup, cfg);
    const base = await baseFor(mainSkill ?? "");
    if (base === undefined) continue; // unmeasured setup: with s5.roles, secondaryDamageFindings reports it
    const inSetup = new Set(setup.supports.map((g) => g.gemId));
    for (const [j, support] of setup.supports.entries()) {
      const better: Gem[] = [];
      const path = `/skills/${i}/supports/${j}/gemId`;
      for (const sibling of tierSiblings(gems, support.gemId, tiers)) {
        if (inSetup.has(sibling.id)) continue;
        const level = highestUsableGemLevel(sibling, characterLevel, maxGemLevel);
        const usable = sibling.levels.find((l) => l.level === level);
        if (usable === undefined || !gemLevelFits(usable, characterLevel)) continue;
        const out = await calc.calculate({
          state: swapSupport(state, i, j, sibling, level),
          profiles,
          ...(mainSkill === undefined ? {} : { mainSkill }),
        });
        let verdict: TierVerdict = "better";
        for (const p of profiles) {
          const now = base.get(p);
          const measured = await statsOf(calc, out[p]);
          if (now === undefined) {
            verdict = { unmeasured: `${p}: no calculation of the current setup` };
            break;
          }
          if (typeof measured === "string") {
            verdict = { unmeasured: `${p}: ${measured}` };
            break;
          }
          if (!isBetter(now, measured.stats, cfg.metrics, tiers.minRelativeChange)) {
            verdict = "not better";
            break;
          }
        }
        if (verdict === "better") better.push(sibling);
        else if (verdict !== "not better") {
          findings.push({
            gate: "G3",
            severity: "warning",
            code: "support_tier_unmeasured",
            message: `The tier ${sibling.name} could not be measured in place of this support: ${verdict.unmeasured}`,
            path,
            entity: { kind: "gem", id: support.gemId },
          });
        }
      }
      if (better.length === 0) continue;
      findings.push({
        gate: "G3",
        severity: "error",
        code: "support_tier_better",
        message: `Path of Building measures this setup better with another tier of the same support: ${better.map((g) => g.name).join(", ")}. Use a tier the measurement shows as better.`,
        path,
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
