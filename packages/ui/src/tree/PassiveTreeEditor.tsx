import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { ProvenanceBadge } from "../components/Provenance";
import type { ProvenanceView, NumberFormat } from "../components/provenance-model";
import { formatNumber } from "../components/provenance-model";
import type { TreeBackdropArt, TreeHighlight, TreeIconSheet } from "./renderer";
import type { TreeCanvasHandle } from "./TreeCanvas";
import { TreeCanvas } from "./TreeCanvas";
import { pathTo, refund, rootsOf } from "./tree-edit";
import type { PassiveTreeView, TreeNodeShape, TreeNodeView } from "./tree-model";
import { mergeTreeViews } from "./tree-model";
import { backdropWithAscendancy } from "./tree-backdrop";
import {
  heatColors,
  rankValue,
  statMax,
  type HeatColors,
  type HeatMode,
  type NodePower,
} from "./tree-power";
import "./tree.css";

/** Path of Building's power report for the shown tree (see `calc.treePower`). */
export interface TreeEditorPowerView {
  readonly max: { readonly offence: number; readonly defence: number };
  readonly nodes: ReadonlyMap<string, NodePower>;
}

/** A PoB output the editor shows per passive, with its label and number format. */
export interface TreeEditorMetric {
  readonly stat: string;
  readonly label: string;
  readonly format: NumberFormat;
}

export interface TreeEditorHeatOption {
  readonly id: string;
  readonly label: string;
  readonly mode: HeatMode;
}

export interface PassiveTreeEditorProps {
  readonly view: PassiveTreeView;
  readonly ascendancy?: { readonly name: string; readonly view: PassiveTreeView };
  /** The build's class: its start is where paths begin. */
  readonly classId: string;
  /** Allocated passives now (main tree and ascendancy). */
  readonly allocated: ReadonlySet<string>;
  /** Allocated passives of the build as opened; changes against it are marked. */
  readonly start: ReadonlySet<string>;
  /** The power report of `allocated`; absent while PoB measures it or when it failed. */
  readonly power?: TreeEditorPowerView;
  /** Why there is no power report right now, e.g. "Path of Building is measuring every passive". */
  readonly powerNote?: string;
  readonly metrics: readonly TreeEditorMetric[];
  readonly heatOptions: readonly TreeEditorHeatOption[];
  /** Called with the whole new allocation after a click. */
  readonly onChange: (next: ReadonlySet<string>) => void;
  /** A calculation is running; clicks wait. */
  readonly busy?: boolean;
  readonly iconSheet?: TreeIconSheet;
  readonly backdrop?: { readonly main: TreeBackdropArt; readonly ascendancy?: TreeBackdropArt };
  readonly provenance: ProvenanceView;
  /** Shown at the top of the side column (e.g. the build's stats). */
  readonly side?: ReactNode;
  /** Buttons in the top-left corner (undo, reset …). */
  readonly actions?: ReactNode;
  /** Title in the top-left corner, e.g. class and ascendancy. */
  readonly title: string;
  /** How many passives the list of the best ones shows. */
  readonly topCount: number;
  /** Shortest search text that filters; shorter text matches everything. */
  readonly searchMinChars: number;
}

const SHAPE_LABEL: Readonly<Record<TreeNodeShape, string>> = {
  small: "Passive",
  attribute: "Attribute",
  notable: "Notable",
  keystone: "Keystone",
  jewelSocket: "Jewel socket",
  classStart: "Class start",
  ascendancyStart: "Ascendancy start",
  decoration: "Decoration",
};

type KindFilter = "all" | "notable" | "keystone" | "small";
const KIND_FILTERS: readonly { id: KindFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "notable", label: "Notables" },
  { id: "keystone", label: "Keystones" },
  { id: "small", label: "Small" },
];
const FOCUS_FRAME = { padding: 0.2, span: 2600, ascendancySpan: 900 };
/** Framing of the ascendancy as a whole (tree units). */
const ASCENDANCY_FRAME = { padding: 0.12, span: 2400 };

function matchesKind(n: TreeNodeView, kind: KindFilter): boolean {
  if (kind === "all") return true;
  if (kind === "small") return n.shape === "small" || n.shape === "attribute";
  return n.shape === kind;
}

function matchesText(n: TreeNodeView, query: string, minChars: number): boolean {
  const q = query.trim().toLowerCase();
  if (q.length < minChars) return true;
  return n.name.toLowerCase().includes(q) || n.stats.some((s) => s.toLowerCase().includes(q));
}

/** Reads one heat colour token as a number for the renderer. */
function tokenColor(css: CSSStyleDeclaration, name: string): number {
  const value = css.getPropertyValue(name).trim();
  const hex = /^#([0-9a-f]{6})$/i.exec(value)?.[1];
  if (hex === undefined) throw new Error(`Design token ${name} must be a #rrggbb colour`);
  return Number.parseInt(hex, 16);
}

/** A signed change, e.g. "+12" or "−3.4%". */
function signed(value: number, format: NumberFormat): string {
  const text = formatNumber(Math.abs(value), format);
  return `${value < 0 ? "−" : "+"}${text}`;
}

/** A relative damage change below this rounds to "0.0%" and is not shown. */
const DAMAGE_SHOWN_MIN = 0.0005;

/** Whether the offence power is large enough to show as a percentage. */
const showsDamage = (offence: number | undefined): offence is number =>
  offence !== undefined && Math.abs(offence) >= DAMAGE_SHOWN_MIN;

/** The offence power as a percentage change of damage (PoB's relative DPS change). */
function damageShare(offence: number): string {
  return signed(offence * 100, "decimal1") + "%";
}

/** The short gain of a passive in the list: the coloured stat, or damage, else its first change. */
function gainText(p: NodePower, mode: HeatMode, metrics: readonly TreeEditorMetric[]): string {
  if (mode.kind === "stat") {
    const metric = metrics.find((m) => m.stat === mode.stat);
    return `${signed(p.deltas[mode.stat] ?? 0, metric?.format ?? "integer")} ${metric?.label ?? mode.stat}`;
  }
  if (showsDamage(p.offence) && p.offence > 0) return `${damageShare(p.offence)} damage`;
  const first = metrics.find((m) => (p.deltas[m.stat] ?? 0) > 0);
  return first === undefined
    ? "Defence"
    : `${signed(p.deltas[first.stat] ?? 0, first.format)} ${first.label}`;
}

interface Hover {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly pinned: boolean;
}

/**
 * Free passive tree editor: a click on a passive allocates the shortest path to it, a click on an
 * allocated passive refunds it with what hangs on it (as in Path of Building). Path of Building's
 * power report colours every passive that could be taken: red for more damage, blue for more
 * defence, light where both. Search and filters mark passives; the side lists the best ones.
 */
export function PassiveTreeEditor({
  view,
  ascendancy,
  classId,
  allocated,
  start,
  power,
  powerNote,
  metrics,
  heatOptions,
  onChange,
  busy = false,
  iconSheet,
  backdrop,
  provenance,
  side,
  actions,
  title,
  topCount,
  searchMinChars,
}: PassiveTreeEditorProps) {
  const rootRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<TreeCanvasHandle>(null);
  const ids = useId();
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState<KindFilter>("all");
  const [heatId, setHeatId] = useState<string>(heatOptions[0]?.id ?? "off");
  const [perPoint, setPerPoint] = useState(false);
  const [hover, setHover] = useState<Hover | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [colors, setColors] = useState<
    { ok: true; colors: HeatColors } | { ok: false; problem: string } | undefined
  >(undefined);

  useEffect(() => {
    if (rootRef.current === null) return;
    const css = getComputedStyle(rootRef.current);
    try {
      setColors({
        ok: true,
        colors: {
          offence: tokenColor(css, "--ef-tree-power-offence"),
          defence: tokenColor(css, "--ef-tree-power-defence"),
          both: tokenColor(css, "--ef-tree-power-both"),
        },
      });
    } catch (error) {
      // A broken token turns the heat map off, not the editor.
      setColors({
        ok: false,
        problem: `Heat map unavailable: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }, []);

  useEffect(() => {
    if (!expanded) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.defaultPrevented) setExpanded(false);
    };
    const before = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = before;
    };
  }, [expanded]);

  const mainRoots = useMemo(() => rootsOf(view, classId), [view, classId]);
  const ascRoots = useMemo(
    () => (ascendancy ? rootsOf(ascendancy.view, classId) : new Set<string>()),
    [ascendancy, classId],
  );
  const nodeOf = useCallback(
    (id: string): TreeNodeView | undefined => view.nodes.get(id) ?? ascendancy?.view.nodes.get(id),
    [view, ascendancy],
  );
  const viewOf = (id: string) =>
    view.nodes.has(id)
      ? { v: view, roots: mainRoots }
      : ascendancy
        ? { v: ascendancy.view, roots: ascRoots }
        : undefined;

  /** What a click on `id` does: the passives it allocates or the allocation after the refund. */
  const clickResult = (
    id: string,
  ): { kind: "allocate"; path: string[] } | { kind: "refund"; next: Set<string> } | undefined => {
    const where = viewOf(id);
    if (where === undefined) return undefined;
    const node = where.v.nodes.get(id);
    if (node === undefined || node.shape === "classStart" || node.shape === "decoration") {
      return undefined;
    }
    if (node.shape === "ascendancyStart") return undefined;
    if (allocated.has(id))
      return { kind: "refund", next: refund(where.v, where.roots, allocated, id) };
    const path = pathTo(where.v, where.roots, allocated, id);
    return path === undefined || path.length === 0 ? undefined : { kind: "allocate", path };
  };

  const click = (id: string | null) => {
    if (id === null) return setHover(null);
    if (busy) return;
    const result = clickResult(id);
    if (result === undefined) {
      const pos = canvasRef.current?.project(id);
      if (pos) setHover({ id, ...pos, pinned: true });
      return;
    }
    onChange(result.kind === "allocate" ? new Set([...allocated, ...result.path]) : result.next);
  };

  // An option that went away (another profile reports other stats) falls back to the first one.
  const heatOption =
    heatId === "off" ? undefined : (heatOptions.find((o) => o.id === heatId) ?? heatOptions[0]);
  const heat = useMemo(() => {
    if (power === undefined || heatOption === undefined || colors?.ok !== true) return undefined;
    const mode = heatOption.mode;
    const max =
      mode.kind === "stat"
        ? {
            ...power.max,
            stat: statMax(
              power.nodes,
              mode.stat,
              (id, p) => p.change === "allocate" && p.distance !== undefined && view.nodes.has(id),
            ),
          }
        : power.max;
    return heatColors(power.nodes, mode, max, colors.colors);
  }, [power, heatOption, colors, view]);

  const filtering = query.trim().length >= searchMinChars || kind !== "all";
  const matchesOf = useCallback(
    (v: PassiveTreeView) => {
      const out = new Set<string>();
      if (!filtering) return out;
      for (const n of v.nodes.values()) {
        if (n.shape === "decoration" || n.shape === "classStart") continue;
        if (matchesKind(n, kind) && matchesText(n, query, searchMinChars)) out.add(n.id);
      }
      return out;
    },
    [filtering, kind, query, searchMinChars],
  );
  // The main tree and the ascendancy are one tree on the canvas, as in Path of Building.
  // Keyed by the views and pictures themselves, not by the props that wrap them: a parent that
  // rebuilds `ascendancy` or `backdrop` on every render must not make the canvas start over (and
  // re-centre the camera) each time the stage changes.
  const ascendancyView = ascendancy?.view;
  const drawn = useMemo(
    () => (ascendancyView ? mergeTreeViews(view, ascendancyView) : view),
    [view, ascendancyView],
  );
  const mainArt = backdrop?.main;
  const ascendancyArt = backdrop?.ascendancy;
  const art = useMemo(
    () =>
      mainArt === undefined
        ? undefined
        : backdropWithAscendancy({
            main: mainArt,
            ...(ascendancyArt === undefined ? {} : { ascendancy: ascendancyArt }),
          }),
    [mainArt, ascendancyArt],
  );
  const matches = useMemo(() => matchesOf(drawn), [matchesOf, drawn]);

  const preview = useMemo(() => {
    if (hover === null || hover.pinned) return new Set<string>();
    const result = clickResult(hover.id);
    if (result === undefined) return new Set<string>();
    return result.kind === "allocate"
      ? new Set(result.path)
      : new Set([...allocated].filter((id) => !result.next.has(id)));
    // eslint-disable-next-line react-hooks/exhaustive-deps -- clickResult reads the deps listed
  }, [hover, allocated, view, ascendancy, mainRoots, ascRoots]);

  const added = useMemo(
    () => new Set([...allocated].filter((id) => !start.has(id))),
    [allocated, start],
  );
  const refunded = useMemo(
    () => new Set([...start].filter((id) => !allocated.has(id))),
    [allocated, start],
  );
  const mainHighlight = useMemo(
    (): TreeHighlight => ({
      allocated,
      added,
      refunded,
      matches,
      ...(heat === undefined ? {} : { heat }),
      preview,
    }),
    [allocated, added, refunded, matches, heat, preview],
  );

  const top = useMemo(() => {
    if (power === undefined || heatOption === undefined) return [];
    const rows: { id: string; node: TreeNodeView; p: NodePower; value: number }[] = [];
    for (const [id, p] of power.nodes) {
      if (p.change !== "allocate" || p.distance === undefined) continue;
      const node = nodeOf(id);
      if (
        node === undefined ||
        !matchesKind(node, kind) ||
        !matchesText(node, query, searchMinChars)
      ) {
        continue;
      }
      const value = rankValue(p, heatOption.mode, power.max, perPoint);
      if (value > 0) rows.push({ id, node, p, value });
    }
    return rows.sort((a, b) => b.value - a.value).slice(0, topCount);
  }, [power, heatOption, perPoint, kind, query, nodeOf, topCount, searchMinChars]);

  const focusNode = (id: string) => {
    const inAscendancy = ascendancy?.view.nodes.has(id) === true;
    canvasRef.current?.fit(
      [id],
      FOCUS_FRAME.padding,
      inAscendancy ? FOCUS_FRAME.ascendancySpan : FOCUS_FRAME.span,
    );
    const pos = canvasRef.current?.project(id);
    if (pos) setHover({ id, ...pos, pinned: true });
  };
  const showAscendancy = () => {
    if (ascendancy)
      canvasRef.current?.fit(
        [...ascendancy.view.nodes.keys()],
        ASCENDANCY_FRAME.padding,
        ASCENDANCY_FRAME.span,
      );
  };

  const onCamera = useCallback(() => {
    setHover((h) => (h?.pinned ? null : h));
  }, []);

  const mainAllocated = [...allocated].filter((id) => view.nodes.has(id));
  const ascAllocated = ascendancy
    ? [...allocated].filter((id) => ascendancy.view.nodes.has(id)).length
    : 0;
  const hovered = hover ? nodeOf(hover.id) : undefined;
  const card = () =>
    hover && hovered ? (
      <EditorCard
        node={hovered}
        power={power?.nodes.get(hover.id)}
        allocated={allocated.has(hover.id)}
        lockedBy={lockedBy(hovered, allocated)}
        changed={added.has(hover.id) ? "added" : refunded.has(hover.id) ? "refunded" : undefined}
        metrics={metrics}
        x={hover.x}
        y={hover.y}
        pinned={hover.pinned}
        powerNote={powerNote}
      />
    ) : null;

  return (
    <div
      ref={rootRef}
      className={expanded ? "ef-tree ef-tree-editor ef-tree--expanded" : "ef-tree ef-tree-editor"}
      aria-busy={busy || undefined}
    >
      <div className="ef-tree__stage">
        <TreeCanvas
          ref={canvasRef}
          view={drawn}
          iconSheet={iconSheet}
          backdrop={art}
          highlight={mainHighlight}
          focus={hover?.id}
          initialFit={mainAllocated}
          label={`Passive tree editor, ${title}`}
          onCamera={onCamera}
          onHover={(hit) =>
            setHover((h) => (hit ? { ...hit, pinned: false } : h?.pinned ? h : null))
          }
          onSelect={(id) => click(id)}
          className="ef-tree__main"
        >
          <div className="ef-tree__hud ef-tree__hud--tl">
            <p className="ef-tree__kicker">Tree editor · click to allocate or refund</p>
            <p className="ef-tree__title">{title}</p>
            <dl className="ef-tree__counts">
              <div>
                <dt>Points</dt>
                <dd>{mainAllocated.length}</dd>
              </div>
              <div data-tone="new">
                <dt>Added</dt>
                <dd>+{added.size}</dd>
              </div>
              <div data-tone="respec">
                <dt>Removed</dt>
                <dd>{refunded.size}</dd>
              </div>
              {ascendancy ? (
                <div data-tone="ascendancy">
                  <dt>Ascendancy</dt>
                  <dd>{ascAllocated}</dd>
                </div>
              ) : null}
            </dl>
            {ascendancy ? (
              <button type="button" className="ef-tree__asc-button" onClick={showAscendancy}>
                Show ascendancy · {ascendancy.name}
              </button>
            ) : null}
            {actions ? <div className="ef-tree-editor__actions">{actions}</div> : null}
          </div>

          <div className="ef-tree__hud ef-tree__hud--tr">
            <label className="ef-tree__search" htmlFor={`${ids}-search`}>
              <span className="ef-visually-hidden">Search passives</span>
              <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                <circle cx="7" cy="7" r="4.5" />
                <path d="M10.5 10.5 L14 14" />
              </svg>
              <input
                id={`${ids}-search`}
                type="search"
                placeholder="Search passives"
                value={query}
                onChange={(e) => setQuery(e.currentTarget.value)}
              />
              {filtering ? (
                <output className="ef-tree__search-count">{matches.size} found</output>
              ) : null}
            </label>
            <div className="ef-tree__zoom" role="group" aria-label="Zoom">
              <button
                type="button"
                onClick={() => setExpanded((e) => !e)}
                aria-pressed={expanded}
                aria-label="Full screen"
                title={expanded ? "Leave full screen (Esc)" : "Full screen"}
              >
                <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                  {expanded ? (
                    <path d="M6 1v5H1M10 1v5h5M10 15v-5h5M6 15v-5H1" />
                  ) : (
                    <path d="M1 6V1h5M10 1h5v5M15 10v5h-5M6 15H1v-5" />
                  )}
                </svg>
              </button>
              <button
                type="button"
                onClick={() => canvasRef.current?.zoomBy(1.4)}
                aria-label="Zoom in"
              >
                +
              </button>
              <button
                type="button"
                onClick={() => canvasRef.current?.zoomBy(1 / 1.4)}
                aria-label="Zoom out"
              >
                −
              </button>
              <button
                type="button"
                onClick={() => canvasRef.current?.fit(mainAllocated, 0.14, 5200)}
                aria-label="Frame the build"
                title="Frame the build"
              >
                <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                  <path d="M1 5V1h4M11 1h4v4M15 11v4h-4M5 15H1v-4" />
                  <circle cx="8" cy="8" r="2" />
                </svg>
              </button>
              {ascendancy ? (
                <button
                  type="button"
                  onClick={showAscendancy}
                  aria-label="Show the ascendancy"
                  title={`Show the ${ascendancy.name} ascendancy`}
                >
                  <svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">
                    <path d="M8 1.5 14 6l-2.3 7.5H4.3L2 6z" />
                    <circle cx="8" cy="7.5" r="1.4" />
                  </svg>
                </button>
              ) : null}
            </div>
          </div>

          <div className="ef-tree__hud ef-tree__hud--bl">
            <ul className="ef-tree__legend" aria-label="Legend">
              <li data-key="allocated">Allocated</li>
              <li data-key="new">Added</li>
              <li data-key="respec">Removed</li>
              {heat !== undefined && heatOption?.mode.kind === "combined" ? (
                <>
                  <li data-key="offence">Stronger</li>
                  <li data-key="defence">Tankier</li>
                  <li data-key="both">Both</li>
                </>
              ) : null}
              {heat !== undefined && heatOption?.mode.kind === "stat" ? (
                <li data-key="offence">More {heatOption.label.toLowerCase()}</li>
              ) : null}
              {filtering ? <li data-key="search">Filter hit</li> : null}
            </ul>
            {powerNote !== undefined ? (
              <p className="ef-tree-editor__note" role="status">
                {powerNote}
              </p>
            ) : null}
            {colors?.ok === false ? (
              <p className="ef-tree-editor__note" role="alert">
                {colors.problem}
              </p>
            ) : null}
          </div>

          <div className="ef-tree__hud ef-tree__hud--br">
            <ProvenanceBadge provenance={provenance} />
          </div>
          {card()}
        </TreeCanvas>
      </div>

      <aside className="ef-tree__side" aria-label="Tree editor details">
        {side}
        <section className="ef-tree-editor__power" aria-labelledby={`${ids}-top`}>
          <p className="ef-tree__side-kicker">Path of Building · node power</p>
          <h2 id={`${ids}-top`} className="ef-tree__side-title">
            Best passives to take
          </h2>
          <div className="ef-tree-editor__controls">
            <label>
              <span>Colour by</span>
              <select
                value={heatOption?.id ?? "off"}
                onChange={(e) => setHeatId(e.currentTarget.value)}
              >
                {heatOptions.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
                <option value="off">Off</option>
              </select>
            </label>
            <label>
              <span>Show</span>
              <select value={kind} onChange={(e) => setKind(e.currentTarget.value as KindFilter)}>
                {KIND_FILTERS.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="ef-tree-editor__check">
              <input
                type="checkbox"
                checked={perPoint}
                onChange={(e) => setPerPoint(e.currentTarget.checked)}
              />
              <span>Per point spent</span>
            </label>
          </div>
          {power === undefined ? (
            <p className="ef-tree__empty">{powerNote ?? "No power report yet."}</p>
          ) : top.length === 0 ? (
            <p className="ef-tree__empty">No reachable passive adds anything here.</p>
          ) : (
            <ol className="ef-tree__list ef-tree-editor__top">
              {top.map(({ id, node, p }) => (
                <li key={id} data-shape={node.shape}>
                  <button type="button" onClick={() => focusNode(id)}>
                    <span className="ef-tree__list-name">{node.name}</span>
                    <span className="ef-tree-editor__gain">
                      {heatOption ? gainText(p, heatOption.mode, metrics) : null}
                    </span>
                    <span className="ef-tree__list-kind">
                      {p.distance === 1 ? "1 point" : `${String(p.distance)} points`}
                    </span>
                  </button>
                </li>
              ))}
            </ol>
          )}
        </section>
      </aside>
    </div>
  );
}

/** The names of the passives still missing before `node` can be taken; empty when it is free. */
function lockedBy(node: TreeNodeView, allocated: ReadonlySet<string>): string[] {
  const lock = node.unlockedBy;
  if (lock === undefined) return [];
  return lock.nodeIds.flatMap((id, i) => (allocated.has(id) ? [] : [lock.names[i] ?? id]));
}

function EditorCard({
  node,
  power,
  allocated,
  lockedBy,
  changed,
  metrics,
  x,
  y,
  pinned,
  powerNote,
}: {
  node: TreeNodeView;
  power: NodePower | undefined;
  allocated: boolean;
  /** Names of the passives that must be allocated first; empty when the passive is not locked. */
  lockedBy: readonly string[];
  changed: "added" | "refunded" | undefined;
  metrics: readonly TreeEditorMetric[];
  x: number;
  y: number;
  pinned: boolean;
  powerNote: string | undefined;
}) {
  const status =
    changed === "added"
      ? "Added"
      : changed === "refunded"
        ? "Removed"
        : allocated
          ? "Allocated"
          : lockedBy.length > 0
            ? "Locked"
            : "Not allocated";
  const tone =
    changed === "added"
      ? "new"
      : changed === "refunded"
        ? "respec"
        : allocated
          ? "allocated"
          : "none";
  const shown = power
    ? metrics.filter((m) => power.deltas[m.stat] !== undefined && power.deltas[m.stat] !== 0)
    : [];
  return (
    <div
      className={`ef-tree-card ef-tree-card--${node.shape}`}
      data-tone={tone}
      data-pinned={pinned ? "true" : undefined}
      role="tooltip"
      style={{ transform: `translate(${String(x)}px, ${String(y)}px)` }}
    >
      <p className="ef-tree-card__kicker">
        <span>{SHAPE_LABEL[node.shape]}</span>
        <span className="ef-tree-card__status">{status}</span>
      </p>
      <p className="ef-tree-card__name">{node.name}</p>
      {node.stats.length > 0 ? (
        <ul className="ef-tree-card__stats">
          {node.stats.map((s, i) => (
            <li key={`${String(i)}:${s}`}>{s}</li>
          ))}
        </ul>
      ) : null}
      {lockedBy.length > 0 && !allocated ? (
        <p className="ef-tree-card__power-head" data-key="locked">
          Cannot be taken yet: it needs {lockedBy.join(" and ")} first.
        </p>
      ) : null}
      {power ? (
        <div className="ef-tree-card__power">
          <p className="ef-tree-card__power-head">
            {power.change === "allocate" ? "Taking it alone" : "Refunding it alone"}
            {power.change === "allocate" && power.distance !== undefined
              ? ` · ${power.distance === 1 ? "1 point" : `${String(power.distance)} points to reach`}`
              : ""}
          </p>
          <dl>
            {!showsDamage(power.offence) ? null : (
              <div data-key="offence">
                <dt>Damage</dt>
                <dd>{damageShare(power.offence)}</dd>
              </div>
            )}
            {shown.map((m) => (
              <div key={m.stat}>
                <dt>{m.label}</dt>
                <dd>{signed(power.deltas[m.stat] ?? 0, m.format)}</dd>
              </div>
            ))}
          </dl>
        </div>
      ) : powerNote !== undefined ? (
        <p className="ef-tree-card__power-head">{powerNote}</p>
      ) : null}
    </div>
  );
}
