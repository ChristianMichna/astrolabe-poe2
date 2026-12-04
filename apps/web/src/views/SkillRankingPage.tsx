import { useEffect, useMemo, useRef, useState } from "react";
import type { SkillRankingJob, SkillRankingView } from "@astrolabe/contracts/calc";
import type { CharacterClassId } from "@astrolabe/contracts/common";
import { Button, Callout, Panel, formatNumber } from "@astrolabe/ui";
import { followJob } from "../api/job-poll";
import { loadRankingClasses, rankingState, startRanking } from "../api/skill-ranking";
import { useLoaded } from "../api/use-loaded";
import { useDesktopStatus } from "../desktop/useDesktopStatus";
import { SKILL_RANKING, rankSkills, shownColumns, type RankedCell } from "../guide/skill-ranking";
import { PageHeader } from "../shell/PageHeader";

/*
 * Skill ranking of a class: Path of Building measures every main skill of the data release on a
 * bare character of the class (no passives, no support gems, a plain weapon). A start for players
 * without a skill idea. Ranking a class the first time takes minutes, so the player starts it.
 */

type Ranking =
  | { readonly status: "idle" }
  | { readonly status: "running"; readonly job: SkillRankingJob | undefined }
  | { readonly status: "error"; readonly message: string }
  | { readonly status: "done"; readonly view: SkillRankingView };

export function SkillRankingPage({ pollIntervalMs = SKILL_RANKING.pollIntervalMs }) {
  const desktop = useDesktopStatus();
  return desktop.kind === "browser" ? (
    <div className="page">
      <PageHeader kicker="Skill ranking" title="Rank the skills of a class" />
      <Callout tone="warning" title="The skill ranking needs the desktop app">
        This page runs in a normal browser. Open Astrolabe from its installer or the desktop
        shortcut to rank skills with Path of Building.
      </Callout>
    </div>
  ) : (
    <RankingPage pollIntervalMs={pollIntervalMs} />
  );
}

function RankingPage({ pollIntervalMs }: { pollIntervalMs: number }) {
  const classes = useLoaded((signal) => loadRankingClasses(signal), "classes");
  const [chosen, setChosen] = useState<CharacterClassId | undefined>(undefined);
  const [ranking, setRanking] = useState<Ranking>({ status: "idle" });
  const latest = useRef<AbortController | undefined>(undefined);
  // Leaving the page stops asking; the server keeps the ranking for the next visit.
  useEffect(() => () => latest.current?.abort(), []);

  const list = classes.status === "ready" ? classes.value.classes : [];
  const classId = chosen ?? list[0]?.id;
  const classLabel = list.find((c) => c.id === classId)?.name;

  const choose = (id: string) => {
    latest.current?.abort();
    // The option's value is one of the listed ids; keep the listed (checked) one.
    setChosen(list.find((c) => c.id === id)?.id);
    setRanking({ status: "idle" });
  };

  const start = (remeasure = false) => {
    if (classId === undefined) return;
    latest.current?.abort();
    const controller = new AbortController();
    latest.current = controller;
    const { signal } = controller;
    setRanking({ status: "running", job: undefined });
    const run = async () => {
      const job = await followJob(
        await startRanking(remeasure ? { classId, remeasure } : { classId }, signal),
        rankingState,
        {
          signal,
          pollMs: pollIntervalMs,
          onRunning: (running) => setRanking({ status: "running", job: running }),
        },
      );
      if (signal.aborted) return;
      setRanking(
        job.status === "done"
          ? { status: "done", view: job.view }
          : { status: "error", message: job.error.message },
      );
    };
    run().catch((error: unknown) => {
      if (signal.aborted) return;
      setRanking({
        status: "error",
        message: error instanceof Error ? error.message : "The ranking failed.",
      });
    });
  };

  return (
    <div className="page page--wide">
      <PageHeader
        kicker="Skill ranking"
        title="Rank the skills of a class"
        subtitle="Path of Building measures every skill on a bare character of the class: no passives, no support gems, a plain weapon where it helps. A start for ideas, not a finished build."
      />
      {classes.status === "error" ? (
        <Callout live tone="danger" title="The classes could not be loaded">
          {classes.message}
        </Callout>
      ) : null}
      <Panel title="Class" kicker="Choose">
        <div className="skill-ranking__controls">
          <label className="skill-ranking__class">
            <span>Class</span>
            <select
              value={classId ?? ""}
              disabled={list.length === 0}
              onChange={(e) => choose(e.currentTarget.value)}
            >
              {list.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.name}
                </option>
              ))}
            </select>
          </label>
          <Button
            variant="primary"
            onClick={() => start()}
            disabled={classId === undefined || ranking.status === "running"}
          >
            Rank skills
          </Button>
        </div>
        <p className="catalog__note">
          The first ranking of a class takes a while (Path of Building measures each skill with
          every weapon type). Astrolabe keeps it until Path of Building or the game data change.
        </p>
      </Panel>
      {ranking.status === "running" ? <Progress job={ranking.job} /> : null}
      {ranking.status === "error" ? (
        <Callout
          live
          tone="danger"
          title="The ranking failed"
          actions={<Button onClick={() => start()}>Try again</Button>}
        >
          {ranking.message}
        </Callout>
      ) : null}
      {ranking.status === "done" ? (
        <RankingResult
          view={ranking.view}
          classLabel={classLabel ?? ranking.view.classId}
          onRemeasure={() => start(true)}
        />
      ) : null}
    </div>
  );
}

function Progress({ job }: { job: SkillRankingJob | undefined }) {
  const running = job?.status === "running" && job.total > 0 ? job : undefined;
  return (
    <div className="skill-ranking__progress">
      <p aria-live="off">
        {running === undefined
          ? "Starting the ranking …"
          : `Path of Building measured ${String(running.done)} of ${String(running.total)} skills`}
      </p>
      {running === undefined ? (
        <progress aria-label="Ranking progress" />
      ) : (
        <progress max={running.total} value={running.done} aria-label="Ranking progress" />
      )}
    </div>
  );
}

function Cell({
  cell,
  format,
}: {
  cell: RankedCell | undefined;
  format: Parameters<typeof formatNumber>[1];
}) {
  if (cell === undefined) {
    return <span className="skill-ranking__none">not reported</span>;
  }
  return (
    <>
      {formatNumber(cell.value, format)}
      {cell.minion ? <span className="skill-ranking__minion"> minions</span> : null}
    </>
  );
}

const MEASURED = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" });

function RankingResult({
  view,
  classLabel,
  onRemeasure,
}: {
  view: SkillRankingView;
  classLabel: string;
  onRemeasure: () => void;
}) {
  const columns = useMemo(() => shownColumns(view), [view]);
  const first = Math.max(
    0,
    columns.findIndex((c) => c.label === SKILL_RANKING.sortBy),
  );
  const [sortIndex, setSortIndex] = useState(first);
  const sort = Math.max(0, Math.min(sortIndex, columns.length - 1));
  const { ranked, failed } = useMemo(
    () => rankSkills(view.entries, columns, sort),
    [view, columns, sort],
  );
  return (
    <Panel
      title={classLabel}
      kicker="Skills by Path of Building"
      actions={<Button onClick={onRemeasure}>Measure again</Button>}
    >
      <p className="catalog__note">
        Measured by Path of Building {view.pobVersion}, profile {view.calcProfile}, game data{" "}
        {view.dataReleaseId}, on {MEASURED.format(new Date(view.measuredAt))}. Each skill alone on a
        level {view.level} character at the highest gem level the character can use.
      </p>
      {columns.length === 0 ? (
        <Callout tone="warning" title="No column to show">
          None of the configured columns was measured. Check config/web/skill-ranking.json against
          the measured stats ({view.stats.join(", ")}).
        </Callout>
      ) : ranked.length === 0 ? (
        <Callout tone="warning" title="No skill was measured">
          Path of Building could not measure any skill of this class. The reasons are listed below.
        </Callout>
      ) : (
        <table className="skill-ranking__table">
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Skill</th>
              <th scope="col">Gem level</th>
              {columns.map((c, i) => (
                <th key={c.label} scope="col" aria-sort={i === sort ? "descending" : "none"}>
                  <button
                    type="button"
                    className="skill-ranking__sort"
                    aria-pressed={i === sort}
                    onClick={() => setSortIndex(i)}
                  >
                    {c.label}
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ranked.map((r, n) => (
              <tr key={r.gemId}>
                <td>{n + 1}</td>
                <td>
                  <a href={`#/catalog/gem/${encodeURIComponent(r.gemId)}`}>{r.name}</a>
                  <span className="skill-ranking__kind"> {r.kind}</span>
                </td>
                <td>{r.gemLevel}</td>
                {columns.map((c, i) => (
                  <td key={c.label}>
                    <Cell cell={r.cells[i]} format={c.format} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {failed.length > 0 ? (
        <details className="skill-ranking__failed">
          <summary>Not measured ({failed.length})</summary>
          <ul>
            {failed.map((f) => (
              <li key={f.gemId}>
                <strong>{f.name}</strong>: {f.message}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </Panel>
  );
}
