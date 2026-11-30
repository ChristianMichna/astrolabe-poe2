import { z } from "zod";
import { BaseItemId, UniqueItemId } from "../common/ids.js";
import { PobSource } from "../common/sourced.js";
import { CalcProfileId, DataReleaseId, IsoDateTime, PobVersion } from "../common/version.js";
import { MeasuredDeltas, MeasuredPrice, MeasuredRatio } from "../build/stages.js";
import { PobImportRequest } from "./pob-import.js";
import { StatMap } from "./result.js";

/*
 * Upgrade paths of an imported build (contracts 0.51.0, F-18): which market items would improve a
 * build the player pasted, what they cost and in which order to buy them. Candidates come from
 * the catalog (unique items with a market price that fit a slot of the release), so nothing is
 * invented; every number is a Path of Building output, a market price, or derived from them.
 * A candidate that could not be checked is counted with its reason, never left out silently.
 */

/** Body of POST /api/pob/upgrades: the same pasted code as the import. The answer is a `PobUpgradeJob`. */
export const PobUpgradeRequest = PobImportRequest;
export type PobUpgradeRequest = z.infer<typeof PobUpgradeRequest>;

/**
 * Selected stats of one full Path of Building calculation (the weighted metrics and the guard
 * stats of the review), with the calculation they come from. Never a candidate calcId of
 * `calc.itemPower`, which has no stored result.
 */
export const ReviewMeasurement = z.object({ stats: StatMap, source: PobSource });
export type ReviewMeasurement = z.infer<typeof ReviewMeasurement>;

/** How a guard stat shows a weakness: `above-zero` (e.g. resistance missing to the cap) or `below-zero`. */
export const ReviewGuardWhen = z.enum(["above-zero", "below-zero"]);
export type ReviewGuardWhen = z.infer<typeof ReviewGuardWhen>;

/**
 * A weakness the review keeps an eye on: a PoB output (its value unchanged, never computed by the
 * server) and when its value is a weakness.
 */
export const ReviewGuard = z.object({ stat: z.string().min(1), when: ReviewGuardWhen });
export type ReviewGuard = z.infer<typeof ReviewGuard>;

type AnySource = { kind: string; inputs?: readonly { kind: string }[] };
const pobInputs = (source: AnySource): number =>
  (source.inputs ?? []).filter((i) => i.kind === "pob").length;
const hasMarketInput = (source: AnySource): boolean =>
  source.kind === "market" || (source.inputs ?? []).some((i) => i.kind === "market");

/** One unique item in one slot, measured against the imported build. */
export const ReviewUpgrade = z
  .object({
    /** PoB slot name. */
    slot: z.string().min(1),
    uniqueId: UniqueItemId,
    /** The unique's name in the data release, for display. */
    name: z.string().min(1),
    /** The variant measured (its label in the data release), when the unique has variants. */
    variant: z.string().min(1).optional(),
    /** The item's change of the weighted metrics and guard stats: two full PoB calculations. */
    deltas: MeasuredDeltas,
    /** Lines of the item PoB does not (or only partly) calculate; the deltas leave them out. */
    unsupportedLines: z.array(z.string().min(1)),
    /** The deltas weighted with the review's weights (derived). */
    gain: MeasuredRatio,
    /** True exactly when the measured gain is zero or negative. */
    notAnUpgrade: z.boolean(),
    price: MeasuredPrice,
    /** `gain` per price; `ok` only with a positive gain and a usable positive price. */
    gainPerCost: MeasuredRatio,
    /** Guard stats (`PobUpgradeView.guards`) that are weak now and no longer weak with the item. */
    fixes: z.array(z.string().min(1)),
    /** Guard stats that are not weak now and become weak with the item. */
    opens: z.array(z.string().min(1)),
  })
  .superRefine((u, ctx) => {
    if (u.gain.status === "ok" && u.deltas.status !== "ok") {
      ctx.addIssue({ code: "custom", path: ["gain"], message: "a gain needs measured deltas" });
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
    if (u.gain.status === "ok" && pobInputs(u.gain.source) < 2) {
      ctx.addIssue({
        code: "custom",
        path: ["gain", "source", "inputs"],
        message: "a gain is derived from two full PoB calculations (two pob inputs)",
      });
    }
    if (
      u.gainPerCost.status === "ok" &&
      (pobInputs(u.gainPerCost.source) < 2 || !hasMarketInput(u.gainPerCost.source))
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["gainPerCost", "source", "inputs"],
        message: "a gain per cost is derived from two PoB calculations and a market price",
      });
    }
    if (u.deltas.status !== "ok" && (u.fixes.length > 0 || u.opens.length > 0)) {
      ctx.addIssue({
        code: "custom",
        path: ["fixes"],
        message: "fixed or opened weaknesses need measured deltas",
      });
    }
  });
export type ReviewUpgrade = z.infer<typeof ReviewUpgrade>;

/**
 * One step of the upgrade path: buy this item after all earlier steps. `after` is the build with
 * this and every earlier step, fully calculated by PoB, so effects of the items on each other
 * are measured, not added up. A step stays on the path only when, measured after the earlier
 * steps, it still raises the weighted gain or fixes a weakness and opens none.
 */
export const ReviewPathStep = z.object({
  slot: z.string().min(1),
  uniqueId: UniqueItemId,
  name: z.string().min(1),
  variant: z.string().min(1).optional(),
  price: MeasuredPrice,
  /**
   * Price of this and all earlier steps (derived sum from step 2 on), or why there is none: `ok`
   * only while every price so far is `ok`, never a sum with a missing price counted as 0. The page
   * shows each step's absolute numbers (`after`), not a gain per step.
   */
  totalPrice: MeasuredPrice,
  after: z.discriminatedUnion("status", [
    z.object({ status: z.literal("ok"), measurement: ReviewMeasurement }),
    z.object({
      status: z.literal("failed"),
      error: z.object({ code: z.string().min(1), message: z.string().min(1) }),
    }),
  ]),
});
export type ReviewPathStep = z.infer<typeof ReviewPathStep>;

/** Why candidates were not checked; `code` groups, `reason` is the text the page shows. */
export const ReviewNotCheckedCode = z.enum([
  "no-gear-slot",
  "base-missing",
  "variant-unclear",
  "no-market",
  "no-price",
  "price-failed",
  "not-renderable",
  "other-weapon-kind",
  "empty-weapon-slot",
  "screen-limit",
  "screen-failed",
  "ranked-below",
]);
export type ReviewNotCheckedCode = z.infer<typeof ReviewNotCheckedCode>;

/** Candidates the review did not measure, grouped by why; counted, never dropped silently. */
export const ReviewNotChecked = z.object({
  code: ReviewNotCheckedCode,
  reason: z.string().min(1),
  count: z.int().positive(),
  /** A few of the items, so the player can see what is meant. */
  examples: z
    .array(
      z.object({
        uniqueId: UniqueItemId,
        name: z.string().min(1),
        slot: z.string().min(1).optional(),
      }),
    )
    .max(5),
});
export type ReviewNotChecked = z.infer<typeof ReviewNotChecked>;

/**
 * The result of an upgrade review (`PobUpgradeJob` when `done`, F-18): market items that would improve the pasted build,
 * best gain per cost first, and an upgrade path of such items measured step by step.
 */
export const PobUpgradeView = z
  .object({
    pobVersion: PobVersion,
    dataReleaseId: DataReleaseId,
    calcProfile: CalcProfileId,
    /** Weights of the gain per PoB output (from config); the gain is relative to `base`. */
    weights: z
      .record(z.string().min(1), z.number())
      .refine((w) => Object.keys(w).length > 0, "at least one weight"),
    /** Weaknesses the review watches (from config). */
    guards: z.array(ReviewGuard),
    /** The imported build itself, fully calculated: what every delta is measured against. */
    base: ReviewMeasurement,
    /** The price book the costs come from, or why there are no prices. */
    market: z.discriminatedUnion("status", [
      z
        .object({
          status: z.literal("ok"),
          league: z.string().min(1),
          inCurrencyItemId: BaseItemId,
          /** The currency's name in the data release, for display. */
          currencyName: z.string().min(1),
          fetchedAt: IsoDateTime,
          /** "stale": the refresh failed and an older book was used; `refreshError` says why. */
          freshness: z.enum(["fresh", "stale"]),
          refreshError: z
            .object({ code: z.string().min(1), message: z.string().min(1) })
            .optional(),
        })
        .refine((m) => (m.freshness === "stale") === (m.refreshError !== undefined), {
          message: "a stale price book names the refresh error, a fresh one has none",
          path: ["refreshError"],
        }),
      z.object({ status: z.literal("unavailable"), reason: z.string().min(1) }),
    ]),
    /**
     * Measured candidates in order: upgrades that open no weakness with a gain per cost (largest
     * first), then such upgrades without a usable price (largest gain first), then items that only
     * fix a weakness, then upgrades that open one; entries that are no upgrade come last.
     */
    upgrades: z.array(ReviewUpgrade),
    /** How many candidates the screen valued and how many of them were measured in full. */
    screened: z
      .object({ candidates: z.int().nonnegative(), measured: z.int().nonnegative() })
      .refine((s) => s.measured <= s.candidates, "measured ≤ candidates"),
    notChecked: z.array(ReviewNotChecked),
    /** The upgrade path, or why there is none (e.g. no upgrade with a price). */
    path: z.discriminatedUnion("status", [
      z.object({
        status: z.literal("ok"),
        steps: z.array(ReviewPathStep).min(1),
        /**
         * Items the path tried and left out, because after the earlier steps they no longer helped
         * or opened a weakness (`reason` says which); listed so nothing drops out silently.
         */
        skipped: z.array(
          z.object({
            slot: z.string().min(1),
            uniqueId: UniqueItemId,
            name: z.string().min(1),
            variant: z.string().min(1).optional(),
            code: z.enum(["no-longer-helps", "opens-weakness"]),
            reason: z.string().min(1),
          }),
        ),
      }),
      z.object({ status: z.literal("unavailable"), reason: z.string().min(1) }),
    ]),
  })
  .superRefine((v, ctx) => {
    const issue = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: "custom", path, message });
    const metrics = [...new Set([...Object.keys(v.weights), ...v.guards.map((g) => g.stat)])];
    const guardStats = new Set(v.guards.map((g) => g.stat));
    const sameRun = (source: { pobVersion: string; dataReleaseId: string; calcProfile: string }) =>
      source.pobVersion === v.pobVersion &&
      source.dataReleaseId === v.dataReleaseId &&
      source.calcProfile === v.calcProfile;
    const covers = (stats: Record<string, number>, path: (string | number)[]) => {
      const missing = metrics.filter((m) => !Object.hasOwn(stats, m));
      if (missing.length > 0) issue(path, `missing weighted or guard stats: ${missing.join(", ")}`);
    };
    covers(v.base.stats, ["base", "stats"]);
    if (!sameRun(v.base.source)) issue(["base", "source"], "base is not from this review's run");
    const currency = v.market.status === "ok" ? v.market.inCurrencyItemId : undefined;
    const priceFits = (price: ReviewUpgrade["price"], path: (string | number)[]) => {
      if (price.status !== "ok") return;
      if (currency === undefined) issue(path, "a price needs the review's price book");
      else if (price.value.currencyItemId !== currency) {
        issue(path, "prices are in the price book's currency");
      }
    };
    v.upgrades.forEach((u, i) => {
      if (u.deltas.status === "ok") {
        covers(u.deltas.value, ["upgrades", i, "deltas", "value"]);
        const pob = u.deltas.source.inputs.filter((x) => x.kind === "pob");
        if (!pob.some((x) => x.calcId === v.base.source.calcId)) {
          issue(["upgrades", i, "deltas", "source"], "deltas are measured against the base");
        }
        if (!pob.every(sameRun)) {
          issue(["upgrades", i, "deltas", "source"], "deltas are not from this review's run");
        }
      }
      for (const key of ["fixes", "opens"] as const) {
        if (u[key].some((s) => !guardStats.has(s))) {
          issue(["upgrades", i, key], `${key} names stats that are no guard`);
        }
      }
      priceFits(u.price, ["upgrades", i, "price"]);
    });
    if (v.path.status === "ok") {
      let allPriced = true;
      v.path.steps.forEach((step, i) => {
        priceFits(step.price, ["path", "steps", i, "price"]);
        priceFits(step.totalPrice, ["path", "steps", i, "totalPrice"]);
        allPriced &&= step.price.status === "ok";
        if (step.totalPrice.status === "ok") {
          if (!allPriced) {
            issue(
              ["path", "steps", i, "totalPrice"],
              "a total price needs the price of this and every earlier step",
            );
          } else if (i > 0 && step.totalPrice.source.kind !== "derived") {
            issue(
              ["path", "steps", i, "totalPrice", "source"],
              "a total of several prices is derived",
            );
          }
        }
        if (step.after.status === "ok") {
          covers(step.after.measurement.stats, [
            "path",
            "steps",
            i,
            "after",
            "measurement",
            "stats",
          ]);
          if (!sameRun(step.after.measurement.source)) {
            issue(
              ["path", "steps", i, "after", "measurement", "source"],
              "not from this review's run",
            );
          }
        }
      });
    }
  });
export type PobUpgradeView = z.infer<typeof PobUpgradeView>;

/** Steps of an upgrade review, in order: prices, screen, full measurements, path. */
export const ReviewPhase = z.enum(["prices", "screen", "measure", "path"]);
export type ReviewPhase = z.infer<typeof ReviewPhase>;

/** Error code of a review a newer one replaced. */
export const REVIEW_CANCELLED = "cancelled";

/** Id of an upgrade review job of the local server. */
export const PobUpgradeJobId = z.string().regex(/^[\w-]{1,64}$/);
export type PobUpgradeJobId = z.infer<typeof PobUpgradeJobId>;

/**
 * State of an upgrade review (GET /api/pob/upgrades/:jobId). A review measures hundreds of items
 * with PoB and takes minutes, so POST /api/pob/upgrades starts it and answers with its id; the
 * page asks for the state until it is `done` or `failed`. A newer review cancels a running one
 * (`failed` with code `cancelled`). `done`/`total` count the steps of the current phase.
 */
export const PobUpgradeJob = z.discriminatedUnion("status", [
  z
    .object({
      jobId: PobUpgradeJobId,
      status: z.literal("running"),
      phase: ReviewPhase,
      done: z.int().nonnegative(),
      total: z.int().nonnegative(),
    })
    .refine((j) => j.done <= j.total, "done ≤ total"),
  z.object({ jobId: PobUpgradeJobId, status: z.literal("done"), view: PobUpgradeView }),
  z.object({
    jobId: PobUpgradeJobId,
    status: z.literal("failed"),
    error: z.object({ code: z.string().min(1), message: z.string().min(1) }),
  }),
]);
export type PobUpgradeJob = z.infer<typeof PobUpgradeJob>;
