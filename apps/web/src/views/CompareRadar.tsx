import type { RadarSeries } from "../guide/compare-radar";

/*
 * The radar itself: axes around a centre, one polygon per series. Positions are relative to the
 * other compared builds (see guide/compare-radar.ts), so the rings carry no numbers; each corner
 * names the series and the axis in its tooltip, and the table next to the chart has the values.
 */

const SIZE = 340;
const CENTRE = SIZE / 2;
const RADIUS = 112;
const LABEL_GAP = 18;
/** Room left and right of the chart for the axis names (the longest is "Affordability"). */
const SIDE = 70;
const RINGS = [0.25, 0.5, 0.75, 1] as const;
/** Series colours are drawn from the CSS (`.compare-radar__series--N`), cycling past this many. */
export const RADAR_SERIES_STYLES = 5;

export function seriesStyle(index: number): number {
  return index % RADAR_SERIES_STYLES;
}

function corner(axis: number, count: number, scale: number): { x: number; y: number } {
  const angle = -Math.PI / 2 + (axis / count) * 2 * Math.PI;
  return {
    x: CENTRE + Math.cos(angle) * RADIUS * scale,
    y: CENTRE + Math.sin(angle) * RADIUS * scale,
  };
}

export function CompareRadarChart({
  axes,
  series,
  summary,
}: {
  /** Labels of the drawn axes, in order. */
  axes: readonly string[];
  series: readonly RadarSeries[];
  /** Text for assistive technology (the same values as the table). */
  summary: string;
}) {
  const count = axes.length;
  return (
    <svg
      className="compare-radar"
      viewBox={`${String(-SIDE)} 0 ${String(SIZE + 2 * SIDE)} ${String(SIZE)}`}
      role="img"
      aria-label={summary}
    >
      {RINGS.map((ring) => (
        <polygon
          key={ring}
          className={
            ring === 1 ? "compare-radar__ring compare-radar__ring--outer" : "compare-radar__ring"
          }
          points={axes
            .map((_, axis) => {
              const p = corner(axis, count, ring);
              return `${p.x},${p.y}`;
            })
            .join(" ")}
        />
      ))}
      {axes.map((label, axis) => {
        const edge = corner(axis, count, 1);
        const text = corner(axis, count, 1 + LABEL_GAP / RADIUS);
        const anchor = Math.abs(text.x - CENTRE) < 4 ? "middle" : text.x > CENTRE ? "start" : "end";
        return (
          <g key={label}>
            <line
              className="compare-radar__spoke"
              x1={CENTRE}
              y1={CENTRE}
              x2={edge.x}
              y2={edge.y}
            />
            <text
              className="compare-radar__label"
              x={text.x}
              y={text.y}
              textAnchor={anchor}
              dominantBaseline="middle"
            >
              {label}
            </text>
          </g>
        );
      })}
      {series.map((s, index) => {
        const points = s.positions.map((position, axis) => corner(axis, count, position));
        return (
          <g
            key={s.key}
            className={`compare-radar__series compare-radar__series--${String(seriesStyle(index))}`}
          >
            <polygon points={points.map((p) => `${p.x},${p.y}`).join(" ")}>
              <title>{s.label}</title>
            </polygon>
            {points.map((p, axis) => (
              <circle key={axes[axis]} cx={p.x} cy={p.y} r={3}>
                <title>{`${s.label}, ${axes[axis] ?? ""}: ${String(Math.round((s.positions[axis] ?? 0) * 100))} % relative position`}</title>
              </circle>
            ))}
          </g>
        );
      })}
    </svg>
  );
}
