import type { ProgressionStage, RespecSkipReason } from "@astrolabe/contracts/build";
import type { GuideView } from "@astrolabe/contracts/guide";
import { Callout, Panel, StatGrid, StatValue } from "@astrolabe/ui";
import { shownCalc } from "../guide/guide-stats";
import { type Measurement, shownStats, statState } from "../guide/stat-state";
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

export function StageNumbers({ stage, view }: { stage: ProgressionStage; view: GuideView }) {
  const found = shownCalc(stage);
  const m: Measurement =
    found === undefined
      ? { missing: "This stage has no calculation for the shown profiles." }
      : { outcome: found.outcome };
  return (
    <Panel
      title="Numbers"
      kicker={found === undefined ? "No calculation" : `Profile ${found.profile}`}
    >
      <StatGrid>
        {shownStats(m, view).map((s) => (
          <StatValue
            key={s.stat}
            label={s.label}
            {...(s.emphasis === true ? { emphasis: true } : {})}
            state={statState(s.stat, m, view)}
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
          {RESPEC_SKIP_TEXT[stage.respecSkipped]}
        </Callout>
      )}
    </Panel>
  );
}
