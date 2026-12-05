import { isDeepStrictEqual } from "node:util";
import type { z } from "zod";
import type { BuildState, CalcId, CalcOutcome, CalcProfileId } from "@astrolabe/contracts";
import { PublishedGuide, type GuideEdit, type GuideEditMeasure } from "@astrolabe/contracts";
import type { EconomyTools } from "@astrolabe/contracts/economy";
import { ForgeError } from "../engine/errors.js";
import type { CalcPort } from "../ports/calc.js";
import type { CatalogPort } from "../ports/catalog.js";

/*
 * Editing a guide by hand (F-17): a gem or a gear slot is swapped, Path of Building calculates
 * the changed build again, and the guide with the new measurements is the next revision. Nothing
 * here writes text or invents a number: what the change leaves stale is named in `notes`.
 */

type PriceInput = z.infer<(typeof EconomyTools)["economy.price"]["input"]>;
type PriceOutput = z.infer<(typeof EconomyTools)["economy.price"]["output"]>;

export interface GuideEditDeps {
  calc: CalcPort;
  catalog: CatalogPort;
  /** The economy's price lookup; absent when market prices are switched off. */
  price?: (input: PriceInput) => Promise<PriceOutput>;
  now: () => Date;
}

export interface GuideEditOutcome {
  guide: PublishedGuide;
  /** The skill setups the S5 target takes over when the endgame stage's gems changed. */
  targetSkills?: Stage["state"]["skills"];
  applied: string[];
  measured: GuideEditMeasure[];
  notes: string[];
}

type Stage = PublishedGuide["progression"]["stages"][number];
type Tier = PublishedGuide["gear"]["tiers"][number];
type Slot = Tier["slots"][number];
type MeasuredPrice = Slot["cost"];

const invalid = (message: string): ForgeError => new ForgeError("invalid_request", message);

const nameOf = (catalog: CatalogPort, kind: "gem" | "uniqueItem", id: string): string =>
  catalog.get({ kind, id } as never)?.name ?? id;

/** The stats that differ between two calculations (all of `after` when there is no `before`). */
function changedStats(
  before: Readonly<Record<string, number>> | undefined,
  after: Readonly<Record<string, number>>,
): Pick<GuideEditMeasure, "before" | "after"> {
  if (before === undefined) return { after: { ...after } };
  const keys = Object.keys(after).filter((k) => before[k] !== after[k]);
  return {
    before: Object.fromEntries(
      keys.flatMap((k) => (k in before ? [[k, before[k] as number]] : [])),
    ),
    after: Object.fromEntries(keys.map((k) => [k, after[k] as number])),
  };
}

export async function editGuide(
  deps: GuideEditDeps,
  source: PublishedGuide,
  edits: readonly GuideEdit[],
  /** The run's S5 target: S7 measures the tiers on it, so the edit does too. */
  target?: BuildState,
): Promise<GuideEditOutcome> {
  if (deps.catalog.dataReleaseId !== source.metadata.dataReleaseId) {
    throw invalid(
      `The guide was made with ${source.metadata.dataReleaseId} and the app runs ${deps.catalog.dataReleaseId}; edit it after it is revalidated.`,
    );
  }
  const guide = structuredClone(source);
  const stages = guide.progression.stages;
  const applied: string[] = [];
  const notes = new Set<string>();
  const dirtyStages = new Set<string>();
  const dirtyTiers = new Set<string>();
  const pricedSlots: { tier: Tier; slot: Slot }[] = [];
  const endgame = stages.findLast((s) => s.kind === "endgame") ?? stages.at(-1);

  for (const edit of edits) {
    if (edit.kind === "gem") {
      const stage = stages.find((s) => s.key === edit.stageKey);
      if (stage === undefined) throw invalid(`The guide has no stage ${edit.stageKey}.`);
      const skill = stage.state.skills.find((s) => s.key === edit.skillKey);
      if (skill === undefined) {
        throw invalid(`Stage ${stage.label} has no skill setup ${edit.skillKey}.`);
      }
      const target =
        edit.supportIndex === undefined ? skill.gem : skill.supports[edit.supportIndex];
      if (target === undefined) {
        throw invalid(`Skill ${edit.skillKey} has no support number ${String(edit.supportIndex)}.`);
      }
      if (deps.catalog.get({ kind: "gem", id: edit.gemId }) === undefined) {
        throw invalid(`The data release has no gem ${edit.gemId}.`);
      }
      const was = deps.catalog.get({ kind: "gem", id: target.gemId })?.entity as
        { kind?: string } | undefined;
      const now = deps.catalog.get({ kind: "gem", id: edit.gemId })?.entity as
        { kind?: string; levels?: { level: number }[] } | undefined;
      if (was?.kind !== undefined && now?.kind !== undefined && was.kind !== now.kind) {
        throw invalid(
          `${nameOf(deps.catalog, "gem", edit.gemId)} is a ${now.kind} gem and cannot take the place of ${nameOf(deps.catalog, "gem", target.gemId)}, a ${was.kind} gem.`,
        );
      }
      if (target.gemId === edit.gemId) {
        throw invalid(`${nameOf(deps.catalog, "gem", edit.gemId)} is already in that place.`);
      }
      applied.push(
        `${stage.label}: ${nameOf(deps.catalog, "gem", target.gemId)} → ${nameOf(deps.catalog, "gem", edit.gemId)}`,
      );
      target.gemId = edit.gemId;
      // A level the new gem does not have is not calculated; it is kept inside the gem's range.
      const levels = now?.levels?.map((l) => l.level) ?? [];
      if (levels.length > 0) {
        const fitted = Math.min(Math.max(target.level, Math.min(...levels)), Math.max(...levels));
        if (fitted !== target.level) {
          target.level = fitted;
          notes.add("A gem level the new gem does not have was set to the nearest it has.");
        }
      }
      dirtyStages.add(stage.key);
      notes.add("The texts of the changed stage still describe the gem you replaced.");
      continue;
    }
    const tier = guide.gear.tiers.find((t) => t.budgetTier === edit.budgetTier);
    if (tier === undefined) throw invalid(`The guide has no gear tier ${edit.budgetTier}.`);
    const slot = tier.slots.find((s) => s.slot === edit.slot);
    if (slot === undefined) throw invalid(`Tier ${tier.budgetTier} has no slot ${edit.slot}.`);
    if (deps.catalog.get({ kind: "uniqueItem", id: edit.uniqueId }) === undefined) {
      throw invalid(`The data release has no unique item ${edit.uniqueId}.`);
    }
    const next = {
      kind: "unique" as const,
      uniqueId: edit.uniqueId,
      ...(edit.variantId === undefined ? {} : { variantId: edit.variantId }),
    };
    if (isDeepStrictEqual(slot.target, next)) {
      throw invalid(
        `${nameOf(deps.catalog, "uniqueItem", edit.uniqueId)} is already in that slot.`,
      );
    }
    const before =
      slot.target.kind === "unique"
        ? nameOf(deps.catalog, "uniqueItem", slot.target.uniqueId)
        : "a crafted item";
    applied.push(
      `${tier.budgetTier} ${slot.slot}: ${before} → ${nameOf(deps.catalog, "uniqueItem", edit.uniqueId)}`,
    );
    slot.target = next;
    // How the player gets it, and what the old item's text said, no longer hold.
    slot.acquisition = guide.request.mode.ssf ? "drop" : "trade";
    delete slot.craftingPlanKey;
    delete slot.guide;
    const ranked = tier.upgradeOrder.find((u) => u.slot === slot.slot);
    if (ranked !== undefined) {
      ranked.gainPerCost = {
        status: "uncalibrated",
        reason: "The item was changed by hand; its gain per cost was not measured again.",
      };
    }
    if (tier.nextUpgrades !== undefined) {
      tier.nextUpgrades = {
        status: "unavailable",
        reason: "The tier's gear was changed by hand; the list was not made again.",
      };
      notes.add("The “what to improve next” list of a changed tier was removed.");
    }
    pricedSlots.push({ tier, slot });
    dirtyTiers.add(tier.budgetTier);
    notes.add("The text of a changed slot was removed; it described the item you replaced.");
    notes.add("The gain per cost of a changed slot is not calculated.");
  }

  // The endgame build wears the tier's gear: a gem change there changes every tier's numbers.
  if (endgame !== undefined && dirtyStages.has(endgame.key)) {
    for (const tier of guide.gear.tiers) dirtyTiers.add(tier.budgetTier);
  }

  // What was derived from the old numbers is not valid for a tier whose gear or build changed, and
  // the "what to improve next" list of the tier above it takes its items from the tier below.
  const tiers = guide.gear.tiers;
  for (const [i, tier] of tiers.entries()) {
    if (!dirtyTiers.has(tier.budgetTier)) continue;
    for (const entry of tier.upgradeOrder) {
      if (entry.gainPerCost.status === "uncalibrated") continue;
      entry.gainPerCost = {
        status: "uncalibrated",
        reason:
          "The gear or the build of this tier was changed by hand; the gain was not measured again.",
      };
    }
    for (const t of [tier, tiers[i + 1]]) {
      if (t?.nextUpgrades === undefined || t.nextUpgrades.status === "unavailable") continue;
      t.nextUpgrades = {
        status: "unavailable",
        reason: "A tier it depends on was changed by hand; the list was not made again.",
      };
    }
  }
  if (dirtyTiers.size > 0) {
    notes.add(
      "The gain per cost and the “what to improve next” lists of the changed tiers were not calculated again.",
    );
  }

  await priceSlots(deps, pricedSlots, notes, guide.request.league);

  const overrides = guide.request.calcOverrides;
  const measured: GuideEditMeasure[] = [];
  const remeasure = async (
    subject: string,
    state: Stage["state"],
    outcomes: Record<string, CalcOutcome>,
    /** Profiles that are only informational: like S7, a failure there is stored as failed. */
    informational: ReadonlySet<string> = new Set(),
  ): Promise<Record<string, CalcOutcome>> => {
    const profiles = Object.keys(outcomes) as CalcProfileId[];
    if (profiles.length === 0) return outcomes;
    let answer: Record<string, CalcOutcome>;
    try {
      answer = await deps.calc.calculate({ state, profiles, overrides });
    } catch (cause) {
      throw new ForgeError(
        "calc_unavailable",
        `Path of Building could not calculate ${subject}: ${cause instanceof Error ? cause.message : String(cause)}`,
        { cause },
      );
    }
    const next: Record<string, CalcOutcome> = {};
    for (const profile of profiles) {
      const outcome = answer[profile];
      if (informational.has(profile) && (outcome === undefined || outcome.status === "failed")) {
        next[profile] =
          outcome ??
          ({
            status: "failed",
            error: { code: "calc_missing", message: "The engine returned no result." },
          } as CalcOutcome);
        continue;
      }
      if (outcome === undefined || outcome.status === "failed") {
        throw new ForgeError(
          "calc_unavailable",
          `Path of Building could not calculate ${subject} (${profile}): ${outcome?.status === "failed" ? outcome.error.message : "no answer"}.`,
        );
      }
      const after = await deps.calc.getResult(outcome.calcId as CalcId);
      if (after === undefined) {
        throw new ForgeError("stored_data_invalid", `Calc result ${outcome.calcId} is not stored.`);
      }
      const old = outcomes[profile];
      const before =
        old?.status === "ok" ? await deps.calc.getResult(old.calcId as CalcId) : undefined;
      measured.push({
        subject,
        calcProfile: profile,
        pobVersion: after.pobVersion,
        ...changedStats(before?.stats, after.stats),
      });
      next[profile] = outcome;
    }
    return next;
  };

  for (const stage of stages) {
    if (!dirtyStages.has(stage.key)) continue;
    stage.calcs = await remeasure(stage.label, stage.state, stage.calcs);
  }
  const targetSkills =
    endgame !== undefined && dirtyStages.has(endgame.key)
      ? structuredClone(endgame.state.skills)
      : undefined;
  for (const tier of guide.gear.tiers) {
    if (!dirtyTiers.has(tier.budgetTier)) continue;
    if (endgame === undefined) throw invalid("The guide has no stage to wear the gear.");
    if (Object.keys(tier.calcs).length === 0) {
      notes.add(`Tier ${tier.budgetTier} has no measurement to calculate again.`);
      continue;
    }
    // The tiers are measured on the S5 target as S7 does (with the endgame stage's gems when they
    // were changed); without it the endgame stage's state stands in, and the answer says so.
    const base: BuildState =
      target === undefined ? endgame.state : { ...target, skills: targetSkills ?? target.skills };
    if (target === undefined) {
      notes.add(
        "The run's target build is not stored, so the gear was measured on the endgame stage.",
      );
    }
    const informational = new Set(
      Object.keys(tier.calcs).filter((p) => !Object.hasOwn(endgame.calcs, p)),
    );
    tier.calcs = await remeasure(
      `Gear: ${tier.budgetTier}`,
      { ...base, items: tier.slots.map((s) => ({ slot: s.slot, item: s.target })) },
      tier.calcs,
      informational,
    );
  }

  guide.metadata.handEdits = [...(guide.metadata.handEdits ?? []), ...applied];
  guide.metadata.generatedAt = deps.now().toISOString();
  notes.add(
    "The validation protocol is the one of the pipeline run; it was not made again for your change.",
  );
  const parsed = PublishedGuide.safeParse(guide);
  if (!parsed.success) {
    throw new ForgeError("invalid_request", "The edited guide is not a valid guide.", {
      cause: parsed.error,
    });
  }
  return {
    guide: parsed.data,
    ...(targetSkills === undefined ? {} : { targetSkills }),
    applied,
    measured,
    notes: [...notes],
  };
}

/** Market price of the new unique items, one lookup; without a price the cost says why. */
async function priceSlots(
  deps: GuideEditDeps,
  slots: readonly { tier: Tier; slot: Slot }[],
  notes: Set<string>,
  league: string | undefined,
): Promise<void> {
  if (slots.length === 0) return;
  const uncalibrated = (reason: string): MeasuredPrice => ({ status: "uncalibrated", reason });
  const set = (cost: MeasuredPrice | ((id: string) => MeasuredPrice)): void => {
    for (const { slot } of slots) {
      slot.cost =
        typeof cost === "function"
          ? cost(slot.target.kind === "unique" ? slot.target.uniqueId : "")
          : cost;
    }
  };
  if (deps.price === undefined) {
    set(uncalibrated("Market prices are switched off in this app."));
    notes.add("Market prices are switched off, so a changed slot has no cost.");
    return;
  }
  const ids = [
    ...new Set(
      slots.flatMap(({ slot }) => (slot.target.kind === "unique" ? [slot.target.uniqueId] : [])),
    ),
  ];
  let answer: PriceOutput;
  try {
    answer = await deps.price({
      ...(league === undefined ? {} : { league }),
      items: ids.map((id) => ({ kind: "uniqueItem" as const, id })),
    });
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : String(cause);
    set({ status: "failed", error: { code: "price_fetch_failed", message } });
    notes.add("The price of a changed item could not be fetched; its cost shows the error.");
    return;
  }
  if (answer.freshness === "stale") {
    set(uncalibrated("The price refresh failed and only an older price book exists."));
    notes.add("The price book is out of date, so a changed slot has no cost.");
    return;
  }
  set(
    (id: string) =>
      answer.prices.find((p) => p.item.kind === "uniqueItem" && p.item.id === id)?.price ??
      uncalibrated(`The price book has no entry for ${id}.`),
  );
}

/**
 * The same change in the results a run keeps (stage trees, progression plan, gear plan, gear of
 * each tier), so a later comment that makes a part again starts from the edited guide.
 * Returns the value unchanged for a result the edit does not touch.
 */
export function patchRunResult(
  key: string,
  value: unknown,
  guide: PublishedGuide,
  targetSkills?: Stage["state"]["skills"],
): unknown {
  if (
    key === "S5.target" &&
    targetSkills !== undefined &&
    isRecord(value) &&
    isRecord(value["state"])
  ) {
    return { ...value, state: { ...value["state"], skills: structuredClone(targetSkills) } };
  }
  const fromStage = (stage: unknown): unknown => {
    if (!isRecord(stage) || typeof stage["key"] !== "string") return stage;
    const edited = guide.progression.stages.find((s) => s.key === stage["key"]);
    if (edited === undefined) return stage;
    const state = isRecord(stage["state"]) ? stage["state"] : {};
    return {
      ...stage,
      state: { ...state, skills: structuredClone(edited.state.skills) },
      calcs: structuredClone(edited.calcs),
    };
  };
  if (key === "S6.stages" && Array.isArray(value)) return value.map(fromStage);
  if (key === "S6.plan" && isRecord(value) && Array.isArray(value["stages"])) {
    return { ...value, stages: value["stages"].map(fromStage) };
  }
  if (key === "S7.plan" && isRecord(value) && Array.isArray(value["tiers"])) {
    return {
      ...value,
      tiers: value["tiers"].map((tier: unknown) => {
        if (!isRecord(tier)) return tier;
        const edited = guide.gear.tiers.find((t) => t.budgetTier === tier["budgetTier"]);
        if (edited === undefined) return tier;
        const slots = Array.isArray(tier["slots"]) ? tier["slots"] : [];
        return {
          ...tier,
          calcs: structuredClone(edited.calcs),
          upgradeOrder: structuredClone(edited.upgradeOrder),
          ...(edited.nextUpgrades === undefined
            ? {}
            : { nextUpgrades: structuredClone(edited.nextUpgrades) }),
          slots: slots.map((slot: unknown) => {
            if (!isRecord(slot)) return slot;
            const now = edited.slots.find((s) => s.slot === slot["slot"]);
            // Only a slot whose item was changed is touched; the rest stays as the pipeline wrote it.
            if (now === undefined || isDeepStrictEqual(slot["target"], now.target)) return slot;
            const rest = { ...slot };
            delete rest["craftingPlanKey"];
            delete rest["guide"];
            return {
              ...rest,
              target: structuredClone(now.target),
              acquisition: now.acquisition,
              cost: structuredClone(now.cost),
            };
          }),
        };
      }),
    };
  }
  const gearOf = /^S7\.gear-(.+)$/.exec(key);
  if (gearOf !== null && isRecord(value) && Array.isArray(value["slots"])) {
    const edited = guide.gear.tiers.find((t) => t.budgetTier === gearOf[1]);
    if (edited === undefined) return value;
    return {
      ...value,
      slots: value["slots"].map((slot: unknown) => {
        if (!isRecord(slot)) return slot;
        const now = edited.slots.find((s) => s.slot === slot["slot"]);
        if (now === undefined || isDeepStrictEqual(slot["target"], now.target)) return slot;
        // Claude's reasons for the item that was replaced no longer hold.
        const rest = { ...slot };
        delete rest["rationale"];
        return { ...rest, target: structuredClone(now.target), acquisition: now.acquisition };
      }),
    };
  }
  return value;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
