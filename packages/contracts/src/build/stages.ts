import { z } from "zod";
import {
  AscendancyId,
  BaseItemId,
  CharacterClassId,
  ClassificationId,
  CraftingActionId,
  EntityRef,
  GemId,
  ModId,
  PassiveNodeId,
  StatId,
  UniqueItemId,
} from "../common/ids.js";
import { DerivedSource, GamedataSource, MarketSource, measuredFrom } from "../common/sourced.js";
import { CalcId, CalcProfileId } from "../common/version.js";
import { BudgetTierId } from "./request.js";
import { BuildState, ItemSpec } from "./state.js";
import { Rationale, RichText } from "./text.js";

/*
 * Results of pipeline stages S1–S8. LLM-authored parts contain decisions and
 * RichText only; every number is either a calcId reference or a measured()
 * value with a source, filled in by the app.
 */

const key = z.string().min(1).max(64);

/** Price as amount of a currency item from the catalog. */
export const Price = z.object({
  amount: z.number().nonnegative(),
  currencyItemId: BaseItemId,
});
export type Price = z.infer<typeof Price>;

/** Prices come from the market or are derived (e.g. expected crafting cost). */
export const MeasuredPrice = measuredFrom(Price, [MarketSource, DerivedSource]);
/** Probabilities and attempt counts come from game data (mod weights) or are derived. */
export const MeasuredChance = measuredFrom(z.number().min(0).max(1), [
  GamedataSource,
  DerivedSource,
]);
export const MeasuredCount = measuredFrom(z.number().nonnegative(), [
  GamedataSource,
  DerivedSource,
]);
/** Ratios such as gain per cost are always derived. */
export const MeasuredRatio = measuredFrom(z.number(), [DerivedSource]);

/** Calculation of a state: a PoB result id, or an explicit failure. */
export const CalcOutcome = z.discriminatedUnion("status", [
  z.object({ status: z.literal("ok"), calcId: CalcId }),
  z.object({
    status: z.literal("failed"),
    error: z.object({ code: z.string().min(1), message: z.string().min(1) }),
  }),
]);
export type CalcOutcome = z.infer<typeof CalcOutcome>;

/** S1: mechanics of the main skill (catalog-derived, enriched by the planner). */
export const SkillProfile = z.object({
  mainSkillId: GemId,
  tags: z.array(ClassificationId),
  scalingStats: z.array(StatId),
  supportCandidates: z.array(GemId),
  relevantUniques: z.array(UniqueItemId),
  relevantNodes: z.array(PassiveNodeId),
  ascendancyCandidates: z.array(AscendancyId),
  notes: z.array(Rationale).default([]),
});
export type SkillProfile = z.infer<typeof SkillProfile>;

/** S2: one archetype idea (LLM output). */
export const ArchetypeCandidate = z.object({
  key,
  title: z.string().min(1).max(120),
  classId: CharacterClassId,
  ascendancyId: AscendancyId,
  damageRoute: RichText,
  defenceConcept: RichText,
  keyEntities: z.array(EntityRef).min(1),
  hypothesis: RichText,
});
export type ArchetypeCandidate = z.infer<typeof ArchetypeCandidate>;

/** S3: skeleton build and PoB result per candidate (deterministic). */
export const ArchetypeEvaluation = z.object({
  candidateKey: key,
  skeleton: BuildState,
  calcs: z.record(CalcProfileId, CalcOutcome),
});
export type ArchetypeEvaluation = z.infer<typeof ArchetypeEvaluation>;

/**
 * S3: a candidate whose skeleton could not be measured (since 0.56.0). The run goes on with the
 * other candidates; the player sees the message and cannot pick this one. `message` names the
 * cause as the engine reported it, nothing is made up.
 */
export const ArchetypeEvaluationFailure = z.object({
  candidateKey: key,
  failed: z.object({ message: z.string().min(1).max(2000) }),
});
export type ArchetypeEvaluationFailure = z.infer<typeof ArchetypeEvaluationFailure>;

/** One entry of the stored S3 result: a measurement, or why there is none for that candidate. */
export const CandidateEvaluation = z.union([ArchetypeEvaluation, ArchetypeEvaluationFailure]);
export type CandidateEvaluation = z.infer<typeof CandidateEvaluation>;

/** S5: validated endgame target. */
export const TargetBuild = z.object({
  candidateKey: key,
  state: BuildState,
  calcs: z.record(CalcProfileId, CalcOutcome),
  rationale: z.array(Rationale),
});
export type TargetBuild = z.infer<typeof TargetBuild>;

/** What the player does with a skill gem when entering a stage. */
export const StageGemChange = z.object({
  action: z.enum(["add", "swap", "remove", "keep"]),
  gem: EntityRef,
  /** The gem this one replaces (swap only). */
  replaces: EntityRef.optional(),
  reason: RichText,
});
export type StageGemChange = z.infer<typeof StageGemChange>;

/**
 * Prose for one progression stage (S9, written per stage): what the stage is about, why the tree
 * looks as it does, what changes in skills and gear and what to check before moving on. The
 * passive nodes and all numbers stay in the stage itself; this only explains them.
 */
export const StageGuide = z.object({
  intro: RichText,
  treeNotes: z.array(Rationale).default([]),
  gemChanges: z.array(StageGemChange).default([]),
  gearNotes: z.array(RichText).default([]),
  checklist: z.array(RichText).default([]),
  nextStep: RichText.optional(),
  /**
   * Since 0.35.0: corrected stage tasks. When present they replace the tasks S6 wrote for this
   * stage, so a gate finding about them can be fixed by redoing only this stage's detail task.
   */
  tasks: z.array(RichText).min(1).optional(),
  /**
   * Since 0.35.0: corrected stage dangers; when present they replace the S6 dangers. An empty list
   * deliberately removes them.
   */
  dangers: z.array(RichText).optional(),
  /**
   * Since 0.63.0: corrected stage rationale (why each notable was taken). When present it replaces
   * the S6 rationale, so a gate finding about it can be fixed by redoing only this stage's detail
   * task instead of the S6 notes (which would also redo gear and everything after it).
   */
  rationale: z.array(Rationale).optional(),
});
export type StageGuide = z.infer<typeof StageGuide>;

/**
 * Why the respec check of a stage could not be calculated (S6): the free re-pick of the tree
 * failed in Path of Building (`evaluation_failed`) or ran out of the evaluation budget
 * (`evaluation_budget`). The stage then stays nested; this says it was not checked.
 */
export const RespecSkipReason = z.enum(["evaluation_failed", "evaluation_budget"]);
export type RespecSkipReason = z.infer<typeof RespecSkipReason>;

/**
 * Why a stage did not respec although its free re-pick was measured (S6, since 0.40.0), one entry
 * per rule part that blocked it: the gain on the rule's metric stays below the stage kind's
 * threshold (`gain_below_threshold`), the objective's total is not better (`score_not_better`),
 * the re-pick misses a floor the nested tree meets (`adds_floor_violation`) or it would refund
 * more points than allowed (`refund_too_large`). These are the checks the optimiser makes after
 * measuring the re-pick; a switched-off or used-up rule measures none, so it has no reason here.
 */
export const RespecDeclineReason = z.enum([
  "gain_below_threshold",
  "score_not_better",
  "adds_floor_violation",
  "refund_too_large",
]);
export type RespecDeclineReason = z.infer<typeof RespecDeclineReason>;

/**
 * A respec the stage considered and the rule turned down (since 0.40.0): the stage stays nested.
 * Holds no free number: the re-picked tree is measured by PoB (`alternative.calcs`, profiles of
 * the stage's `calcs`), so text and UI compare `{ calcId, stat: metric }` of both; `gain` is the
 * relative gain on `metric` (re-pick / nested - 1), derived from one calculation of each (checked
 * by `ProgressionStage`, which knows the stage's calcs).
 */
export const RespecDeclined = z
  .object({
    reasons: z.array(RespecDeclineReason).min(1),
    /** PoB output name the gain is measured on (the rule's metric from config). */
    metric: z.string().min(1),
    /** Nodes of the previous stage the re-pick would have given up; the player keeps them. */
    refunds: z.array(PassiveNodeId).min(1),
    alternative: z.object({ calcs: z.record(CalcProfileId, CalcOutcome) }),
    gain: MeasuredRatio,
  })
  .superRefine((d, ctx) => {
    if (new Set(d.reasons).size !== d.reasons.length) {
      ctx.addIssue({ code: "custom", path: ["reasons"], message: "reasons must be unique" });
    }
    if (new Set(d.refunds).size !== d.refunds.length) {
      ctx.addIssue({ code: "custom", path: ["refunds"], message: "refunds must be unique" });
    }
    if (Object.keys(d.alternative.calcs).length === 0) {
      ctx.addIssue({
        code: "custom",
        path: ["alternative", "calcs"],
        message: "the re-picked tree needs at least one calculation",
      });
    }
  });

/** Ids of the calcs that succeeded. */
const okCalcIds = (calcs: Readonly<Record<string, CalcOutcome>>): Set<string> =>
  new Set(Object.values(calcs).flatMap((c) => (c.status === "ok" ? [c.calcId] : [])));
export type RespecDeclined = z.infer<typeof RespecDeclined>;

/** One broken rule of a declined respec; `path` is relative to the stage (since 0.44.0). */
export interface RespecDeclinedIssue {
  path: (string | number)[];
  message: string;
}

/** The parts of a stage the rules of `respecDeclined` look at (since 0.44.0). */
export interface RespecDeclinedStage {
  calcs: Readonly<Record<string, CalcOutcome>>;
  /** Node ids allocated in the stage's tree (`state.tree.allocated[].nodeId`). */
  allocated: readonly string[];
  respecSkipped?: RespecSkipReason | undefined;
  respecs?: readonly string[] | undefined;
}

/**
 * Checks a declined respec against the stage it belongs to (since 0.44.0) and returns every broken
 * rule, empty when it fits: no respecs or skipped respec check beside it, the re-pick measured only
 * with profiles of the stage, an ok gain derived from an ok PoB calc of the stage and a different
 * ok one of the re-pick, and every refund still allocated in the stage. Pure; `ProgressionStage`
 * uses it, and so can producers that hold a stage before its texts exist. The declined respec's
 * own rules (unique reasons and refunds, at least one re-pick calc) stay in `RespecDeclined`.
 */
export function checkRespecDeclined(
  declined: RespecDeclined,
  stage: RespecDeclinedStage,
): RespecDeclinedIssue[] {
  const issues: RespecDeclinedIssue[] = [];
  if (stage.respecSkipped !== undefined || (stage.respecs?.length ?? 0) > 0) {
    issues.push({
      path: ["respecDeclined"],
      message: "a declined respec excludes respecs and a skipped respec check in the same stage",
    });
  }
  // The re-pick is measured with profiles the stage itself is measured with.
  for (const profile of Object.keys(declined.alternative.calcs)) {
    if (!Object.hasOwn(stage.calcs, profile)) {
      issues.push({
        path: ["respecDeclined", "alternative", "calcs", profile],
        message: "the re-pick is measured only with profiles of the stage's calcs",
      });
    }
  }
  if (declined.gain.status === "ok") {
    const inputs = declined.gain.source.inputs.flatMap((i) => (i.kind === "pob" ? [i.calcId] : []));
    const nestedIds = okCalcIds(stage.calcs);
    const alternativeIds = okCalcIds(declined.alternative.calcs);
    const nested = inputs.filter((id) => nestedIds.has(id));
    const alternative = inputs.filter((id) => alternativeIds.has(id));
    if (!nested.some((n) => alternative.some((a) => a !== n))) {
      issues.push({
        path: ["respecDeclined", "gain", "source", "inputs"],
        message:
          "the gain is derived from a PoB calculation of the stage and a different one of the re-pick",
      });
    }
  }
  // The nested stage keeps what the re-pick would have refunded.
  const allocated = new Set(stage.allocated);
  declined.refunds.forEach((id, i) => {
    if (!allocated.has(id)) {
      issues.push({
        path: ["respecDeclined", "refunds", i],
        message: "a refund the stage declined must still be allocated in the stage",
      });
    }
  });
  return issues;
}

export const ProgressionStage = z
  .object({
    key,
    order: z.int().nonnegative(),
    label: z.string().min(1).max(120),
    /** Astrolabe's stage grouping; act numbers and level bands come from config. */
    kind: z.enum(["campaign", "endgame"]),
    act: z.int().positive().optional(),
    levelRange: z.tuple([z.int().positive(), z.int().positive()]),
    budgetTier: BudgetTierId.optional(),
    state: BuildState,
    /** Order in which this stage's new passives are allocated. */
    allocationOrder: z.array(PassiveNodeId),
    respecs: z.array(PassiveNodeId).default([]),
    /** Respec cost of this stage (G6); derived from game data and market. */
    respecCost: MeasuredPrice.optional(),
    /** Set when the stage may respec but its respec check could not be calculated (since 0.35.0). */
    respecSkipped: RespecSkipReason.optional(),
    /** Set when the stage measured a respec and the rule turned it down (since 0.40.0). */
    respecDeclined: RespecDeclined.optional(),
    tasks: z.array(RichText).min(1),
    dangers: z.array(RichText).default([]),
    rationale: z.array(Rationale).default([]),
    /** Detailed prose of the stage (S9); absent in guides written before it existed. */
    guide: StageGuide.optional(),
    calcs: z.record(CalcProfileId, CalcOutcome),
  })
  .refine((s) => s.levelRange[0] <= s.levelRange[1], {
    message: "levelRange must be ascending",
    path: ["levelRange"],
  })
  .superRefine((s, ctx) => {
    if (s.respecDeclined === undefined) return;
    const issues = checkRespecDeclined(s.respecDeclined, {
      calcs: s.calcs,
      allocated: s.state.tree.allocated.map((n) => n.nodeId),
      respecSkipped: s.respecSkipped,
      respecs: s.respecs,
    });
    for (const issue of issues) {
      ctx.addIssue({ code: "custom", path: issue.path, message: issue.message });
    }
  });
export type ProgressionStage = z.infer<typeof ProgressionStage>;

/** S6: stages from first level to endgame. Minimum count comes from config (G7). */
export const ProgressionPlan = z.object({
  stages: z.array(ProgressionStage).min(1),
});
export type ProgressionPlan = z.infer<typeof ProgressionPlan>;

/**
 * One stat the player looks for on a slot, most important first within its `need` group (contracts
 * 0.52.0). `required` stats the item must have, `optional` ones are worth having, best first. The
 * stat is a catalog mod; the guide shows no rolled value here, so there is no number to measure.
 * `reason` is a short clause for what is not obvious; the card needs none.
 */
export const StatPriority = z.object({
  modId: ModId,
  /** Absent in guides written before 0.52.0: every listed stat counts as required. */
  need: z.enum(["required", "optional"]).default("required"),
  reason: RichText.optional(),
});
export type StatPriority = z.infer<typeof StatPriority>;

/** Prose for one gear slot (S9): why this item, what to look for, where to get it. */
export const SlotGuide = z.object({
  why: RichText,
  statPriorities: z.array(StatPriority).default([]),
  whereToGet: RichText,
  alternativesNotes: z.array(RichText).default([]),
  upgradeAdvice: RichText.optional(),
});
export type SlotGuide = z.infer<typeof SlotGuide>;

export const GearSlotPlan = z.object({
  slot: z.string().min(1),
  priority: z.enum(["core", "important", "nice"]),
  target: ItemSpec,
  minimum: ItemSpec.optional(),
  alternatives: z.array(ItemSpec).default([]),
  acquisition: z.enum(["drop", "vendor", "trade", "craft"]),
  craftingPlanKey: key.optional(),
  cost: MeasuredPrice,
  /** Detailed prose of the slot (S9); absent in guides written before it existed. */
  guide: SlotGuide.optional(),
});
export type GearSlotPlan = z.infer<typeof GearSlotPlan>;

/**
 * Deltas of PoB outputs (output name → candidate minus current). Derived from two full PoB
 * calculations, the tier's build and the build with the candidate, both named with their calcId
 * in `source.inputs` (at least two `pob` inputs). Candidate calcIds of `calc.itemPower` have no
 * stored result and are never a source here (see the calc RPC note on candidate calcIds).
 */
export const MeasuredDeltas = measuredFrom(z.record(z.string().min(1), z.number()), [
  DerivedSource,
]).superRefine((d, ctx) => {
  if (d.status !== "ok") return;
  if (d.source.inputs.filter((i) => i.kind === "pob").length < 2) {
    ctx.addIssue({
      code: "custom",
      path: ["source", "inputs"],
      message: "deltas are derived from two full PoB calculations (two pob inputs)",
    });
  }
});

/**
 * What a next upgrade puts into the build. `item`: the item another tier of the same plan wears
 * in `slot` (`fromTier`), so the candidate is S7 output and every id in it was checked against
 * the catalog there. `with`: slots that depend on `slot` in the data release (`dependsOnSlot`,
 * e.g. the off-hand of a weapon) and change together with it; an absent `item` leaves that slot
 * empty. Without its own `item` the next tier leaves `slot` empty: such an entry is listed with
 * the reason and never measured. Further kinds (a single mod line) may follow.
 */
export const UpgradeCandidate = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("item"),
    item: ItemSpec.optional(),
    fromTier: BudgetTierId,
    with: z.array(z.object({ slot: z.string().min(1), item: ItemSpec.optional() })).default([]),
  }),
]);
export type UpgradeCandidate = z.infer<typeof UpgradeCandidate>;

/** One entry of "what to improve next" in a tier (S7). */
export const NextUpgrade = z
  .object({
    slot: z.string().min(1),
    candidate: UpgradeCandidate,
    /** What the candidate changes in the tier's build, per metric, measured by PoB with a calcId. */
    deltas: MeasuredDeltas,
    /** Lines of the candidate PoB does not (or only partly) calculate; the deltas leave them out. */
    unsupportedLines: z.array(z.string().min(1)).default([]),
    /** The deltas weighted with the tier's weights from config (derived). */
    gain: MeasuredRatio,
    /**
     * True when the measured gain is zero or negative: the candidate does not improve the tier.
     * Such entries come after every upgrade and have no gain per cost.
     */
    notAnUpgrade: z.boolean().default(false),
    /** Price of the candidate (all items it puts in): market, derived, or uncalibrated. */
    price: MeasuredPrice,
    /**
     * `gain` divided by `price`; `ok` only with a positive measured gain and a positive measured
     * price that passes the configured minimum price and confidence, else uncalibrated with why.
     */
    gainPerCost: MeasuredRatio,
  })
  .superRefine((u, ctx) => {
    if (u.gain.status === "ok" && u.deltas.status !== "ok") {
      ctx.addIssue({ code: "custom", path: ["gain"], message: "a gain needs measured deltas" });
    }
    if (u.candidate.item === undefined && u.deltas.status === "ok") {
      ctx.addIssue({
        code: "custom",
        path: ["deltas"],
        message: "a candidate that leaves its slot empty is not measured",
      });
    }
    const positive = u.gain.status === "ok" && u.gain.value > 0;
    if (u.notAnUpgrade !== (u.gain.status === "ok" && !positive)) {
      ctx.addIssue({
        code: "custom",
        path: ["notAnUpgrade"],
        message: "notAnUpgrade is true exactly when the measured gain is zero or negative",
      });
    }
    if (
      u.gainPerCost.status === "ok" &&
      (!positive || u.price.status !== "ok" || u.price.value.amount <= 0)
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["gainPerCost"],
        message: "a gain per cost needs a positive measured gain and a positive measured price",
      });
    }
  });
export type NextUpgrade = z.infer<typeof NextUpgrade>;

/**
 * The ordered "what to improve next" list of a tier. Order: upgrades (positive gain) with a gain
 * per cost (largest first), then upgrades without a usable price (largest gain first), then
 * entries that do not improve the tier (`notAnUpgrade`, largest gain first), then entries PoB
 * could not measure. `unavailable` says why there is no list (no higher tier to take items from,
 * no item-power engine, no weights in config); it is never an empty `ok` list in disguise.
 */
export const NextUpgrades = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("ok"),
      calcProfile: CalcProfileId,
      /** The PoB outputs measured, in config order; the weights are named in each gain's source. */
      metrics: z.array(z.string().min(1)).min(1),
      entries: z.array(NextUpgrade).min(1),
      /** Candidates the screen ranked below the configured number of entries, not measured. */
      notMeasured: z.int().nonnegative().optional(),
    })
    .superRefine((l, ctx) => {
      l.entries.forEach((e, i) => {
        if (e.deltas.status !== "ok") return;
        const value = e.deltas.value;
        const missing = l.metrics.filter((m) => !Object.hasOwn(value, m));
        if (missing.length > 0) {
          ctx.addIssue({
            code: "custom",
            path: ["entries", i, "deltas", "value"],
            message: `deltas lack metrics: ${missing.join(", ")}`,
          });
        }
      });
    }),
  z.object({ status: z.literal("unavailable"), reason: z.string().min(1) }),
]);
export type NextUpgrades = z.infer<typeof NextUpgrades>;

/** S7: slot tables per budget tier with upgrade order. */
export const GearPlan = z.object({
  tiers: z
    .array(
      z.object({
        budgetTier: BudgetTierId,
        /** What this budget tier means and how its gear is obtained (S9). */
        description: RichText.optional(),
        slots: z.array(GearSlotPlan).min(1),
        upgradeOrder: z.array(z.object({ slot: z.string().min(1), gainPerCost: MeasuredRatio })),
        /**
         * The target build wearing this tier's gear, measured per calc profile. The gates read the
         * endgame numbers (resistances, EHP, damage) here, because the progression stages carry
         * no gear. Empty for plans written before this field existed.
         */
        calcs: z.record(CalcProfileId, CalcOutcome).default({}),
        /** "What to improve next" in this tier (contracts 0.37.0); absent in older plans. */
        nextUpgrades: NextUpgrades.optional(),
      }),
    )
    .min(1),
});
export type GearPlan = z.infer<typeof GearPlan>;

/** What happens when a crafting step does not reach its check. */
export const CraftOnFail = z.discriminatedUnion("action", [
  z.object({ action: z.literal("repeat") }),
  z.object({ action: z.literal("restart") }),
  z.object({ action: z.literal("accept") }),
  z.object({ action: z.literal("abort"), reason: RichText }),
  z.object({ action: z.literal("goto"), order: z.int().nonnegative() }),
]);
export type CraftOnFail = z.infer<typeof CraftOnFail>;

export const CraftStep = z.object({
  order: z.int().nonnegative(),
  /** Actions used together in this step (e.g. a currency plus modifiers). */
  actionIds: z.array(CraftingActionId).min(1),
  goal: RichText,
  successChance: MeasuredChance,
  expectedAttempts: MeasuredCount,
  expectedCost: MeasuredPrice,
  onFail: CraftOnFail,
});
export type CraftStep = z.infer<typeof CraftStep>;

/** Prose for one crafting plan (S9). */
export const CraftingGuide = z.object({
  overview: RichText,
  tips: z.array(RichText).default([]),
  pitfalls: z.array(RichText).default([]),
});
export type CraftingGuide = z.infer<typeof CraftingGuide>;

/** S8: recipe for one rare slot. */
export const CraftingPlan = z.object({
  key,
  /** Gear tier the rare belongs to (GearPlan tier id); each tier plans its own rares. */
  tier: z.string().min(1).optional(),
  slot: z.string().min(1),
  target: ItemSpec,
  start: z.object({
    baseItemId: BaseItemId,
    itemLevel: z.int().positive(),
    cost: MeasuredPrice,
  }),
  steps: z.array(CraftStep).min(1),
  expectedTotal: MeasuredPrice,
  /**
   * Chance that one attempt of the whole strategy reaches the goal mods (the simulator's
   * `successChance`). The step chances only say how often a step's own check passes, which is
   * `1` for a step without a check, so this is the number a player plans with. Absent in
   * guides written before it existed.
   */
  successChance: MeasuredChance.optional(),
  /** Attempts of the whole strategy until one success; absent in older guides. */
  expectedAttempts: MeasuredCount.optional(),
  fallback: RichText.optional(),
  /** Detailed prose of the craft (S9); absent in guides written before it existed. */
  guide: CraftingGuide.optional(),
});
export type CraftingPlan = z.infer<typeof CraftingPlan>;
