import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import type { TreeEditorView } from "@astrolabe/contracts/calc";
import {
  Button,
  Callout,
  PassiveTreeEditor,
  buildTreeView,
  formatNumber,
  type NumberFormat,
  type TreeEditorPowerView,
} from "@astrolabe/ui";
import { loadStagePobCode } from "../api/pob-code";
import { calcTree } from "../api/tree-editor";
import { useLoaded } from "../api/use-loaded";
import { useDesktopStatus } from "../desktop/useDesktopStatus";
import {
  EDITOR_METRIC_NAMES,
  TREE_EDITOR,
  editorHeatOptions,
  editorMetrics,
  shownEditorMetrics,
} from "../guide/tree-editor-config";
import {
  mergedChoices,
  passiveIds,
  sameIds,
  treeOfIds,
  type TreeInput,
} from "../guide/tree-editor-state";
import { PageHeader } from "../shell/PageHeader";
import { useEditorSource } from "../shell/route";
import { ImportFromPob } from "./ImportFromPob";
import { loadTreeWithArt, type LoadedTreeData } from "./tree-art";
import { useReleasedImage, useReleasedImages } from "./use-released-image";

/*
 * The free tree editor (F-06): open a build (a guide stage, a build saved in Path of Building or a
 * pasted code), click passives in and out and see what Path of Building calculates for the changed
 * tree. PoB's power report then colours every passive that could be taken (stronger, tankier or
 * both, as PoB's heat map) and lists the best ones. Everything but the passives stays as the code
 * has it; every number is PoB's.
 */

const POWER_RUNNING = "Path of Building is measuring every passive …";

interface Opened {
  readonly code: string;
  /** Where the code came from, shown in the header. */
  readonly origin: string;
  /** Counts the openings, so opening the same code again starts afresh. */
  readonly attempt: number;
}

/** The open build: its own tree and the last tree PoB calculated, with the same calc profile. */
interface Session {
  readonly start: TreeEditorView;
  readonly current: TreeEditorView;
}

type Power =
  | { readonly status: "waiting" }
  | { readonly status: "ready"; readonly view: TreeEditorPowerView }
  | { readonly status: "error"; readonly message: string };

const messageOf = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message !== "" ? error.message : fallback;

const isAbort = (error: unknown): boolean =>
  error instanceof DOMException && error.name === "AbortError";

export function TreeEditorPage() {
  const desktop = useDesktopStatus();
  return desktop.kind === "browser" ? (
    <div className="page">
      <PageHeader kicker="Tree editor" title="Edit a passive tree" />
      <Callout tone="warning" title="The tree editor needs the desktop app">
        This page runs in a normal browser. Open Astrolabe from its installer or the desktop
        shortcut to edit a tree with Path of Building.
      </Callout>
    </div>
  ) : (
    <EditorPage />
  );
}

function EditorPage() {
  const source = useEditorSource();
  const sourceKey = source === undefined ? "" : `${source.guideId}/${source.stageKey}`;
  // A guide stage in the link opens that stage's build as Path of Building code.
  const stage = useLoaded(async (signal): Promise<Opened | undefined> => {
    if (source === undefined) return undefined;
    const answer = await loadStagePobCode(source.guideId, source.stageKey, undefined, signal);
    return { code: answer.code, origin: `Guide ${source.guideId} · ${answer.label}`, attempt: 0 };
  }, sourceKey);
  /** A build opened on this page (pasted or from Path of Building). */
  const [picked, setPicked] = useState<Opened | undefined>(undefined);
  const [code, setCode] = useState("");
  const opened = source === undefined ? picked : stage.status === "ready" ? stage.value : undefined;

  const open = (next: Omit<Opened, "attempt">) => {
    setPicked((before) => ({ ...next, attempt: (before?.attempt ?? 0) + 1 }));
    // the link named a guide stage; the build opened now replaces it
    if (source !== undefined) window.location.hash = "#/editor";
  };

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const pasted = code.trim();
    if (pasted !== "") open({ code: pasted, origin: "Pasted code" });
  };

  return (
    <div className="page page--wide page--compact">
      <PageHeader
        kicker="Tree editor · Path of Building"
        title="Edit a passive tree"
        subtitle={
          opened?.origin ??
          "Open a build: click passives in and out and Path of Building recalculates it."
        }
      />
      <details className="tree-editor-source" open={opened === undefined}>
        <summary>{opened === undefined ? "Open a build" : "Open another build"}</summary>
        <div className="tree-editor-source__body">
          <ImportFromPob
            busy={false}
            onCode={(fromPob) => open({ code: fromPob, origin: "Path of Building" })}
          />
          <form className="import-form" onSubmit={submit}>
            <label className="catalog__label" htmlFor="tree-editor-code">
              Path of Building code
            </label>
            <textarea
              id="tree-editor-code"
              className="import-form__code"
              value={code}
              rows={3}
              spellCheck={false}
              autoComplete="off"
              placeholder="Paste the code from Path of Building's Import/Export tab"
              onChange={(event) => setCode(event.target.value)}
            />
            <div>
              <Button type="submit" disabled={code.trim() === ""}>
                Open in the editor
              </Button>
            </div>
          </form>
          <p className="catalog__note">
            A guide opens here with “Edit this tree” on its passive tree.
          </p>
        </div>
      </details>
      {source !== undefined && stage.status === "loading" ? (
        <p className="tree-page__status" role="status">
          Loading the guide stage …
        </p>
      ) : null}
      {stage.status === "error" ? (
        <Callout live tone="danger" title="The guide stage could not be opened">
          {stage.message}
        </Callout>
      ) : null}
      {opened === undefined ? null : (
        <Workbench
          key={`${String(opened.attempt)}\n${opened.origin}\n${opened.code}`}
          code={opened.code}
        />
      )}
    </div>
  );
}

/** One open build: PoB's calculations of its trees, undo, reset and the calc profile. */
function Workbench({ code }: { code: string }) {
  const [session, setSession] = useState<Session | undefined>(undefined);
  /** The passives shown: the clicked tree while PoB calculates it, else the calculated one. */
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  const [history, setHistory] = useState<readonly TreeInput[]>([]);
  const [busy, setBusy] = useState(true);
  const [problem, setProblem] = useState<{ title: string; message: string } | undefined>();
  const [power, setPower] = useState<Power>({ status: "waiting" });
  const latest = useRef<AbortController | undefined>(undefined);
  const powerJob = useRef<{ controller: AbortController; timer: number } | undefined>(undefined);
  /** The last power report and the calculation it belongs to. */
  const lastPower = useRef<{ calcId: string; view: TreeEditorPowerView } | undefined>(undefined);

  const cancelPower = () => {
    const job = powerJob.current;
    if (job === undefined) return;
    window.clearTimeout(job.timer);
    job.controller.abort();
    powerJob.current = undefined;
  };

  /** PoB's power report for the calculated tree, a moment after the last click. */
  const measure = (view: TreeEditorView) => {
    cancelPower();
    setPower({ status: "waiting" });
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      calcTree(
        {
          code,
          tree: view.tree,
          profile: view.result.calcProfile,
          power: true,
          metrics: [...EDITOR_METRIC_NAMES],
        },
        controller.signal,
      ).then(
        (answer) => {
          if (controller.signal.aborted) return;
          if (answer.power === undefined) {
            setPower({ status: "error", message: "Path of Building sent no power report." });
            return;
          }
          const report: TreeEditorPowerView = {
            max: answer.power.max,
            nodes: new Map(answer.power.nodes.map(({ nodeId, ...p }) => [nodeId as string, p])),
          };
          lastPower.current = { calcId: view.result.calcId, view: report };
          setPower({ status: "ready", view: report });
        },
        (error: unknown) => {
          if (controller.signal.aborted || isAbort(error)) return;
          setPower({
            status: "error",
            message: messageOf(error, "The power report failed."),
          });
        },
      );
    }, TREE_EDITOR.powerDelayMs);
    powerJob.current = { controller, timer };
  };

  /**
   * Starts one calculation; only the newest may set the result. When it fails, the tree goes back
   * to `failed.keep` (the last calculated one) with its power report.
   */
  const launch = (
    job: (signal: AbortSignal) => Promise<Session>,
    failed: { title: string; keep?: Session },
    onDone?: (next: Session) => void,
  ) => {
    latest.current?.abort();
    cancelPower();
    const controller = new AbortController();
    latest.current = controller;
    job(controller.signal).then(
      (next) => {
        if (controller.signal.aborted) return;
        setSession(next);
        setIds(passiveIds(next.current.tree));
        setBusy(false);
        onDone?.(next);
        measure(next.current);
      },
      (error: unknown) => {
        if (controller.signal.aborted || isAbort(error)) return;
        setBusy(false);
        setProblem({ title: failed.title, message: messageOf(error, "The calculation failed.") });
        const kept = failed.keep?.current;
        if (kept === undefined) return;
        setIds(passiveIds(kept.tree));
        const report = lastPower.current;
        if (report?.calcId === kept.result.calcId) setPower({ status: "ready", view: report.view });
        else measure(kept);
      },
    );
  };

  /** A calculation the player started: the page shows that PoB is at work. */
  const run: typeof launch = (job, failed, onDone) => {
    setBusy(true);
    setProblem(undefined);
    setPower({ status: "waiting" });
    launch(job, failed, onDone);
  };

  const calc = (tree: TreeInput | undefined, profile: string | undefined, signal: AbortSignal) =>
    calcTree(
      {
        code,
        ...(tree === undefined ? {} : { tree }),
        ...(profile === undefined ? {} : { profile }),
        metrics: [...EDITOR_METRIC_NAMES],
      },
      signal,
    );

  // Opening: the build as the code has it, with the editor's first calc profile.
  useEffect(() => {
    // the first state already says "busy"
    launch(
      async (signal) => {
        const start = await calc(undefined, undefined, signal);
        return { start, current: start };
      },
      { title: "This build could not be opened" },
    );
    return () => {
      latest.current?.abort();
      cancelPower();
    };
    // Runs once per build; the component is keyed by the code.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /** Calculates `tree`; a refused tree goes back to the last calculated one. */
  const calculate = (tree: TreeInput, record: "push" | "pop", from: Session) => {
    setIds(passiveIds(tree));
    run(
      async (signal) => ({
        start: from.start,
        current: sameIds(passiveIds(tree), passiveIds(from.start.tree))
          ? from.start
          : await calc(tree, from.start.result.calcProfile, signal),
      }),
      { title: "Path of Building did not take this tree", keep: from },
      () =>
        setHistory((h) =>
          record === "push"
            ? [...h, from.current.tree].slice(-TREE_EDITOR.historySteps)
            : h.slice(0, -1),
        ),
    );
  };

  const changeProfile = (profile: string, from: Session) => {
    run(
      async (signal) => {
        const start = await calc(undefined, profile, signal);
        const current = sameIds(passiveIds(from.current.tree), passiveIds(start.tree))
          ? start
          : await calc(from.current.tree, profile, signal);
        return { start, current };
      },
      { title: `Profile ${profile} could not be calculated`, keep: from },
    );
  };

  if (session === undefined) {
    return (
      <>
        {busy ? (
          <p className="tree-page__status" role="status">
            Path of Building is loading the build …
          </p>
        ) : null}
        {problem === undefined ? null : (
          <Callout live tone="danger" title={problem.title}>
            {problem.message}
          </Callout>
        )}
      </>
    );
  }

  const previous = history.at(-1);
  const actions = (
    <>
      <Button
        size="sm"
        disabled={busy || previous === undefined}
        onClick={() => previous && calculate(previous, "pop", session)}
      >
        Undo
      </Button>
      <Button
        size="sm"
        disabled={busy || sameIds(ids, passiveIds(session.start.tree))}
        onClick={() => calculate(session.start.tree, "push", session)}
      >
        Reset
      </Button>
    </>
  );
  const powerNote =
    power.status === "waiting"
      ? POWER_RUNNING
      : power.status === "error"
        ? `No power report: ${power.message}`
        : undefined;

  return (
    <>
      {session.start.loadWarnings.length === 0 ? null : (
        <Callout tone="warning" title="Path of Building noticed problems while loading the build">
          <ul className="import-result__list">
            {session.start.loadWarnings.map((w, i) => (
              <li key={`${String(i)}:${w}`}>{w}</li>
            ))}
          </ul>
        </Callout>
      )}
      {problem === undefined ? null : (
        <Callout live tone="danger" title={problem.title}>
          {problem.message}
        </Callout>
      )}
      <EditorTree
        session={session}
        ids={ids}
        busy={busy}
        power={power.status === "ready" ? power.view : undefined}
        powerNote={powerNote}
        actions={actions}
        side={
          <Numbers
            session={session}
            busy={busy}
            onProfile={(profile) => changeProfile(profile, session)}
          />
        }
        onTree={(tree) => calculate(tree, "push", session)}
      />
    </>
  );
}

/** The tree data and pictures of the build's ascendancy, then the editor. */
function EditorTree(props: {
  session: Session;
  ids: ReadonlySet<string>;
  busy: boolean;
  power: TreeEditorPowerView | undefined;
  powerNote: string | undefined;
  actions: ReactNode;
  side: ReactNode;
  onTree: (tree: TreeInput) => void;
}) {
  const ascendancyId = props.session.start.start.ascendancy?.id;
  const loaded = useLoaded(
    (signal) => loadTreeWithArt(signal, ascendancyId ?? ""),
    ascendancyId ?? "(none)",
  );
  if (loaded.status === "loading") {
    return (
      <p className="tree-page__status" role="status">
        Loading tree data …
      </p>
    );
  }
  if (loaded.status === "error") {
    return (
      <Callout tone="danger" title="Tree data could not be loaded">
        {loaded.message}
      </Callout>
    );
  }
  return <EditorBody {...props} {...loaded.value} />;
}

function EditorBody({
  session,
  ids,
  busy,
  power,
  powerNote,
  actions,
  side,
  onTree,
  data,
  iconSheet,
  backdrop,
  iconsProblem,
  backdropProblem,
}: Parameters<typeof EditorTree>[0] & LoadedTreeData) {
  // The page owns the pictures; they are released when the tree goes away or others arrive.
  useReleasedImage(iconSheet?.image);
  useReleasedImages(backdrop?.bitmaps);
  const { start, current } = session;
  const ascendancyId = start.start.ascendancy?.id;
  const ascendancyName = start.start.ascendancy?.name;
  // Keyed by the ascendancy's id: a new calculation (another profile) keeps the drawn trees.
  const views = useMemo(
    () => ({
      main: buildTreeView(data.passiveNodes, data.passiveGroups, {
        include: (n) => n.ascendancyId === undefined,
      }),
      ascendancy:
        ascendancyId === undefined
          ? undefined
          : buildTreeView(data.passiveNodes, data.passiveGroups, {
              include: (n) => n.ascendancyId === ascendancyId,
            }),
    }),
    [data, ascendancyId],
  );
  const ascendancyProp = useMemo(
    () =>
      ascendancyName === undefined || views.ascendancy === undefined
        ? undefined
        : { name: ascendancyName, view: views.ascendancy },
    [ascendancyName, views],
  );
  const startIds = useMemo(() => passiveIds(start.tree), [start]);
  const metrics = useMemo(() => editorMetrics(current.result), [current]);
  const heatOptions = useMemo(() => editorHeatOptions(current.result), [current]);

  if (data.dataReleaseId !== current.dataReleaseId) {
    return (
      <Callout tone="warning" title="The game data changed">
        The tree is from {data.dataReleaseId}, but Path of Building calculates with{" "}
        {current.dataReleaseId}. Reload the page.
      </Callout>
    );
  }
  const isAscendancy = (id: string) => views.ascendancy?.nodes.has(id) ?? false;
  return (
    <>
      {iconsProblem !== undefined ? (
        <Callout tone="warning" title="Node pictures are not available">
          {iconsProblem} The tree is drawn with plain shapes.
        </Callout>
      ) : backdropProblem !== undefined ? (
        <Callout tone="warning" title="Tree connections and background are not available">
          {backdropProblem} The connections are drawn as plain lines.
        </Callout>
      ) : null}
      <PassiveTreeEditor
        view={views.main}
        {...(ascendancyProp === undefined ? {} : { ascendancy: ascendancyProp })}
        classId={start.start.classId}
        allocated={ids}
        start={startIds}
        {...(power === undefined ? {} : { power })}
        {...(powerNote === undefined ? {} : { powerNote })}
        metrics={metrics}
        heatOptions={heatOptions}
        busy={busy}
        onChange={(next) =>
          onTree(treeOfIds(next, mergedChoices(start.tree, current.tree), isAscendancy))
        }
        {...(iconSheet === undefined ? {} : { iconSheet })}
        {...(backdrop === undefined
          ? {}
          : { backdrop: { main: backdrop.main, ascendancy: backdrop.ascendancy } })}
        provenance={{
          kind: "pob",
          pobVersion: current.pobVersion,
          calcProfile: current.result.calcProfile,
        }}
        side={side}
        actions={actions}
        title={`${start.start.classId}${ascendancyName === undefined ? "" : ` · ${ascendancyName}`} · level ${String(start.start.level)}`}
        topCount={TREE_EDITOR.topCount}
        searchMinChars={TREE_EDITOR.searchMinChars}
      />
      {iconSheet === undefined ? null : <span hidden data-node-icons="ready" />}
    </>
  );
}

/** A signed difference, e.g. "+120" or "−3". */
function signedDelta(value: number, format: NumberFormat): string {
  return `${value < 0 ? "−" : "+"}${formatNumber(Math.abs(value), format)}`;
}

/** The build's numbers for the calculated tree, each with its change against the opened build. */
function Numbers({
  session,
  busy,
  onProfile,
}: {
  session: Session;
  busy: boolean;
  onProfile: (profile: string) => void;
}) {
  const { start, current } = session;
  const shown = shownEditorMetrics(current.result);
  // A change is only shown between results of the same engine and game data.
  const comparable =
    start.result.pobVersion === current.result.pobVersion &&
    start.result.dataReleaseId === current.result.dataReleaseId;
  return (
    <section className="tree-editor-numbers" aria-label="Build numbers" aria-busy={busy}>
      <p className="ef-tree__side-kicker">
        Path of Building {current.pobVersion} · change against the opened build
      </p>
      <label className="tree-editor-numbers__profile">
        <span>Calc profile</span>
        <select
          value={current.result.calcProfile}
          disabled={busy}
          onChange={(e) => onProfile(e.currentTarget.value)}
        >
          {current.profiles.map((p) => (
            <option key={p} value={p}>
              {p}
            </option>
          ))}
        </select>
      </label>
      <dl>
        {shown.map((m) => {
          const now = current.result.stats[m.stat];
          const before = start.result.stats[m.stat];
          const delta =
            comparable && now !== undefined && before !== undefined ? now - before : undefined;
          return (
            <div key={m.stat} data-emphasis={m.emphasis === true ? "true" : undefined}>
              <dt>{m.label}</dt>
              <dd>
                {now === undefined ? (
                  <span className="tree-editor-numbers__missing">Not reported</span>
                ) : (
                  <span className="ef-numeric">{formatNumber(now, m.format)}</span>
                )}
                {delta === undefined || delta === 0 ? null : (
                  <span className="tree-editor-numbers__delta">{signedDelta(delta, m.format)}</span>
                )}
              </dd>
            </div>
          );
        })}
      </dl>
      {current.result.warnings.length === 0 ? null : (
        <Callout tone="warning" title="Notices from Path of Building">
          <ul className="import-result__list">
            {current.result.warnings.map((w, i) => (
              <li key={`${String(i)}:${w}`}>{w}</li>
            ))}
          </ul>
        </Callout>
      )}
    </section>
  );
}
