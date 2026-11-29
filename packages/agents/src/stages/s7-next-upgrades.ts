import type { BuildState, ItemSpec, NextUpgrade, NextUpgrades } from "@astrolabe/contracts/build";
import type { CalcProfileId, PrimarySource } from "@astrolabe/contracts/common";
import type { ItemPowerPort, ItemPowerScreenEntry } from "../ports.js";
import type { GearChoice, S7Config } from "./s7-gear.js";

/*
 * "What to improve next" per gear tier (F-04, S7). Candidates are the items the next higher tier
 * of the same plan wears, slot by slot, so nothing here is invented: every id was checked against
 * the catalog when S7 accepted that tier. `calc.itemPower` screens them cheaply; the best
 * `maxEntries` are then measured with full PoB calculations, whose calcIds the guide can cite.
 * Every number is a PoB output, a market price, or derived from them.
 */

type PobSource = Extract<PrimarySource, { kind: "pob" }>;
type MeasuredPrice = NextUpgrade["price"];
type Acquisition = GearChoice["slots"][number]["acquisition"];

export const UPGRADE_DELTA_FORMULA = "gear.upgrade-delta";
export const UPGRADE_GAIN_FORMULA = "gear.upgrade-gain";
export const UPGRADE_GAIN_PER_COST_FORMULA = "gear.upgrade-gain-per-cost";
/** Bump when the arithmetic of a formula above changes. */
export const NEXT_UPGRADES_VERSION = "1";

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
    if (b === undefined || d === undefined)
      return { reason: `${stat} is missing in the calculation` };
    if (b === 0)
      return { reason: `${stat} is zero in this tier, so the relative gain is undefined` };
    gain += (weight * d) / Math.abs(b);
  }
  return { value: gain };
}

interface Candidate {
  slot: string;
  item: ItemSpec;
  acquisition: Acquisition;
  fromTier: string;
  price: MeasuredPrice;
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
  if (input.config === undefined) {
    return unavailable(
      "The list is not configured (no s7.nextUpgrades block in config/agents/stages.json).",
    );
  }
  const weights = input.config.tiers[tier.id]?.weights;
  if (weights === undefined) {
    return unavailable(
      `config/agents/stages.json names no weights for tier ${tier.id} in s7.nextUpgrades.`,
    );
  }
  if (input.itemPower === undefined) {
    return unavailable(
      "The engine in use cannot value single items (calc.itemPower is not available).",
    );
  }
  const metrics = Object.keys(weights);
  const candidates: Candidate[] = next.choice.slots.flatMap((s) => {
    const current = tier.choice.slots.find((c) => c.slot === s.slot);
    if (current !== undefined && canonical(current.target) === canonical(s.target)) return [];
    return [
      {
        slot: s.slot,
        item: s.target,
        acquisition: s.acquisition,
        fromTier: next.id,
        price: input.priceOf(s.target, s.acquisition),
      },
    ];
  });
  if (candidates.length === 0) {
    return unavailable(`The ${next.id} tier wears the same items as this tier in every slot.`);
  }

  // 1. Screen with calc.itemPower, one request per slot.
  const screened: { candidate: Candidate; entry: ItemPowerScreenEntry; score?: number }[] = [];
  for (const candidate of candidates) {
    let entry: ItemPowerScreenEntry;
    let baseStats: Record<string, number> = {};
    try {
      const screen = await input.itemPower.screen({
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
      screened.push({ candidate, entry });
      continue;
    }
    const gain = weightedGain(weights, baseStats, entry.deltas);
    if (!("value" in gain)) {
      screened.push({ candidate, entry });
      continue;
    }
    const price = candidate.price;
    // Same order as the final list: a gain per cost ranks above a bare gain.
    screened.push({
      candidate,
      entry,
      score:
        price.status === "ok" && price.value.amount > 0
          ? gain.value / price.value.amount
          : gain.value,
    });
  }

  const hasRatio = (c: Candidate): boolean => c.price.status === "ok" && c.price.value.amount > 0;
  const rankable = screened
    .filter((s) => s.entry.ok)
    .sort((a, b) => {
      const ra = hasRatio(a.candidate) ? 1 : 0;
      const rb = hasRatio(b.candidate) ? 1 : 0;
      if (ra !== rb) return rb - ra;
      return (b.score ?? Number.NEGATIVE_INFINITY) - (a.score ?? Number.NEGATIVE_INFINITY);
    })
    .slice(0, input.config.maxEntries);

  // 2. Measure the chosen candidates with full calculations, which the guide can cite.
  const formulaVersion = `${NEXT_UPGRADES_VERSION}:${weightsKey(weights)}`;
  const entries: NextUpgrade[] = [];
  for (const { candidate, entry } of rankable) {
    const unsupportedLines = entry.ok ? [...entry.unsupportedLines] : [];
    entries.push(
      await measured(input, tier, candidate, metrics, weights, formulaVersion, unsupportedLines),
    );
  }
  for (const { candidate, entry } of screened) {
    if (entry.ok) continue;
    const error = {
      code: entry.error.kind,
      message: `Path of Building could not value this item in ${candidate.slot}${entry.error.detail === undefined ? "" : `: ${entry.error.detail}`}`,
    };
    entries.push({
      slot: candidate.slot,
      candidate: { kind: "item", item: candidate.item, fromTier: candidate.fromTier },
      deltas: { status: "failed", error },
      unsupportedLines: [],
      gain: { status: "failed", error },
      price: candidate.price,
      gainPerCost: { status: "failed", error },
    });
  }

  const group = (u: NextUpgrade): number =>
    u.gainPerCost.status === "ok" ? 2 : u.gain.status === "ok" ? 1 : 0;
  const sortValue = (u: NextUpgrade): number =>
    u.gainPerCost.status === "ok"
      ? u.gainPerCost.value
      : u.gain.status === "ok"
        ? u.gain.value
        : Number.NEGATIVE_INFINITY;
  // Array.prototype.sort is stable: failures keep their slot order at the end.
  entries.sort((a, b) => group(b) - group(a) || sortValue(b) - sortValue(a));
  return { status: "ok", calcProfile: input.profile, metrics, entries };
}

async function measured(
  input: NextUpgradesInput,
  tier: MeasuredTier,
  candidate: Candidate,
  metrics: readonly string[],
  weights: Record<string, number>,
  formulaVersion: string,
  unsupportedLines: string[],
): Promise<NextUpgrade> {
  const head = {
    slot: candidate.slot,
    candidate: { kind: "item" as const, item: candidate.item, fromTier: candidate.fromTier },
    unsupportedLines,
    price: candidate.price,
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
  const state: BuildState = {
    ...tier.state,
    items: [
      ...tier.state.items.filter((i) => i.slot !== candidate.slot),
      { slot: candidate.slot, item: candidate.item },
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
  let gainPerCost: NextUpgrade["gainPerCost"];
  if (price.status === "failed") {
    gainPerCost = { status: "failed", error: price.error };
  } else if (price.status === "uncalibrated") {
    gainPerCost = {
      status: "uncalibrated",
      reason: `The gain per cost needs a price: ${price.reason}`,
    };
  } else if (price.value.amount <= 0) {
    gainPerCost = {
      status: "uncalibrated",
      reason: "The item has no positive price to divide by.",
    };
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
