import { z } from "zod";
import { MeasuredDeltas, MeasuredRatio } from "../build/stages.js";
import { CalcProfileId, DataReleaseId, PobVersion } from "../common/version.js";
import { POB_IMPORT_MAX_CODE_CHARS } from "./pob-import.js";
import { ReviewGuard, ReviewMeasurement } from "./pob-upgrades.js";
import { MAX_ITEM_TEXT_CHARS } from "./rpc.js";

/*
 * One item the player copied in the game (Ctrl+C) and checked against an imported build
 * (contracts 0.57.0, F-29): what it would change in the slots it fits. Path of Building reads the
 * game's item text itself; every number is a PoB output or derived from two full PoB
 * calculations, the same way as the upgrade paths of the build review (`pob-upgrades.ts`). A
 * slot PoB could not calculate stays in the view with its reason, never left out or set to 0.
 */

/** Body of POST /api/pob/item-check: the build as PoB code and the item as the game copies it. */
export const PobItemCheckRequest = z.object({
  code: z.string().trim().min(1).max(POB_IMPORT_MAX_CODE_CHARS),
  itemText: z.string().trim().min(1).max(MAX_ITEM_TEXT_CHARS),
});
export type PobItemCheckRequest = z.infer<typeof PobItemCheckRequest>;

/** The item in one slot, measured against the build. */
export const PobItemCheckSlot = z
  .object({
    /** PoB slot name. */
    slot: z.string().min(1),
    /** What the item changes in the weighted metrics and guard stats: two full PoB calculations. */
    deltas: MeasuredDeltas,
    /** Lines of the item PoB does not (or only partly) calculate; the deltas leave them out. */
    unsupportedLines: z.array(z.string().min(1)),
    /** The deltas weighted with the review's weights (derived). */
    gain: MeasuredRatio,
    /** True exactly when the measured gain is zero or negative. */
    notAnUpgrade: z.boolean(),
    /** Guard stats that are weak now and no longer weak with the item. */
    fixes: z.array(z.string().min(1)),
    /** Guard stats that are not weak now and become weak with the item. */
    opens: z.array(z.string().min(1)),
  })
  .superRefine((s, ctx) => {
    if (s.gain.status === "ok" && s.deltas.status !== "ok") {
      ctx.addIssue({ code: "custom", path: ["gain"], message: "a gain needs measured deltas" });
    }
    if (s.notAnUpgrade !== (s.gain.status === "ok" && s.gain.value <= 0)) {
      ctx.addIssue({
        code: "custom",
        path: ["notAnUpgrade"],
        message: "notAnUpgrade is true exactly when the measured gain is zero or negative",
      });
    }
    if (s.deltas.status !== "ok" && (s.fixes.length > 0 || s.opens.length > 0)) {
      ctx.addIssue({
        code: "custom",
        path: ["fixes"],
        message: "fixed or opened weaknesses need measured deltas",
      });
    }
  });
export type PobItemCheckSlot = z.infer<typeof PobItemCheckSlot>;

/** The answer of POST /api/pob/item-check. */
export const PobItemCheckView = z
  .object({
    pobVersion: PobVersion,
    dataReleaseId: DataReleaseId,
    calcProfile: CalcProfileId,
    weights: z
      .record(z.string().min(1), z.number())
      .refine((w) => Object.keys(w).length > 0, "at least one weight"),
    guards: z.array(ReviewGuard),
    /** The imported build itself, fully calculated: what every delta is measured against. */
    base: ReviewMeasurement,
    /** The item as PoB read it (name and base), for display. */
    item: z.object({ name: z.string().min(1), base: z.string().min(1) }),
    /** One entry per slot the item fits, in the data release's slot order; at least one. */
    slots: z.array(PobItemCheckSlot).min(1),
  })
  .superRefine((v, ctx) => {
    const guardStats = new Set(v.guards.map((g) => g.stat));
    v.slots.forEach((s, i) => {
      if (s.deltas.status !== "ok") return;
      const pob = s.deltas.source.inputs.filter((x) => x.kind === "pob");
      if (!pob.some((x) => x.calcId === v.base.source.calcId)) {
        ctx.addIssue({
          code: "custom",
          path: ["slots", i, "deltas", "source"],
          message: "deltas are measured against the base",
        });
      }
      for (const key of ["fixes", "opens"] as const) {
        if (s[key].some((stat) => !guardStats.has(stat))) {
          ctx.addIssue({
            code: "custom",
            path: ["slots", i, key],
            message: `${key} names stats that are no guard`,
          });
        }
      }
    });
  });
export type PobItemCheckView = z.infer<typeof PobItemCheckView>;
