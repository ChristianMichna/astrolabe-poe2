import { useState } from "react";
import type { RunTelemetry } from "@astrolabe/contracts/events";
import { Button, Callout, Panel } from "@astrolabe/ui";
import { loadRecentRuns, loadRunTelemetry } from "../api/run-telemetry";
import { useLoaded } from "../api/use-loaded";

const COUNT = new Intl.NumberFormat("en-US");

/** Seconds up to 90 s, then minutes, then hours; a duration that was not measured never gets here. */
export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 90) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 90) return `${minutes} min ${seconds % 60} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** Where the time of a run went, measured on this computer. Loads only when opened. */
export function RunTelemetryPanel({ runId }: { runId: string }) {
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState(runId);
  const [reload, setReload] = useState(0);
  return (
    <Panel kicker="Local measurements" title="Performance">
      <details
        className="telemetry"
        open={open}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary>Where the time of a run went</summary>
        {open ? (
          <TelemetryBody
            current={runId}
            selected={selected}
            onSelect={setSelected}
            reload={reload}
            onReload={() => setReload((n) => n + 1)}
          />
        ) : null}
      </details>
    </Panel>
  );
}

function TelemetryBody({
  current,
  selected,
  onSelect,
  reload,
  onReload,
}: {
  current: string;
  selected: string;
  onSelect: (runId: string) => void;
  reload: number;
  onReload: () => void;
}) {
  const runs = useLoaded((signal) => loadRecentRuns(signal), `runs-${reload}`);
  const telemetry = useLoaded(
    (signal) => loadRunTelemetry(selected, signal),
    `${selected}-${reload}`,
  );
  return (
    <div className="telemetry__body">
      <div className="telemetry__bar">
        <label>
          Run{" "}
          <select value={selected} onChange={(event) => onSelect(event.target.value)}>
            <option value={current}>This run</option>
            {runs.status === "ready"
              ? runs.value
                  .filter((r) => r.runId !== current)
                  .map((r) => (
                    <option key={r.runId} value={r.runId}>
                      {new Date(r.createdAt).toLocaleString("en-US")} ({r.phase})
                    </option>
                  ))
              : null}
          </select>
        </label>
        <Button variant="secondary" size="sm" onClick={onReload}>
          Refresh
        </Button>
      </div>
      {runs.status === "error" ? (
        <Callout tone="warning" title="The list of earlier runs is not available">
          {runs.message}
        </Callout>
      ) : null}
      {telemetry.status === "loading" ? <p>Loading…</p> : null}
      {telemetry.status === "error" ? (
        <Callout tone="danger" title="The measurements are not available">
          {telemetry.message}
        </Callout>
      ) : null}
      {telemetry.status === "ready" ? <TelemetryTables t={telemetry.value} /> : null}
    </div>
  );
}

export function TelemetryTables({ t }: { t: RunTelemetry }) {
  return (
    <>
      <p className="telemetry__total">
        {t.wallMs === undefined ? "Duration not measured yet" : `Total ${formatDuration(t.wallMs)}`}
        {" · "}waiting for you {formatDuration(t.userMs)}
        {" · "}server work between tasks {formatDuration(t.serverGapMs)}
      </p>
      {t.samplesLost > 0 ? (
        <Callout tone="warning" title="Some measurements are missing">
          {t.samplesLost} measurements could not be stored, so the figures below miss them.
        </Callout>
      ) : null}
      <h4>Stages</h4>
      <table className="telemetry__table">
        <thead>
          <tr>
            <th>Stage</th>
            <th>Attempts</th>
            <th>Sent back</th>
            <th>Claude</th>
            <th>Checks</th>
            <th>Jobs</th>
          </tr>
        </thead>
        <tbody>
          {t.stages.map((s) => (
            <tr key={s.stage}>
              <td>{s.stage}</td>
              <td>{s.attempts}</td>
              <td>{s.rejected}</td>
              <td>{formatDuration(s.clientMs)}</td>
              <td>{formatDuration(s.checkMs)}</td>
              <td>{formatDuration(s.jobMs)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {t.stages.some((s) => s.unmeasured > 0) ? (
        <p className="telemetry__note">
          Stages with unfinished attempts are lower bounds (still running or not checked yet).
        </p>
      ) : null}
      {t.slowestTasks.length > 0 ? (
        <>
          <h4>Slowest tasks</h4>
          <table className="telemetry__table">
            <thead>
              <tr>
                <th>Task</th>
                <th>Attempts</th>
                <th>Sent back</th>
                <th>Claude + checks</th>
              </tr>
            </thead>
            <tbody>
              {t.slowestTasks.map((x) => (
                <tr key={x.task}>
                  <td>{x.task}</td>
                  <td>{x.attempts}</td>
                  <td>{x.rejected}</td>
                  <td>{formatDuration(x.clientMs + x.checkMs)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : null}
      {t.gates.length > 0 ? (
        <>
          <h4>Why answers were sent back</h4>
          <table className="telemetry__table">
            <thead>
              <tr>
                <th>Task</th>
                <th>Gate</th>
                <th>Reason</th>
                <th>Times</th>
              </tr>
            </thead>
            <tbody>
              {t.gates.map((g) => (
                <tr key={`${g.task}|${g.gate}|${g.code}`}>
                  <td>{g.task}</td>
                  <td>{g.gate}</td>
                  <td>{g.code}</td>
                  <td>{g.count}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {t.gatesOmitted > 0 ? (
            <p className="telemetry__note">{t.gatesOmitted} more findings are not listed.</p>
          ) : null}
        </>
      ) : null}
      {t.jobs.length > 0 ? (
        <>
          <h4>Background jobs</h4>
          <ul className="telemetry__list">
            {t.jobs.map((j) => (
              <li key={j.jobKey}>
                {j.label}: {formatDuration(j.totalMs)}, {j.starts} start{j.starts === 1 ? "" : "s"},{" "}
                {j.state}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      <h4>Path of Building</h4>
      <ul className="telemetry__list">
        <li>
          {t.calc === undefined
            ? "Calculations for answers and checks: not measured"
            : `${COUNT.format(t.calc.calls)} calculations for answers and checks, ${formatDuration(t.calc.ms)} in total${t.calc.failedProfiles > 0 ? `, ${t.calc.failedProfiles} failed` : ""}`}
        </li>
        {t.pool ? (
          <li>
            {COUNT.format(t.pool.batches)} search batches with {COUNT.format(t.pool.candidates)}{" "}
            candidates ({COUNT.format(t.pool.slowCandidates)} on the slow path
            {t.pool.failedBatches > 0 ? `, ${t.pool.failedBatches} batches failed` : ""}). Worker
            time: patch {formatDuration(t.pool.workerCpu.patchMs)}, calc{" "}
            {formatDuration(t.pool.workerCpu.calcMs)}, load{" "}
            {formatDuration(t.pool.workerCpu.loadMs)}, restore{" "}
            {formatDuration(t.pool.workerCpu.restoreMs)}
            {t.pool.overlappingRuns ? " (other runs were active; the batches are shared)" : ""}
          </li>
        ) : null}
      </ul>
      <h4>Traffic with Claude</h4>
      <p className="telemetry__note">
        {t.traffic === undefined
          ? "Not measured. "
          : `${COUNT.format(t.traffic.toClaudeChars)} characters sent to Claude, ${COUNT.format(t.traffic.fromClaudeChars)} received. `}
        Tokens cannot be measured here: the model runs in your Claude app.
      </p>
    </>
  );
}
