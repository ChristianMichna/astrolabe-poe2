import type { ReactNode } from "react";
import { createContext, useContext } from "react";
import { Badge } from "./Badge";
import { ProvenanceBadge } from "./Provenance";
import type { NumberFormat, ProvenanceView, ValueState } from "./provenance-model";
import { formatNumber, provenanceLabel } from "./provenance-model";
import "./stat-value.css";

/** Set by a compact StatGrid: its readouts leave the source to the grid's one line. */
const CompactContext = createContext(false);

export interface StatValueProps {
  readonly label: string;
  readonly state: ValueState;
  readonly format?: NumberFormat;
  /** Emphasised stats (e.g. DPS) get the large display size. */
  readonly emphasis?: boolean;
}

/** One key figure with its provenance and explicit loading/error/uncalibrated states. */
export function StatValue({ label, state, format = "integer", emphasis = false }: StatValueProps) {
  const compact = useContext(CompactContext);
  const classes = ["ef-stat", `ef-stat--${state.status}`, emphasis ? "ef-stat--emphasis" : ""]
    .filter(Boolean)
    .join(" ");
  // In a compact grid the source is shown once under the grid; the cell keeps it as its tooltip.
  const title =
    compact && state.status === "ready" && Number.isFinite(state.value)
      ? `${provenanceLabel(state.provenance)}${state.stale === true ? " · Outdated after patch" : ""}`
      : undefined;
  return (
    <div
      className={classes}
      aria-busy={state.status === "loading" || undefined}
      {...(title === undefined ? {} : { title })}
    >
      <dt className="ef-stat__label">{label}</dt>
      <dd className="ef-stat__value">
        <StatBody state={state} format={format} compact={compact} />
      </dd>
    </div>
  );
}

function StatBody({
  state,
  format,
  compact,
}: {
  state: ValueState;
  format: NumberFormat;
  compact: boolean;
}) {
  switch (state.status) {
    case "ready":
      if (!Number.isFinite(state.value)) {
        return (
          <>
            <span className="ef-stat__status-text">Invalid value</span>
            <span className="ef-stat__meta ef-stat__meta--error">
              Source returned a non-finite value
            </span>
          </>
        );
      }
      return (
        <>
          <span className="ef-stat__number ef-numeric">{formatNumber(state.value, format)}</span>
          {compact ? null : (
            <span className="ef-stat__meta">
              <ProvenanceBadge provenance={state.provenance} />
              {state.stale ? <Badge tone="warning">Outdated after patch</Badge> : null}
            </span>
          )}
        </>
      );
    case "loading":
      return (
        <>
          <span className="ef-stat__placeholder" aria-hidden="true" />
          <span className="ef-stat__meta ef-stat__meta--status">Calculating …</span>
        </>
      );
    case "error":
      return (
        <>
          <span className="ef-stat__status-text">Value unavailable</span>
          <span className="ef-stat__meta ef-stat__meta--error">{state.message}</span>
        </>
      );
    case "uncalibrated":
      return (
        <>
          <span className="ef-stat__status-text">Uncalibrated</span>
          <span className="ef-stat__meta ef-stat__meta--status">{state.reason}</span>
        </>
      );
  }
}

export interface StatGridProps {
  readonly children: ReactNode;
  /**
   * Small readouts without a source line each. Give `states` too: the grid then shows each
   * distinct source once, and one "Outdated after patch" note if any value is, under the readouts.
   */
  readonly compact?: boolean;
  /** The states of the readouts, for the one source line of a compact grid. */
  readonly states?: readonly ValueState[];
}

/** The distinct provenances of the ready values (first seen first) and whether any is outdated. */
export function summariseSources(states: readonly ValueState[]): {
  readonly provenances: readonly ProvenanceView[];
  readonly stale: boolean;
} {
  const seen = new Map<string, ProvenanceView>();
  let stale = false;
  for (const state of states) {
    if (state.status !== "ready" || !Number.isFinite(state.value)) continue;
    const key = provenanceLabel(state.provenance);
    if (!seen.has(key)) seen.set(key, state.provenance);
    if (state.stale === true) stale = true;
  }
  return { provenances: [...seen.values()], stale };
}

/** Groups StatValues as a description list. */
export function StatGrid({ children, compact = false, states }: StatGridProps) {
  if (!compact) return <dl className="ef-stat-grid">{children}</dl>;
  const { provenances, stale } = summariseSources(states ?? []);
  return (
    <div className="ef-stat-block">
      <CompactContext.Provider value={true}>
        <dl className="ef-stat-grid ef-stat-grid--compact">{children}</dl>
      </CompactContext.Provider>
      {provenances.length === 0 ? null : (
        <p className="ef-stat-block__sources">
          {provenances.map((p) => (
            <ProvenanceBadge key={provenanceLabel(p)} provenance={p} />
          ))}
          {stale ? <Badge tone="warning">Outdated after patch</Badge> : null}
        </p>
      )}
    </div>
  );
}
