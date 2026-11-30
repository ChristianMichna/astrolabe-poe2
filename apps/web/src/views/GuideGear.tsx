import { useRef, useState } from "react";
import type { CSSProperties } from "react";
import type { ProgressionStage } from "@astrolabe/contracts/build";
import { GearPaperDoll } from "./GearPaperDoll";
import { CraftingPlanMini } from "./GuideCrafting";
import { GEAR_LAYOUT } from "../guide/gear-layout";
import { rarityOf, toItemView } from "../guide/gear-item";
import { ItemTooltip, Panel, Tabs } from "@astrolabe/ui";
import { Bullets, EntityName } from "./GuideText";
import { RichTextView } from "../guide/RichTextView";
import {
  gearTierSectionKey,
  slotSectionKey,
  type GuideGearEntry,
  type GuideItemCard,
  type GuideView,
} from "@astrolabe/contracts/guide";
import { SectionComments } from "./SectionComments";
import { GearMatrix } from "./GearMatrix";
import { GearNextUpgrades } from "./GearNextUpgrades";
import { GearEndgameNumbers, isEndgameGearTier } from "./GearEndgameNumbers";
import { stageSpan, stagesOfTier } from "../guide/stage-budget";
import { showsAppData } from "../guide/app-data";

/*
 * The gear plan of a guide: one tab per budget tier, one card per slot. The tier follows the stage
 * picker of the page (`stageTier`); the reader can still look at another tier, until the stage
 * changes again. Names and modifier texts
 * come from the server's catalog (`GuideView.gear`); an item the catalog does not know is shown
 * as unavailable, never as its id dressed up as a name.
 */

function RarityNote({ card }: { card: GuideItemCard }) {
  if (rarityOf(card) !== null) return null;
  return (
    <p role="status">
      The game data this app runs with does not know the rarity
      {card.rarityId === undefined ? "" : ` (${card.rarityId})`}; the card is shown plain.
    </p>
  );
}

function Slot({ entry, view }: { entry: GuideGearEntry; view: GuideView }) {
  const plan = view.guide.gear.tiers
    .find((t) => t.budgetTier === entry.budgetTier)
    ?.slots.find((s) => s.slot === entry.slot);
  const slotPlans = view.guide.crafting.filter((p) => p.slot === entry.slot);
  // The plan of the shown budget wins over one that names no budget.
  const craft =
    slotPlans.find((p) => p.tier === entry.budgetTier) ??
    slotPlans.find((p) => p.tier === undefined);
  const dataRelease = view.catalogReleaseId;
  const notes = plan?.guide;
  return (
    <section className="gear-slot" aria-label={entry.slot}>
      <h3>{entry.slot}</h3>
      {entry.target === null ? (
        <p role="status">This item is not in the game data this app runs with.</p>
      ) : (
        <div className="gear-slot__main">
          <div className="gear-slot__card">
            <ItemTooltip
              item={toItemView(
                entry.target,
                `${entry.slot}-target`,
                dataRelease,
                plan?.acquisition,
              )}
            />
            <RarityNote card={entry.target} />
          </div>
          {notes === undefined ? null : (
            <div className="gear-slot__notes guide-prose">
              <p>
                <RichTextView text={notes.why} view={view} />
              </p>
              {notes.statPriorities.length > 0 ? (
                <>
                  <h4>What to look for, in order</h4>
                  <ol>
                    {notes.statPriorities.map((s, i) => (
                      <li key={i}>
                        <EntityName view={view} entity={{ kind: "mod", id: s.modId }} />:{" "}
                        <RichTextView text={s.reason} view={view} />
                      </li>
                    ))}
                  </ol>
                </>
              ) : null}
              <p>
                <strong>Where to get it: </strong>
                <RichTextView text={notes.whereToGet} view={view} />
              </p>
              <Bullets title="Alternatives" items={notes.alternativesNotes} view={view} />
              {notes.upgradeAdvice === undefined ? null : (
                <p>
                  <strong>Upgrading: </strong>
                  <RichTextView text={notes.upgradeAdvice} view={view} />
                </p>
              )}
            </div>
          )}
        </div>
      )}
      {craft === undefined ? null : (
        <details className="gear-slot__craft" open>
          <summary>Crafting plan</summary>
          <CraftingPlanMini plan={craft} view={view} />
        </details>
      )}
      {entry.minimum === undefined || entry.minimum === null ? null : (
        <details>
          <summary>Minimum to get started</summary>
          <ItemTooltip item={toItemView(entry.minimum, `${entry.slot}-minimum`, dataRelease)} />
          <RarityNote card={entry.minimum} />
        </details>
      )}
      {entry.alternatives.length > 0 ? (
        <details>
          <summary>{entry.alternatives.length} alternative(s)</summary>
          <div className="gear-slot__alts">
            {entry.alternatives.map((alt, i) =>
              alt === null ? (
                <p key={i} role="status">
                  This item is not in the game data this app runs with.
                </p>
              ) : (
                <div key={i}>
                  <ItemTooltip item={toItemView(alt, `${entry.slot}-alt-${i}`, dataRelease)} />
                  <RarityNote card={alt} />
                </div>
              ),
            )}
          </div>
        </details>
      ) : null}
      <SectionComments
        sectionKey={slotSectionKey(entry.budgetTier, entry.slot)}
        label={`${entry.slot} notes`}
      />
    </section>
  );
}

export function GearSection({
  view,
  stages,
  stageKey,
  stageTier,
}: {
  view: GuideView;
  stages: readonly ProgressionStage[];
  stageKey: string;
  /** The budget tier of the picked stage; undefined when the guide does not tie them. */
  stageTier: string | undefined;
}) {
  const tiers = [...new Set(view.gear.map((g) => g.budgetTier))];
  // A tier the reader picked by hand holds until another stage is picked (then it is dropped,
  // so going back to the stage shows its own budget again).
  const [picked, setPicked] = useState<string | null>(null);
  const [pickedAt, setPickedAt] = useState(stageKey);
  // Only a guide that ties budgets to stages moves the gear with the stage.
  if (pickedAt !== stageKey && stageTier !== undefined) {
    setPickedAt(stageKey);
    setPicked(null);
  }
  const gearRef = useRef<HTMLDivElement>(null);
  const tier =
    picked ?? (stageTier !== undefined && tiers.includes(stageTier) ? stageTier : (tiers[0] ?? ""));
  if (tiers.length === 0) return null;
  if (!showsAppData(view)) {
    return (
      <Panel title="Gear" kicker="By budget">
        <p role="status">
          Item names and modifier texts come from the current game data. Revalidate this guide to
          see its gear.
        </p>
      </Panel>
    );
  }
  const stage = stages.find((s) => s.key === stageKey);
  return (
    <Panel title="Gear" kicker="By budget">
      {stage === undefined || stageTier === undefined ? null : (
        <p className="gear-stage-note" aria-live="polite">
          {tier === stageTier ? (
            <>
              Showing the <strong>{tier}</strong> budget, the one for {stage.label}.
            </>
          ) : (
            <>
              Showing the <strong>{tier}</strong> budget; {stage.label} uses{" "}
              <button
                type="button"
                className="gear-stage-note__back"
                aria-label={`Show the ${stageTier} budget of ${stage.label}`}
                onClick={() => {
                  setPicked(null);
                  // The button goes away with the note; focus moves to the tab now shown.
                  requestAnimationFrame(() =>
                    gearRef.current
                      ?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
                      ?.focus(),
                  );
                }}
              >
                {stageTier}
              </button>
              .
            </>
          )}
        </p>
      )}
      <div ref={gearRef}>
        <Tabs
          label="Budget tier"
          value={tier}
          onChange={setPicked}
          items={tiers.map((id) => {
            const span = stageSpan(stagesOfTier(id, stages, view));
            const plan = view.guide.gear.tiers.find((t) => t.budgetTier === id);
            const description = plan?.description;
            return {
              id,
              label: id,
              ...(span === undefined ? {} : { hint: span }),
              content: (
                <>
                  {description === undefined ? null : (
                    <p className="gear-tier__description">
                      <RichTextView text={description} view={view} />
                    </p>
                  )}
                  <TierGear entries={view.gear.filter((g) => g.budgetTier === id)} view={view} />
                  {plan !== undefined && isEndgameGearTier(view.guide.gear.tiers, id) ? (
                    <GearEndgameNumbers tier={plan} view={view} />
                  ) : null}
                  <GearNextUpgrades list={plan?.nextUpgrades} view={view} />
                  <SectionComments
                    sectionKey={gearTierSectionKey(id)}
                    label={`${id} gear choice`}
                  />
                </>
              ),
            };
          })}
        />
      </div>
      {view.guide.gear.tiers.every((t) => t.slots.length === 0) ? null : (
        <details className="gear-compare">
          <summary>All slots by budget tier</summary>
          <GearMatrix view={view} />
        </details>
      )}
    </Panel>
  );
}

function TierGear({ entries, view }: { entries: readonly GuideGearEntry[]; view: GuideView }) {
  const [picked, setPicked] = useState<string | null>(null);
  const current = entries.find((e) => e.slot === picked) ?? entries[0];
  return (
    <div className="gear-tier" style={{ "--gear-cols": GEAR_LAYOUT.columns } as CSSProperties}>
      <GearPaperDoll
        entries={entries}
        view={view}
        selected={current?.slot ?? null}
        onSelect={setPicked}
      />
      {current === undefined ? null : <Slot key={current.slot} entry={current} view={view} />}
    </div>
  );
}
