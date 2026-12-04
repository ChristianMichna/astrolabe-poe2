import { z } from "zod";
import type { CalcOutcome, ProgressionStage } from "@astrolabe/contracts/build";
import { CalcProfileId } from "@astrolabe/contracts/common";
import raw from "../../../../config/web/guide-stats.json";

/** Ids of the calc profiles in config/calc-profiles/ (read at build time, no other coupling). */
const KNOWN_PROFILES: readonly string[] = Object.values(
  import.meta.glob<string>("../../../../config/calc-profiles/*.json", {
    eager: true,
    import: "id",
  }),
);

const KnownProfile = CalcProfileId.refine((id) => KNOWN_PROFILES.includes(id), {
  message: "is not a calc profile of config/calc-profiles/",
});

/** The engine numbers shown per stage (config/web/guide-stats.json), checked when the app starts. */
const GuideStatsConfig = z.object({
  calcProfiles: z.array(KnownProfile).min(1),
  /**
   * Extra profiles S7 measures on the last gear tier (the endgame build with its gear); shown in
   * the gear view of that tier under `label`.
   */
  endgameGearProfiles: z
    .array(z.object({ profile: KnownProfile, label: z.string().min(1) }))
    .default([]),
  stats: z
    .array(
      z.object({
        stat: z.string().min(1),
        label: z.string().min(1),
        /** Short phrase for a change of the stat in running text ("+900 damage"). */
        gainLabel: z.string().min(1).optional(),
        emphasis: z.boolean().optional(),
        onlyWhenReported: z.boolean().optional(),
        hideWhenReported: z.string().min(1).optional(),
      }),
    )
    .min(1),
});

export { GuideStatsConfig };

export const GUIDE_STATS = GuideStatsConfig.parse(raw);

/**
 * The calculation whose numbers the guide shows for a stage: the first calc profile of
 * `calcProfiles` the stage has. The stage numbers and the stage's PoB code both use it.
 */
export function shownCalc(
  stage: ProgressionStage,
): { profile: string; outcome: CalcOutcome } | undefined {
  for (const profile of GUIDE_STATS.calcProfiles) {
    const outcome = stage.calcs[profile];
    if (outcome !== undefined) return { profile, outcome };
  }
  return undefined;
}
