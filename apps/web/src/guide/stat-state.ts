import type { CalcOutcome } from "@astrolabe/contracts/build";
import type { GuideView } from "@astrolabe/contracts/guide";
import type { ValueState } from "@astrolabe/ui";
import { GUIDE_STATS } from "./guide-stats";

/*
 * The state of one configured stat (config/web/guide-stats.json `stats`) in one stored calculation.
 * A missing or failed calculation, a result the server no longer has and a stat the result does not
 * contain are each shown as what they are; nothing is replaced by 0.
 */

/** Shown when there is no calculation at all; `reason` says why in the reader's words. */
export type Measurement = { outcome: CalcOutcome } | { missing: string };

export function statState(stat: string, m: Measurement, view: GuideView): ValueState {
  if ("missing" in m) return { status: "uncalibrated", reason: m.missing };
  if (m.outcome.status === "failed") {
    return { status: "error", message: m.outcome.error.message };
  }
  const result = view.results[m.outcome.calcId];
  if (result === undefined) {
    return { status: "error", message: "The stored result of this calculation is not available." };
  }
  const value = result.stats[stat];
  if (value === undefined) {
    return { status: "uncalibrated", reason: `Path of Building did not report ${stat}.` };
  }
  return {
    status: "ready",
    value,
    provenance: { kind: "pob", pobVersion: result.pobVersion, calcProfile: result.calcProfile },
    // A result of another data release than the guide's current one is outdated.
    ...(result.dataReleaseId === view.catalogReleaseId ? {} : { stale: true }),
  };
}

/** Whether the stored result contains the stat (rows marked `onlyWhenReported`). */
function isReported(stat: string, m: Measurement, view: GuideView): boolean {
  if ("missing" in m || m.outcome.status === "failed") return false;
  return view.results[m.outcome.calcId]?.stats[stat] !== undefined;
}

/** The configured stats to show for a measurement, after `onlyWhenReported`/`hideWhenReported`. */
export function shownStats(m: Measurement, view: GuideView): (typeof GUIDE_STATS)["stats"] {
  return GUIDE_STATS.stats.filter(
    (s) =>
      (s.onlyWhenReported !== true || isReported(s.stat, m, view)) &&
      (s.hideWhenReported === undefined || !isReported(s.hideWhenReported, m, view)),
  );
}
