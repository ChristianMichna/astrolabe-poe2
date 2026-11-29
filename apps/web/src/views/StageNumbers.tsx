import type { CalcOutcome, ProgressionStage, RespecSkipReason } from "@astrolabe/contracts/build";
import type { GuideView } from "@astrolabe/contracts/guide";
import { Callout, Panel, StatGrid, StatValue } from "@astrolabe/ui";
import type { ValueState } from "@astrolabe/ui";
import { GUIDE_STATS, shownCalc } from "../guide/guide-stats";
import { priceLabel, priceState } from "../guide/price";

/*
 * The engine numbers of one stage: the stats chosen in config/web/guide-stats.json, read from the
 * stored result of the first calc profile the stage has. A failed calculation, a result the server
 * no longer has and a stat the result does not contain are each shown as what they are; nothing
 * is replaced by 0.
 */

/** Why the respec check of a stage is missing, in the player's words. */
const RESPEC_SKIP_TEXT: Readonly<Record<RespecSkipReason, string>> = {
  evaluation_failed: "Path of Building could not calculate the re-pick of the tree.",
  evaluation_budget: "The evaluation budget ran out before the re-pick of the tree was calculated.",
};

function stateOf(
  stat: string,
  found: { profile: string; outcome: CalcOutcome } | undefined,
  view: GuideView,
): ValueState {
  if (found === undefined) {
    return {
      status: "uncalibrated",
      reason: "This stage has no calculation for the shown profiles.",
    };
  }
  if (found.outcome.status === "failed") {
    return { status: "error", message: found.outcome.error.message };
  }
  const result = view.results[found.outcome.calcId];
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

/** Whether the stored result of the stage contains the stat (rows marked `onlyWhenReported`). */
function isReported(
  stat: string,
  found: { profile: string; outcome: CalcOutcome } | undefined,
  view: GuideView,
): boolean {
  if (found === undefined || found.outcome.status === "failed") return false;
  return view.results[found.outcome.calcId]?.stats[stat] !== undefined;
}

export function StageNumbers({ stage, view }: { stage: ProgressionStage; view: GuideView }) {
  const found = shownCalc(stage);
  return (
    <Panel
      title="Numbers"
      kicker={found === undefined ? "No calculation" : `Profile ${found.profile}`}
    >
      <StatGrid>
        {GUIDE_STATS.stats
          .filter(
            (s) =>
              (s.onlyWhenReported !== true || isReported(s.stat, found, view)) &&
              (s.hideWhenReported === undefined || !isReported(s.hideWhenReported, found, view)),
          )
          .map((s) => (
            <StatValue
              key={s.stat}
              label={s.label}
              {...(s.emphasis === true ? { emphasis: true } : {})}
              state={stateOf(s.stat, found, view)}
            />
          ))}
        {stage.respecCost === undefined ? null : (
          <StatValue
            label={`Respec · ${priceLabel(stage.respecCost, view)}`}
            format="decimal1"
            state={priceState(stage.respecCost)}
          />
        )}
      </StatGrid>
      {stage.respecSkipped === undefined ? null : (
        // The stage stays nested without the check; it must not read as checked.
        <Callout tone="warning" title="Respec check could not be calculated for this stage">
          {RESPEC_SKIP_TEXT[stage.respecSkipped]} The tree only adds points to the previous stage.
        </Callout>
      )}
    </Panel>
  );
}
