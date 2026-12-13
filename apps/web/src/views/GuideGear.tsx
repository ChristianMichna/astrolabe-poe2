import { useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties } from "react";
import type { NextUpgrades, ProgressionStage } from "@astrolabe/contracts/build";
import { GearPaperDoll, type CellMarks } from "./GearPaperDoll";
import { CraftingPlanBody, gearTitle, planOfSlot } from "./GuideCrafting";
import { GEAR_LAYOUT } from "../guide/gear-layout";
import { rarityOf, toItemView } from "../guide/gear-item";
import { HoverCard, ItemTooltip, Panel, Tabs } from "@astrolabe/ui";
import { Bullets, EntityName } from "./GuideText";
import { RichTextView } from "../guide/RichTextView";
import {
  gearTierSectionKey,
  slotSectionKey,
  type GuideGearEntry,
  type GuideItemCard,
  type GuideView,
} from "@astrolabe/contracts/guide";
import { commentSection } from "../comments/anchors";
import { GearUniquePrice } from "./GearUniquePrice";
import { GearRareTrade } from "./GearRareTrade";
import { SlotUpgrade, UpgradeOrder, upgradeRanks } from "./GearNextUpgrades";
import { GearEndgameNumbers, isEndgameGearTier } from "./GearEndgameNumbers";
import { stageSpan, stagesOfTier } from "../guide/stage-budget";
import { showsAppData } from "../guide/app-data";

/*
 * Gear and crafting of a guide in one place: one tab per budget tier; in it the paper doll, and
 * beside it the picked slot. A slot shows its item (card, what to look for, where to get it,
 * alternatives) or, when the guide crafts it, its crafting plan: the reader switches items and
 * views by click instead of scrolling through every plan. The picked slot and view stay when the
 * tier changes, so the same item can be compared across budgets, and the doll never moves.
 * The tier follows the stage picker of the page (`stageTier`); the reader can still look at
 * another tier, until the stage changes again. Names and modifier texts come from the server's
 * catalog (`GuideView.gear`); an item the catalog does not know is shown as unavailable, never as
 * its id dressed up as a name.
 */

type SlotView = "item" | "craft";

function RarityNote({ card }: { card: GuideItemCard }) {
  if (rarityOf(card) !== null) return null;
  return (
    <p role="status">
      The game data this app runs with does not know the rarity
      {card.rarityId === undefined ? "" : ` (${card.rarityId})`}; the card is shown plain.
    </p>
  );
}

/**
 * An item named in a line, with its full card on hover, focus or click (pinned): a fallback or an
 * alternative of a slot takes one line instead of a whole card.
 */
function ItemMention({
  card,
  id,
  dataRelease,
}: {
  card: GuideItemCard;
  id: string;
  dataRelease: string;
}) {
  const item = toItemView(card, id, dataRelease);
  return (
    <HoverCard card={<ItemTooltip item={item} />}>
      <strong
        className="guide-entity gear-item__alt-name"
        data-kind={card.kind === "unique" ? "uniqueItem" : "baseItem"}
        data-rarity={item.rarity}
      >
        {itemName(card)}
      </strong>
    </HoverCard>
  );
}

function itemName(card: GuideItemCard | null): string {
  if (card === null) return "Not in the game data";
  return card.name ?? card.baseName;
}

/** The item of a slot: its card, the notes on what to look for, then the fallbacks. */
function ItemView({ entry, view }: { entry: GuideGearEntry; view: GuideView }) {
  const plan = view.guide.gear.tiers
    .find((t) => t.budgetTier === entry.budgetTier)
    ?.slots.find((s) => s.slot === entry.slot);
  const dataRelease = view.catalogReleaseId;
  const notes = plan?.guide;
  const minimum = entry.minimum ?? null;
  const hasAdvice =
    notes !== undefined &&
    (notes.alternativesNotes.length > 0 || notes.upgradeAdvice !== undefined);
  const hasFallbacks = hasAdvice || minimum !== null || entry.alternatives.length > 0;
  if (entry.target === null) {
    return <p role="status">This item is not in the game data this app runs with.</p>;
  }
  return (
    <div className="gear-item">
      <div className="gear-item__card">
        <ItemTooltip
          item={toItemView(entry.target, `${entry.slot}-target`, dataRelease, plan?.acquisition)}
        />
        <RarityNote card={entry.target} />
        <GearUniquePrice card={entry.target} />
        <GearRareTrade
          card={entry.target}
          requiredModIds={(notes?.statPriorities ?? [])
            .filter((s) => s.need === "required")
            .map((s) => s.modId)}
        />
      </div>
      {notes === undefined ? null : (
        <div className="gear-item__notes guide-prose">
          <p>
            <RichTextView text={notes.why} view={view} />
          </p>
          {notes.statPriorities.length > 0 ? (
            <>
              {(["required", "optional"] as const).map((need) => {
                const stats = notes.statPriorities.filter((s) => s.need === need);
                return stats.length === 0 ? null : (
                  <div key={need}>
                    <h4>{need === "required" ? "Required" : "Optional, best first"}</h4>
                    <ol>
                      {stats.map((s, i) => (
                        <li key={i}>
                          <EntityName view={view} entity={{ kind: "mod", id: s.modId }} />
                          {s.reason === undefined ? null : (
                            <>
                              : <RichTextView text={s.reason} view={view} />
                            </>
                          )}
                        </li>
                      ))}
                    </ol>
                  </div>
                );
              })}
            </>
          ) : null}
          <p>
            <strong>Where to get it: </strong>
            <RichTextView text={notes.whereToGet} view={view} />
          </p>
        </div>
      )}
      {hasFallbacks ? (
        <div
          className="gear-item__fallbacks guide-prose"
          aria-label={`${entry.slot}: alternatives and upgrades`}
          role="group"
        >
          {notes === undefined || !hasAdvice ? null : (
            <div className="gear-item__advice">
              <Bullets title="Alternatives" items={notes.alternativesNotes} view={view} />
              {notes.upgradeAdvice === undefined ? null : (
                <p>
                  <strong>Upgrading: </strong>
                  <RichTextView text={notes.upgradeAdvice} view={view} />
                </p>
              )}
            </div>
          )}
          {minimum === null ? null : (
            <div className="gear-item__fallback">
              <h4>Minimum to get started</h4>
              <ul className="gear-item__alt-list">
                <li>
                  <ItemMention
                    card={minimum}
                    id={`${entry.slot}-minimum`}
                    dataRelease={dataRelease}
                  />
                </li>
              </ul>
              <RarityNote card={minimum} />
            </div>
          )}
          {entry.alternatives.length === 0 ? null : (
            <div className="gear-item__fallback">
              <h4>
                {entry.alternatives.length === 1
                  ? "1 alternative item"
                  : `${entry.alternatives.length} alternative items`}
              </h4>
              {/* Names only: pointing at one shows its card, as names in the text do. */}
              <ul className="gear-item__alt-list">
                {entry.alternatives.map((alt, i) =>
                  alt === null ? (
                    <li key={i} role="status">
                      This item is not in the game data this app runs with.
                    </li>
                  ) : (
                    <li key={i}>
                      <ItemMention
                        card={alt}
                        id={`${entry.slot}-alt-${i}`}
                        dataRelease={dataRelease}
                      />
                      <RarityNote card={alt} />
                    </li>
                  ),
                )}
              </ul>
            </div>
          )}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The picked slot beside the doll: its name, a switch between the item and its crafting plan, and
 * steps to the previous and next slot, so every item of the tier is one click away.
 */
function SlotDetail({
  entry,
  entries,
  view,
  mode,
  onMode,
  onSlot,
  upgrades,
}: {
  entry: GuideGearEntry;
  entries: readonly GuideGearEntry[];
  view: GuideView;
  upgrades: NextUpgrades | undefined;
  mode: SlotView;
  onMode: (mode: SlotView) => void;
  onSlot: (slot: string) => void;
}) {
  const craft = planOfSlot(view, entry.slot, entry.budgetTier);
  const shown: SlotView = mode === "craft" && craft !== undefined ? "craft" : "item";
  const at = entries.findIndex((e) => e.slot === entry.slot);
  const previous = entries[(at - 1 + entries.length) % entries.length];
  const next = entries[(at + 1) % entries.length];
  const steps = craft?.steps.length ?? 0;
  return (
    <section
      className="gear-detail"
      aria-label={`${entry.slot} details`}
      {...commentSection(slotSectionKey(entry.budgetTier, entry.slot), `${entry.slot}`)}
    >
      <header className="gear-detail__head">
        {/* Said when ‹ › or the doll picks another slot; the buttons keep the focus. */}
        <div className="gear-detail__title" aria-live="polite">
          <p className="gear-detail__slot">{entry.slot}</p>
          <h3 data-rarity={entry.target === null ? "empty" : (rarityOf(entry.target) ?? "normal")}>
            {itemName(entry.target)}
          </h3>
        </div>
        {craft === undefined ? null : (
          <div className="gear-detail__views" role="group" aria-label={`${entry.slot} view`}>
            <button
              type="button"
              className="gear-detail__view"
              aria-pressed={shown === "item"}
              onClick={() => onMode("item")}
            >
              Item
            </button>
            <button
              type="button"
              className="gear-detail__view"
              aria-pressed={shown === "craft"}
              onClick={() => onMode("craft")}
            >
              <span className="gear-mark gear-mark--craft" aria-hidden="true">
                ⚒
              </span>
              Crafting plan
              <span className="gear-detail__count">
                {steps === 1 ? "1 step" : `${steps} steps`}
              </span>
            </button>
          </div>
        )}
        {entries.length < 2 || previous === undefined || next === undefined ? null : (
          <div className="gear-detail__step">
            <button
              type="button"
              className="gear-detail__arrow"
              aria-label={`Previous slot: ${previous.slot}`}
              title={previous.slot}
              onClick={() => onSlot(previous.slot)}
            >
              ‹
            </button>
            <span className="gear-detail__pos">
              {at + 1} / {entries.length}
            </span>
            <button
              type="button"
              className="gear-detail__arrow"
              aria-label={`Next slot: ${next.slot}`}
              title={next.slot}
              onClick={() => onSlot(next.slot)}
            >
              ›
            </button>
          </div>
        )}
      </header>
      <SlotUpgrade list={upgrades} slot={entry.slot} view={view} />
      {shown === "craft" && craft !== undefined ? (
        <CraftingPlanBody plan={craft} view={view} />
      ) : (
        <>
          <ItemView entry={entry} view={view} />
        </>
      )}
    </section>
  );
}

/** The marks on the doll: which slots the tier crafts and in which order to upgrade them. */
function marksOf(view: GuideView, tier: string, entries: readonly GuideGearEntry[]): CellMarks {
  const crafted = new Set(
    entries.filter((e) => planOfSlot(view, e.slot, tier) !== undefined).map((e) => e.slot),
  );
  // The mark is the slot's place in the tier's upgrade order, the same as in the row below the doll.
  const order = upgradeRanks(
    view.guide.gear.tiers.find((t) => t.budgetTier === tier)?.nextUpgrades,
  );
  return { crafted, order };
}

/** The text of a tier, a few lines at first so the doll beside it keeps its place. */
function TierSummary({
  text,
  view,
  open,
  onOpen,
}: {
  text: NonNullable<GuideView["guide"]["gear"]["tiers"][number]["description"]>;
  view: GuideView;
  open: boolean;
  onOpen: (open: boolean) => void;
}) {
  const textRef = useRef<HTMLParagraphElement>(null);
  // The button only when the text is longer than its folded lines (or is open).
  const [clamped, setClamped] = useState(false);
  useLayoutEffect(() => {
    const el = textRef.current;
    if (el !== null && !open) setClamped(el.scrollHeight > el.clientHeight + 1);
  }, [text, open]);
  return (
    <div className="gear-summary" data-open={open ? "" : undefined}>
      <p className="gear-summary__text" ref={textRef}>
        <RichTextView text={text} view={view} />
      </p>
      {clamped || open ? (
        <button
          type="button"
          className="gear-summary__toggle"
          aria-expanded={open}
          onClick={() => onOpen(!open)}
        >
          {open ? "Show less" : "Read the whole tier overview"}
        </button>
      ) : null}
    </div>
  );
}

function TierBoard({
  tier,
  view,
  slot,
  onSlot,
  mode,
  onMode,
}: {
  tier: string;
  view: GuideView;
  slot: string | null;
  onSlot: (slot: string) => void;
  mode: SlotView;
  onMode: (mode: SlotView) => void;
}) {
  const entries = view.gear.filter((g) => g.budgetTier === tier);
  const plan = view.guide.gear.tiers.find((t) => t.budgetTier === tier);
  const current = entries.find((e) => e.slot === slot) ?? entries[0];
  // The overview folds again with another tier, so the doll beside it keeps its place.
  const [summaryOpen, setSummaryOpen] = useState(false);
  const [summaryTier, setSummaryTier] = useState(tier);
  if (summaryTier !== tier) {
    setSummaryTier(tier);
    setSummaryOpen(false);
  }
  const endgame = plan !== undefined && isEndgameGearTier(view.guide.gear.tiers, tier);
  const hasAfter = endgame || plan?.nextUpgrades !== undefined;
  const marks = marksOf(view, tier, entries);
  return (
    <div {...commentSection(gearTierSectionKey(tier), `${tier} gear`)}>
      <div className="gear-board" style={{ "--gear-cols": GEAR_LAYOUT.columns } as CSSProperties}>
        <div className="gear-board__side" data-unstuck={summaryOpen ? "" : undefined}>
          <GearPaperDoll
            entries={entries}
            view={view}
            selected={current?.slot ?? null}
            onSelect={onSlot}
            marks={marks}
          />
          {marks.crafted.size > 0 || marks.order.size > 0 ? (
            <p className="gear-legend">
              {marks.crafted.size > 0 ? (
                <span>
                  <span className="gear-mark gear-mark--craft" aria-hidden="true">
                    ⚒
                  </span>{" "}
                  crafted, plan in the slot
                </span>
              ) : null}
              {marks.order.size > 0 ? (
                <span>
                  <span className="gear-mark gear-mark--order" aria-hidden="true">
                    1
                  </span>{" "}
                  upgrade order
                </span>
              ) : null}
            </p>
          ) : null}
          {plan?.description === undefined ? null : (
            <TierSummary
              text={plan.description}
              view={view}
              open={summaryOpen}
              onOpen={setSummaryOpen}
            />
          )}
        </div>
        {current === undefined ? null : (
          <SlotDetail
            entry={current}
            entries={entries}
            view={view}
            mode={mode}
            onMode={onMode}
            onSlot={onSlot}
            upgrades={plan?.nextUpgrades}
          />
        )}
      </div>
      {hasAfter ? (
        <div className="gear-after">
          {plan !== undefined && endgame ? <GearEndgameNumbers tier={plan} view={view} /> : null}
          <UpgradeOrder
            list={plan?.nextUpgrades}
            selected={current?.slot ?? null}
            onSelect={onSlot}
          />
        </div>
      ) : null}
    </div>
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
  // The slot and its view are the reader's across tiers: the same item, one budget further.
  const [slot, setSlot] = useState<string | null>(null);
  const [mode, setMode] = useState<SlotView>("item");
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
      <Panel title={gearTitle()} kicker="By budget">
        <p role="status">
          Item names and modifier texts come from the current game data. Revalidate this guide to
          see its gear.
        </p>
      </Panel>
    );
  }
  const stage = stages.find((s) => s.key === stageKey);
  const note =
    stage === undefined || stageTier === undefined ? null : (
      <p className="gear-stage-note" aria-live="polite">
        {tier === stageTier ? (
          <>
            The <strong>{tier}</strong> budget is the one for {stage.label}.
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
    );
  return (
    <Panel title={gearTitle()} kicker="By budget" actions={note} className="gear-panel">
      <div ref={gearRef} className="gear-tiers">
        <Tabs
          label="Budget tier"
          value={tier}
          onChange={setPicked}
          items={tiers.map((id) => {
            const span = stageSpan(stagesOfTier(id, stages, view));
            return {
              id,
              label: id,
              ...(span === undefined ? {} : { hint: span }),
              content: (
                <TierBoard
                  tier={id}
                  view={view}
                  slot={slot}
                  onSlot={setSlot}
                  mode={mode}
                  onMode={setMode}
                />
              ),
            };
          })}
        />
      </div>
    </Panel>
  );
}
