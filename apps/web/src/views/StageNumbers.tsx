import type {
  ProgressionStage,
  RespecDeclined,
  RespecDeclineReason,
  RespecSkipReason,
} from "@astrolabe/contracts/build";
import type { GuideView } from "@astrolabe/contracts/guide";
import { Callout, Panel, StatGrid, StatValue } from "@astrolabe/ui";
import type { ValueState } from "@astrolabe/ui";
import { EntityMention } from "../guide/EntityMention";
import { GUIDE_STATS, shownCalc } from "../guide/guide-stats";
import { measuredState } from "../guide/measured";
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

/** Why a measured respec was turned down, in the player's words (one line per reason). */
const RESPEC_DECLINE_TEXT: Readonly<Record<RespecDeclineReason, string>> = {
  gain_below_threshold: "The re-pick does not gain enough on the measured stat for this stage.",
  score_not_better: "The re-picked tree does not score better overall than the current one.",
  adds_floor_violation: "The re-picked tree misses a minimum the current tree meets.",
  refund_too_large: "The re-pick would refund more passive points than a respec here allows.",
};

/** The configured label of a PoB output name, or the name itself when no stat row has it. */
const statLabel = (stat: string): string =>
  GUIDE_STATS.stats.find((s) => s.stat === stat)?.label ?? stat;

/**
 * A respec the stage measured and the rule turned down: the reasons, the passives the player keeps,
 * the rule's metric in this stage's and the re-picked tree (both from their stored PoB results) and
 * the derived gain. A missing result, a failed calculation and an uncalibrated or failed gain are
 * each shown as what they are, never as 0 or left out.
 */
function RespecDeclinedNote({
  declined,
  stage,
  view,
}: {
  declined: RespecDeclined;
  stage: ProgressionStage;
  view: GuideView;
}) {
  const label = statLabel(declined.metric);
  const cells: {
    key: string;
    label: string;
    format: "integer" | "ratio";
    state: ValueState;
  }[] = [
    ...Object.entries(declined.alternative.calcs).flatMap(([profile, alternative]) => {
      const current = stage.calcs[profile];
      const currentM: Measurement =
        current === undefined
          ? { missing: `This stage has no calculation for profile ${profile}.` }
          : { outcome: current };
      return [
        {
          key: `${profile}:current`,
          label: `${label} · this stage · ${profile}`,
          format: "integer" as const,
          state: statState(declined.metric, currentM, view),
        },
        {
          key: `${profile}:re-pick`,
          label: `${label} · re-picked tree · ${profile}`,
          format: "integer" as const,
          state: statState(declined.metric, { outcome: alternative }, view),
        },
      ];
    }),
    {
      key: "gain",
      label: `Re-pick gain on ${label} (%)`,
      format: "ratio" as const,
      state: measuredState(declined.gain, 100),
    },
  ];
  return (
    <Callout tone="info" title="Respec considered, previous tree kept">
      <p>The re-pick of the tree was calculated and turned down:</p>
      <ul className="stage-respec__list">
        {declined.reasons.map((r) => (
          <li key={r}>{RESPEC_DECLINE_TEXT[r]}</li>
        ))}
      </ul>
      <p>Passives you keep instead of refunding them:</p>
      <ul className="stage-respec__list">
        {declined.refunds.map((id) => (
          <li key={id}>
            <EntityMention view={view} entity={{ kind: "passiveNode", id }} />
          </li>
        ))}
      </ul>
      <StatGrid compact states={cells.map((c) => c.state)}>
        {cells.map((c) => (
          <StatValue key={c.key} label={c.label} format={c.format} state={c.state} />
        ))}
      </StatGrid>
    </Callout>
  );
}

export function StageNumbers({ stage, view }: { stage: ProgressionStage; view: GuideView }) {
  const found = shownCalc(stage);
  const m: Measurement =
    found === undefined
      ? { missing: "This stage has no calculation for the shown profiles." }
      : { outcome: found.outcome };
  const shown = shownStats(m, view).map((s) => ({ ...s, state: statState(s.stat, m, view) }));
  const respec = stage.respecCost === undefined ? undefined : priceState(stage.respecCost);
  const states = [...shown.map((s) => s.state), ...(respec === undefined ? [] : [respec])];
  return (
    <Panel title="Numbers" {...(found === undefined ? { kicker: "No calculation" } : {})}>
      <StatGrid compact states={states}>
        {shown.map((s) => (
          <StatValue
            key={s.stat}
            label={s.label}
            {...(s.emphasis === true ? { emphasis: true } : {})}
            state={s.state}
          />
        ))}
        {stage.respecCost === undefined || respec === undefined ? null : (
          <StatValue
            label={`Respec · ${priceLabel(stage.respecCost, view)}`}
            format="decimal1"
            state={respec}
          />
        )}
      </StatGrid>
      {stage.respecs.length === 0 ? null : (
        // An accepted respec has no cost figure; the player still needs to see which points go.
        <Callout tone="info" title="Respec at the start of this stage">
          <p>
            Refund {stage.respecs.length} passive point{stage.respecs.length === 1 ? "" : "s"} and
            take the tree of this stage:
          </p>
          <ul className="stage-respec__list">
            {stage.respecs.map((id) => (
              <li key={id}>
                <EntityMention view={view} entity={{ kind: "passiveNode", id }} />
              </li>
            ))}
          </ul>
        </Callout>
      )}
      {stage.respecSkipped === undefined ? null : (
        // The stage stays nested without the check; it must not read as checked.
        <Callout tone="warning" title="Respec check could not be calculated for this stage">
          {RESPEC_SKIP_TEXT[stage.respecSkipped]}
        </Callout>
      )}
      {stage.respecDeclined === undefined ? null : (
        // A considered and declined respec is a decision, not a problem: neutral, not a warning.
        <RespecDeclinedNote declined={stage.respecDeclined} stage={stage} view={view} />
      )}
    </Panel>
  );
}
