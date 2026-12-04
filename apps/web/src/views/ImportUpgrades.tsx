import { useEffect, useRef, useState } from "react";
import type {
  PobUpgradeJob,
  PobUpgradeView,
  ReviewMeasurement,
  ReviewPathStep,
  ReviewUpgrade,
} from "@astrolabe/contracts/calc";
import {
  Badge,
  Button,
  Callout,
  Ledger,
  Panel,
  StatGrid,
  StatValue,
  type LedgerRow,
  type ValueState,
} from "@astrolabe/ui";
import { ApiError } from "../api/client";
import { UNREACHABLE, startUpgradeReview, upgradeReviewState } from "../api/pob-upgrades";
import { measuredState } from "../guide/measured";
import { priceState } from "../guide/price";
import {
  effectText,
  notCheckedCount,
  otherUpgrades,
  progressText,
  statLabel,
  stepEffect,
  upgradeKey,
} from "../guide/upgrade-review";
import { smallSafe } from "./GearNextUpgrades";

/*
 * Upgrade paths of an imported build (F-18): which market items to buy next, in which order and
 * at what cost. The server tries every priced unique item in the build's gear slots with Path of
 * Building (minutes), so the player starts it; the page shows progress and then the path. The
 * order is what the reader acts on; the measured numbers behind it are folded away.
 */

/** How often the page asks for the state of a running review. */
const POLL_INTERVAL_MS = 1500;
/** Failed state requests in a row (no answer, or a server fault) the page waits out. */
const MAX_POLL_FAILURES = 3;

type Review =
  | { readonly status: "idle" }
  | { readonly status: "running"; readonly job: PobUpgradeJob | undefined }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "done"; readonly view: PobUpgradeView };

const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

/** A request that may well work when asked again: no answer at all, or a fault of the server. */
function passing(error: unknown): boolean {
  return error instanceof ApiError && (error.status === UNREACHABLE || error.status >= 500);
}

/** The state of a running review; a few passing failures in a row are waited out. */
async function stateOf(jobId: string, signal: AbortSignal, pollMs: number): Promise<PobUpgradeJob> {
  for (let failures = 0; ; failures += 1) {
    try {
      return await upgradeReviewState(jobId, signal);
    } catch (error) {
      if (signal.aborted || !passing(error) || failures + 1 >= MAX_POLL_FAILURES) throw error;
      await wait(pollMs, signal);
    }
  }
}

export function ImportUpgrades({
  code,
  pollIntervalMs = POLL_INTERVAL_MS,
}: {
  code: string;
  /** How often to ask for the state of a running review (tests make it short). */
  pollIntervalMs?: number;
}) {
  const [review, setReview] = useState<Review>({ status: "idle" });
  const latest = useRef<AbortController | undefined>(undefined);
  // Leaving the page stops asking; the server's review ends with the next one started.
  useEffect(() => () => latest.current?.abort(), []);
  // The start button goes away with a click: keep keyboard focus in the panel's new content.
  const content = useRef<HTMLDivElement>(null);
  const shown = review.status;
  const started = useRef(false);
  useEffect(() => {
    if (shown === "idle" || !started.current) return;
    content.current?.focus();
  }, [shown]);

  const start = () => {
    latest.current?.abort();
    const controller = new AbortController();
    latest.current = controller;
    started.current = true;
    const { signal } = controller;
    setReview({ status: "running", job: undefined });
    const run = async (): Promise<void> => {
      let job = await startUpgradeReview(code, signal);
      while (job.status === "running") {
        if (!signal.aborted) setReview({ status: "running", job });
        await wait(pollIntervalMs, signal);
        job = await stateOf(job.jobId, signal, pollIntervalMs);
      }
      if (signal.aborted) return;
      setReview(
        job.status === "done"
          ? { status: "done", view: job.view }
          : { status: "error", message: job.error.message },
      );
    };
    run().catch((error: unknown) => {
      if (signal.aborted) return;
      setReview({
        status: "error",
        message: error instanceof Error ? error.message : "The review failed.",
      });
    });
  };

  return (
    <Panel title="What to buy next" kicker="Upgrade paths">
      {review.status === "idle" ? (
        <div className="upgrade-review__start">
          <p className="catalog__note">
            Astrolabe puts every unique item with a market price into your gear slots and lets Path
            of Building measure each one. This takes a few minutes.
          </p>
          <div>
            <Button variant="primary" onClick={start}>
              Find upgrades
            </Button>
          </div>
        </div>
      ) : null}
      {review.status === "idle" ? null : (
        <div ref={content} tabIndex={-1} className="upgrade-review__content">
          {review.status === "running" ? <Progress job={review.job} /> : null}
          {review.status === "error" ? (
            <Callout
              live
              tone="danger"
              title="The upgrade review failed"
              actions={<Button onClick={start}>Try again</Button>}
            >
              {review.message}
            </Callout>
          ) : null}
          {review.status === "done" ? <UpgradeResult view={review.view} /> : null}
        </div>
      )}
    </Panel>
  );
}

function Progress({ job }: { job: PobUpgradeJob | undefined }) {
  const running = job?.status === "running" ? job : undefined;
  return (
    <div className="upgrade-review__progress">
      <p role="status">{running === undefined ? "Starting the review …" : progressText(running)}</p>
      {running !== undefined && running.total > 0 ? (
        <progress max={running.total} value={running.done} aria-label="Review progress" />
      ) : (
        <progress aria-label="Review progress" />
      )}
    </div>
  );
}

const DATE = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });

function MarketLine({ view }: { view: PobUpgradeView }) {
  const { market } = view;
  const numbers = `Numbers from Path of Building ${view.pobVersion}, profile ${view.calcProfile}. Level requirements of the items are not checked.`;
  if (market.status === "unavailable") {
    return (
      <>
        <p className="catalog__note">{numbers}</p>
        <Callout tone="info" title="No market prices">
          {market.reason} Without prices the review cannot rank items by cost.
        </Callout>
      </>
    );
  }
  return (
    <>
      <p className="catalog__note">
        Prices in {market.currencyName} from the {market.league} league, fetched{" "}
        {DATE.format(new Date(market.fetchedAt))}. {numbers}
      </p>
      {market.freshness === "stale" ? (
        <Callout tone="warning" title="These prices are from an older price book">
          The refresh failed
          {market.refreshError === undefined ? "" : `: ${market.refreshError.message}`}.
        </Callout>
      ) : null}
    </>
  );
}

function UpgradeResult({ view }: { view: PobUpgradeView }) {
  const others = otherUpgrades(view);
  return (
    <div className="upgrade-review">
      <MarketLine view={view} />
      <section aria-label="Upgrade path">
        <h3>Buy in this order</h3>
        {view.path.status === "unavailable" ? (
          <p role="status">{view.path.reason}</p>
        ) : (
          <>
            <ol className="gear-next__list">
              {view.path.steps.map((step, i) => (
                <PathStep key={upgradeKey(step)} view={view} step={step} index={i} />
              ))}
            </ol>
            {view.path.skipped.length === 0 ? null : (
              <div className="gear-next__more">
                <p>Left out after measuring them on top of the earlier steps:</p>
                <ul className="import-result__list">
                  {view.path.skipped.map((s) => (
                    <li key={upgradeKey(s)}>
                      {s.name} ({s.slot}
                      {s.variant === undefined ? "" : `, ${s.variant}`}): {s.reason}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </section>
      {others.length === 0 ? null : (
        <section aria-label="Other items worth a look">
          <h3>Other items worth a look</h3>
          <ul className="gear-next__list">
            {others.map((u) => (
              <OtherUpgrade key={upgradeKey(u)} view={view} upgrade={u} />
            ))}
          </ul>
        </section>
      )}
      <NotChecked view={view} />
    </div>
  );
}

function priceText(view: PobUpgradeView): string {
  return view.market.status === "ok" ? `Price in ${view.market.currencyName}` : "Price";
}

function measurementStates(view: PobUpgradeView, m: ReviewMeasurement) {
  const stats = [...Object.keys(view.weights), ...view.guards.map((g) => g.stat)];
  return stats.map((stat) => {
    const value = m.stats[stat];
    const state: ValueState =
      value === undefined
        ? { status: "uncalibrated", reason: `Path of Building did not report ${stat}.` }
        : {
            status: "ready",
            value,
            provenance: {
              kind: "pob",
              pobVersion: m.source.pobVersion,
              calcProfile: m.source.calcProfile,
            },
          };
    return { stat, label: statLabel(stat), state };
  });
}

function PathStep({
  view,
  step,
  index,
}: {
  view: PobUpgradeView;
  step: ReviewPathStep;
  index: number;
}) {
  const effect = stepEffect(view, index);
  const sentence = effect === undefined ? "" : effectText(effect);
  const price = priceState(step.price);
  const total = priceState(step.totalPrice);
  return (
    <li className="gear-next__entry">
      <p className="gear-next__head">
        <span className="gear-next__slot">{step.slot}</span> <strong>{step.name}</strong>
        {step.variant === undefined ? null : (
          <span className="gear-next__from"> ({step.variant})</span>
        )}
      </p>
      {sentence === "" ? null : <p className="upgrade-review__effect">{sentence}</p>}
      <StatGrid compact states={[price, total]}>
        <StatValue label={priceText(view)} state={price} format={smallSafe(price, "decimal1")} />
        <StatValue label="Total so far" state={total} format={smallSafe(total, "decimal1")} />
      </StatGrid>
      {step.after.status === "failed" ? (
        <Callout tone="danger" title="Path of Building could not calculate this step">
          {step.after.error.message}
        </Callout>
      ) : (
        <details className="gear-next__numbers">
          <summary>Numbers after this step</summary>
          <AfterNumbers view={view} measurement={step.after.measurement} />
        </details>
      )}
    </li>
  );
}

function AfterNumbers({
  view,
  measurement,
}: {
  view: PobUpgradeView;
  measurement: ReviewMeasurement;
}) {
  const shown = measurementStates(view, measurement);
  return (
    <StatGrid compact states={shown.map((s) => s.state)}>
      {shown.map((s) => (
        <StatValue key={s.stat} label={s.label} state={s.state} />
      ))}
    </StatGrid>
  );
}

function upgradeRows(view: PobUpgradeView, u: ReviewUpgrade): LedgerRow[] {
  const price = priceState(u.price);
  const metrics = [...Object.keys(view.weights), ...view.guards.map((g) => g.stat)];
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
      const d = u.deltas;
      const value = d.status === "ok" ? d.value[m] : undefined;
      const state: ValueState =
        d.status === "uncalibrated"
          ? { status: "uncalibrated", reason: d.reason }
          : d.status === "failed"
            ? { status: "error", message: d.error.message }
            : value === undefined
              ? { status: "error", message: `${m} was not measured for this item` }
              : measuredState({ status: "ok", value, source: d.source });
      return {
        id: `delta-${m}`,
        label: `Change in ${statLabel(m)}`,
        state,
        format: smallSafe(state, "integer"),
      };
    }),
    { id: "price", label: priceText(view), state: price, format: smallSafe(price, "decimal1") },
  ];
}

function OtherUpgrade({ view, upgrade: u }: { view: PobUpgradeView; upgrade: ReviewUpgrade }) {
  return (
    <li className="gear-next__entry">
      <p className="gear-next__head">
        <span className="gear-next__slot">{u.slot}</span> <strong>{u.name}</strong>
        {u.variant === undefined ? null : (
          <span className="gear-next__from"> ({u.variant})</span>
        )}{" "}
        <UpgradeBadge upgrade={u} />
      </p>
      <details className="gear-next__numbers">
        <summary>Why it is listed here</summary>
        <Ledger rows={upgradeRows(view, u)} />
        {u.unsupportedLines.length === 0 ? null : (
          <p role="note">
            Path of Building does not calculate these lines, so the change leaves them out:{" "}
            {u.unsupportedLines.join(" / ")}
          </p>
        )}
      </details>
    </li>
  );
}

function UpgradeBadge({ upgrade: u }: { upgrade: ReviewUpgrade }) {
  if (u.deltas.status === "failed") return <Badge tone="danger">Could not be calculated</Badge>;
  if (u.opens.length > 0) {
    return <Badge tone="warning">Opens a weakness: {u.opens.map(statLabel).join(", ")}</Badge>;
  }
  if (u.fixes.length > 0) {
    return <Badge tone="success">Fixes {u.fixes.map(statLabel).join(", ")}</Badge>;
  }
  if (u.notAnUpgrade) return <Badge tone="neutral">Not an upgrade</Badge>;
  if (u.gainPerCost.status !== "ok") return <Badge tone="info">No usable price</Badge>;
  return null;
}

function NotChecked({ view }: { view: PobUpgradeView }) {
  const count = notCheckedCount(view);
  if (count === 0) return null;
  return (
    <details className="gear-next__numbers">
      <summary>
        {count} item{count === 1 ? " was" : "s were"} not checked · {view.screened.candidates} tried
        in their slot
      </summary>
      <ul className="import-result__list">
        {view.notChecked.map((n) => (
          <li key={n.code + n.reason}>
            {n.reason} {n.count}× (e.g. {n.examples.map((e) => e.name).join(", ")})
          </li>
        ))}
      </ul>
    </details>
  );
}
