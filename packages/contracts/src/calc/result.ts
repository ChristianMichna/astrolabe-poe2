import { z } from "zod";
import {
  CalcId,
  CalcProfileId,
  DataReleaseId,
  IsoDateTime,
  PobVersion,
  Sha256,
} from "../common/version.js";
import { PassiveNodeId } from "../common/ids.js";

/**
 * Stat values keyed by Path of Building output name. Deliberately an open
 * record: which stats exist is PoB's (and the patch's) business; which ones
 * the UI shows is configured in config/, not here.
 */
export const StatMap = z.record(z.string().min(1), z.number());
export type StatMap = z.infer<typeof StatMap>;

/** Where a line Path of Building does not calculate comes from in the calculated build. */
export const UnsupportedModSource = z.discriminatedUnion("kind", [
  /** An equipped item; `slot` is the PoB slot name, as in `EquippedItem.slot`. */
  z.object({ kind: z.literal("item"), slot: z.string().min(1) }),
  /** An allocated passive (normal tree or ascendancy). */
  z.object({ kind: z.literal("passive"), nodeId: PassiveNodeId }),
]);
export type UnsupportedModSource = z.infer<typeof UnsupportedModSource>;

/**
 * One line PoB does not (or only partly) calculate, with every place of the build that carries it.
 * A line always has a source: a worker that cannot attribute a line fails instead of dropping it.
 */
export const UnsupportedMod = z.object({
  line: z.string().min(1),
  sources: z.array(UnsupportedModSource).min(1),
});
export type UnsupportedMod = z.infer<typeof UnsupportedMod>;

/** Result of one PoB calculation. Every engine number in Astrolabe points here via calcId. */
export const CalcResult = z
  .object({
    calcId: CalcId,
    pobVersion: PobVersion,
    dataReleaseId: DataReleaseId,
    calcProfile: CalcProfileId,
    /** Hash of the exact build state (PoB XML) that was calculated. */
    inputHash: Sha256,
    computedAt: IsoDateTime,
    /** PoB's main skill selection, as PoB names it. */
    mainSkill: z.string().min(1).optional(),
    /** The player's overrides of the calc profile this result was calculated with; absent = the profile alone. */
    overrides: z
      .record(z.string().min(1), z.union([z.boolean(), z.number(), z.string()]))
      .optional(),
    stats: StatMap,
    /** PoB notices, e.g. unmet requirements. */
    warnings: z.array(z.string()),
    /** Item/passive lines PoB does not (or only partly) calculate; the guide must list them and may not claim numbers for them. */
    unsupportedMods: z.array(z.string()),
    /**
     * The same lines as `unsupportedMods`, each with where it comes from, so the guide can say which
     * item or passive the numbers ignore. Absent in results calculated before contracts 0.31.0.
     */
    unsupportedModSources: z.array(UnsupportedMod).optional(),
  })
  .refine(
    (r) => {
      if (r.unsupportedModSources === undefined) return true;
      const lines = r.unsupportedModSources.map((m) => m.line);
      const listed = new Set(r.unsupportedMods);
      return (
        new Set(lines).size === lines.length &&
        lines.length === listed.size &&
        lines.every((l) => listed.has(l))
      );
    },
    {
      message: "unsupportedModSources must hold each line of unsupportedMods exactly once",
      path: ["unsupportedModSources"],
    },
  );
export type CalcResult = z.infer<typeof CalcResult>;
