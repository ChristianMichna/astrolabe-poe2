import type { CalcResult } from "@astrolabe/contracts/calc";
import type { ValueState } from "@astrolabe/ui";
import { GUIDE_STATS } from "./guide-stats";

/*
 * The configured stats (config/web/guide-stats.json) of one calculation result that is not part of
 * a guide, e.g. an imported build. A stat the result does not contain is said as such, never 0.
 */

type ConfiguredStat = (typeof GUIDE_STATS)["stats"][number];

/** The configured stats to show for a result, after `onlyWhenReported`/`hideWhenReported`. */
export function shownResultStats(result: CalcResult): ConfiguredStat[] {
  const reported = (stat: string): boolean => result.stats[stat] !== undefined;
  return GUIDE_STATS.stats.filter(
    (s) =>
      (s.onlyWhenReported !== true || reported(s.stat)) &&
      (s.hideWhenReported === undefined || !reported(s.hideWhenReported)),
  );
}

/** The number of one stat with its Path of Building version and profile. */
export function resultStatState(stat: string, result: CalcResult): ValueState {
  const value = result.stats[stat];
  if (value === undefined) {
    return { status: "uncalibrated", reason: `Path of Building did not report ${stat}.` };
  }
  return {
    status: "ready",
    value,
    provenance: { kind: "pob", pobVersion: result.pobVersion, calcProfile: result.calcProfile },
  };
}
