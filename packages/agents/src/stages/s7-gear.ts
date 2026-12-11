import { z } from "zod";
import {
  type ArchetypeCandidate,
  type BuildState,
  type Finding,
  GearSlotPlan,
  ItemSpec,
  Rationale,
  type TargetBuild,
} from "@astrolabe/contracts/build";
import { type DataRelease, Mod, UniqueItem } from "@astrolabe/contracts/catalog";
import type { PricedItemRef } from "@astrolabe/contracts";
import type { EntityRef, JsonValue } from "@astrolabe/contracts/common";
import type { StageConfig } from "../config.js";
import { defineTask, type AnyTaskSpec, type PipelineContext } from "../pipeline.js";
import { S7_GEAR } from "../prompts.js";
import { requestContext } from "./context.js";
import { rejectedFindings, userEntities } from "./s2-candidates.js";
import {
  answerFindings,
  metIds,
  type PlanRequirement,
  type PlanResearch,
  planResearchContext,
  RequirementAnswer,
  requirementsOf,
} from "./s5-research.js";

export const S7_GEAR_PREFIX = "S7.gear-";

/** Weighted change of `stats` against `base` (objective weights), divided by the weights' sum. */
export function weightedChange(
  weights: Readonly<Record<string, number>>,
  base: Readonly<Record<string, number>>,
  stats: Readonly<Record<string, number>>,
): { value: number } | { reason: string } {
  let change = 0;
  let total = 0;
  for (const [stat, weight] of Object.entries(weights)) {
    const b = base[stat];
    const v = stats[stat];
    if (b === undefined || v === undefined) return { reason: `${stat} is missing in the result` };
    if (b === 0) return { reason: `${stat} is zero for the target, so a change is undefined` };
    change += (weight * (v - b)) / Math.abs(b);
    total += Math.abs(weight);
  }
  return total === 0 ? { reason: "the objective has no weights" } : { value: change / total };
}

const percent = (x: number): string => `${String(Math.round(x * 100))}%`;

/**
 * PoB check of the alternatives (`s7.alternatives.measure`, product owner 5.12.2026): every
 * alternative of a slot that is not exempt is worn in place of the target and measured with
 * `objective.calcProfile`. One that loses more than `maxLoss` of the weighted objective is
 * clearly weaker; a unique that costs more than the unique target and does not measure stronger
 * is too expensive. The uniques a slot lists in `weakUniques` (to waive `minUniques`) are
 * measured too and must be clearly weaker. Swap-set slots are not measured (the objective does
 * not see them); in a slot tied to another (`dependsOnSlot`) only items of the target's item
 * class are, so PoB never measures a combination the release does not allow. What is not
 * measured, or not priced, is named in a warning. PoB failing on one item is a finding; the
 * engine itself failing throws, so Claude is not blamed for it.
 */
export async function alternativeMeasureFindings(
  choice: GearChoice,
  s7: S7Config,
  state: BuildState,
  baseStats: Readonly<Record<string, number>>,
  ctx: PipelineContext,
): Promise<Finding[]> {
  const rules = s7.alternatives;
  const measure = rules?.measure;
  if (rules === undefined || measure === undefined) return [];
  const findings: Finding[] = [];
  const baseCheck = weightedChange(s7.objective.weights, baseStats, baseStats);
  if ("reason" in baseCheck) {
    // Nothing an alternative changes can be compared; that is the target gear's state, not Claude's.
    return [
      {
        gate: "G7",
        severity: "warning",
        code: "alternatives_not_measured",
        message: `The alternatives were not measured: ${baseCheck.reason}.`,
        path: "/slots",
      },
    ];
  }
  const exempt = new Set(rules.exemptSlots);
  const tied = new Set(
    s7.slots.flatMap((r) => (r.dependsOnSlot === undefined ? [] : [r.id, r.dependsOnSlot])),
  );
  const profile = s7.objective.calcProfile;
  type Job = {
    s: GearChoice["slots"][number];
    path: string;
    item: ItemSpec;
    /** A `weakUniques` entry: must measure clearly weaker. */
    weak: boolean;
  };
  const jobs: Job[] = [];
  choice.slots.forEach((s, i) => {
    if (exempt.has(s.slot)) return;
    const rule = s7.slots.find((r) => r.id === s.slot);
    if ((rule?.weaponSet ?? 0) >= 2) return;
    const targetClass = baseOf(s.target, ctx)?.itemClass;
    const items: Job[] = [
      ...(s.alternatives ?? []).map((item, k) => ({
        s,
        path: `/slots/${String(i)}/alternatives/${String(k)}`,
        item,
        weak: false,
      })),
      ...(s.weakUniques ?? []).map((id, k) => ({
        s,
        path: `/slots/${String(i)}/weakUniques/${String(k)}`,
        item: { kind: "unique", uniqueId: id } as ItemSpec,
        weak: true,
      })),
    ];
    for (const job of items) {
      if (tied.has(s.slot) && baseOf(job.item, ctx)?.itemClass !== targetClass) {
        findings.push({
          gate: "G7",
          severity: "warning",
          code: "alternative_not_measured",
          message: `This item for ${s.slot} is of another item class than the target, and the slot is tied to another slot, so it was not measured alone.`,
          path: job.path,
        });
      } else {
        jobs.push(job);
      }
    }
  });
  if (jobs.length === 0) return findings;

  // Prices of the unique targets and unique alternatives, in one call (not in solo self-found).
  const uniqueIds = new Set<string>();
  for (const { s, item, weak } of jobs) {
    if (!weak && item.kind === "unique" && s.target.kind === "unique") {
      uniqueIds.add(item.uniqueId);
      uniqueIds.add(s.target.uniqueId);
    }
  }
  const prices = new Map<string, { amount: number; currencyItemId: string }>();
  if (uniqueIds.size > 0 && ctx.run.request.mode?.ssf !== true) {
    const unchecked = (why: string): Finding => ({
      gate: "G7",
      severity: "warning",
      code: "alternative_price_unchecked",
      message: `${why}, so whether a unique alternative costs more than its target was not checked.`,
      path: "/slots",
    });
    if (ctx.economy === undefined) {
      findings.push(unchecked("No economy service is configured"));
    } else {
      try {
        const answer = await ctx.economy.price({
          ...(ctx.run.request.league === undefined ? {} : { league: ctx.run.request.league }),
          items: [...uniqueIds].map((id) => ({ kind: "uniqueItem", id }) as PricedItemRef),
        });
        for (const p of answer.prices) {
          if (p.price.status === "ok") prices.set(p.item.id, p.price.value);
        }
      } catch (cause) {
        findings.push(
          unchecked(
            `The prices could not be fetched (${cause instanceof Error ? cause.message : String(cause)})`,
          ),
        );
      }
    }
  }

  // The engine failing throws (not Claude's fault); PoB rejecting one item is a finding.
  const measured = await Promise.all(
    jobs.map(async (job) => {
      const swapped = geared(state, {
        slots: choice.slots.map((x) => (x === job.s ? { ...x, target: job.item } : x)),
      });
      const outcome = (await ctx.calc.calculate({ state: swapped, profiles: [profile] }))[profile];
      if (outcome === undefined) {
        throw new Error(
          `The engine returned no ${profile} result for an alternative of ${job.s.slot}`,
        );
      }
      if (outcome.status === "failed") return { job, error: outcome.error.message };
      const result = await ctx.calc.getResult(outcome.calcId);
      if (result === undefined) throw new Error(`Calc result ${outcome.calcId} is not stored`);
      return { job, stats: result.stats };
    }),
  );
  for (const m of measured) {
    const { s, path, item, weak } = m.job;
    if ("error" in m) {
      findings.push({
        gate: "G2",
        severity: "error",
        code: "alternative_calc_failed",
        message: `Path of Building could not calculate the build with this item in ${s.slot} (profile ${profile}): ${m.error}. Name another item, or check that this one fits the slot.`,
        path,
      });
      continue;
    }
    const change = weightedChange(s7.objective.weights, baseStats, m.stats);
    if ("reason" in change) {
      findings.push({
        gate: "G7",
        severity: "warning",
        code: "alternative_not_measured",
        message: `This item for ${s.slot} could not be compared with the target: ${change.reason}.`,
        path,
      });
      continue;
    }
    const tooWeak = change.value < -measure.maxLoss;
    if (weak) {
      if (!tooWeak) {
        findings.push({
          gate: "G7",
          severity: "error",
          code: "weak_unique_playable",
          message: `This unique, listed in weakUniques for ${s.slot}, measures only ${percent(Math.max(0, -change.value))} weaker (PoB, profile ${profile}); the limit is ${percent(measure.maxLoss)}. It is a playable alternative: name it in alternatives instead.`,
          path,
        });
      }
      continue;
    }
    if (tooWeak) {
      findings.push({
        gate: "G7",
        severity: "error",
        code: "alternative_too_weak",
        message: `Worn instead of the target, this alternative for ${s.slot} measures ${percent(-change.value)} weaker on the weighted objective (PoB, profile ${profile}); at most ${percent(measure.maxLoss)} is allowed. Replace it with an item a player of this build would really wear: cheaper or earlier but still playable, or one that trades damage for defence. Compare candidates with calc_evaluate. If every unique of this item class is that much weaker, list the ones you compared in weakUniques instead.`,
        path,
      });
      continue;
    }
    if (item.kind === "unique" && s.target.kind === "unique") {
      const own = prices.get(item.uniqueId);
      const target = prices.get(s.target.uniqueId);
      if (
        own !== undefined &&
        target !== undefined &&
        own.currencyItemId === target.currencyItemId &&
        own.amount > target.amount &&
        change.value <= 0
      ) {
        findings.push({
          gate: "G7",
          severity: "error",
          code: "alternative_too_expensive",
          message: `This unique costs more on the market than the target of ${s.slot} and does not measure stronger (PoB, profile ${profile}), so no player would take it instead. Name a cheaper or stronger alternative.`,
          path,
        });
      }
    }
  }
  return findings;
}

/** Result key of one budget tier. */
export const gearKey = (tierId: string): string => `${S7_GEAR_PREFIX}${tierId}`;

/** What one slot accepts, from the release. */
export interface SlotRule {
  id: string;
  /** Accepted `BaseItem.itemClass` values; absent when the slot list is a config override. */
  classes?: readonly string[];
  partialBases?: readonly string[];
  /** The slot's rule depends on another slot; classes are then a necessary condition only. */
  dependsOnSlot?: string;
  /** 2 and 3 = swap weapon sets; such slots are not required by default. */
  weaponSet?: 1 | 2 | 3;
}

/** S7 settings with the slots resolved against the release. */
export type S7Config = Omit<NonNullable<StageConfig["s7"]>, "slots" | "requiredSlots"> & {
  slots: readonly SlotRule[];
  requiredSlots: readonly string[];
};

/**
 * The slots of this run: the release's item slots in PoB order (or the config
 * override), and the slots every tier must fill. Missing facts or unknown
 * override ids are an error text, never a default list.
 */
export function resolveS7(
  base: NonNullable<StageConfig["s7"]>,
  release: DataRelease | undefined,
): S7Config | string {
  const fromRelease = [...(release?.itemSlots?.slots ?? [])].sort((a, b) => a.order - b.order);
  const rules = fromRelease.map((s): SlotRule => ({
    id: s.id,
    classes: s.itemClasses,
    ...(s.partialBases === undefined ? {} : { partialBases: s.partialBases }),
    ...(s.dependsOnSlot === undefined ? {} : { dependsOnSlot: s.dependsOnSlot }),
    ...(s.weaponSet === undefined ? {} : { weaponSet: s.weaponSet }),
  }));
  let slots: SlotRule[];
  if (base.slots !== undefined) {
    const unknownIds =
      rules.length === 0 ? [] : base.slots.filter((id) => !rules.some((r) => r.id === id));
    if (unknownIds.length > 0) {
      return `The s7 slot override names slots the release does not have: ${unknownIds.join(", ")}.`;
    }
    slots = base.slots.map((id) => rules.find((r) => r.id === id) ?? { id });
  } else if (rules.length > 0) {
    slots = rules;
  } else {
    return `Data release ${release?.id ?? "(unknown)"} has no item slots and the config names none; S7 cannot know what to equip. Rebuild the release with the data pipeline.`;
  }
  const unknown = base.requiredSlots?.filter((id) => !slots.some((s) => s.id === id)) ?? [];
  if (unknown.length > 0) return `requiredSlots names unknown slots: ${unknown.join(", ")}`;
  const optional = new Set(
    (release?.itemSlots?.slots ?? []).filter((s) => s.optional === true).map((s) => s.id),
  );
  const requiredSlots =
    base.requiredSlots ??
    slots
      .filter((s) => s.dependsOnSlot === undefined && (s.weaponSet ?? 0) < 2 && !optional.has(s.id))
      .map((s) => s.id);
  return {
    tiers: base.tiers,
    calcProfiles: base.calcProfiles,
    ...(base.extraCalcProfiles === undefined ? {} : { extraCalcProfiles: base.extraCalcProfiles }),
    objective: base.objective,
    ...(base.nextUpgrades === undefined ? {} : { nextUpgrades: base.nextUpgrades }),
    ...(base.alternatives === undefined ? {} : { alternatives: base.alternatives }),
    slots,
    requiredSlots,
  };
}

/** The base item of a spec: its own base, or the base of the unique. */
function baseOf(
  item: ItemSpec,
  ctx: PipelineContext,
): { id: string; itemClass?: string } | undefined {
  const baseId =
    item.kind === "crafted"
      ? item.baseItemId
      : (
          ctx.catalog.get({ kind: "uniqueItem", id: item.uniqueId })?.entity as
            { baseItemId?: string } | undefined
        )?.baseItemId;
  if (baseId === undefined) return undefined;
  const itemClass = (
    ctx.catalog.get({ kind: "baseItem", id: baseId })?.entity as { itemClass?: string } | undefined
  )?.itemClass;
  return itemClass === undefined ? { id: baseId } : { id: baseId, itemClass };
}

/** Same item for the alternatives check: a unique by id, a crafted item by base and its mods. */
function itemKey(item: ItemSpec): string {
  return item.kind === "unique"
    ? `unique:${item.uniqueId}`
    : `crafted:${item.baseItemId}:${item.mods
        .map((m) => m.modId)
        .sort()
        .join(",")}`;
}

/**
 * Uniques of the catalog in the target's item class that the slot accepts. Bounded by the
 * target's class so a one-handed slot is not asked for a shield, or a ring for an amulet.
 */
function uniquesFitting(
  rule: SlotRule,
  itemClass: string,
  ctx: PipelineContext,
): { id: string; name: string }[] {
  // A target whose class the slot takes only for some bases (partialBases) opens only those bases.
  const wholeClass = rule.classes === undefined || rule.classes.includes(itemClass);
  const partial = rule.partialBases ?? [];
  return ctx.catalog.list("uniqueItem").flatMap((entry) => {
    const unique = entry.entity as { id?: string; name?: string; baseItemId?: string };
    if (unique.id === undefined || unique.baseItemId === undefined) return [];
    const uniqueClass = (
      ctx.catalog.get({ kind: "baseItem", id: unique.baseItemId })?.entity as
        { itemClass?: string } | undefined
    )?.itemClass;
    const fits = uniqueClass === itemClass && (wholeClass || partial.includes(unique.baseItemId));
    return fits ? [{ id: unique.id, name: unique.name ?? unique.id }] : [];
  });
}

/**
 * The alternatives of each slot (`s7.alternatives`): between `min` and `max`, none equal to the
 * target or to each other, and at least `minUniques` uniques where the catalog has a unique of
 * the target's item class that the slot accepts and that is still open: not the target, not
 * excluded by the player, not the target of another slot. The finding names a few such uniques.
 * Slots in `exemptSlots` are free; a slot that depends on another slot (off-hand) is not asked
 * for uniques, because what fits there follows from the other slot.
 */
export function alternativeFindings(
  choice: GearChoice,
  s7: S7Config,
  ctx: PipelineContext,
): Finding[] {
  const rules = s7.alternatives;
  if (rules === undefined) return [];
  const findings: Finding[] = [];
  const exempt = new Set(rules.exemptSlots);
  const rejected = new Set(
    userEntities(ctx)
      .rejected.filter((r) => r.kind === "uniqueItem")
      .map((r) => `unique:${r.id}`),
  );
  choice.slots.forEach((s, i) => {
    const path = `/slots/${i}/alternatives`;
    const alternatives = s.alternatives ?? [];
    const seen = new Set([itemKey(s.target)]);
    alternatives.forEach((a, k) => {
      const key = itemKey(a);
      if (seen.has(key)) {
        findings.push({
          gate: "schema",
          severity: "error",
          code: "alternative_repeated",
          message: `This alternative for ${s.slot} is the target item or an earlier alternative. Name a different item.`,
          path: `${path}/${k}`,
        });
      }
      seen.add(key);
    });
    if (exempt.has(s.slot)) return;
    const count = alternatives.length;
    if (count < rules.min || count > rules.max) {
      findings.push({
        gate: "G7",
        severity: "error",
        code: count < rules.min ? "too_few_alternatives" : "too_many_alternatives",
        message: `Slot ${s.slot} names ${String(count)} alternatives; name ${String(rules.min)} to ${String(rules.max)}: items a player of this build would really wear instead (cheaper, earlier, or for the other defence), compared with calc_evaluate.`,
        path,
      });
    }
    const uniques = alternatives.filter((a) => a.kind === "unique").length;
    if (uniques >= rules.minUniques) return;
    const rule = s7.slots.find((x) => x.id === s.slot);
    if (rule === undefined || rule.dependsOnSlot !== undefined) return;
    const itemClass = baseOf(s.target, ctx)?.itemClass;
    if (itemClass === undefined) return;
    const taken = new Set([
      ...choice.slots.map((x) => itemKey(x.target)),
      ...alternatives.map(itemKey),
      ...rejected,
    ]);
    const open = uniquesFitting(rule, itemClass, ctx).filter((u) => !taken.has(`unique:${u.id}`));
    if (open.length === 0) return;
    // A waiver: enough open uniques named as clearly weaker; the PoB check confirms each one.
    const weak = s.weakUniques ?? [];
    const openIds = new Set(open.map((u) => u.id));
    weak.forEach((id, k) => {
      if (!openIds.has(id)) {
        findings.push({
          gate: "G7",
          severity: "error",
          code: "weak_unique_unfit",
          message: `${id} is not an open unique of this slot's item class (it is missing, excluded, another slot's target or already an alternative). List only uniques the slot could take instead.`,
          path: `/slots/${String(i)}/weakUniques/${String(k)}`,
        });
      }
    });
    const needed = Math.min(rules.measure?.waiverChecks ?? Infinity, open.length);
    if (
      rules.measure !== undefined &&
      new Set(weak.filter((id) => openIds.has(id))).size >= needed
    ) {
      return;
    }
    findings.push({
      gate: "G7",
      severity: "error",
      code: "alternative_unique_missing",
      message: `Slot ${s.slot} needs at least ${String(rules.minUniques)} unique among its alternatives; the catalog has uniques this slot accepts, for example ${open
        .slice(0, rules.examples)
        .map((u) => u.name)
        .join(
          ", ",
        )}. Use alternatives_lookup with the target to find the closest ones (without it, search the catalog for uniques of this item class), and pick those that suit this build.${
        rules.measure === undefined
          ? ""
          : ` If every one of them measures clearly weaker than the target, list at least ${String(Math.min(rules.measure.waiverChecks, open.length))} you compared in weakUniques instead.`
      }`,
      path,
    });
  });
  return findings;
}

/** What Claude chooses per slot; prices and gain per cost are measured afterwards. */
export const GearChoice = z.object({
  slots: z
    .array(
      z.object({
        slot: z.string().min(1),
        priority: GearSlotPlan.shape.priority,
        target: ItemSpec,
        acquisition: GearSlotPlan.shape.acquisition,
        rationale: z.array(Rationale).min(1),
        /** Other items for this slot: cheaper, earlier or for another mode (the guide's alternatives). */
        alternatives: z.array(ItemSpec).optional(),
        /**
         * Uniques of the target's item class compared and found clearly weaker
         * (`s7.alternatives.measure`); listing enough of them waives `minUniques` for the slot, and
         * each is measured to confirm it.
         */
        weakUniques: z.array(z.string().min(1)).max(10).optional(),
      }),
    )
    .min(1),
  /** The last tier's answers to the gearMod requirements of the plan research (else empty). */
  requirements: z.array(RequirementAnswer).optional(),
});
export type GearChoice = z.infer<typeof GearChoice>;

/** The tiers of this run: from the leveling tier to the endgame tier, in config order. */
export function tiersOf(
  s7: Pick<S7Config, "tiers">,
  budget: { leveling: string; endgame: string },
): { id: string; label: string }[] | undefined {
  const from = s7.tiers.findIndex((t) => t.id === budget.leveling);
  const to = s7.tiers.findIndex((t) => t.id === budget.endgame);
  return from < 0 || to < 0 || from > to ? undefined : s7.tiers.slice(from, to + 1);
}

/** Catalog references of an item spec with their JSON pointers below the spec. */
export function itemEntities(item: ItemSpec): { path: string; ref: EntityRef }[] {
  if (item.kind === "unique") {
    return [{ path: "/uniqueId", ref: { kind: "uniqueItem", id: item.uniqueId } }];
  }
  return [
    { path: "/baseItemId", ref: { kind: "baseItem", id: item.baseItemId } },
    ...item.mods.map((m, k) => ({
      path: `/mods/${k}/modId`,
      ref: { kind: "mod" as const, id: m.modId },
    })),
    ...item.socketables.map((x, k) => ({
      path: `/socketables/${k}/id`,
      ref: {
        kind: x.kind === "craftingAction" ? ("craftingAction" as const) : ("baseItem" as const),
        id: x.id,
      },
    })),
  ];
}

/**
 * True when a tier wears exactly the items of the tier before it, slot for slot. A higher budget
 * tier that changes nothing is a planning error: the guide would show the same gear twice.
 */
export function sameGearAsPrevious(
  current: GearChoice,
  earlier: readonly { tier: string; gear: JsonValue }[],
): string | undefined {
  const previous = earlier.at(-1);
  if (previous === undefined) return undefined;
  const parsed = GearChoice.safeParse(previous.gear);
  // An unreadable earlier tier cannot be compared; S7.plan reports it as unreadable later.
  if (!parsed.success) return undefined;
  // Mod order inside an item does not change the item.
  const item = (t: ItemSpec): ItemSpec =>
    t.kind === "unique"
      ? t
      : { ...t, mods: [...t.mods].sort((a, b) => a.modId.localeCompare(b.modId)) };
  const key = (c: GearChoice) =>
    JSON.stringify(
      [...c.slots]
        .map((x) => [x.slot, item(x.target)] as const)
        .sort((a, b) => a[0].localeCompare(b[0])),
    );
  return key(parsed.data) === key(current) ? previous.tier : undefined;
}

/** The endgame build wearing the chosen items; everything else as the target has it. */
export function geared(target: BuildState, choice: GearChoice): BuildState {
  return {
    ...target,
    items: choice.slots.map((s) => ({ slot: s.slot, item: s.target })),
  };
}

/** Requirement kinds the gear answers. */
export const GEAR_REQUIREMENT_KINDS = ["gearMod"] as const;

/** Catalog mod groups of a mod id (empty when the mod is unknown). */
function modGroups(ctx: Pick<PipelineContext, "catalog">, modId: string): string[] {
  const entry = ctx.catalog.get({ kind: "mod", id: modId });
  const mod = entry === undefined ? undefined : Mod.safeParse(entry.entity);
  return mod?.success === true ? mod.data.groups : [];
}

/**
 * Every gearMod requirement is answered, and a met one is carried by a target item of the tier: a
 * crafted mod or a unique's line with the same mod id or a mod group in common.
 */
export function gearRequirementFindings(
  ctx: Pick<PipelineContext, "catalog">,
  requirements: readonly PlanRequirement[],
  choice: GearChoice,
): Finding[] {
  const answers = choice.requirements ?? [];
  const out = answerFindings(requirements, answers);
  const carried = choice.slots.flatMap((s) => {
    if (s.target.kind === "crafted") return s.target.mods.map((m) => m.modId as string);
    const entry = ctx.catalog.get({ kind: "uniqueItem", id: s.target.uniqueId });
    const unique = entry === undefined ? undefined : UniqueItem.safeParse(entry.entity);
    if (unique?.success !== true) return [];
    return unique.data.mods.flatMap((l) => (l.modId === undefined ? [] : [l.modId as string]));
  });
  const carriedGroups = new Set(carried.flatMap((id) => modGroups(ctx, id)));
  const met = metIds(answers);
  for (const r of requirements) {
    if (!met.has(r.id)) continue;
    const groups = modGroups(ctx, r.subject.id);
    if (carried.includes(r.subject.id) || groups.some((g) => carriedGroups.has(g))) continue;
    out.push({
      gate: "G3",
      severity: "error",
      code: "requirement_not_met",
      message: `${r.id} is answered as met, but no target item of this tier carries the mod or one of its family. Add it to a crafted item or decline it with a measurement.`,
      path: `/requirements/${String(answers.findIndex((a) => a.id === r.id))}`,
      entity: r.subject,
    });
  }
  return out;
}

/** S7 part 1: the gear of one budget tier (Claude), checked against the catalog and measured with PoB. */
export function gearTask(
  ctx: PipelineContext,
  config: StageConfig,
  s7: S7Config,
  tier: { id: string; label: string },
  chosen: ArchetypeCandidate,
  target: TargetBuild,
  earlier: readonly { tier: string; gear: JsonValue }[],
  /** What the synergy scan of S7 found (`synergyContext`). */
  synergies: JsonValue,
  /** The plan research; its gearMod requirements are answered by the run's last tier. */
  research?: PlanResearch,
  lastTier = false,
): AnyTaskSpec {
  const requirements = requirementsOf(research, GEAR_REQUIREMENT_KINDS);
  return defineTask<GearChoice>({
    key: gearKey(tier.id),
    type: `S7.gear-${tier.id}`,
    promptVersion: config.promptVersion,
    instructions: S7_GEAR,
    context: {
      request: requestContext(ctx),
      chosen,
      tier,
      slots: s7.slots.map((x) => x.id),
      requiredSlots: [...s7.requiredSlots],
      ...(s7.alternatives === undefined
        ? {}
        : {
            alternatives: {
              min: s7.alternatives.min,
              max: s7.alternatives.max,
              minUniques: s7.alternatives.minUniques,
              exemptSlots: [...s7.alternatives.exemptSlots],
            },
          }),
      earlierTiers: earlier as unknown as JsonValue,
      targetBuild: JSON.parse(JSON.stringify(target)) as JsonValue,
      synergies,
      research: planResearchContext(research, GEAR_REQUIREMENT_KINDS),
      answersRequirements: lastTier && requirements.length > 0,
    },
    schema: GearChoice,
    allowedTools: [
      "catalog_search",
      "catalog_get",
      "calc_evaluate",
      "synergy_lookup",
      "alternatives_lookup",
    ],
    entities: (c) =>
      c.slots.flatMap((s, i) => [
        ...itemEntities(s.target).map((e) => ({ path: `/slots/${i}/target${e.path}`, ref: e.ref })),
        ...(s.alternatives ?? []).flatMap((a, k) =>
          itemEntities(a).map((e) => ({
            path: `/slots/${i}/alternatives/${k}${e.path}`,
            ref: e.ref,
          })),
        ),
        ...s.rationale.flatMap((r, j) =>
          r.subject === undefined
            ? []
            : [{ path: `/slots/${i}/rationale/${j}/subject`, ref: r.subject }],
        ),
      ]),
    richText: (c) => [
      ...c.slots.flatMap((s, i) =>
        s.rationale.map((r, j) => ({ path: `/slots/${i}/rationale/${j}/reason`, text: r.reason })),
      ),
      ...(c.requirements ?? []).map((r, i) => ({
        path: `/requirements/${i}/reason`,
        text: r.reason,
      })),
    ],
    check: async (c, checkCtx) => {
      const findings: Finding[] = [];
      const seen = new Set<string>();
      c.slots.forEach((s, i) => {
        if (!s7.slots.some((x) => x.id === s.slot) || seen.has(s.slot)) {
          findings.push({
            gate: "schema",
            severity: "error",
            code: "unknown_or_duplicate_slot",
            message: `Slot ${s.slot} is unknown or given twice. Use each of: ${s7.slots.map((x) => x.id).join(", ")}.`,
            path: `/slots/${i}/slot`,
          });
        }
        seen.add(s.slot);
      });
      for (const slot of s7.requiredSlots) {
        if (!seen.has(slot)) {
          findings.push({
            gate: "schema",
            severity: "error",
            code: "missing_slot",
            message: `Slot ${slot} has no item. Every required slot needs one.`,
            path: "/slots",
          });
        }
      }
      // The target and the alternatives of every slot, with where they sit in the answer.
      const items = c.slots.flatMap((s, i) => [
        { slot: s.slot, item: s.target, path: `/slots/${i}/target` },
        ...(s.alternatives ?? []).map((item, k) => ({
          slot: s.slot,
          item,
          path: `/slots/${i}/alternatives/${k}`,
        })),
      ]);
      const rarityIds = checkCtx.catalog.release?.rarities?.rarities.map((r) => r.id);
      if (rarityIds === undefined && items.some((x) => x.item.kind === "crafted")) {
        findings.push({
          gate: "G1",
          severity: "warning",
          code: "rarity_unchecked",
          message:
            "The data release lists no rarities, so the rarity ids of crafted items could not be checked.",
          path: "/slots",
        });
      }
      if (rarityIds !== undefined) {
        for (const { item, path } of items) {
          if (item.kind !== "crafted" || rarityIds.includes(item.rarity)) continue;
          findings.push({
            gate: "G1",
            severity: "error",
            code: "unknown_rarity",
            message: `Rarity ${item.rarity} is not a rarity id of this release. Use one of: ${rarityIds.join(", ")}.`,
            path: `${path}/rarity`,
          });
        }
      }
      for (const { slot, item, path } of items) {
        const rule = s7.slots.find((x) => x.id === slot);
        if (rule?.classes === undefined) continue;
        const base = baseOf(item, checkCtx);
        if (base?.itemClass === undefined) {
          findings.push({
            gate: "G1",
            severity: "error",
            code: "base_unresolved",
            message: `The base item class of this item could not be read from the catalog, so the slot cannot be checked.`,
            path,
          });
          continue;
        }
        const fits =
          rule.classes.includes(base.itemClass) || (rule.partialBases ?? []).includes(base.id);
        if (fits && rule.dependsOnSlot !== undefined) {
          findings.push({
            gate: "G3",
            severity: "warning",
            code: "dependent_slot_unchecked",
            message: `Whether this item fits slot ${slot} depends on the item in ${rule.dependsOnSlot}; only the class union is checked here.`,
            path,
          });
        }
        if (!fits) {
          findings.push({
            gate: "G3",
            severity: "error",
            code: "item_not_allowed_in_slot",
            message: `Slot ${slot} does not accept items of class ${base.itemClass}. Accepted classes: ${rule.classes.join(", ") || "(none)"}${rule.partialBases === undefined ? "" : `; accepted bases: ${rule.partialBases.join(", ")}`}.`,
            path,
          });
        }
      }
      findings.push(...alternativeFindings(c, s7, checkCtx));
      if (checkCtx.run.request.mode.ssf) {
        c.slots.forEach((s, i) => {
          if (s.acquisition === "trade") {
            findings.push({
              gate: "G3",
              severity: "error",
              code: "trade_in_ssf",
              message: "This run is solo self-found; items cannot be acquired by trade.",
              path: `/slots/${i}/acquisition`,
            });
          }
        });
      }
      findings.push(
        ...(lastTier
          ? gearRequirementFindings(checkCtx, requirements, c)
          : (c.requirements ?? []).length === 0
            ? []
            : [
                {
                  gate: "schema" as const,
                  severity: "error" as const,
                  code: "requirements_not_this_tier",
                  message:
                    "Only the run's last gear tier answers the gearMod requirements; leave requirements empty here.",
                  path: "/requirements",
                },
              ]),
      );
      const repeated = sameGearAsPrevious(c, earlier);
      if (repeated !== undefined) {
        findings.push({
          gate: "schema",
          severity: "error",
          code: "tier_unchanged",
          message: `Every slot repeats the ${repeated} tier. A higher budget tier must upgrade at least one slot: a better base, higher mod tiers, an extra line or a unique.`,
          path: "/slots",
        });
      }
      findings.push(
        ...rejectedFindings(
          checkCtx,
          items.flatMap(({ item, path }) =>
            itemEntities(item).map((e) => ({ path: `${path}${e.path}`, ref: e.ref })),
          ),
        ),
      );
      if (findings.some((f) => f.severity === "error")) return findings;
      const outcomes = await checkCtx.calc.calculate({
        state: geared(target.state, c),
        profiles: s7.calcProfiles,
      });
      for (const profile of s7.calcProfiles) {
        const outcome = outcomes[profile];
        if (outcome === undefined) {
          findings.push({
            gate: "G2",
            severity: "error",
            code: "calc_missing",
            message: `The engine returned no result for profile ${profile}.`,
            path: "/slots",
          });
        } else if (outcome.status === "failed") {
          findings.push({
            gate: "G2",
            severity: "error",
            code: "calc_failed",
            message: `The engine could not calculate this gear (profile ${profile}): ${outcome.error.message}`,
            path: "/slots",
          });
        }
      }
      const main = outcomes[s7.objective.calcProfile];
      if (
        findings.some((f) => f.severity === "error") ||
        s7.alternatives?.measure === undefined ||
        main?.status !== "ok"
      ) {
        return findings;
      }
      const baseResult = await checkCtx.calc.getResult(main.calcId);
      if (baseResult === undefined) {
        throw new Error(`The gear measurement ${main.calcId} is not stored`);
      }
      findings.push(
        ...(await alternativeMeasureFindings(c, s7, target.state, baseResult.stats, checkCtx)),
      );
      return findings;
    },
  });
}
