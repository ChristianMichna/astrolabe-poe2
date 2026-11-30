import type { RunEvent } from "@astrolabe/contracts/events";
import type {
  GateTelemetry,
  JobTelemetry,
  PoolBatchSample,
  PoolTelemetry,
  RunTelemetry,
  StageTelemetry,
  TaskTelemetry,
} from "@astrolabe/contracts/events";
import { summarizeRunTiming } from "./run-timing.js";

/** One measurement recorded while a run works (not part of the event stream). */
export type TelemetrySample =
  | {
      kind: "calc";
      runId: string;
      at: string;
      /** The task or job the call was made for. */
      task: string;
      ms: number;
      profiles: number;
      failedProfiles: number;
    }
  | {
      kind: "traffic";
      runId: string;
      at: string;
      task: string;
      direction: "toClaude" | "fromClaude";
      chars: number;
    }
  | { kind: "pool"; at: string; batch: PoolBatchSample };

/** How many entries each list of a summary keeps (the rest is counted, not listed). */
export const TELEMETRY_LIST_LIMITS = { slowestTasks: 10, gates: 40, calcTasks: 12 } as const;

const at = (iso: string): number => Date.parse(iso);

/** "S9.gear" → "S9"; undefined for anything that is not a stage task. */
export function stageOf(task: string): StageTelemetry["stage"] | undefined {
  const match = /^S(\d+)(?:\.|$)/.exec(task);
  return match?.[1] === undefined ? undefined : (`S${match[1]}` as StageTelemetry["stage"]);
}

interface Window {
  from: number;
  to: number;
}

/** Jobs of the run from its `job.state` events; an unfinished start counts up to `now`. */
function summarizeJobs(
  events: readonly RunEvent[],
  now: number,
): { jobs: JobTelemetry[]; windows: Window[] } {
  const byKey = new Map<string, JobTelemetry & { openFrom?: number }>();
  const windows: Window[] = [];
  for (const event of events) {
    if (event.type !== "job.state") continue;
    const when = at(event.at);
    const entry =
      byKey.get(event.jobKey) ??
      ({
        jobKey: event.jobKey,
        label: event.label,
        starts: 0,
        totalMs: 0,
        state: event.state,
      } satisfies JobTelemetry);
    byKey.set(event.jobKey, entry);
    entry.state = event.state;
    if (event.state === "running" || event.state === "resuming") {
      // An interrupted start never got its end event; the restart closes it.
      if (entry.openFrom !== undefined) {
        entry.totalMs += when - entry.openFrom;
        windows.push({ from: entry.openFrom, to: when });
      }
      entry.starts += 1;
      entry.openFrom = when;
    } else if (entry.openFrom !== undefined) {
      entry.totalMs += when - entry.openFrom;
      windows.push({ from: entry.openFrom, to: when });
      delete entry.openFrom;
    }
  }
  for (const entry of byKey.values()) {
    if (entry.openFrom === undefined) continue;
    entry.totalMs += Math.max(0, now - entry.openFrom);
    windows.push({ from: entry.openFrom, to: now });
  }
  const jobs = [...byKey.values()].map((job): JobTelemetry => ({
    jobKey: job.jobKey,
    label: job.label,
    starts: job.starts,
    totalMs: job.totalMs,
    state: job.state,
  }));
  return { jobs, windows };
}

function summarizeStages(
  timing: ReturnType<typeof summarizeRunTiming>,
): Pick<RunTelemetry, "stages" | "slowestTasks"> {
  const stages = new Map<string, StageTelemetry>();
  const tasks = new Map<string, TaskTelemetry>();
  for (const t of timing.tasks) {
    const stage = stageOf(t.task);
    const rejected = t.outcome === "rejected" ? 1 : 0;
    const accepted = t.outcome === "accepted" ? 1 : 0;
    const unmeasured =
      t.outcome === "open" || (t.clientMs !== undefined && t.checkMs === undefined);
    if (stage !== undefined) {
      const entry = stages.get(stage) ?? {
        stage,
        attempts: 0,
        accepted: 0,
        rejected: 0,
        clientMs: 0,
        checkMs: 0,
        gapMs: 0,
        abandonedMs: 0,
        unmeasured: 0,
      };
      entry.attempts += 1;
      entry.accepted += accepted;
      entry.rejected += rejected;
      entry.clientMs += t.clientMs ?? 0;
      entry.checkMs += t.checkMs ?? 0;
      entry.gapMs += t.gapBeforeMs ?? 0;
      entry.abandonedMs += t.abandonedMs ?? 0;
      entry.unmeasured += unmeasured ? 1 : 0;
      stages.set(stage, entry);
    }
    const task = tasks.get(t.task) ?? {
      task: t.task,
      attempts: 0,
      rejected: 0,
      clientMs: 0,
      checkMs: 0,
    };
    task.attempts += 1;
    task.rejected += rejected;
    task.clientMs += t.clientMs ?? 0;
    task.checkMs += t.checkMs ?? 0;
    tasks.set(t.task, task);
  }
  const slowestTasks = [...tasks.values()]
    .sort((a, b) => b.clientMs + b.checkMs - (a.clientMs + a.checkMs))
    .slice(0, TELEMETRY_LIST_LIMITS.slowestTasks);
  return {
    stages: [...stages.values()].sort(
      (a, b) => Number(a.stage.slice(1)) - Number(b.stage.slice(1)),
    ),
    slowestTasks,
  };
}

function summarizeGates(events: readonly RunEvent[]): {
  gates: GateTelemetry[];
  gatesOmitted: number;
} {
  const taskOf = new Map<string, string>();
  const counts = new Map<string, GateTelemetry>();
  for (const event of events) {
    if (event.type === "task.started") taskOf.set(event.taskId, event.task);
    if (event.type !== "task.rejected") continue;
    const task = taskOf.get(event.taskId);
    // A rejection whose task start is not in the log cannot be assigned; it is not guessed.
    if (task === undefined) continue;
    for (const finding of event.findings) {
      const key = `${task}|${finding.gate}|${finding.code}`;
      const entry = counts.get(key) ?? { task, gate: finding.gate, code: finding.code, count: 0 };
      entry.count += 1;
      counts.set(key, entry);
    }
  }
  const all = [...counts.values()].sort(
    (a, b) => b.count - a.count || a.task.localeCompare(b.task),
  );
  const kept = all.slice(0, TELEMETRY_LIST_LIMITS.gates);
  const omitted = all.slice(TELEMETRY_LIST_LIMITS.gates).reduce((sum, g) => sum + g.count, 0);
  return { gates: kept, gatesOmitted: omitted };
}

function summarizeCalc(samples: readonly TelemetrySample[]): RunTelemetry["calc"] {
  const byTask = new Map<
    string,
    { task: string; calls: number; ms: number; failedProfiles: number }
  >();
  let calls = 0;
  let ms = 0;
  let failedProfiles = 0;
  for (const s of samples) {
    if (s.kind !== "calc") continue;
    calls += 1;
    ms += s.ms;
    failedProfiles += s.failedProfiles;
    const entry = byTask.get(s.task) ?? { task: s.task, calls: 0, ms: 0, failedProfiles: 0 };
    entry.calls += 1;
    entry.ms += s.ms;
    entry.failedProfiles += s.failedProfiles;
    byTask.set(s.task, entry);
  }
  return {
    calls,
    ms,
    failedProfiles,
    byTask: [...byTask.values()]
      .sort((a, b) => b.ms - a.ms)
      .slice(0, TELEMETRY_LIST_LIMITS.calcTasks),
  };
}

function summarizeTraffic(samples: readonly TelemetrySample[]): RunTelemetry["traffic"] {
  const byStage = new Map<
    string,
    { stage: StageTelemetry["stage"]; toClaudeChars: number; fromClaudeChars: number }
  >();
  let toClaudeChars = 0;
  let fromClaudeChars = 0;
  for (const s of samples) {
    if (s.kind !== "traffic") continue;
    if (s.direction === "toClaude") toClaudeChars += s.chars;
    else fromClaudeChars += s.chars;
    const stage = stageOf(s.task);
    if (stage === undefined) continue;
    const entry = byStage.get(stage) ?? { stage, toClaudeChars: 0, fromClaudeChars: 0 };
    if (s.direction === "toClaude") entry.toClaudeChars += s.chars;
    else entry.fromClaudeChars += s.chars;
    byStage.set(stage, entry);
  }
  return {
    toClaudeChars,
    fromClaudeChars,
    byStage: [...byStage.values()].sort(
      (a, b) => Number(a.stage.slice(1)) - Number(b.stage.slice(1)),
    ),
  };
}

function summarizePool(
  batches: readonly PoolBatchSample[],
  overlappingRuns: boolean,
): PoolTelemetry | undefined {
  if (batches.length === 0) return undefined;
  const cpu = { loadMs: 0, patchMs: 0, calcMs: 0, restoreMs: 0 };
  let candidates = 0;
  let slowCandidates = 0;
  let wallMs = 0;
  let failed = 0;
  for (const b of batches) {
    candidates += b.candidates;
    slowCandidates += b.slow;
    wallMs += b.baseMs + b.candidatesMs;
    failed += b.ok ? 0 : 1;
    cpu.loadMs += b.workerCpu.loadMs;
    cpu.patchMs += b.workerCpu.patchMs;
    cpu.calcMs += b.workerCpu.calcMs;
    cpu.restoreMs += b.workerCpu.restoreMs;
  }
  return {
    batches: batches.length,
    failedBatches: failed,
    candidates,
    slowCandidates,
    wallMs,
    workerCpu: cpu,
    overlappingRuns,
  };
}

export interface TelemetryInput {
  runId: string;
  /** Events of the run in `seq` order. */
  events: readonly RunEvent[];
  /** Samples of this run. */
  samples: readonly TelemetrySample[];
  /** Pool batches that finished inside the run's job windows are picked from these. */
  poolSamples: readonly { at: string; batch: PoolBatchSample }[];
  /** Whether other runs worked while this run's jobs ran. */
  overlappingRuns: (windows: readonly { from: string; to: string }[]) => boolean;
  now: Date;
}

/** Where the time of a run went, from its events and the samples recorded while it ran. */
export function summarizeRunTelemetry(input: TelemetryInput): RunTelemetry {
  const timing = summarizeRunTiming(input.runId, input.events);
  const { jobs, windows } = summarizeJobs(input.events, input.now.getTime());
  const inWindow = input.poolSamples.filter((p) =>
    windows.some((w) => at(p.at) >= w.from && at(p.at) <= w.to),
  );
  const iso = (ms: number): string => new Date(ms).toISOString();
  const overlapping =
    inWindow.length > 0 &&
    input.overlappingRuns(windows.map((w) => ({ from: iso(w.from), to: iso(w.to) })));
  return {
    runId: input.runId as RunTelemetry["runId"],
    ...(timing.wallMs === undefined ? {} : { wallMs: timing.wallMs }),
    userMs: timing.userMs,
    ...summarizeStages(timing),
    ...summarizeGates(input.events),
    jobs,
    calc: summarizeCalc(input.samples),
    ...(() => {
      const pool = summarizePool(
        inWindow.map((p) => p.batch),
        overlapping,
      );
      return pool === undefined ? {} : { pool };
    })(),
    traffic: summarizeTraffic(input.samples),
  };
}
