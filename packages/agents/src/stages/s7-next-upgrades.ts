import type { BuildState, ItemSpec, NextUpgrade, NextUpgrades } from "@astrolabe/contracts/build";
import type { CalcProfileId, PrimarySource } from "@astrolabe/contracts/common";
import type { ItemPowerPort, ItemPowerScreenEntry } from "../ports.js";
import type { GearChoice, S7Config, SlotRule } from "./s7-gear.js";

/*
 * "What to improve next" per gear tier (F-04, S7). Candidates are the items the next higher tier
 * of the same plan wears, slot by slot, so nothing here is invented: every id was checked against
 * the catalog when S7 accepted that tier. A slot and the slots that depend on it in the release
 * (`dependsOnSlot`, e.g. weapon and off-hand) form one candidate, so PoB never measures a
 * combination the plan does not recommend. `calc.itemPower` screens single-slot candidates
 * cheaply; the best `maxEntries` are then measured with full PoB calculations, whose calcIds the
 * guide can cite. Every number is a PoB output, a market price, or derived from them.
 */

type PobSource = Extract<PrimarySource, { kind: "pob" }>;
type MarketSource = Extract<PrimarySource, { kind: "market" }>;
type MeasuredPrice = NextUpgrade["price"];
type Acquisition = GearChoice["slots"][number]["acquisition"];
type NextConfig = NonNullable<S7Config["nextUpgrades"]>;

export const UPGRADE_DELTA_FORMULA = "gear.upgrade-delta";
export const UPGRADE_GAIN_FORMULA = "gear.upgrade-gain";
export const UPGRADE_GAIN_PER_COST_FORMULA = "gear.upgrade-gain-per-cost";
export const UPGRADE_PRICE_SUM_FORMULA = "gear.upgrade-price-sum";
/** Bump when the arithmetic of a formula above changes. */
export const NEXT_UPGRADES_VERSION = "2";

/** A full measurement of a build: PoB outputs and the source naming the calculation. */
export interface Measurement {
  stats: Record<string, number>;
  source: PobSource;
}

/** One tier of the plan as measured by S7. */
export interface MeasuredTier {
  id: string;
  choice: GearChoice;
  /** The target build wearing this tier's gear. */
  state: BuildState;
  measured: Measurement;
}

export interface NextUpgradesInput {
  /** All tiers of the run in ascending order. */
  tiers: readonly MeasuredTier[];
  /** Which of them the list is for. */
  index: number;
  config: S7Config["nextUpgrades"];
  /** The run's slot rules; `dependsOnSlot` ties slots into one candidate. */
  slots: readonly SlotRule[];
  profile: CalcProfileId;
  itemPower: ItemPowerPort | undefined;
  /** Full PoB calculation of a state; throws when PoB gives no result. */
  measure: (state: BuildState) => Promise<Measurement>;
  /** The price of an item as S7 priced it (market, derived, uncalibrated or failed). */
  priceOf: (item: ItemSpec, acquisition: Acquisition) => MeasuredPrice;
}

/** Stable text of the weights, so a formula version changes when they do. */
export function weightsKey(weights: Record<string, number>): string {
  return Object.entries(weights)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(",");
}

/** Key order independent JSON, to tell whether two tiers wear the same item. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v !== null && typeof v === "object" && !Array.isArray(v)
      ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)))
      : v,
  );
}

const unavailable = (reason: string): NextUpgrades => ({ status: "unavailable", reason });

/** Weighted relative gain; a missing or zero base output makes it undefined, with the reason. */
function weightedGain(
  weights: Record<string, number>,
  base: Readonly<Record<string, number>>,
  deltas: Readonly<Record<string, number>>,
): { value: number } | { reason: string } {
  let gain = 0;
  for (const [stat, weight] of Object.entries(weights)) {
    const b = base[stat];
    const d = deltas[stat];
    if (b === undefined || d === undefined) {
      return { reason: `${stat} is missing in the calculation` };
    }
    if (b === 0) {
      return { reason: `${stat} is zero in this tier, so the relative gain is undefined` };
    }
    gain += (weight * d) / Math.abs(b);
  }
  return { value: gain };
}

interface Candidate {
  slot: string;
  item: ItemSpec;
  /** Dependent slots that change with `slot`; no item = the slot is left empty. */
  with: { slot: string; item?: ItemSpec }[];
  fromTier: string;
  price: MeasuredPrice;
}

const CONFIDENCE_RANK = { low: 0, medium: 1, high: 2 } as const;

/** The price floor of `s7.nextUpgrades`; S7's `upgradeOrder` applies it too. */
export type PriceFloor = Pick<NextConfig, "minPriceAmount" | "minConfidence">;

/**
 * Why a price may not divide a gain (no positive amount, configured minimum price or confidence),
 * if it may not. Prices that are not `ok` are judged by their own status, not here.
 */
export function priceObjection(price: MeasuredPrice, config: PriceFloor): string | undefined {
  if (price.status !== "ok") return undefined;
  if (price.value.amount <= 0) return "The item has no positive price to divide by.";
  if (config.minPriceAmount !== undefined && price.value.amount < config.minPriceAmount) {
    return "The price is below the configured minimum (s7.nextUpgrades.minPriceAmount), so a gain per cost would be distorted.";
  }
  if (config.minConfidence !== undefined) {
    const markets: MarketSource[] =
      price.source.kind === "market"
        ? [price.source]
        : price.source.inputs.filter((i): i is MarketSource => i.kind === "market");
    const min = CONFIDENCE_RANK[config.minConfidence];
    if (markets.some((m) => CONFIDENCE_RANK[m.confidence] < min)) {
      return `The market price has a confidence below ${config.minConfidence} (s7.nextUpgrades.minConfidence), so a gain per cost would not be reliable.`;
    }
  }
  return undefined;
}

/**
 * The price of everything a candidate puts in: one item keeps its own price; several are summed
 * (derived) when all are measured in the same currency. Any gap leaves the sum uncalibrated or
 * failed, never partial.
 */
export function combinedPrice(prices: readonly MeasuredPrice[]): MeasuredPrice {
  if (prices.length === 0) {
    return {
      status: "uncalibrated",
      reason: "The candidate only empties slots; nothing is bought.",
    };
  }
  if (prices.length === 1 && prices[0] !== undefined) return prices[0];
  const failed = prices.find((p) => p.status === "failed");
  if (failed !== undefined) return failed;
  const missing = prices.find((p) => p.status === "uncalibrated");
  if (missing !== undefined) {
    return {
      status: "uncalibrated",
      reason: `One of the items has no price: ${missing.status === "uncalibrated" ? missing.reason : ""}`,
    };
  }
  const ok = prices.flatMap((p) => (p.status === "ok" ? [p] : []));
  const currency = ok[0]?.value.currencyItemId;
  if (currency === undefined || ok.some((p) => p.value.currencyItemId !== currency)) {
    return {
      status: "uncalibrated",
      reason: "The items are priced in different currencies, so their sum is not calibrated.",
    };
  }
  return {
    status: "ok",
    value: { amount: ok.reduce((sum, p) => sum + p.value.amount, 0), currencyItemId: currency },
    source: {
      kind: "derived",
      formula: UPGRADE_PRICE_SUM_FORMULA,
      formulaVersion: NEXT_UPGRADES_VERSION,
      inputs: ok.flatMap((p) => (p.source.kind === "market" ? [p.source] : p.source.inputs)),
    },
  };
}

/** Slot → its root slot (the slot it depends on, transitively). */
function rootsOf(slots: readonly SlotRule[]): (slot: string) => string {
  const parent = new Map(
    slots.flatMap((s) => (s.dependsOnSlot === undefined ? [] : [[s.id, s.dependsOnSlot] as const])),
  );
  return (slot) => {
    let at = slot;
    const seen = new Set<string>();
    while (parent.has(at) && !seen.has(at)) {
      seen.add(at);
      at = parent.get(at) ?? at;
    }
    return at;
  };
}

/** A candidate that cannot be measured, with the reason; it is listed, never dropped silently. */
function unmeasurable(
  slot: string,
  fromTier: string,
  changes: { slot: string; item?: ItemSpec }[],
  reason: string,
  price: MeasuredPrice,
): NextUpgrade {
  const u = { status: "uncalibrated" as const, reason };
  // no `item`: the next tier leaves `slot` empty
  return {
    slot,
    candidate: { kind: "item", fromTier, with: changes },
    deltas: u,
    unsupportedLines: [],
    gain: u,
    notAnUpgrade: false,
    price,
    gainPerCost: u,
  };
}

/** Order group: 3 upgrade with gain per cost, 2 upgrade, 1 not an upgrade, 0 not measured. */
function groupOf(u: NextUpgrade): number {
  if (u.gain.status !== "ok") return 0;
  if (u.gain.value <= 0) return 1;
  return u.gainPerCost.status === "ok" ? 3 : 2;
}

function sortValueOf(u: NextUpgrade): number {
  if (u.gainPerCost.status === "ok") return u.gainPerCost.value;
  if (u.gain.status === "ok") return u.gain.value;
  return Number.NEGATIVE_INFINITY;
}

/** The ordered "what to improve next" list of one tier, or why it has none. */
export async function nextUpgradesOf(input: NextUpgradesInput): Promise<NextUpgrades> {
  const tier = input.tiers[input.index];
  if (tier === undefined) throw new Error(`No tier at index ${String(input.index)}`);
  const next = input.tiers[input.index + 1];
  if (next === undefined) {
    return unavailable(
      "This is the highest budget tier of the run, so no planned item lies above it.",
    );
  }
  const config = input.config;
  if (config === undefined) {
    return unavailable(
      "The list is not configured (no s7.nextUpgrades block in config/agents/stages.json).",
    );
  }
  const weights = config.tiers[tier.id]?.weights;
  if (weights === undefined) {
    return unavailable(
      `config/agents/stages.json names no weights for tier ${tier.id} in s7.nextUpgrades.`,
    );
  }
  const itemPower = input.itemPower;
  if (itemPower === undefined) {
    return unavailable(
      "The engine in use cannot value single items (calc.itemPower is not available).",
    );
  }
  const metrics = Object.keys(weights);

  // Candidates: one per root slot whose own item or a dependent slot's item changes.
  const rootOf = rootsOf(input.slots);
  const nowIn = (slot: string) => tier.choice.slots.find((c) => c.slot === slot);
  const nextIn = (slot: string) => next.choice.slots.find((c) => c.slot === slot);
  const order: string[] = [];
  const members = new Map<string, string[]>();
  for (const s of [...tier.choice.slots, ...next.choice.slots]) {
    const root = rootOf(s.slot);
    if (!members.has(root)) {
      members.set(root, [root]);
      order.push(root);
    }
    const list = members.get(root) ?? [];
    if (!list.includes(s.slot)) list.push(s.slot);
  }
  const candidates: Candidate[] = [];
  const listed: NextUpgrade[] = [];
  for (const root of order) {
    const group = members.get(root) ?? [root];
    const changed = group.filter(
      (slot) => canonical(nowIn(slot)?.target) !== canonical(nextIn(slot)?.target),
    );
    if (changed.length === 0) continue;
    const rootNext = nextIn(root);
    const changedPrices = changed.flatMap((slot) => {
      const e = nextIn(slot);
      return e === undefined ? [] : [input.priceOf(e.target, e.acquisition)];
    });
    const dependents = changed
      .filter((slot) => slot !== root)
      .map((slot) => {
        const e = nextIn(slot);
        return e === undefined ? { slot } : { slot, item: e.target };
      });
    if (rootNext === undefined) {
      // The next tier empties the main slot: listed with the reason, never dropped or measured.
      const filled = dependents.filter((d) => d.item !== undefined).map((d) => d.slot);
      listed.push(
        unmeasurable(
          root,
          next.id,
          dependents,
          filled.length === 0
            ? `The ${next.id} tier leaves ${root} empty, so there is no item to put in and nothing to measure.`
            : `The ${next.id} tier leaves ${root} empty, which ${filled.join(", ")} ${filled.length === 1 ? "depends" : "depend"} on, so the items cannot be measured as an upgrade.`,
          combinedPrice(changedPrices),
        ),
      );
      continue;
    }
    candidates.push({
      slot: root,
      item: rootNext.target,
      with: dependents,
      fromTier: next.id,
      price: combinedPrice(changedPrices),
    });
  }
  if (candidates.length === 0 && listed.length === 0) {
    return unavailable(`The ${next.id} tier wears the same items as this tier in every slot.`);
  }

  // 1. Screen single-slot candidates with calc.itemPower. A candidate with dependent slots changes
  // several slots at once, which calc.itemPower cannot; it goes straight to the full measurement.
  const hasRatio = (c: Candidate): boolean =>
    c.price.status === "ok" && priceObjection(c.price, config) === undefined;
  const screened: {
    candidate: Candidate;
    entry: ItemPowerScreenEntry;
    group: number;
    score: number;
  }[] = [];
  const failedScreens: {
    candidate: Candidate;
    entry: Extract<ItemPowerScreenEntry, { ok: false }>;
  }[] = [];
  const together: Candidate[] = [];
  for (const candidate of candidates) {
    if (candidate.with.length > 0) {
      together.push(candidate);
      continue;
    }
    let entry: ItemPowerScreenEntry;
    let baseStats: Record<string, number> = {};
    try {
      const screen = await itemPower.screen({
        state: tier.state,
        profile: input.profile,
        metrics,
        slot: candidate.slot,
        candidates: [{ key: candidate.slot, item: candidate.item }],
      });
      const found = screen.entries.find((e) => e.key === candidate.slot);
      if (found === undefined || screen.entries.length !== 1) {
        throw new Error(`calc.itemPower answered no single result for slot ${candidate.slot}`);
      }
      entry = found;
      baseStats = screen.baseStats;
    } catch (cause) {
      entry = {
        key: candidate.slot,
        ok: false,
        error: {
          kind: "item_power_failed",
          detail: cause instanceof Error ? cause.message : String(cause),
        },
      };
    }
    if (!entry.ok) {
      failedScreens.push({ candidate, entry });
      continue;
    }
    const gain = weightedGain(weights, baseStats, entry.deltas);
    // Same groups as the final list: an upgrade with a gain per cost, an upgrade, the rest.
    if (!("value" in gain)) {
      screened.push({ candidate, entry, group: 0, score: Number.NEGATIVE_INFINITY });
    } else if (gain.value <= 0) {
      screened.push({ candidate, entry, group: 1, score: gain.value });
    } else if (hasRatio(candidate) && candidate.price.status === "ok") {
      screened.push({
        candidate,
        entry,
        group: 3,
        score: gain.value / candidate.price.value.amount,
      });
    } else {
      screened.push({ candidate, entry, group: 2, score: gain.value });
    }
  }
  screened.sort((a, b) => b.group - a.group || b.score - a.score);
  // Candidates with dependent slots are always measured; the screen fills the remaining places.
  const places = Math.max(0, config.maxEntries - together.length);
  const chosen = screened.slice(0, places);
  const notMeasured = screened.length - chosen.length;

  // 2. Measure with full calculations, which the guide can cite.
  const formulaVersion = `${NEXT_UPGRADES_VERSION}:${weightsKey(weights)}`;
  const entries: NextUpgrade[] = [];
  for (const candidate of together) {
    entries.push(
      await measured(input, config, tier, candidate, metrics, weights, formulaVersion, []),
    );
  }
  for (const { candidate, entry } of chosen) {
    const unsupportedLines = entry.ok ? [...entry.unsupportedLines] : [];
    entries.push(
      await measured(
        input,
        config,
        tier,
        candidate,
        metrics,
        weights,
        formulaVersion,
        unsupportedLines,
      ),
    );
  }
  // A failed screen keeps the candidate from the full measurement; it is listed as failed.
  for (const { candidate, entry } of failedScreens) {
    const error = {
      code: entry.error.kind,
      message: `Path of Building could not value this item in ${candidate.slot}${entry.error.detail === undefined ? "" : `: ${entry.error.detail}`}`,
    };
    entries.push({
      slot: candidate.slot,
      candidate: { kind: "item", item: candidate.item, fromTier: candidate.fromTier, with: [] },
      deltas: { status: "failed", error },
      unsupportedLines: [],
      gain: { status: "failed", error },
      notAnUpgrade: false,
      price: candidate.price,
      gainPerCost: { status: "failed", error },
    });
  }
  entries.push(...listed);

  // Array.prototype.sort is stable: entries of equal value keep their slot order.
  entries.sort((a, b) => groupOf(b) - groupOf(a) || sortValueOf(b) - sortValueOf(a));
  return {
    status: "ok",
    calcProfile: input.profile,
    metrics,
    entries,
    ...(notMeasured > 0 ? { notMeasured } : {}),
  };
}

async function measured(
  input: NextUpgradesInput,
  config: NextConfig,
  tier: MeasuredTier,
  candidate: Candidate,
  metrics: readonly string[],
  weights: Record<string, number>,
  formulaVersion: string,
  unsupportedLines: string[],
): Promise<NextUpgrade> {
  const head = {
    slot: candidate.slot,
    candidate: {
      kind: "item" as const,
      item: candidate.item,
      fromTier: candidate.fromTier,
      with: candidate.with,
    },
    unsupportedLines,
    price: candidate.price,
    notAnUpgrade: false,
  };
  const fail = (code: string, message: string): NextUpgrade => {
    const error = { code, message };
    return {
      ...head,
      deltas: { status: "failed", error },
      gain: { status: "failed", error },
      gainPerCost: { status: "failed", error },
    };
  };
  // The candidate's slot and its dependent slots change together; nothing else does.
  const changes = [{ slot: candidate.slot, item: candidate.item }, ...candidate.with];
  const touched = new Set(changes.map((c) => c.slot));
  const state: BuildState = {
    ...tier.state,
    items: [
      ...tier.state.items.filter((i) => !touched.has(i.slot)),
      ...changes.flatMap((c) => (c.item === undefined ? [] : [{ slot: c.slot, item: c.item }])),
    ],
  };
  let after: Measurement;
  try {
    after = await input.measure(state);
  } catch (cause) {
    return fail("calc_failed", cause instanceof Error ? cause.message : String(cause));
  }
  const before = tier.measured;
  const deltas: Record<string, number> = {};
  for (const m of metrics) {
    const a = after.stats[m];
    const b = before.stats[m];
    if (a === undefined || b === undefined) {
      return fail("metric_missing", `${m} is missing in the calculation`);
    }
    deltas[m] = a - b;
  }
  const pobInputs = [before.source, after.source];
  const gain = weightedGain(weights, before.stats, deltas);
  const price = candidate.price;
  const base = {
    ...head,
    deltas: {
      status: "ok" as const,
      value: deltas,
      source: {
        kind: "derived" as const,
        formula: UPGRADE_DELTA_FORMULA,
        formulaVersion: NEXT_UPGRADES_VERSION,
        inputs: pobInputs,
      },
    },
  };
  if (!("value" in gain)) {
    const reason = `The weighted gain is incomplete: ${gain.reason}.`;
    return {
      ...base,
      gain: { status: "uncalibrated", reason },
      gainPerCost: { status: "uncalibrated", reason },
    };
  }
  const measuredGain: NextUpgrade["gain"] = {
    status: "ok",
    value: gain.value,
    source: { kind: "derived", formula: UPGRADE_GAIN_FORMULA, formulaVersion, inputs: pobInputs },
  };
  if (gain.value <= 0) {
    return {
      ...base,
      gain: measuredGain,
      notAnUpgrade: true,
      gainPerCost: {
        status: "uncalibrated",
        reason: "The item does not improve this tier's weighted gain, so it has no gain per cost.",
      },
    };
  }
  let gainPerCost: NextUpgrade["gainPerCost"];
  const objection = priceObjection(price, config);
  if (price.status === "failed") {
    gainPerCost = { status: "failed", error: price.error };
  } else if (price.status === "uncalibrated") {
    gainPerCost = {
      status: "uncalibrated",
      reason: `The gain per cost needs a price: ${price.reason}`,
    };
  } else if (objection !== undefined) {
    gainPerCost = { status: "uncalibrated", reason: objection };
  } else {
    gainPerCost = {
      status: "ok",
      value: gain.value / price.value.amount,
      source: {
        kind: "derived",
        formula: UPGRADE_GAIN_PER_COST_FORMULA,
        formulaVersion,
        inputs: [
          ...pobInputs,
          ...(price.source.kind === "market" ? [price.source] : price.source.inputs),
        ],
      },
    };
  }
  return { ...base, gain: measuredGain, gainPerCost };
}
