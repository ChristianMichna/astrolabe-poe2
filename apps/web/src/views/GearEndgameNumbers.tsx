import type { GearPlan } from "@astrolabe/contracts/build";
import type { GuideView } from "@astrolabe/contracts/guide";
import { Panel, StatGrid, StatValue } from "@astrolabe/ui";
import { GUIDE_STATS } from "../guide/guide-stats";
import { type Measurement, shownStats, statState } from "../guide/stat-state";

/*
 * The extra endgame numbers of the last gear tier (config/web/guide-stats.json
 * `endgameGearProfiles`, e.g. uber): S7 measures the endgame build wearing this tier's gear with
 * them. They are informational, no gate reads them. A calculation that is missing (an older guide)
 * or failed is shown as such, never as 0.
 */

type Tier = GearPlan["tiers"][number];

/** Only the last gear tier is the endgame build with its gear; S7 measures only it with these. */
export function isEndgameGearTier(tiers: readonly Tier[], budgetTier: string): boolean {
  return tiers.length > 0 && tiers.at(-1)?.budgetTier === budgetTier;
}

export function GearEndgameNumbers({ tier, view }: { tier: Tier; view: GuideView }) {
  return (
    <>
      {GUIDE_STATS.endgameGearProfiles.map((extra) => {
        const outcome = tier.calcs[extra.profile];
        const m: Measurement | undefined = outcome?.status === "ok" ? { outcome } : undefined;
        const shown =
          m === undefined
            ? []
            : shownStats(m, view).map((s) => ({ ...s, state: statState(s.stat, m, view) }));
        return (
          <Panel
            key={extra.profile}
            variant="recessed"
            title={extra.label}
            kicker={`Profile ${extra.profile} · measured with the ${tier.budgetTier} gear`}
          >
            {outcome === undefined ? (
              <p role="status">
                Not calculated: this guide has no {extra.profile} measurement of this gear.
              </p>
            ) : outcome.status === "failed" ? (
              <p role="status">
                Calculation failed ({outcome.error.code}): {outcome.error.message}
              </p>
            ) : null}
            {m === undefined ? null : (
              <StatGrid compact states={shown.map((s) => s.state)}>
                {shown.map((s) => (
                  <StatValue
                    key={s.stat}
                    label={s.label}
                    {...(s.emphasis === true ? { emphasis: true } : {})}
                    state={s.state}
                  />
                ))}
              </StatGrid>
            )}
          </Panel>
        );
      })}
    </>
  );
}
