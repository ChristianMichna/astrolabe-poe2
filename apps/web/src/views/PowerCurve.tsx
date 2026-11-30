import type { ProgressionStage } from "@astrolabe/contracts/build";
import type { GuideView } from "@astrolabe/contracts/guide";
import { Panel, ProvenanceBadge } from "@astrolabe/ui";
import { GUIDE_STATS } from "../guide/guide-stats";

/*
 * How the build grows: one small chart per emphasised engine number, a point per progression stage,
 * the stages evenly along the axis and named there, each point with its value. Values are read from the stored Path of Building results, the same as the stage
 * numbers. A stage without a result for the stat has no point (a gap), never a zero.
 */

interface Point {
  readonly key: string;
  readonly levels: readonly [number, number];
  readonly label: string;
  readonly value: number | undefined;
}

interface Series {
  readonly profile: string;
  readonly pobVersion: string;
  readonly points: Point[];
}

/** One calc profile per chart, so every point of a curve has the source the badge names. */
function seriesOf(
  stat: string,
  stages: readonly ProgressionStage[],
  view: GuideView,
): Series | undefined {
  for (const profile of GUIDE_STATS.calcProfiles) {
    let pobVersion: string | undefined;
    const points = stages.map((stage): Point => {
      const outcome = stage.calcs[profile];
      const result = outcome?.status === "ok" ? view.results[outcome.calcId] : undefined;
      const value = result?.stats[stat];
      if (value !== undefined && pobVersion === undefined) pobVersion = result?.pobVersion;
      return { key: stage.key, levels: stage.levelRange, label: stage.label, value };
    });
    if (pobVersion !== undefined) return { profile, pobVersion, points };
  }
  return undefined;
}

const W = 360;
const H = 156;
/** Room under the axis for two lines of stage label (name, level band). */
const PAD = { l: 22, r: 22, t: 22, b: 36 };

const fmtFull = new Intl.NumberFormat("en-US");
const fmtCompact = new Intl.NumberFormat("en-US", { notation: "compact" });

function Chart({
  title,
  series,
  selected,
}: {
  title: string;
  series: Series;
  selected: string | undefined;
}) {
  const { points } = series;
  const known = points.filter((p): p is Point & { value: number } => p.value !== undefined);
  if (known.length === 0) return null;
  const maxV = Math.max(...known.map((p) => p.value));
  // Stages sit evenly on the axis, in their order: the reader looks for "Act 3", not for a level.
  const x = (index: number): number =>
    PAD.l + (points.length < 2 ? 0.5 : index / (points.length - 1)) * (W - PAD.l - PAD.r);
  const y = (v: number): number => H - PAD.b - (maxV <= 0 ? 0 : v / maxV) * (H - PAD.t - PAD.b);
  // A gap in the data breaks the line instead of bridging it.
  const runs: { index: number; value: number }[][] = [];
  points.forEach((p, index) => {
    if (p.value === undefined) runs.push([]);
    else (runs[runs.length - 1] ?? runs[runs.push([]) - 1])?.push({ index, value: p.value });
  });
  // The headline is the value of the last stage; without one there is no headline, never an older value.
  const lastPoint = points[points.length - 1];
  const last = lastPoint?.value === undefined ? undefined : lastPoint;
  const summary = points
    .map(
      (p) =>
        `${p.label}: ${p.value === undefined ? "no result" : fmtFull.format(Math.round(p.value))}`,
    )
    .join("; ");
  return (
    <figure className="power-curve__chart">
      <figcaption>
        <span>{title}</span>
        {last?.value === undefined ? null : (
          <strong title={last.label}>{fmtCompact.format(last.value)}</strong>
        )}
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title} by stage. ${summary}`}>
        <line
          className="power-curve__axis"
          x1={PAD.l}
          x2={W - PAD.r}
          y1={H - PAD.b}
          y2={H - PAD.b}
        />
        {runs
          .filter((r) => r.length > 1)
          .map((r, i) => (
            <polyline
              key={i}
              className="power-curve__line"
              points={r.map((p) => `${x(p.index)},${y(p.value)}`).join(" ")}
            />
          ))}
        {points.map((p, index) => {
          const current = p.key === selected;
          return (
            <g
              key={p.key}
              className={
                current ? "power-curve__stage power-curve__stage--current" : "power-curve__stage"
              }
            >
              {current ? (
                <line
                  className="power-curve__marker"
                  x1={x(index)}
                  x2={x(index)}
                  y1={PAD.t - 4}
                  y2={H - PAD.b}
                />
              ) : null}
              {p.value === undefined ? null : (
                <>
                  <circle
                    className="power-curve__dot"
                    cx={x(index)}
                    cy={y(p.value)}
                    r={current ? 4 : 3}
                  >
                    <title>{`${p.label}: ${fmtFull.format(Math.round(p.value))}`}</title>
                  </circle>
                  <text
                    className="power-curve__value"
                    x={x(index)}
                    y={y(p.value) - 8}
                    textAnchor="middle"
                  >
                    {fmtCompact.format(p.value)}
                  </text>
                </>
              )}
              <text
                className="power-curve__tick"
                x={x(index)}
                y={H - PAD.b + 13}
                textAnchor="middle"
              >
                {p.label}
              </text>
              <text
                className="power-curve__tick power-curve__tick--level"
                x={x(index)}
                y={H - PAD.b + 25}
                textAnchor="middle"
              >
                {`Lv ${String(p.levels[0])}–${String(p.levels[1])}`}
              </text>
            </g>
          );
        })}
      </svg>
      <ProvenanceBadge
        provenance={{ kind: "pob", pobVersion: series.pobVersion, calcProfile: series.profile }}
      />
    </figure>
  );
}

/** `selected`: the stage the reader is at (the guide's stage picker); its point is marked. */
export function PowerCurve({ view, selected }: { view: GuideView; selected?: string | undefined }) {
  const stages = [...view.guide.progression.stages].sort((a, b) => a.order - b.order);
  const charts = GUIDE_STATS.stats
    .filter((s) => s.emphasis === true)
    .flatMap((s) => {
      // The same rule as the stage numbers: a minion build reports the minions' damage, and the
      // player's own damage (0) is not a curve worth drawing.
      if (
        s.hideWhenReported !== undefined &&
        seriesOf(s.hideWhenReported, stages, view) !== undefined
      )
        return [];
      const series = seriesOf(s.stat, stages, view);
      return series === undefined ? [] : [{ s, series }];
    });
  if (charts.length === 0) return null;
  return (
    <Panel title="Power curve" kicker="How the build grows">
      <div className="power-curve">
        {charts.map(({ s, series }) => (
          <Chart key={s.stat} title={s.label} series={series} selected={selected} />
        ))}
      </div>
    </Panel>
  );
}
