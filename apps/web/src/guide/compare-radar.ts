import { z } from "zod";
import type { ProgressionStage } from "@astrolabe/contracts/build";
import type { GuideView } from "@astrolabe/contracts/guide";
import raw from "../../../../config/web/compare-radar.json";
import { budgetTierOf } from "./stage-budget";
import { shownCalc } from "./guide-stats";

/*
 * The Compare page's radar (config/web/compare-radar.json). One series is one guide at one
 * stage. Nothing here is calculated: an axis value is a stat Path of Building reported for the
 * stage, the market price of the stage's unique items, or the guide's own complexity rating; the
 * radar only draws them relative to the other compared builds. An axis a build has no value for
 * is left off the chart and listed with the reason, never drawn as 0.
 */

const Axis = z.discriminatedUnion("kind", [
  z.object({
    id: z.string().min(1),
    label: z.string().min(1),
    kind: z.literal("stat"),
    /** PoB outputs; the first one PoB reported for the stage is used. */
    stats: z.array(z.string().min(1).max(100)).min(1).max(8),
    unit: z.string().min(1),
    format: z.enum(["integer", "decimal2"]),
  }),
  z.object({ id: z.string().min(1), label: z.string().min(1), kind: z.literal("cost") }),
  z.object({ id: z.string().min(1), label: z.string().min(1), kind: z.literal("complexity") }),
]);
export type RadarAxis = z.infer<typeof Axis>;

export const CompareRadarConfig = z
  .object({
    maxSeries: z.int().min(2).max(8),
    /** How many of the newest guides the page compares when it opens. */
    defaultSeries: z.int().min(2).max(8),
    costFloor: z.number().positive(),
    complexityScores: z.object({
      low: z.number().gt(0).max(1),
      medium: z.number().gt(0).max(1),
      high: z.number().gt(0).max(1),
    }),
    axes: z.array(Axis).min(3).max(10),
  })
  .refine((c) => new Set(c.axes.map((a) => a.id)).size === c.axes.length, {
    message: "each axis id is used once",
  })
  .refine((c) => c.defaultSeries <= c.maxSeries, {
    message: "defaultSeries fits maxSeries",
    path: ["defaultSeries"],
  });
export type CompareRadarConfig = z.infer<typeof CompareRadarConfig>;

export const COMPARE_RADAR = CompareRadarConfig.parse(raw);

/** A measured or looked-up value of one axis for one series, or why there is none. */
export type AxisValue =
  | {
      readonly status: "ok";
      readonly value: number;
      /** What the value stands for, e.g. "Path of Building 0.23.1, profile mapping". */
      readonly origin: string;
      /** How the table words the value when it is not just the number (complexity, price). */
      readonly text?: string;
    }
  | { readonly status: "missing"; readonly reason: string };

/** What the price lookup of one series' unique items found. */
export type CostLookup =
  | {
      readonly status: "ok";
      readonly total: number;
      readonly items: number;
      readonly origin: string;
    }
  | { readonly status: "missing"; readonly reason: string };

/** The stage a series opens at: the endgame stage, else the last one. */
export function defaultStage(stages: readonly ProgressionStage[]): ProgressionStage | undefined {
  return [...stages].reverse().find((s) => s.kind === "endgame") ?? stages[stages.length - 1];
}

/**
 * The unique items of the stage's gear tier (one entry per catalog id), for the price lookup;
 * undefined when the gear plan has no tier for the stage (the cost is then not known).
 */
export function uniqueIdsOf(view: GuideView, stage: ProgressionStage): string[] | undefined {
  const tier = budgetTierOf(stage, view);
  if (tier === undefined) return undefined;
  const ids = new Set<string>();
  for (const entry of view.gear) {
    if (entry.budgetTier !== tier) continue;
    const card = entry.target;
    if (card?.kind === "unique" && card.uniqueId !== undefined) ids.add(card.uniqueId);
  }
  return [...ids];
}

/** The first of `stats` the stage's shown PoB result reports. */
function statOf(
  axis: Extract<RadarAxis, { kind: "stat" }>,
  view: GuideView,
  stage: ProgressionStage,
): AxisValue {
  const calc = shownCalc(stage);
  if (calc === undefined) return { status: "missing", reason: "The stage has no calculation." };
  if (calc.outcome.status !== "ok") {
    return {
      status: "missing",
      reason: `The calculation failed: ${calc.outcome.error.message}`,
    };
  }
  const result = view.results[calc.outcome.calcId];
  if (result === undefined) {
    return { status: "missing", reason: "The stored result of the calculation is missing." };
  }
  for (const stat of axis.stats) {
    const value = result.stats[stat];
    if (value !== undefined) {
      return {
        status: "ok",
        value,
        origin: `Path of Building ${result.pobVersion}, profile ${result.calcProfile}`,
      };
    }
  }
  return {
    status: "missing",
    reason: `Path of Building did not report ${axis.stats.join(" or ")}.`,
  };
}

/** The value of one axis for one series. */
export function axisValue(
  axis: RadarAxis,
  view: GuideView,
  stage: ProgressionStage,
  cost: CostLookup | undefined,
): AxisValue {
  switch (axis.kind) {
    case "stat":
      return statOf(axis, view, stage);
    case "complexity":
      return {
        status: "ok",
        value: COMPARE_RADAR.complexityScores[view.guide.summary.complexity],
        origin: "The guide's own rating",
        text: view.guide.summary.complexity,
      };
    case "cost":
      if (cost === undefined) return { status: "missing", reason: "Looking up the prices …" };
      return cost.status === "ok"
        ? {
            status: "ok",
            value: cost.total,
            origin: cost.origin,
            text: `${formatAxisValue(axis, cost.total)} for ${String(cost.items)} unique ${cost.items === 1 ? "item" : "items"}`,
          }
        : cost;
  }
}

/** One compared build with its axis values, in the order of the configured axes. */
export interface RadarInput {
  readonly key: string;
  /** Place of the build among the player's picks; its number and colour in chart and table. */
  readonly slot: number;
  readonly label: string;
  readonly values: readonly AxisValue[];
}

export interface RadarSeries {
  readonly key: string;
  readonly slot: number;
  readonly label: string;
  /** Position on each plotted axis, 0 (centre) to 1 (outer edge). */
  readonly positions: readonly number[];
}

export interface RadarPlan {
  /** The axes drawn, as indices into the configured axes. */
  readonly plotted: readonly number[];
  readonly series: readonly RadarSeries[];
  /** Axes left off with who lacks a value and why. */
  readonly left: readonly {
    readonly axis: number;
    readonly missing: readonly { readonly series: string; readonly reason: string }[];
  }[];
}

/**
 * Relative positions of the series on the axes every one of them has a value for. A stat is the
 * share of the best compared value; cost is the cheapest compared price over the series' own
 * (prices under the floor count as the floor); complexity is the configured score. Fewer than
 * three plotted axes is no radar, the page then shows the table alone.
 */
export function planRadar(
  inputs: readonly RadarInput[],
  config: CompareRadarConfig = COMPARE_RADAR,
): RadarPlan {
  const plotted: number[] = [];
  const left: { axis: number; missing: { series: string; reason: string }[] }[] = [];
  config.axes.forEach((_, axis) => {
    const missing = inputs.flatMap((input) => {
      const value = input.values[axis];
      return value?.status === "ok"
        ? []
        : [{ series: input.label, reason: value?.reason ?? "No value." }];
    });
    if (missing.length === 0) plotted.push(axis);
    else left.push({ axis, missing });
  });

  const positionOf = (axis: number, input: RadarInput, all: readonly number[]): number => {
    const own = input.values[axis];
    const def = config.axes[axis];
    if (own?.status !== "ok" || def === undefined) return 0;
    switch (def.kind) {
      case "complexity":
        return own.value;
      case "cost": {
        const floor = config.costFloor;
        return Math.min(...all.map((v) => Math.max(v, floor))) / Math.max(own.value, floor);
      }
      case "stat": {
        const best = Math.max(...all);
        return best > 0 ? Math.max(own.value, 0) / best : 1;
      }
    }
  };

  const series = inputs.map((input) => ({
    key: input.key,
    slot: input.slot,
    label: input.label,
    positions: plotted.map((axis) => {
      const all = inputs.flatMap((i) => {
        const v = i.values[axis];
        return v?.status === "ok" ? [v.value] : [];
      });
      return positionOf(axis, input, all);
    }),
  }));
  return { plotted, series, left };
}

/** A stat or cost value as the table shows it. */
export function formatAxisValue(axis: RadarAxis, value: number): string {
  const format =
    axis.kind === "stat" && axis.format === "decimal2"
      ? new Intl.NumberFormat("en-US", { maximumFractionDigits: 2, minimumFractionDigits: 2 })
      : new Intl.NumberFormat("en-US", { maximumFractionDigits: value < 10 ? 2 : 0 });
  return format.format(value);
}

/** Sum of the quoted prices of a series' unique items, or why there is no total. */
export function costOf(
  ids: readonly string[],
  prices: ReadonlyMap<string, { amount: number } | { reason: string }>,
  origin: string,
): CostLookup {
  if (ids.length === 0) {
    return { status: "ok", total: 0, items: 0, origin: `${origin}; the gear has no unique item` };
  }
  let total = 0;
  const unpriced: string[] = [];
  for (const id of ids) {
    const price = prices.get(id);
    if (price === undefined) unpriced.push(`${id}: no answer`);
    else if ("amount" in price) total += price.amount;
    else unpriced.push(price.reason);
  }
  if (unpriced.length > 0) {
    return {
      status: "missing",
      reason: `${String(unpriced.length)} of ${String(ids.length)} unique items have no price (${unpriced[0] ?? ""}).`,
    };
  }
  return { status: "ok", total, items: ids.length, origin };
}
