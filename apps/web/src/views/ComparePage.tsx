import { useEffect, useMemo, useRef, useState } from "react";
import type { ProgressionStage } from "@astrolabe/contracts/build";
import type { UniqueItemId } from "@astrolabe/contracts/common";
import type { GuideListItem, GuideView } from "@astrolabe/contracts/guide";
import { Button, Callout, Panel } from "@astrolabe/ui";
import { loadUniquePrices } from "../api/economy";
import { loadGuideList, loadGuideView } from "../api/guides";
import { useLoaded } from "../api/use-loaded";
import { useDesktopStatus } from "../desktop/useDesktopStatus";
import {
  COMPARE_RADAR,
  axisValue,
  costOf,
  defaultStage,
  formatAxisValue,
  planRadar,
  uniqueIdsOf,
  type AxisValue,
  type CostLookup,
  type RadarInput,
} from "../guide/compare-radar";
import { PageHeader } from "../shell/PageHeader";
import { CompareRadarChart, seriesStyle } from "./CompareRadar";

/*
 * Compare builds: the guides on this computer side by side, each at one stage. A radar shows who
 * is ahead on damage, defence, skill speed, price and simplicity; the table under it names the
 * values with where they come from. Nothing is calculated here (see guide/compare-radar.ts).
 */

interface Pick {
  readonly id: number;
  readonly guideId: string;
  /** Absent = the guide's endgame stage. */
  readonly stageKey: string | undefined;
}

type LoadedView =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "ready"; readonly view: GuideView };

type PriceBook =
  | { readonly status: "idle" }
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | {
      readonly status: "ready";
      readonly prices: ReadonlyMap<string, { amount: number } | { reason: string }>;
      readonly origin: string;
    };

export function ComparePage() {
  const desktop = useDesktopStatus();
  return desktop.kind === "browser" ? (
    <div className="page">
      <PageHeader kicker="Compare" title="Compare builds" />
      <Callout tone="warning" title="Comparing builds needs the desktop app">
        This page runs in a normal browser. Open Astrolabe from its installer or the desktop
        shortcut to compare your guides.
      </Callout>
    </div>
  ) : (
    <Compare />
  );
}

function guideTitle(item: GuideListItem): string {
  return `${item.ascendancyName ?? item.ascendancyId} · ${item.mainSkillName ?? item.mainSkillId}`;
}

function Compare() {
  const list = useLoaded((signal) => loadGuideList(signal), "list");
  const guides = useMemo(
    () =>
      list.status === "ready"
        ? list.value.guides.filter((g): g is GuideListItem => !("error" in g))
        : [],
    [list],
  );
  const [picks, setPicks] = useState<readonly Pick[] | undefined>(undefined);
  const [nextId, setNextId] = useState(1);
  // The first time the list is there, compare the newest guides (as many as fit the radar's minimum).
  const shown: readonly Pick[] = useMemo(
    () =>
      picks ??
      guides
        .slice(0, COMPARE_RADAR.defaultSeries)
        .map((g, i) => ({ id: -(i + 1), guideId: g.guideId, stageKey: undefined })),
    [picks, guides],
  );
  const views = useGuideViews(shown.map((p) => p.guideId));

  const change = (id: number, next: Partial<Pick>) =>
    setPicks(shown.map((p) => (p.id === id ? { ...p, ...next } : p)));
  const remove = (id: number) => setPicks(shown.filter((p) => p.id !== id));
  const add = () => {
    const first = guides.find((g) => !shown.some((p) => p.guideId === g.guideId)) ?? guides[0];
    if (first === undefined) return;
    setPicks([...shown, { id: nextId, guideId: first.guideId, stageKey: undefined }]);
    setNextId(nextId + 1);
  };

  return (
    <div className="page page--wide">
      <PageHeader
        kicker="Compare"
        title="Compare builds"
        subtitle="Your guides side by side at the stage you choose. The radar shows who is ahead; the table has the values from Path of Building and the market."
      />
      {list.status === "error" ? (
        <Callout live tone="danger" title="The guides could not be loaded">
          {list.message}
        </Callout>
      ) : null}
      {list.status === "ready" && guides.length < 2 ? (
        <Callout tone="info" title="Two guides are needed to compare">
          Plan a build with Claude, or import a guide file, and come back here.
        </Callout>
      ) : null}
      {guides.length >= 2 ? (
        <>
          <Panel title="Builds" kicker="Choose">
            <ul className="compare__picks">
              {shown.map((pick, index) => (
                <PickRow
                  key={pick.id}
                  index={index}
                  pick={pick}
                  guides={guides}
                  loaded={views.get(pick.guideId)}
                  removable={shown.length > 2}
                  onChange={(next) => change(pick.id, next)}
                  onRemove={() => remove(pick.id)}
                />
              ))}
            </ul>
            {shown.length < COMPARE_RADAR.maxSeries ? (
              <Button onClick={add}>Add a build</Button>
            ) : (
              <p className="catalog__note">
                At most {COMPARE_RADAR.maxSeries} builds fit the radar.
              </p>
            )}
          </Panel>
          <Comparison picks={shown} guides={guides} views={views} />
        </>
      ) : null}
    </div>
  );
}

/** The views of the named guides, each loaded once; a failed one stays an error. */
function useGuideViews(guideIds: readonly string[]): ReadonlyMap<string, LoadedView> {
  const [loaded, setLoaded] = useState<ReadonlyMap<string, LoadedView>>(new Map());
  // Guides already asked for (the answer may still be on its way); a guide is not asked twice.
  const asked = useRef<Set<string>>(new Set());
  const wanted = [...new Set(guideIds)].sort().join("\n");
  useEffect(() => {
    for (const guideId of wanted === "" ? [] : wanted.split("\n")) {
      if (asked.current.has(guideId)) continue;
      asked.current.add(guideId);
      loadGuideView(guideId).then(
        (view) =>
          setLoaded((previous) => new Map(previous).set(guideId, { status: "ready", view })),
        (error: unknown) => {
          // A failed guide is asked again when the player picks it again or changes the list.
          asked.current.delete(guideId);
          setLoaded((previous) =>
            new Map(previous).set(guideId, {
              status: "error",
              message: error instanceof Error ? error.message : "The guide could not be loaded.",
            }),
          );
        },
      );
    }
  }, [wanted]);
  return loaded;
}

function stageOf(pick: Pick, view: GuideView): ProgressionStage | undefined {
  const stages = view.guide.progression.stages;
  return pick.stageKey === undefined
    ? defaultStage(stages)
    : stages.find((s) => s.key === pick.stageKey);
}

function PickRow({
  index,
  pick,
  guides,
  loaded,
  removable,
  onChange,
  onRemove,
}: {
  index: number;
  pick: Pick;
  guides: readonly GuideListItem[];
  loaded: LoadedView | undefined;
  removable: boolean;
  onChange: (next: Partial<Pick>) => void;
  onRemove: () => void;
}) {
  const view = loaded?.status === "ready" ? loaded.view : undefined;
  const stages = view?.guide.progression.stages ?? [];
  const stage = view === undefined ? undefined : stageOf(pick, view);
  return (
    <li className="compare__pick">
      <span
        className={`compare__swatch compare-radar__series--${String(seriesStyle(index))}`}
        aria-hidden="true"
      />
      <label className="field">
        <span className="field__label">Guide</span>
        <select
          value={pick.guideId}
          onChange={(e) => onChange({ guideId: e.currentTarget.value, stageKey: undefined })}
        >
          {guides.map((g) => (
            <option key={g.guideId} value={g.guideId}>
              {guideTitle(g)}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field__label">Stage</span>
        <select
          value={stage?.key ?? ""}
          disabled={stages.length === 0}
          onChange={(e) => onChange({ stageKey: e.currentTarget.value })}
        >
          {stages.map((s) => (
            <option key={s.key} value={s.key}>
              {s.label}
            </option>
          ))}
        </select>
      </label>
      {loaded?.status === "error" ? (
        <span className="compare__problem" role="status">
          {loaded.message}
        </span>
      ) : null}
      {removable ? (
        <Button size="sm" onClick={onRemove}>
          Remove
        </Button>
      ) : null}
    </li>
  );
}

function Comparison({
  picks,
  guides,
  views,
}: {
  picks: readonly Pick[];
  guides: readonly GuideListItem[];
  views: ReadonlyMap<string, LoadedView>;
}) {
  const ready = picks.flatMap((pick, slot) => {
    const loaded = views.get(pick.guideId);
    const item = guides.find((g) => g.guideId === pick.guideId);
    if (loaded?.status !== "ready" || item === undefined) return [];
    const stage = stageOf(pick, loaded.view);
    return stage === undefined ? [] : [{ pick, slot, item, view: loaded.view, stage }];
  });
  const waiting = ready.length < picks.length;
  const uniqueIds = [...new Set(ready.flatMap((r) => uniqueIdsOf(r.view, r.stage) ?? []))].sort();
  const book = usePrices(uniqueIds);

  if (ready.length === 0) return <p role="status">Loading the guides …</p>;

  const inputs: RadarInput[] = ready.map((r) => {
    const ids = uniqueIdsOf(r.view, r.stage);
    let cost: CostLookup | undefined;
    if (ids === undefined) {
      cost = { status: "missing", reason: "The gear plan has no gear tier for this stage." };
    } else if (ids.length === 0) {
      cost = costOf(ids, new Map(), "Market prices");
    } else if (book.status === "ready") {
      cost = costOf(ids, book.prices, book.origin);
    } else if (book.status === "error") {
      cost = { status: "missing", reason: `The price lookup failed: ${book.message}` };
    }
    return {
      key: String(r.pick.id),
      slot: r.slot,
      label: `${String(r.slot + 1)}. ${guideTitle(r.item)} · ${r.stage.label}`,
      values: COMPARE_RADAR.axes.map((axis) => axisValue(axis, r.view, r.stage, cost)),
    };
  });
  const plan = planRadar(inputs);
  const drawn = plan.plotted.map((a) => COMPARE_RADAR.axes[a]?.label ?? "");
  const origins = new Set(
    inputs.flatMap((input) =>
      input.values.flatMap((v, axis) =>
        v.status === "ok" && COMPARE_RADAR.axes[axis]?.kind === "stat" ? [v.origin] : [],
      ),
    ),
  );

  return (
    <>
      {waiting ? (
        <p role="status" className="catalog__note">
          Some guides are still loading or could not be loaded; the radar shows the others.
        </p>
      ) : null}
      {origins.size > 1 ? (
        <Callout tone="warning" title="The builds were not measured the same way">
          {[...origins].join("; ")}. Numbers from different Path of Building versions or profiles
          may not be comparable.
        </Callout>
      ) : null}
      <div className="compare__body">
        <Panel title="Radar" kicker="Relative to the best compared build">
          {plan.plotted.length >= 3 ? (
            <CompareRadarChart
              axes={drawn}
              series={plan.series}
              summary={`Radar of ${inputs.map((i) => i.label).join("; ")} on ${drawn.join(", ")}.`}
            />
          ) : (
            <p role="status">
              Fewer than three axes have a value for every build, so there is no radar. The table
              shows what each build has.
            </p>
          )}
          <ul className="compare__legend">
            {inputs.map((input) => (
              <li key={input.key}>
                <span
                  className={`compare__swatch compare-radar__series--${String(seriesStyle(input.slot))}`}
                  aria-hidden="true"
                />
                {input.label}
              </li>
            ))}
          </ul>
        </Panel>
        <Panel title="Values" kicker="From Path of Building and the market">
          <table className="compare__table">
            <thead>
              <tr>
                <th scope="col">Axis</th>
                {inputs.map((input) => (
                  <th key={input.key} scope="col" title={input.label} aria-label={input.label}>
                    {input.slot + 1}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {COMPARE_RADAR.axes.map((axis, a) => (
                <tr key={axis.id}>
                  <th scope="row">
                    {axis.label}
                    {plan.plotted.includes(a) ? null : (
                      <span className="compare__off"> not on the radar</span>
                    )}
                  </th>
                  {inputs.map((input) => (
                    <td key={input.key}>
                      <ValueCell axis={axis} value={input.values[a]} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
          <p className="catalog__note">
            Affordability counts the market price of the unique items in the stage's gear; crafted
            items are not priced. Simplicity is the guide's own rating. Both are relative: the radar
            says who is ahead, not by how much.
          </p>
        </Panel>
      </div>
    </>
  );
}

function ValueCell({
  axis,
  value,
}: {
  axis: (typeof COMPARE_RADAR.axes)[number];
  value: AxisValue | undefined;
}) {
  if (value === undefined || value.status === "missing") {
    return <span className="compare__missing">{value?.reason ?? "No value."}</span>;
  }
  return <span title={value.origin}>{value.text ?? formatAxisValue(axis, value.value)}</span>;
}

/** The prices of the given uniques, one lookup per change of the list. */
function usePrices(uniqueIds: readonly string[]): PriceBook {
  const [book, setBook] = useState<{ key: string; state: PriceBook }>({
    key: "",
    state: { status: "idle" },
  });
  const key = uniqueIds.join("\n");
  useEffect(() => {
    if (key === "") return;
    const controller = new AbortController();
    loadUniquePrices(uniqueIds as readonly UniqueItemId[], controller.signal).then(
      ({ answer, currencyName }) => {
        if (controller.signal.aborted) return;
        const prices = new Map<string, { amount: number } | { reason: string }>();
        for (const entry of answer.prices) {
          const p = entry.price;
          prices.set(
            entry.item.id,
            p.status === "ok"
              ? { amount: p.value.amount }
              : { reason: p.status === "uncalibrated" ? p.reason : p.error.message },
          );
        }
        setBook({
          key,
          state: {
            status: "ready",
            prices,
            origin: `Market prices in ${currencyName ?? "the reference currency"}, ${answer.league} league`,
          },
        });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        setBook({
          key,
          state: {
            status: "error",
            message: error instanceof Error ? error.message : "The prices could not be loaded.",
          },
        });
      },
    );
    return () => controller.abort();
    // `uniqueIds` is rebuilt each render; `key` says when the list is another one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  if (key === "") return { status: "idle" };
  return book.key === key ? book.state : { status: "loading" };
}
