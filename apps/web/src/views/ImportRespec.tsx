import { useEffect, useMemo, useRef, useState } from "react";
import {
  RESPEC_PLAN_MAX_UNSPENT,
  type CalcResult,
  type RespecPlanJob,
  type RespecPlanView,
} from "@astrolabe/contracts/calc";
import type { GuideListItem } from "@astrolabe/contracts/guide";
import { Badge, Button, Callout, Panel, formatNumber } from "@astrolabe/ui";
import { loadStagePobCode } from "../api/pob-code";
import { loadGuideList, loadGuideView, loadPassiveTree } from "../api/guides";
import { followJob } from "../api/job-poll";
import { respecPlanState, startRespecPlan } from "../api/respec-plan";
import { useLoaded } from "../api/use-loaded";
import { gainText, pointsOf, respecProgressText, stepTitle } from "../guide/respec-plan";
import { shownResultStats } from "../guide/result-stats";

/*
 * Respec plan (F-18): the pasted character moved to the passive tree of a guide stage, step by
 * step. Path of Building measures the tree after every step (minutes in all), so the player starts
 * it; the page shows the steps in order with what each gains. Class and ascendancy stay the
 * character's; gear, gems and level stay as pasted. Every number is a PoB result.
 */

const POLL_INTERVAL_MS = 1500;

type Plan =
  | { readonly status: "idle" }
  | { readonly status: "running"; readonly job: RespecPlanJob | undefined }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "done"; readonly view: RespecPlanView };

const guideTitle = (g: GuideListItem): string =>
  `${g.ascendancyName ?? g.ascendancyId} · ${g.mainSkillName ?? g.mainSkillId}`;

export function ImportRespec({
  code,
  pollIntervalMs = POLL_INTERVAL_MS,
}: {
  code: string;
  pollIntervalMs?: number;
}) {
  const list = useLoaded((signal) => loadGuideList(signal), "guides");
  const guides = useMemo(
    () =>
      list.status === "ready"
        ? list.value.guides.filter((g): g is GuideListItem => !("error" in g))
        : [],
    [list],
  );
  const [guideId, setGuideId] = useState<string | undefined>(undefined);
  const chosenGuide = guideId ?? guides[0]?.guideId;
  const view = useLoaded(
    (signal) =>
      chosenGuide === undefined
        ? Promise.reject(new Error("No guide chosen."))
        : loadGuideView(chosenGuide, signal),
    chosenGuide ?? "none",
  );
  const stages = view.status === "ready" ? view.value.guide.progression.stages : [];
  const [stageKey, setStageKey] = useState<string | undefined>(undefined);
  const chosenStage =
    stages.find((s) => s.key === stageKey)?.key ??
    [...stages].reverse().find((s) => s.kind === "endgame")?.key ??
    stages[stages.length - 1]?.key;
  const [unspent, setUnspent] = useState("0");
  const [plan, setPlan] = useState<Plan>({ status: "idle" });
  const latest = useRef<AbortController | undefined>(undefined);
  // Leaving the page stops asking; the server's plan ends with the next one started.
  useEffect(() => () => latest.current?.abort(), []);

  const points = Number(unspent);
  const pointsOk = Number.isInteger(points) && points >= 0 && points <= RESPEC_PLAN_MAX_UNSPENT;

  const start = () => {
    if (chosenGuide === undefined || chosenStage === undefined || !pointsOk) return;
    latest.current?.abort();
    const controller = new AbortController();
    latest.current = controller;
    const { signal } = controller;
    setPlan({ status: "running", job: undefined });
    const run = async (): Promise<void> => {
      const target = await loadStagePobCode(chosenGuide, chosenStage, undefined, signal);
      const job = await followJob(
        await startRespecPlan({ code, targetCode: target.code, unspentPoints: points }, signal),
        respecPlanState,
        {
          signal,
          pollMs: pollIntervalMs,
          onRunning: (running) => setPlan({ status: "running", job: running }),
        },
      );
      if (signal.aborted) return;
      setPlan(
        job.status === "done"
          ? { status: "done", view: job.view }
          : { status: "error", message: job.error.message },
      );
    };
    run().catch((error: unknown) => {
      if (signal.aborted) return;
      setPlan({
        status: "error",
        message: error instanceof Error ? error.message : "The plan failed.",
      });
    });
  };

  return (
    <Panel title="Move to a guide's tree" kicker="Respec plan">
      <p className="catalog__note">
        Choose a guide and stage. Astrolabe plans the respec from your passive tree to that tree, in
        steps the game accepts, and lets Path of Building calculate your build after every step.
        Class and ascendancy stay yours; gear and gems stay as pasted. This takes a few minutes.
      </p>
      {list.status === "error" ? (
        <Callout live tone="danger" title="The guides could not be loaded">
          {list.message}
        </Callout>
      ) : null}
      {list.status === "ready" && guides.length === 0 ? (
        <p role="status">There is no guide on this computer to move to yet.</p>
      ) : null}
      {guides.length > 0 ? (
        <div className="respec__controls">
          <label className="field">
            <span className="field__label">Guide</span>
            <select
              value={chosenGuide ?? ""}
              onChange={(e) => {
                setGuideId(e.currentTarget.value);
                setStageKey(undefined);
              }}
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
              value={chosenStage ?? ""}
              disabled={stages.length === 0}
              onChange={(e) => setStageKey(e.currentTarget.value)}
            >
              {stages.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field__label">Unspent passive points</span>
            <input
              type="number"
              min={0}
              max={RESPEC_PLAN_MAX_UNSPENT}
              step={1}
              inputMode="numeric"
              value={unspent}
              aria-invalid={!pointsOk}
              onChange={(e) => setUnspent(e.currentTarget.value)}
            />
          </label>
          <Button
            variant="primary"
            onClick={start}
            disabled={chosenStage === undefined || !pointsOk || plan.status === "running"}
          >
            Plan the respec
          </Button>
        </div>
      ) : null}
      {view.status === "error" ? (
        <p className="compare__problem" role="status">
          {view.message}
        </p>
      ) : null}
      {plan.status === "running" ? <Progress job={plan.job} /> : null}
      {plan.status === "error" ? (
        <Callout
          live
          tone="danger"
          title="The respec plan failed"
          actions={<Button onClick={start}>Try again</Button>}
        >
          {plan.message}
        </Callout>
      ) : null}
      {plan.status === "done" ? <PlanResult view={plan.view} /> : null}
    </Panel>
  );
}

function Progress({ job }: { job: RespecPlanJob | undefined }) {
  const running = job?.status === "running" ? job : undefined;
  return (
    <div className="respec__progress">
      <p role="status">
        {running === undefined ? "Starting the plan …" : respecProgressText(running)}
      </p>
      {running !== undefined && running.phase === "measure" && running.total > 0 ? (
        <progress max={running.total} value={running.done} aria-label="Plan progress" />
      ) : (
        <progress aria-label="Plan progress" />
      )}
    </div>
  );
}

function stat(result: CalcResult, name: string): string {
  const value = result.stats[name];
  return value === undefined ? "not reported" : formatNumber(value, "integer");
}

/** The emphasised stats of the guide's list for one calculation, as "Label value". */
function Numbers({ result }: { result: CalcResult }) {
  const shown = shownResultStats(result).filter((s) => s.emphasis === true);
  return (
    <>
      {shown.map((s) => (
        <span key={s.stat} className="respec__number">
          {s.label} <strong>{stat(result, s.stat)}</strong>
        </span>
      ))}
    </>
  );
}

function PlanResult({ view }: { view: RespecPlanView }) {
  const tree = useLoaded((signal) => loadPassiveTree(signal), "tree");
  const names = useMemo(
    () =>
      new Map(
        tree.status === "ready"
          ? tree.value.passiveNodes.map((n) => [String(n.id), n] as const)
          : [],
      ),
    [tree],
  );
  const label = (id: string): string => names.get(id)?.name ?? `${id} (no name in this release)`;
  const { refunded, spent } = pointsOf(view);
  const nothing = view.steps.length === 0 && view.remaining === undefined;
  return (
    <div className="respec">
      <p className="catalog__note">
        Numbers from Path of Building {view.pobVersion}, profile {view.calcProfile}. The gain of a
        step is the change in the weighted outputs (
        {Object.entries(view.weights)
          .map(([k, w]) => `${k} × ${String(w)}`)
          .join(", ")}
        ), each as a share of your build as pasted.
      </p>
      {view.loadWarnings.length === 0 ? null : (
        <Callout tone="warning" title="Path of Building noticed problems while loading the builds">
          <ul className="import-result__list">
            {view.loadWarnings.map((w, i) => (
              <li key={`${i}:${w}`}>{w}</li>
            ))}
          </ul>
        </Callout>
      )}
      <p className="respec__ends">
        <span>
          Your build <Numbers result={view.start} />
        </span>
        <span>
          Guide tree on your character <Numbers result={view.goal} />
        </span>
      </p>
      {nothing ? (
        <p role="status">Your passive tree is already the one of this stage.</p>
      ) : (
        <>
          <p className="catalog__note">
            {String(view.steps.length)} {view.steps.length === 1 ? "step" : "steps"}: {refunded}{" "}
            points given up, {spent} taken.
          </p>
          <ol className="respec__steps">
            {view.steps.map((step, i) => (
              <li key={i} className="respec__step">
                <h3>
                  {stepTitle(step.remove.length, step.add.length)}{" "}
                  <Badge tone={step.gain < 0 ? "warning" : "success"}>{gainText(step.gain)}</Badge>
                </h3>
                {step.remove.length === 0 ? null : (
                  <p>
                    <strong>Give up:</strong> {step.remove.map(label).join(", ")}
                  </p>
                )}
                {step.add.length === 0 ? null : (
                  <p>
                    <strong>Take:</strong> {step.add.map(label).join(", ")}
                  </p>
                )}
                <p className="catalog__note">
                  After this step <Numbers result={step.result} />
                  {step.pointsLeft > 0 ? ` · ${String(step.pointsLeft)} points left` : ""}
                </p>
              </li>
            ))}
          </ol>
        </>
      )}
      {view.remaining === undefined ? null : (
        <Callout tone="warning" title="The plan does not reach the guide's tree">
          <p>{view.remaining.reason}</p>
          <p>
            Still different: {view.remaining.add.length} passives to take,{" "}
            {view.remaining.remove.length} to give up.
          </p>
        </Callout>
      )}
      {view.notes.length === 0 ? null : (
        <ul className="catalog__note">
          {view.notes.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
