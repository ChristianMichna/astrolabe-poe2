import type { ItemSpec, NextUpgrade, NextUpgrades } from "@astrolabe/contracts/build";
import type { GuideView } from "@astrolabe/contracts/guide";
import { Ledger, type LedgerRow, type NumberFormat, type ValueState } from "@astrolabe/ui";
import { GUIDE_STATS } from "../guide/guide-stats";
import { measuredState } from "../guide/measured";
import { priceLabel, priceState } from "../guide/price";
import { EntityName } from "./GuideText";

/*
 * "What to improve next" (F-04, S7) lives in the gear view: the doll marks each slot with its
 * place in the order, a row under the doll lists the order, and the picked slot says in plain words
 * what its next item gains. The measured numbers with their provenance stay one click away; a
 * price that is not there is left out, a calculation that failed is said (never shown as 0).
 */

/** The ranked upgrades of a tier: a slot's place counts the entries before it, as the list does. */
export function upgradeRanks(list: NextUpgrades | undefined): Map<string, number> {
  const ranks = new Map<string, number>();
  if (list?.status === "ok") {
    list.entries.forEach((u, i) => {
      if (!u.notAnUpgrade && !ranks.has(u.slot)) ranks.set(u.slot, i + 1);
    });
  }
  return ranks;
}

/** The phrase for a change of one PoB output: config `gainLabel`, else its label, else its name. */
function gainLabel(metric: string): string | undefined {
  const stat = GUIDE_STATS.stats.find((s) => s.stat === metric);
  return stat === undefined ? undefined : (stat.gainLabel ?? stat.label.toLowerCase());
}

/** The label of a PoB output from config/web/guide-stats.json, or its PoB name. */
function metricLabel(metric: string): string {
  return GUIDE_STATS.stats.find((s) => s.stat === metric)?.label ?? metric;
}

const WHOLE = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const SMALL = new Intl.NumberFormat("en-US", { maximumSignificantDigits: 2 });

/** "+906" / "−2.5": whole numbers from 1 up, two significant digits below, so no change reads as 0. */
export function signed(value: number): string {
  const text = (Math.abs(value) < 1 ? SMALL : WHOLE).format(Math.abs(value));
  return `${value < 0 ? "−" : "+"}${text}`;
}

/**
 * The change an upgrade brings as plain words ("+906 damage, +651 effective health"), only the
 * outputs the config names a phrase for and only the ones that changed. Empty when the change was
 * not measured; the reason is then in `measuredIssue`.
 */
export function gainText(u: NextUpgrade, metrics: readonly string[]): string {
  if (u.deltas.status !== "ok") return "";
  const value = u.deltas.value;
  return metrics
    .flatMap((m) => {
      const label = gainLabel(m);
      const v = value[m];
      return label === undefined || v === undefined || v === 0 ? [] : [`${signed(v)} ${label}`];
    })
    .join(", ");
}

/** Why the change is not shown: a failed or missing calculation, said once. */
function measuredIssue(u: NextUpgrade): { failed: boolean; message: string } | null {
  if (u.deltas.status === "ok") return null;
  return u.deltas.status === "failed"
    ? { failed: true, message: u.deltas.error.message }
    : { failed: false, message: u.deltas.reason };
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

/** One metric's change: the derived delta with its source, or why it is missing. */
function deltaState(deltas: NextUpgrade["deltas"], metric: string): ValueState {
  if (deltas.status !== "ok") return measuredState(deltas);
  const value = deltas.value[metric];
  if (value === undefined) {
    return { status: "error", message: `${metric} was not measured for this item` };
  }
  return measuredState({ status: "ok", value, source: deltas.source });
}

/** The measured numbers behind the plain words, with their sources; a missing price is not a row. */
function detailRows(u: NextUpgrade, metrics: readonly string[], view: GuideView): LedgerRow[] {
  const price = priceState(u.price);
  return [
    ...metrics.map((m): LedgerRow => {
      const state = deltaState(u.deltas, m);
      return {
        id: `delta-${m}`,
        label: `Change in ${metricLabel(m)}`,
        state,
        format: smallSafe(state, "integer"),
      };
    }),
    ...(price.status === "ready"
      ? [
          {
            id: "price",
            label: priceLabel(u.price, view),
            state: price,
            format: smallSafe(price, "decimal1"),
          } satisfies LedgerRow,
        ]
      : []),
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

/**
 * The next items for the picked slot: what to buy or craft next, what it gains in words, and
 * (folded) the measured numbers. Nothing when the slot has no entry in the tier's list.
 */
export function SlotUpgrade({
  list,
  slot,
  view,
}: {
  list: NextUpgrades | undefined;
  slot: string;
  view: GuideView;
}) {
  if (list?.status !== "ok") return null;
  const ranks = upgradeRanks(list);
  const entries = list.entries.filter((u) => u.slot === slot);
  // A slot without an entry keeps the same box, so the item card never jumps between slots.
  if (entries.length === 0) {
    return (
      <div className="gear-upgrades" aria-label={`${slot}: next upgrade`} role="group">
        <section className="gear-upgrade" data-skip="">
          <div className="gear-upgrade__line">
            <p className="gear-upgrade__what">No upgrade planned for this slot.</p>
          </div>
        </section>
      </div>
    );
  }
  return (
    <div className="gear-upgrades" aria-label={`${slot}: next upgrade`} role="group">
      {entries.map((u) => {
        const rank = ranks.get(slot);
        const text = gainText(u, list.metrics);
        const issue = measuredIssue(u);
        // Numbers only where something was measured; why one was not is said on the line.
        const rows = issue === null ? detailRows(u, list.metrics, view) : [];
        const price = u.price.status === "ok" ? u.price.value : null;
        const currency =
          price === null
            ? null
            : (view.names[`baseItem:${price.currencyItemId}`] ?? price.currencyItemId);
        return (
          <section
            key={`${u.slot}:${u.candidate.fromTier}`}
            className="gear-upgrade"
            data-skip={u.notAnUpgrade ? "" : undefined}
          >
            <div className="gear-upgrade__line">
              <p className="gear-upgrade__what">
                {rank === undefined ? null : (
                  <span
                    className="gear-mark gear-mark--order"
                    title={`Number ${String(rank)} in the upgrade order`}
                  >
                    {rank}
                  </span>
                )}
                <strong>{u.notAnUpgrade ? "Not an upgrade yet" : "Next upgrade"}:</strong>{" "}
                {u.candidate.item === undefined ? (
                  "leave the slot empty"
                ) : (
                  <ItemName item={u.candidate.item} view={view} />
                )}{" "}
                <span className="gear-upgrade__from">
                  ({u.candidate.fromTier} budget
                  {u.candidate.with.length === 0
                    ? ""
                    : `, together with ${u.candidate.with.map((w) => w.slot).join(", ")}`}
                  )
                </span>
              </p>
              <p className="gear-upgrade__facts">
                {text === "" ? null : <span className="gear-upgrade__gain">{text}</span>}
                {currency === null || price === null ? null : (
                  <span className="gear-upgrade__price" title="Market price">
                    about {WHOLE.format(price.amount)} {currency}
                  </span>
                )}
                {issue === null ? null : (
                  <span
                    className="gear-upgrade__issue"
                    role={issue.failed ? "alert" : undefined}
                    title={issue.message}
                  >
                    {issue.failed ? "Calculation failed" : "Not measured"}
                  </span>
                )}
              </p>
            </div>
            {rows.length === 0 && u.unsupportedLines.length === 0 ? null : (
              <details className="gear-upgrade__more">
                <summary>How this was measured</summary>
                <Ledger rows={rows} />
                {u.unsupportedLines.length === 0 ? null : (
                  <p role="note">
                    Path of Building does not calculate these lines, so the change leaves them out:{" "}
                    {u.unsupportedLines.join(" / ")}
                  </p>
                )}
              </details>
            )}
          </section>
        );
      })}
    </div>
  );
}

/**
 * The upgrade order as a row under the doll: one button per slot, best first, that picks the slot.
 * Older guides without the list show nothing; a tier without one says why in one muted line.
 */
export function UpgradeOrder({
  list,
  selected,
  onSelect,
}: {
  list: NextUpgrades | undefined;
  selected: string | null;
  onSelect: (slot: string) => void;
}) {
  if (list === undefined) return null;
  if (list.status === "unavailable") {
    return (
      <p className="gear-order gear-order--none" role="status">
        {list.reason}
      </p>
    );
  }
  const ranks = upgradeRanks(list);
  const slots = [...ranks.entries()].sort((a, b) => a[1] - b[1]);
  if (slots.length === 0) return null;
  return (
    <nav className="gear-order" aria-label="Upgrade order">
      <span className="gear-order__title">Upgrade next</span>
      <ol className="gear-order__list">
        {slots.map(([slot, rank]) => (
          <li key={slot}>
            <button
              type="button"
              className="gear-order__slot"
              aria-current={slot === selected ? "true" : undefined}
              onClick={() => onSelect(slot)}
            >
              <span className="gear-mark gear-mark--order" aria-hidden="true">
                {rank}
              </span>
              {slot}
            </button>
          </li>
        ))}
      </ol>
    </nav>
  );
}
