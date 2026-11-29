import type { ItemSpec, NextUpgrade, NextUpgrades } from "@astrolabe/contracts/build";
import type { GuideView } from "@astrolabe/contracts/guide";
import { Badge, Ledger, type LedgerRow, type ValueState } from "@astrolabe/ui";
import { GUIDE_STATS } from "../guide/guide-stats";
import { measuredState } from "../guide/measured";
import { priceLabel, priceState } from "../guide/price";
import { EntityName } from "./GuideText";

/*
 * "What to improve next" of one gear tier (F-04, S7): the next tier's items in the order the
 * server ranked them. Every number comes from the guide (PoB, market or derived) with its
 * provenance; a missing price stays "uncalibrated" and the gain per cost is then not shown.
 */

/** The label of a PoB output from config/web/guide-stats.json, or its PoB name. */
function metricLabel(metric: string): string {
  return GUIDE_STATS.stats.find((s) => s.stat === metric)?.label ?? metric;
}

/** One metric's change: the derived delta with its source, or why it is missing. */
function deltaState(deltas: NextUpgrade["deltas"], metric: string): ValueState {
  if (deltas.status !== "ok") return measuredState(deltas);
  const value = deltas.value[metric];
  if (value === undefined) {
    return { status: "error", message: `${metric} was not measured for this item` };
  }
  return measuredState({ status: "ok", value, source: deltas.source });
}

function rows(u: NextUpgrade, metrics: readonly string[], view: GuideView): LedgerRow[] {
  return [
    {
      id: "gain-per-cost",
      label: "Gain per cost",
      state: measuredState(u.gainPerCost),
      format: "ratio",
      emphasis: true,
    },
    { id: "gain", label: "Weighted gain", state: measuredState(u.gain), format: "ratio" },
    ...metrics.map((m): LedgerRow => ({
      id: `delta-${m}`,
      label: `Change in ${metricLabel(m)}`,
      state: deltaState(u.deltas, m),
    })),
    // the same format as the other prices of the guide (crafting)
    {
      id: "price",
      label: priceLabel(u.price, view),
      state: priceState(u.price),
      format: "decimal1",
    },
  ];
}

function ItemName({ item, view }: { item: ItemSpec; view: GuideView }) {
  return item.kind === "unique" ? (
    <EntityName view={view} entity={{ kind: "uniqueItem", id: item.uniqueId }} />
  ) : (
    <>
      rare <EntityName view={view} entity={{ kind: "baseItem", id: item.baseItemId }} />
    </>
  );
}

export function GearNextUpgrades({
  list,
  view,
}: {
  list: NextUpgrades | undefined;
  view: GuideView;
}) {
  // Guides written before the list existed have none; nothing is made up for them.
  if (list === undefined) return null;
  return (
    <section className="gear-next" aria-label="What to improve next">
      <h3>What to improve next</h3>
      {list.status === "unavailable" ? (
        <p role="status">{list.reason}</p>
      ) : (
        <ol className="gear-next__list">
          {list.entries.map((u) => (
            <li key={`${u.slot}:${u.candidate.fromTier}`} className="gear-next__entry">
              <p className="gear-next__head">
                <span className="gear-next__slot">{u.slot}</span>{" "}
                <ItemName item={u.candidate.item} view={view} />{" "}
                <span className="gear-next__from">from the {u.candidate.fromTier} budget</span>
                {u.notAnUpgrade ? (
                  <>
                    {" "}
                    <Badge tone="warning">Not an upgrade for this tier</Badge>
                  </>
                ) : null}
              </p>
              {u.candidate.with.length === 0 ? null : (
                <p className="gear-next__with">
                  Changes together with{" "}
                  {u.candidate.with.map((w, i) => (
                    <span key={w.slot}>
                      {i === 0 ? "" : ", "}
                      {w.slot}:{" "}
                      {w.item === undefined ? "left empty" : <ItemName item={w.item} view={view} />}
                    </span>
                  ))}
                </p>
              )}
              <Ledger rows={rows(u, list.metrics, view)} />
              {u.unsupportedLines.length === 0 ? null : (
                <p role="note">
                  Path of Building does not calculate these lines, so the change leaves them out:{" "}
                  {u.unsupportedLines.join(" / ")}
                </p>
              )}
            </li>
          ))}
        </ol>
      )}
      {list.status === "ok" && list.notMeasured !== undefined ? (
        <p className="gear-next__more">
          {list.notMeasured} more candidate(s) ranked lower in the screen and were not measured.
        </p>
      ) : null}
    </section>
  );
}
