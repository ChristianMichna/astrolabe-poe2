import { useState } from "react";
import { commentAnchor } from "../comments/anchors";
import type { CSSProperties } from "react";
import { ItemTooltip } from "@astrolabe/ui";
import type { GuideGearEntry, GuideView } from "@astrolabe/contracts/guide";
import { GEAR_LAYOUT } from "../guide/gear-layout";
import { rarityOf, toItemView } from "../guide/gear-item";
import { SlotIcon } from "./SlotIcon";

/*
 * The gear as it sits on a character: one framed cell per slot in the arrangement of
 * config/web/gear-layout.json. Hovering or focusing a cell shows the full item card; selecting it
 * opens the slot's notes below. Slots the layout does not know (charms, flasks) go to a strip
 * underneath. Each cell carries the slot's priority (core, important, nice) of its tier as a small
 * tag along the bottom edge. Item images come from the release; the credit is on the credits page. The hover card never takes
 * the pointer (CSS), so moving on to the next slot works at once.
 */

/** Small marks on the cells: slots the tier crafts, and the order in which to upgrade slots. */
export interface CellMarks {
  readonly crafted: ReadonlySet<string>;
  readonly order: ReadonlyMap<string, number>;
}

const NO_MARKS: CellMarks = { crafted: new Set(), order: new Map() };

interface Props {
  readonly entries: readonly GuideGearEntry[];
  readonly view: GuideView;
  readonly selected: string | null;
  readonly onSelect: (slot: string) => void;
  readonly marks?: CellMarks;
}

function cellStyle(slot: string): CSSProperties | undefined {
  const area = GEAR_LAYOUT.slots[slot];
  if (area === undefined) return undefined;
  return {
    gridColumn: `${area.col} / span ${area.colSpan}`,
    gridRow: `${area.row} / span ${area.rowSpan}`,
  };
}

function Cell({
  entry,
  view,
  selected,
  onSelect,
  marks,
}: {
  entry: GuideGearEntry;
  view: GuideView;
  selected: boolean;
  onSelect: (slot: string) => void;
  marks: CellMarks;
}) {
  const crafted = marks.crafted.has(entry.slot);
  const order = marks.order.get(entry.slot);
  const area = GEAR_LAYOUT.slots[entry.slot];
  const rarity = entry.target === null ? "empty" : (rarityOf(entry.target) ?? "normal");
  const icon = GEAR_LAYOUT.icons[entry.slot] ?? "generic";
  const [dismissed, setDismissed] = useState(false);
  const [artBroken, setArtBroken] = useState(false);
  const art = entry.target?.icon;
  const tipId = `gear-tip-${entry.budgetTier}-${entry.slot.replace(/\s+/g, "-")}`;
  const vertical = area === undefined || area.row > 3 ? "up" : "down";
  const side =
    area === undefined ? "center" : area.col > GEAR_LAYOUT.columns / 2 ? "left" : "right";
  const plan = view.guide.gear.tiers
    .find((t) => t.budgetTier === entry.budgetTier)
    ?.slots.find((s) => s.slot === entry.slot);
  return (
    <div
      className="gear-cell"
      style={cellStyle(entry.slot)}
      data-rarity={rarity}
      data-size={
        area === undefined || (area.colSpan === 1 && area.rowSpan === 1) ? "small" : "large"
      }
      {...(area !== undefined && area.rowSpan === 1 && area.colSpan > 1 ? { "data-flat": "" } : {})}
      {...(dismissed ? { "data-dismissed": "" } : {})}
      {...(selected ? { "data-selected": "" } : {})}
      onMouseLeave={() => setDismissed(false)}
      onBlur={() => setDismissed(false)}
      onKeyDown={(e) => {
        if (e.key === "Escape") setDismissed(true);
      }}
    >
      <button
        type="button"
        className="gear-cell__frame"
        {...commentAnchor(`slot:${entry.slot}`, `Gear slot: ${entry.slot}`)}
        aria-pressed={selected}
        aria-label={`${entry.slot}: ${entry.target === null ? "not in game data" : `${rarity} ${entry.target.name ?? entry.target.baseName}`}${crafted ? ", crafted" : ""}${order === undefined ? "" : `, upgrade ${String(order)}`}${plan === undefined ? "" : `, ${plan.priority} priority`}`}
        {...(entry.target === null || selected ? {} : { "aria-describedby": tipId })}
        onClick={() => onSelect(entry.slot)}
      >
        {art !== undefined && !artBroken ? (
          <img
            className="gear-cell__art"
            src={`/api/release-assets/${art}`}
            alt=""
            loading="lazy"
            onError={() => setArtBroken(true)}
          />
        ) : (
          <SlotIcon icon={icon} className="gear-cell__icon" />
        )}
        <span className="gear-cell__slot">{entry.slot}</span>
        {crafted || order !== undefined ? (
          <span className="gear-cell__marks" aria-hidden="true">
            {order === undefined ? null : (
              <span className="gear-mark gear-mark--order" title={`Upgrade order ${String(order)}`}>
                {order}
              </span>
            )}
            {crafted ? (
              <span className="gear-mark gear-mark--craft" title="Crafted: the slot has a plan">
                ⚒
              </span>
            ) : null}
          </span>
        ) : null}
        {plan === undefined ? null : (
          <span
            className="gear-cell__priority"
            data-priority={plan.priority}
            title={`Slot priority: ${plan.priority}`}
            aria-hidden="true"
          >
            {plan.priority}
          </span>
        )}
        {entry.target === null ? (
          <span className="gear-cell__name">Not in game data</span>
        ) : (
          <>
            <span className="gear-cell__name">{entry.target.name ?? entry.target.baseName}</span>
            {entry.target.name === undefined ? null : (
              <span className="gear-cell__base">{entry.target.baseName}</span>
            )}
          </>
        )}
      </button>
      {/* The picked slot's card is the detail beside the doll; a second one on top would cover it. */}
      {entry.target !== null && !selected ? (
        <div
          id={tipId}
          className={`gear-cell__hover gear-cell__hover--${side} gear-cell__hover--${vertical}`}
          role="tooltip"
        >
          <ItemTooltip
            item={toItemView(
              entry.target,
              `${entry.budgetTier}-${entry.slot}-hover`,
              view.catalogReleaseId,
              plan?.acquisition,
            )}
          />
        </div>
      ) : null}
    </div>
  );
}

export function GearPaperDoll({ entries, view, selected, onSelect, marks = NO_MARKS }: Props) {
  const placed = entries.filter((e) => GEAR_LAYOUT.slots[e.slot] !== undefined);
  const others = entries.filter((e) => GEAR_LAYOUT.slots[e.slot] === undefined);
  const rows = Math.max(
    1,
    ...placed.map(
      (e) => (GEAR_LAYOUT.slots[e.slot]?.row ?? 1) + (GEAR_LAYOUT.slots[e.slot]?.rowSpan ?? 1) - 1,
    ),
  );
  return (
    <div className="gear-doll">
      <div
        className="gear-doll__body"
        style={
          {
            "--gear-cols": GEAR_LAYOUT.columns,
            gridTemplateColumns: `repeat(${GEAR_LAYOUT.columns}, var(--gear-cell))`,
            gridTemplateRows: `repeat(${rows}, var(--gear-cell))`,
          } as CSSProperties
        }
      >
        {placed.map((e) => (
          <Cell
            key={e.slot}
            entry={e}
            view={view}
            selected={selected === e.slot}
            onSelect={onSelect}
            marks={marks}
          />
        ))}
      </div>
      {others.length > 0 ? (
        <div className="gear-doll__extras">
          {others.map((e) => (
            <Cell
              key={e.slot}
              entry={e}
              view={view}
              selected={selected === e.slot}
              onSelect={onSelect}
              marks={marks}
            />
          ))}
        </div>
      ) : null}
    </div>
  );
}
