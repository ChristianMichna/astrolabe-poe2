import {
  measureItemPower,
  type CalcRequester,
  type ItemTextRenderer,
} from "@astrolabe/calc-client";
import type {
  BuildHandle,
  CalcResult,
  PobUpgradeView,
  ReviewGuard,
  ReviewMeasurement,
  ReviewNotChecked,
  ReviewNotCheckedCode,
  ReviewPathStep,
  ReviewPhase,
  ReviewUpgrade,
} from "@astrolabe/contracts/calc";
import type { BaseItem, ItemSlot, UniqueItem } from "@astrolabe/contracts/catalog";
import type { PrimarySource, UniqueItemId } from "@astrolabe/contracts/common";
import { MAX_PRICE_ITEMS } from "@astrolabe/contracts/economy";
import { ForgeError } from "../engine/errors.js";
import { equippedClasses, filledSlots } from "./equipped.js";
import type { CatalogPort } from "../ports/catalog.js";
import type { EconomyPort } from "../tools/craft-economy.js";
import type { UpgradeReviewConfig } from "./upgrade-config.js";
import type { Logger } from "../logger.js";

/*
 * Upgrade paths of a pasted build (F-18). Candidates are the release's unique items that fit one
 * of its gear slots and have a market price, so nothing is invented. Each is valued in its slot
 * with `calc.itemPower` against the build (a quick screen whose numbers are never shown); the
 * best are calculated in full, and the path puts them in one after the other, calculating the
 * build after every step. Every number is a PoB output, a market price, or derived from them;
 * a candidate that could not be checked is counted with its reason.
 */

export const REVIEW_DELTA_FORMULA = "review.upgrade-delta";
export const REVIEW_GAIN_FORMULA = "review.upgrade-gain";
export const REVIEW_GAIN_PER_COST_FORMULA = "review.upgrade-gain-per-cost";
export const REVIEW_PRICE_SUM_FORMULA = "review.price-sum";
/** Bump when the arithmetic of a formula above changes. */
export const REVIEW_FORMULA_VERSION = "1";

/** Most example names one not-checked group carries (contract limit). */
const MAX_EXAMPLES = 5;
const CONFIDENCE_RANK = { low: 0, medium: 1, high: 2 } as const;

type PobSource = Extract<PrimarySource, { kind: "pob" }>;
type MarketSource = Extract<PrimarySource, { kind: "market" }>;
type MeasuredPrice = ReviewUpgrade["price"];
type OkPrice = Extract<MeasuredPrice, { status: "ok" }>;

/** Progress report and cancel of one review run. */
export interface ReviewRun {
  /** Called between PoB requests: the phase and how many of its steps are done. */
  onProgress?: (phase: ReviewPhase, done: number, total: number) => void;
  /** Aborting it stops the review before its next PoB request (throws the signal's reason). */
  signal?: AbortSignal;
}

export interface UpgradeReviewDeps {
  /** The calc service (the PoB pool). */
  calc: CalcRequester;
  catalog: CatalogPort;
  /** Item specs as PoB item text (catalog data only). */
  renderItem: ItemTextRenderer;
  /** `economy.price`; absent without an economy service, then nothing is priced. */
  price: EconomyPort | undefined;
  config: UpgradeReviewConfig;
  /** Where causes go that the view only counts (a renderer error, a failed handle release). */
  logger: Logger;
}

interface Candidate {
  uniqueId: UniqueItemId;
  name: string;
  slot: string;
  /** The variant measured (its label), when the unique has variants. */
  variant?: string;
  /** The base's item class (to match the kind of weapon the build uses). */
  itemClass: string;
  price: OkPrice;
  itemText: string;
}

interface Screened {
  candidate: Candidate;
  /** The item as PoB put it into the slot (PoB's own item text). */
  itemText: string;
  unsupportedLines: string[];
  group: number;
  score: number;
}

/** Not-checked candidates grouped by reason, with a few names each. */
class Tally {
  private readonly groups = new Map<
    string,
    { code: ReviewNotCheckedCode; count: number; examples: ReviewNotChecked["examples"] }
  >();

  add(
    code: ReviewNotCheckedCode,
    reason: string,
    example: { uniqueId: UniqueItemId; name: string; slot?: string },
  ): void {
    const key = `${code}\n${reason}`;
    const group = this.groups.get(key) ?? { code, count: 0, examples: [] };
    group.count += 1;
    if (group.examples.length < MAX_EXAMPLES) group.examples.push(example);
    this.groups.set(key, group);
  }

  list(): ReviewNotChecked[] {
    return [...this.groups].map(([key, g]) => ({
      code: g.code,
      reason: key.slice(key.indexOf("\n") + 1),
      count: g.count,
      examples: g.examples,
    }));
  }
}

export const pobSource = (r: CalcResult): PobSource => ({
  kind: "pob",
  pobVersion: r.pobVersion,
  dataReleaseId: r.dataReleaseId,
  calcProfile: r.calcProfile,
  calcId: r.calcId,
});

export const measurementOf = (r: CalcResult, metrics: readonly string[]): ReviewMeasurement => ({
  stats: Object.fromEntries(
    metrics.flatMap((m) => (r.stats[m] === undefined ? [] : [[m, r.stats[m]]])),
  ),
  source: pobSource(r),
});

/** An error's text for the view; never empty (the contract needs a message). */
export const messageOf = (error: unknown): string => {
  const text = error instanceof Error ? error.message : String(error);
  return text.trim() === "" ? "Path of Building gave no reason." : text;
};

/** Whether a guard stat's value is a weakness; an unreported value is none (and not 0). */
function weak(guard: ReviewGuard, value: number | undefined): boolean {
  if (value === undefined) return false;
  return guard.when === "above-zero" ? value > 0 : value < 0;
}

/** Weighted relative gain; a missing or zero base output leaves it undefined, with the reason. */
export function weightedGain(
  weights: Readonly<Record<string, number>>,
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
      return { reason: `${stat} is zero for this build, so a relative gain is undefined` };
    gain += (weight * d) / Math.abs(b);
  }
  return { value: gain };
}

/** Why a price may not divide a gain (configured minimum price or confidence), if it may not. */
function priceObjection(price: OkPrice, config: UpgradeReviewConfig): string | undefined {
  if (price.value.amount <= 0) return "The item has no positive price to divide by.";
  if (config.minPriceAmount !== undefined && price.value.amount < config.minPriceAmount) {
    return "The price is below the configured minimum, so a gain per cost would be distorted.";
  }
  if (config.minConfidence !== undefined) {
    const markets: MarketSource[] =
      price.source.kind === "market"
        ? [price.source]
        : price.source.inputs.filter((i): i is MarketSource => i.kind === "market");
    const min = CONFIDENCE_RANK[config.minConfidence];
    if (markets.some((m) => CONFIDENCE_RANK[m.confidence] < min)) {
      return `The market price has a confidence below ${config.minConfidence}, so a gain per cost would not be reliable.`;
    }
  }
  return undefined;
}

/** The sum of the prices of several items (derived), or why there is none; never partial. */
export function summedPrice(prices: readonly OkPrice[]): MeasuredPrice {
  const [first] = prices;
  if (first === undefined) return { status: "uncalibrated", reason: "Nothing is bought." };
  if (prices.length === 1) return first;
  const currency = first.value.currencyItemId;
  if (prices.some((p) => p.value.currencyItemId !== currency)) {
    return {
      status: "uncalibrated",
      reason: "The items are priced in different currencies, so their sum is not calibrated.",
    };
  }
  return {
    status: "ok",
    value: { amount: prices.reduce((sum, p) => sum + p.value.amount, 0), currencyItemId: currency },
    source: {
      kind: "derived",
      formula: REVIEW_PRICE_SUM_FORMULA,
      formulaVersion: REVIEW_FORMULA_VERSION,
      inputs: prices.flatMap((p) => (p.source.kind === "market" ? [p.source] : p.source.inputs)),
    },
  };
}

export interface Effect {
  gain: { value: number } | { reason: string };
  fixes: string[];
  opens: string[];
}

export function effectOf(
  config: UpgradeReviewConfig,
  guards: readonly ReviewGuard[],
  base: Readonly<Record<string, number>>,
  deltas: Readonly<Record<string, number>>,
): Effect {
  const fixes: string[] = [];
  const opens: string[] = [];
  for (const g of guards) {
    const before = base[g.stat];
    const d = deltas[g.stat];
    if (before === undefined || d === undefined) continue;
    const after = before + d;
    if (weak(g, before) && !weak(g, after)) fixes.push(g.stat);
    if (!weak(g, before) && weak(g, after)) opens.push(g.stat);
  }
  return { gain: weightedGain(config.weights, base, deltas), fixes, opens };
}

/**
 * Order group (as `PobUpgradeView.upgrades`): 5 clean upgrade with a gain per cost, 4 clean
 * upgrade, 3 only fixes a weakness, 2 upgrade that opens a weakness, 1 no upgrade, 0 not measured.
 */
function groupOf(effect: Effect, hasRatio: boolean): number {
  const positive = "value" in effect.gain && effect.gain.value > 0;
  const clean = effect.opens.length === 0;
  if (positive && clean) return hasRatio ? 5 : 4;
  if (effect.fixes.length > 0 && clean) return 3;
  if (positive) return 2;
  return "value" in effect.gain ? 1 : 0;
}

function sortValueOf(u: ReviewUpgrade): number {
  if (u.gainPerCost.status === "ok") return u.gainPerCost.value;
  if (u.gain.status === "ok") return u.gain.value;
  return Number.NEGATIVE_INFINITY;
}

/** Which gear slots of the release a base item goes into (PoB's slot rules from the release). */
export function slotsFor(base: BaseItem, slots: readonly ItemSlot[]): ItemSlot[] {
  return slots.filter(
    (s) => s.itemClasses.includes(base.itemClass) || (s.partialBases?.includes(base.id) ?? false),
  );
}

/** Market prices of the uniques, or why there are none. */
async function priceUniques(
  deps: UpgradeReviewDeps,
  ids: readonly UniqueItemId[],
): Promise<{ market: PobUpgradeView["market"]; prices: Map<string, MeasuredPrice> }> {
  const prices = new Map<string, MeasuredPrice>();
  if (deps.price === undefined) {
    return {
      market: { status: "unavailable", reason: "No economy service is configured." },
      prices,
    };
  }
  let head: Awaited<ReturnType<EconomyPort>> | undefined;
  let stale: Awaited<ReturnType<EconomyPort>> | undefined;
  try {
    for (let at = 0; at < ids.length; at += MAX_PRICE_ITEMS) {
      const chunk = ids.slice(at, at + MAX_PRICE_ITEMS);
      const answer = await deps.price({
        items: chunk.map((id) => ({ kind: "uniqueItem" as const, id })),
        ...(head === undefined
          ? {}
          : { league: head.league, inCurrencyItemId: head.inCurrencyItemId }),
      });
      head ??= answer;
      if (answer.freshness === "stale") stale ??= answer;
      for (const p of answer.prices) prices.set(p.item.id, p.price);
    }
  } catch (error) {
    return {
      market: { status: "unavailable", reason: `Prices could not be fetched: ${messageOf(error)}` },
      prices: new Map(),
    };
  }
  if (head === undefined) {
    return { market: { status: "unavailable", reason: "No unique item to price." }, prices };
  }
  const currency = deps.catalog.get({ kind: "baseItem", id: head.inCurrencyItemId });
  const shown = stale ?? head;
  return {
    market: {
      status: "ok",
      league: head.league,
      inCurrencyItemId: head.inCurrencyItemId,
      currencyName: currency?.name ?? head.inCurrencyItemId,
      fetchedAt: shown.fetchedAt,
      freshness: shown.freshness,
      ...(shown.refreshError === undefined ? {} : { refreshError: shown.refreshError }),
    },
    prices,
  };
}

/** The review's candidates: priced uniques that fit a slot; the rest is counted with why. */
function candidatesOf(
  deps: UpgradeReviewDeps,
  slots: readonly ItemSlot[],
  prices: ReadonlyMap<string, MeasuredPrice>,
  marketOk: boolean,
  tally: Tally,
): Candidate[] {
  const candidates: Candidate[] = [];
  for (const entry of deps.catalog.list("uniqueItem")) {
    const unique = entry.entity as UniqueItem;
    const base = deps.catalog.get({ kind: "baseItem", id: unique.baseItemId })?.entity as
      BaseItem | undefined;
    if (base === undefined) {
      tally.add("base-missing", "Its base item is missing in the game data.", {
        uniqueId: unique.id,
        name: unique.name,
      });
      continue;
    }
    const fits = slotsFor(base, slots);
    if (fits.length === 0) {
      tally.add("no-gear-slot", "It goes into no gear slot (jewels and the like).", {
        uniqueId: unique.id,
        name: unique.name,
      });
      continue;
    }
    // A unique with variants is measured as the current one; the market prices that one.
    const variantId =
      unique.variants.length === 0
        ? undefined
        : unique.variants.find((v) => v.name === deps.config.currentVariantName)?.id;
    if (unique.variants.length > 0 && variantId === undefined) {
      tally.add(
        "variant-unclear",
        "It has variants, and the market price does not say which one.",
        { uniqueId: unique.id, name: unique.name },
      );
      continue;
    }
    const price = prices.get(unique.id);
    if (!marketOk) {
      tally.add("no-market", "No market prices are available.", {
        uniqueId: unique.id,
        name: unique.name,
      });
      continue;
    }
    if (price === undefined || price.status === "uncalibrated") {
      tally.add("no-price", "It has no market price.", { uniqueId: unique.id, name: unique.name });
      continue;
    }
    if (price.status === "failed") {
      tally.add("price-failed", "Its price could not be fetched.", {
        uniqueId: unique.id,
        name: unique.name,
      });
      continue;
    }
    let itemText: string;
    try {
      itemText = deps.renderItem(
        { kind: "unique", uniqueId: unique.id, ...(variantId === undefined ? {} : { variantId }) },
        fits[0]?.id ?? "",
      );
    } catch (error) {
      // The renderer names the missing piece of data; the player only needs the group.
      deps.logger.warn("upgrade review: unique not renderable", {
        uniqueId: unique.id,
        cause: messageOf(error),
      });
      tally.add("not-renderable", "It cannot be written as a Path of Building item.", {
        uniqueId: unique.id,
        name: unique.name,
      });
      continue;
    }
    for (const slot of fits) {
      candidates.push({
        uniqueId: unique.id,
        name: unique.name,
        slot: slot.id,
        itemClass: base.itemClass,
        ...(variantId === undefined
          ? {}
          : { variant: deps.config.currentVariantName ?? variantId }),
        price,
        itemText,
      });
    }
  }
  return candidates;
}

/**
 * The candidates worth screening for this build: in a weapon slot only the kind of weapon the build
 * holds there (another kind changes what its skills can use), nothing for an empty weapon slot,
 * and at most `maxCandidates`. Everything left out is counted with why.
 */
function forTheBuild(
  candidates: readonly Candidate[],
  slots: readonly ItemSlot[],
  xml: string,
  catalog: CatalogPort,
  config: UpgradeReviewConfig,
  tally: Tally,
): Candidate[] {
  const classes = equippedClasses(xml, catalog);
  const filled = filledSlots(xml);
  const weaponSlots = new Set(slots.filter((s) => s.weaponSet === 1).map((s) => s.id));
  const kept: Candidate[] = [];
  for (const c of candidates) {
    if (weaponSlots.has(c.slot)) {
      if (!filled.has(c.slot)) {
        tally.add(
          "empty-weapon-slot",
          `The build holds nothing in ${c.slot}, so items for it are not checked.`,
          { uniqueId: c.uniqueId, name: c.name, slot: c.slot },
        );
        continue;
      }
      // A weapon PoB's text does not let us classify is screened against every kind.
      const held = classes.get(c.slot);
      if (held !== undefined && held !== c.itemClass) {
        tally.add(
          "other-weapon-kind",
          `It is another kind of item than the build holds in ${c.slot}.`,
          { uniqueId: c.uniqueId, name: c.name, slot: c.slot },
        );
        continue;
      }
    }
    kept.push(c);
  }
  for (const c of kept.slice(config.maxCandidates)) {
    tally.add("screen-limit", "The screen's limit was reached before it.", {
      uniqueId: c.uniqueId,
      name: c.name,
      slot: c.slot,
    });
  }
  return kept.slice(0, config.maxCandidates);
}

/**
 * The screened entries to measure in full: the best of every slot first, then the second best of
 * every slot, and so on, so the path can draw on several slots instead of one slot's variants.
 */
function spreadOverSlots(
  screened: readonly Screened[],
  max: number,
): { chosen: Screened[]; rest: Screened[] } {
  const bySlot = new Map<string, Screened[]>();
  const sorted = [...screened].sort((a, b) => b.group - a.group || b.score - a.score);
  for (const s of sorted)
    bySlot.set(s.candidate.slot, [...(bySlot.get(s.candidate.slot) ?? []), s]);
  const chosen: Screened[] = [];
  for (let rank = 0; chosen.length < max; rank += 1) {
    const round = [...bySlot.values()].flatMap((list) => {
      const at = list[rank];
      return at === undefined ? [] : [at];
    });
    if (round.length === 0) break;
    round.sort((a, b) => b.group - a.group || b.score - a.score);
    chosen.push(...round.slice(0, max - chosen.length));
  }
  const taken = new Set(chosen);
  return { chosen, rest: sorted.filter((s) => !taken.has(s)) };
}

/** PoB's reason a candidate failed in the screen, as the player reads it. */
function screenFailure(kind: string): string {
  switch (kind) {
    case "invalid_params":
      return "Path of Building could not put it into the slot.";
    case "calc_failed":
      return "Path of Building could not calculate the build with it.";
    default:
      return `Path of Building could not value it (${kind}).`;
  }
}

/**
 * The upgrade paths of a pasted Path of Building code. A code PoB cannot load throws the
 * engine's error (`build_load_failed`); a build without the weighted outputs throws
 * `calc_unavailable`; everything about a single candidate stays in the view.
 */
export async function reviewUpgrades(
  deps: UpgradeReviewDeps,
  code: string,
  run: ReviewRun = {},
): Promise<PobUpgradeView> {
  const { calc, catalog, config } = deps;
  const progress = (phase: ReviewPhase, done: number, total: number): void => {
    // Between two PoB requests: a cancelled review stops here, not in the middle of one.
    run.signal?.throwIfAborted();
    run.onProgress?.(phase, done, total);
  };
  const slots = [...(catalog.release?.itemSlots?.slots ?? [])]
    .filter((s) => (s.weaponSet ?? 0) < 2 && s.optional !== true)
    .sort((a, b) => a.order - b.order);
  if (slots.length === 0) {
    throw new ForgeError(
      "calc_unavailable",
      `Data release ${catalog.dataReleaseId} has no gear slots, so no item can be checked.`,
    );
  }
  const tally = new Tally();
  progress("prices", 0, 1);
  const uniqueIds = catalog.list("uniqueItem").map((e) => (e.entity as UniqueItem).id);
  const { market, prices } = await priceUniques(deps, uniqueIds);
  const priced = candidatesOf(deps, slots, prices, market.status === "ok", tally);

  const profile = config.calcProfile;
  // A handle that cannot be released is PoB's to clean up (a worker restart drops it); it must
  // not replace the review's result or its real error.
  const release = async (handle: BuildHandle): Promise<void> => {
    try {
      await calc.request("build.release", { handle });
    } catch (error) {
      deps.logger.warn("upgrade review: build handle not released", {
        handle,
        cause: messageOf(error),
      });
    }
  };
  run.signal?.throwIfAborted();
  const loaded = await calc.request("build.load", { format: "code", payload: code });
  try {
    const base = await calc.request("calc.stats", { handle: loaded.handle, profile });
    const missing = Object.keys(config.weights).filter((m) => base.stats[m] === undefined);
    if (missing.length > 0) {
      throw new ForgeError(
        "calc_unavailable",
        `Path of Building did not report ${missing.join(", ")} for this build, so upgrades cannot be weighed.`,
      );
    }
    // Gains are relative to the build: an output at zero gives none, for every item.
    const zero = Object.keys(config.weights).filter((m) => base.stats[m] === 0);
    if (zero.length > 0) {
      throw new ForgeError(
        "calc_unavailable",
        `Path of Building calculates ${zero.join(", ")} as zero for this build, so upgrades cannot be weighed against it.`,
      );
    }
    const candidates = forTheBuild(
      priced,
      slots,
      (await calc.request("build.export", { handle: loaded.handle, format: "xml" })).payload,
      catalog,
      config,
      tally,
    );
    const guards = config.guards.filter((g) => base.stats[g.stat] !== undefined);
    const metrics = [...new Set([...Object.keys(config.weights), ...guards.map((g) => g.stat)])];
    const hasRatio = (c: Candidate) => priceObjection(c.price, config) === undefined;

    // 1. Screen: every candidate in its slot with calc.itemPower (numbers never shown).
    const screened: Screened[] = [];
    let valued = 0;
    // Chunks of `screenChunk` candidates, so the progress moves and a cancel takes effect soon.
    const chunks = slots.flatMap((slot) => {
      const inSlot = candidates.filter((c) => c.slot === slot.id);
      const out: { slot: ItemSlot; inSlot: Candidate[] }[] = [];
      for (let at = 0; at < inSlot.length; at += config.screenChunk) {
        out.push({ slot, inSlot: inSlot.slice(at, at + config.screenChunk) });
      }
      return out;
    });
    let screenedSoFar = 0;
    for (const { slot, inSlot } of chunks) {
      progress("screen", screenedSoFar, candidates.length);
      screenedSoFar += inSlot.length;
      let report: Awaited<ReturnType<typeof measureItemPower>>;
      try {
        report = await measureItemPower(calc, {
          handle: loaded.handle,
          profile,
          metrics,
          slot: slot.id,
          candidates: inSlot.map((c) => ({ key: c.uniqueId, kind: "item", itemText: c.itemText })),
        });
      } catch (error) {
        const reason = `Path of Building could not value items in ${slot.id}: ${messageOf(error)}`;
        for (const c of inSlot)
          tally.add("screen-failed", reason, { uniqueId: c.uniqueId, name: c.name, slot: c.slot });
        continue;
      }
      report.entries.forEach((entry, i) => {
        const candidate = inSlot[i];
        if (candidate === undefined) return;
        if (!entry.ok) {
          tally.add("screen-failed", screenFailure(entry.error.kind), {
            uniqueId: candidate.uniqueId,
            name: candidate.name,
            slot: slot.id,
          });
          return;
        }
        valued += 1;
        const effect = effectOf(config, guards, report.base.stats, entry.deltas);
        const group = groupOf(effect, hasRatio(candidate));
        if (group < 2) return; // valued and found no better: checked, not listed
        const gain = "value" in effect.gain ? effect.gain.value : Number.NEGATIVE_INFINITY;
        screened.push({
          candidate,
          itemText: entry.itemText,
          unsupportedLines: [...entry.unsupportedLines],
          group,
          score: group === 5 ? gain / candidate.price.value.amount : gain,
        });
      });
    }
    const { chosen, rest } = spreadOverSlots(screened, config.maxMeasured);
    for (const s of rest) {
      tally.add(
        "ranked-below",
        "It improves the build in the quick screen, but ranks below the items measured in full.",
        { uniqueId: s.candidate.uniqueId, name: s.candidate.name, slot: s.candidate.slot },
      );
    }

    // 2. Full calculations of the best, which the page can cite.
    const measureWith = async (
      handle: BuildHandle,
      slot: string,
      itemText: string,
    ): Promise<{ handle: BuildHandle; result: CalcResult }> => {
      const patched = await calc.request("build.applyPatch", {
        handle,
        ops: [{ op: "setItem", slot, itemText }],
      });
      try {
        if (patched.warnings.length > 0) {
          throw new Error(
            `Path of Building did not apply the item as given: ${patched.warnings.join("; ")}`,
          );
        }
        const result = await calc.request("calc.stats", { handle: patched.handle, profile });
        return { handle: patched.handle, result };
      } catch (error) {
        await release(patched.handle);
        throw error;
      }
    };

    const upgrades: { entry: ReviewUpgrade; itemText: string; group: number }[] = [];
    for (const [i, s] of chosen.entries()) {
      progress("measure", i, chosen.length);
      upgrades.push(
        await measuredUpgrade(
          s,
          measureWith,
          release,
          loaded.handle,
          base,
          metrics,
          guards,
          config,
        ),
      );
    }
    upgrades.sort((a, b) => b.group - a.group || sortValueOf(b.entry) - sortValueOf(a.entry));

    // 3. The path: priced items that open no weakness, one per slot, put in one after the other.
    const path = await pathOf(
      (done, total) => progress("path", done, total),
      upgrades,
      measureWith,
      release,
      loaded.handle,
      base,
      metrics,
      guards,
      config,
    );

    return {
      pobVersion: base.pobVersion,
      dataReleaseId: base.dataReleaseId,
      calcProfile: profile,
      weights: config.weights,
      guards,
      base: measurementOf(base, metrics),
      market,
      upgrades: upgrades.map((u) => u.entry),
      screened: { candidates: valued, measured: chosen.length },
      notChecked: tally.list(),
      path,
    };
  } finally {
    await release(loaded.handle);
  }
}

type MeasureWith = (
  handle: BuildHandle,
  slot: string,
  itemText: string,
) => Promise<{ handle: BuildHandle; result: CalcResult }>;

async function measuredUpgrade(
  s: Screened,
  measureWith: MeasureWith,
  release: (handle: BuildHandle) => Promise<void>,
  handle: BuildHandle,
  base: CalcResult,
  metrics: readonly string[],
  guards: readonly ReviewGuard[],
  config: UpgradeReviewConfig,
): Promise<{ entry: ReviewUpgrade; itemText: string; group: number }> {
  const { candidate } = s;
  const head = {
    slot: candidate.slot,
    uniqueId: candidate.uniqueId,
    name: candidate.name,
    ...(candidate.variant === undefined ? {} : { variant: candidate.variant }),
    unsupportedLines: s.unsupportedLines,
    price: candidate.price,
    fixes: [],
    opens: [],
  };
  const fail = (code: string, message: string) => {
    const error = { code, message };
    const failed = { status: "failed" as const, error };
    return {
      entry: { ...head, deltas: failed, gain: failed, gainPerCost: failed, notAnUpgrade: false },
      itemText: s.itemText,
      group: 0,
    };
  };
  let after: CalcResult;
  try {
    const measured = await measureWith(handle, candidate.slot, s.itemText);
    after = measured.result;
    await release(measured.handle);
  } catch (error) {
    return fail("calc_failed", messageOf(error));
  }
  const deltas: Record<string, number> = {};
  for (const m of metrics) {
    const a = after.stats[m];
    const b = base.stats[m];
    if (a === undefined || b === undefined) {
      return fail("metric_missing", `Path of Building did not report ${m} with this item.`);
    }
    deltas[m] = a - b;
  }
  const pobInputs = [pobSource(base), pobSource(after)];
  const effect = effectOf(config, guards, base.stats, deltas);
  const objection = priceObjection(candidate.price, config);
  const group = groupOf(effect, objection === undefined);
  const measuredDeltas = {
    status: "ok" as const,
    value: deltas,
    source: {
      kind: "derived" as const,
      formula: REVIEW_DELTA_FORMULA,
      formulaVersion: REVIEW_FORMULA_VERSION,
      inputs: pobInputs,
    },
  };
  const withEffect = { ...head, fixes: effect.fixes, opens: effect.opens, deltas: measuredDeltas };
  if (!("value" in effect.gain)) {
    const reason = `The weighted gain is incomplete: ${effect.gain.reason}.`;
    return {
      entry: {
        ...withEffect,
        gain: { status: "uncalibrated", reason },
        gainPerCost: { status: "uncalibrated", reason },
        notAnUpgrade: false,
      },
      itemText: s.itemText,
      group,
    };
  }
  const gainValue = effect.gain.value;
  const gain = {
    status: "ok" as const,
    value: gainValue,
    source: {
      kind: "derived" as const,
      formula: REVIEW_GAIN_FORMULA,
      formulaVersion: `${REVIEW_FORMULA_VERSION}:${weightsKey(config.weights)}`,
      inputs: pobInputs,
    },
  };
  let gainPerCost: ReviewUpgrade["gainPerCost"];
  if (gainValue <= 0) {
    gainPerCost = {
      status: "uncalibrated",
      reason: "The item does not raise the weighted gain, so it has no gain per cost.",
    };
  } else if (objection !== undefined) {
    gainPerCost = { status: "uncalibrated", reason: objection };
  } else {
    const price = candidate.price;
    gainPerCost = {
      status: "ok",
      value: gainValue / price.value.amount,
      source: {
        kind: "derived",
        formula: REVIEW_GAIN_PER_COST_FORMULA,
        formulaVersion: `${REVIEW_FORMULA_VERSION}:${weightsKey(config.weights)}`,
        inputs: [
          ...pobInputs,
          ...(price.source.kind === "market" ? [price.source] : price.source.inputs),
        ],
      },
    };
  }
  return {
    entry: { ...withEffect, gain, gainPerCost, notAnUpgrade: gainValue <= 0 },
    itemText: s.itemText,
    group,
  };
}

/** Stable text of the weights, so a formula version changes when they do. */
export function weightsKey(weights: Readonly<Record<string, number>>): string {
  return Object.entries(weights)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([k, v]) => `${k}=${String(v)}`)
    .join(",");
}

async function pathOf(
  progress: (done: number, total: number) => void,
  upgrades: readonly { entry: ReviewUpgrade; itemText: string; group: number }[],
  measureWith: MeasureWith,
  release: (handle: BuildHandle) => Promise<void>,
  start: BuildHandle,
  base: CalcResult,
  metrics: readonly string[],
  guards: readonly ReviewGuard[],
  config: UpgradeReviewConfig,
): Promise<PobUpgradeView["path"]> {
  const usedSlots = new Set<string>();
  const picks: { entry: ReviewUpgrade; itemText: string; price: OkPrice }[] = [];
  for (const u of upgrades) {
    // Clean upgrades (5, 4) and items that only fix a weakness (3), with a price, one per slot.
    if (u.group < 3 || u.entry.price.status !== "ok" || usedSlots.has(u.entry.slot)) continue;
    usedSlots.add(u.entry.slot);
    picks.push({ entry: u.entry, itemText: u.itemText, price: u.entry.price });
  }
  if (picks.length === 0) {
    return {
      status: "unavailable",
      reason:
        "No measured item with a market price improves the build or fixes a weakness without opening another one.",
    };
  }
  const steps: ReviewPathStep[] = [];
  const skipped: Extract<PobUpgradeView["path"], { status: "ok" }>["skipped"] = [];
  let handle = start;
  let previous = base.stats;
  const paid: OkPrice[] = [];
  const total = Math.min(picks.length, config.maxPathSteps);
  try {
    for (const pick of picks) {
      if (steps.length >= config.maxPathSteps) break;
      progress(steps.length, total);
      const { entry } = pick;
      const head = {
        slot: entry.slot,
        uniqueId: entry.uniqueId,
        name: entry.name,
        ...(entry.variant === undefined ? {} : { variant: entry.variant }),
        price: pick.price,
      };
      let next: { handle: BuildHandle; result: CalcResult };
      try {
        next = await measureWith(handle, entry.slot, pick.itemText);
      } catch (error) {
        // The steps after a failed one would build on a build that was not calculated.
        paid.push(pick.price);
        steps.push({
          ...head,
          totalPrice: summedPrice(paid),
          after: { status: "failed", error: { code: "calc_failed", message: messageOf(error) } },
        });
        break;
      }
      // Measured after the earlier steps: does the item still help, and does it open a weakness?
      const after = next.result.stats;
      const unreported = metrics.filter((m) => after[m] === undefined);
      if (unreported.length > 0) {
        await release(next.handle);
        paid.push(pick.price);
        steps.push({
          ...head,
          totalPrice: summedPrice(paid),
          after: {
            status: "failed",
            error: {
              code: "metric_missing",
              message: `Path of Building did not report ${unreported.join(", ")} after this step.`,
            },
          },
        });
        break;
      }
      const deltas = Object.fromEntries(
        metrics.flatMap((m) => {
          const a = after[m];
          const b = previous[m];
          return a === undefined || b === undefined ? [] : [[m, a - b]];
        }),
      );
      const effect = effectOf(config, guards, previous, deltas);
      const helps = ("value" in effect.gain && effect.gain.value > 0) || effect.fixes.length > 0;
      if (effect.opens.length > 0 || !helps) {
        await release(next.handle);
        skipped.push({
          slot: entry.slot,
          uniqueId: entry.uniqueId,
          name: entry.name,
          ...(entry.variant === undefined ? {} : { variant: entry.variant }),
          code: effect.opens.length > 0 ? "opens-weakness" : "no-longer-helps",
          reason:
            effect.opens.length > 0
              ? `After the earlier steps it opens a weakness (${effect.opens.join(", ")}).`
              : "After the earlier steps it no longer improves the build.",
        });
        continue;
      }
      const replaced = handle;
      handle = next.handle;
      if (replaced !== start) await release(replaced);
      paid.push(pick.price);
      steps.push({
        ...head,
        totalPrice: summedPrice(paid),
        after: { status: "ok", measurement: measurementOf(next.result, metrics) },
      });
      previous = after;
    }
  } finally {
    if (handle !== start) await release(handle);
  }
  if (steps.length === 0) {
    return {
      status: "unavailable",
      reason:
        "Put in one after the other, none of the measured items still improved the build without opening a weakness.",
    };
  }
  return { status: "ok", steps, skipped };
}
