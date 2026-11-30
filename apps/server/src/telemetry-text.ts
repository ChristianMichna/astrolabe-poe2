import type { RunTelemetry, RunTelemetryListItem } from "@astrolabe/contracts/events";

/** Seconds below ten minutes, minutes and seconds above; no decimals that were not measured. */
export function formatDuration(ms: number): string {
  const seconds = Math.round(ms / 1000);
  if (seconds < 90) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 90) return `${minutes} min ${seconds % 60} s`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

const count = new Intl.NumberFormat("en-US");

/** A compact plain-text report of one run for "Copy diagnostics" and bug reports. */
export function renderRunTelemetry(run: RunTelemetryListItem, t: RunTelemetry): string {
  const lines = [
    `Run ${run.runId} (${run.phase}), started ${run.createdAt}`,
    `  wall ${t.wallMs === undefined ? "not measured" : formatDuration(t.wallMs)}, waiting for the player ${formatDuration(t.userMs)}, server work between tasks ${formatDuration(t.serverGapMs)}`,
  ];
  if (t.samplesLost > 0) {
    lines.push(`  WARNING: ${t.samplesLost} measurement(s) could not be stored; figures miss them`);
  }
  for (const s of t.stages) {
    lines.push(
      `  ${s.stage}: ${s.attempts} attempts (${s.rejected} sent back), Claude ${formatDuration(s.clientMs)}, checks ${formatDuration(s.checkMs)}, jobs ${formatDuration(s.jobMs)}${s.unmeasured > 0 ? `, ${s.unmeasured} unmeasured (lower bound)` : ""}`,
    );
  }
  for (const j of t.jobs) {
    lines.push(`  job ${j.jobKey}: ${formatDuration(j.totalMs)}, ${j.starts} start(s), ${j.state}`);
  }
  lines.push(
    t.calc === undefined
      ? "  calc: not measured"
      : `  calc (answers and checks): ${t.calc.calls} calls, ${formatDuration(t.calc.ms)}, ${t.calc.failedProfiles} failed profile(s)`,
  );
  if (t.pool !== undefined) {
    const p = t.pool;
    lines.push(
      `  pool: ${p.batches} batches (${p.failedBatches} failed), ${count.format(p.candidates)} candidates (${count.format(p.slowCandidates)} slow path), worker CPU patch ${formatDuration(p.workerCpu.patchMs)} / calc ${formatDuration(p.workerCpu.calcMs)} / load ${formatDuration(p.workerCpu.loadMs)} / restore ${formatDuration(p.workerCpu.restoreMs)}${p.overlappingRuns ? " (other runs were active)" : ""}`,
    );
  }
  for (const g of t.gates.slice(0, 8)) {
    lines.push(`  sent back: ${g.task} ${g.gate}/${g.code} x${g.count}`);
  }
  if (t.gates.length > 8 || t.gatesOmitted > 0) lines.push("  (more gate findings in the app)");
  lines.push(
    t.traffic === undefined
      ? "  traffic: not measured"
      : `  traffic: ${count.format(t.traffic.toClaudeChars)} characters to Claude, ${count.format(t.traffic.fromClaudeChars)} back (tokens are not measurable)`,
  );
  return lines.join("\n");
}
