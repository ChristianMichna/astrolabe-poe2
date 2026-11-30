import type { ItemSpec, NextUpgrade, NextUpgrades } from "@astrolabe/contracts/build";
import type { GuideView } from "@astrolabe/contracts/guide";
import { Badge, Ledger, type LedgerRow, type NumberFormat, type ValueState } from "@astrolabe/ui";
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

/**
 * The usual format from 1 up, three significant digits below, so a small change or price never
 * reads as 0 or 0.0. Formatting only: the value itself is not touched.
 */
export function smallSafe(state: ValueState, format: NumberFormat): NumberFormat {
  return state.status === "ready" && state.value !== 0 && Math.abs(state.value) < 1
    ? "ratio"
    : format;
}

function rows(u: NextUpgrade, metrics: readonly string[], view: GuideView): LedgerRow[] {
  const price = priceState(u.price);
  return [
    {
      id: "gain-per-cost",
      label: "Gain per cost",
      state: measuredState(u.gainPerCost),
      format: "ratio",
      emphasis: true,
    },
    { id: "gain", label: "Weighted gain", state: measuredState(u.gain), format: "ratio" },
    ...metrics.map((m): LedgerRow => {
      const state = deltaState(u.deltas, m);
      return {
        id: `delta-${m}`,
        label: `Change in ${metricLabel(m)}`,
        state,
        format: smallSafe(state, "integer"),
      };
    }),
    // the same format as the other prices of the guide (crafting)
    {
      id: "price",
      label: priceLabel(u.price, view),
      state: price,
      format: smallSafe(price, "decimal1"),
    },
  ];
}

/**
 * A value that is not there must stay visible while the numbers are folded: the summary line says
 * when one of them failed or has no price, so nothing reads as fine that is not.
 */
function MissingBadge({ rows: list }: { rows: readonly LedgerRow[] }) {
  if (list.some((r) => r.state.status === "error")) {
    return <Badge tone="danger">A calculation failed</Badge>;
  }
  if (list.some((r) => r.state.status === "uncalibrated")) {
    return <Badge tone="warning">Uncalibrated</Badge>;
  }
  return null;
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
      {list.status === "ok" && list.entries.length > 0 ? (
        <p className="gear-next__lead">In this order; the numbers on the gear match it.</p>
      ) : null}
      {list.status === "unavailable" ? (
        <p role="status">{list.reason}</p>
      ) : (
        <ol className="gear-next__list">
          {list.entries.map((u) => (
            <li key={`${u.slot}:${u.candidate.fromTier}`} className="gear-next__entry">
              <p className="gear-next__head">
                <span className="gear-next__slot">{u.slot}</span>{" "}
                {u.candidate.item === undefined ? (
                  "left empty"
                ) : (
                  <ItemName item={u.candidate.item} view={view} />
                )}{" "}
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
              {/* The order is what the reader acts on; the measured numbers behind it on request. */}
              <details className="gear-next__numbers">
                <summary>
                  Why this order <MissingBadge rows={rows(u, list.metrics, view)} />
                </summary>
                <Ledger rows={rows(u, list.metrics, view)} />
                {u.unsupportedLines.length === 0 ? null : (
                  <p role="note">
                    Path of Building does not calculate these lines, so the change leaves them out:{" "}
                    {u.unsupportedLines.join(" / ")}
                  </p>
                )}
              </details>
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
