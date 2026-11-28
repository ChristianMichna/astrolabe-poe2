import { z } from "zod";
import type { CalcOutcome, ProgressionStage } from "@astrolabe/contracts/build";
import raw from "../../../../config/web/guide-stats.json";

/** The engine numbers shown per stage (config/web/guide-stats.json), checked when the app starts. */
const GuideStatsConfig = z.object({
  calcProfiles: z.array(z.string().min(1)).min(1),
  stats: z
    .array(
      z.object({
        stat: z.string().min(1),
        label: z.string().min(1),
        emphasis: z.boolean().optional(),
        onlyWhenReported: z.boolean().optional(),
        hideWhenReported: z.string().min(1).optional(),
      }),
    )
    .min(1),
});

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
