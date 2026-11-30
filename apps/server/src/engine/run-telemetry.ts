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

/** The last pipeline stage the contract names (S0–S11). */
const MAX_STAGE = 11;

const at = (iso: string): number => Date.parse(iso);

/** "S9.gear" → "S9"; undefined for anything that is not a stage task. */
export function stageOf(task: string): StageTelemetry["stage"] | undefined {
  const match = /^S(\d+)(?:\.|$)/.exec(task);
  const number = match?.[1] === undefined ? undefined : Number(match[1]);
  return number === undefined || number > MAX_STAGE
    ? undefined
    : (`S${number}` as StageTelemetry["stage"]);
}

export interface JobWindow {
  from: number;
  to: number;
  jobKey: string;
}

/**
 * Jobs of a run from its `job.state` events. A start that ended counts to its end event. A start
 * that never ended is closed by the restart at the last event before it (the time the app was off
 * is not job time); the job that runs now (`runningKey`) counts up to `now`, any other open start
 * up to the run's last event.
 */
export function summarizeJobs(
  events: readonly RunEvent[],
  now: number,
  runningKey?: string,
): { jobs: JobTelemetry[]; windows: JobWindow[] } {
  const byKey = new Map<string, JobTelemetry & { openFrom?: number }>();
  const windows: JobWindow[] = [];
  const close = (entry: JobTelemetry & { openFrom?: number }, to: number): void => {
    if (entry.openFrom === undefined) return;
    const end = Math.max(entry.openFrom, to);
    entry.totalMs += end - entry.openFrom;
    windows.push({ from: entry.openFrom, to: end, jobKey: entry.jobKey });
    delete entry.openFrom;
  };
  let previous: number | undefined;
  for (const event of events) {
    const when = at(event.at);
    if (event.type === "job.state") {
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
        close(entry, previous ?? when);
        entry.starts += 1;
        entry.openFrom = when;
      } else {
        close(entry, when);
      }
    }
    previous = when;
  }
  const last = previous ?? now;
  for (const entry of byKey.values()) close(entry, entry.jobKey === runningKey ? now : last);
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
  windows: readonly JobWindow[],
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
        jobMs: 0,
        abandonedMs: 0,
        unmeasured: 0,
      };
      entry.attempts += 1;
      entry.accepted += accepted;
      entry.rejected += rejected;
      entry.clientMs += t.clientMs ?? 0;
      entry.checkMs += t.checkMs ?? 0;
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
  // Job time belongs to the stage of the job's key (a stage without a Claude task still shows up).
  for (const w of windows) {
    const stage = stageOf(w.jobKey);
    if (stage === undefined) continue;
    const entry = stages.get(stage) ?? {
      stage,
      attempts: 0,
      accepted: 0,
      rejected: 0,
      clientMs: 0,
      checkMs: 0,
      jobMs: 0,
      abandonedMs: 0,
      unmeasured: 0,
    };
    entry.jobMs += w.to - w.from;
    stages.set(stage, entry);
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
  if (!samples.some((s) => s.kind === "calc")) return undefined;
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
  if (!samples.some((s) => s.kind === "traffic")) return undefined;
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
  /** Pool batches that finished inside the given job windows (ISO times). */
  poolBatches: (windows: readonly { from: string; to: string }[]) => readonly {
    at: string;
    batch: PoolBatchSample;
  }[];
  /** Whether another run's job ran inside one of the windows (the pool is shared). */
  overlappingRuns: (windows: readonly { from: string; to: string }[]) => boolean;
  /** The job that runs for this run right now, if any. */
  runningJobKey?: string;
  /** Samples this installation could not store since the server started. */
  samplesLost: number;
  now: Date;
}

/** Where the time of a run went, from its events and the samples recorded while it ran. */
export function summarizeRunTelemetry(input: TelemetryInput): RunTelemetry {
  const timing = summarizeRunTiming(input.runId, input.events);
  const { jobs, windows } = summarizeJobs(input.events, input.now.getTime(), input.runningJobKey);
  const iso = windows.map((w) => ({
    from: new Date(w.from).toISOString(),
    to: new Date(w.to).toISOString(),
  }));
  const batches = iso.length === 0 ? [] : input.poolBatches(iso);
  const pool = summarizePool(
    batches.map((p) => p.batch),
    batches.length > 0 && input.overlappingRuns(iso),
  );
  const calc = summarizeCalc(input.samples);
  const traffic = summarizeTraffic(input.samples);
  return {
    runId: input.runId as RunTelemetry["runId"],
    ...(timing.wallMs === undefined ? {} : { wallMs: timing.wallMs }),
    userMs: timing.userMs,
    ...summarizeStages(timing, windows),
    ...summarizeGates(input.events),
    serverGapMs: timing.gapMs,
    jobs,
    ...(calc === undefined ? {} : { calc }),
    ...(pool === undefined ? {} : { pool }),
    ...(traffic === undefined ? {} : { traffic }),
    samplesLost: input.samplesLost,
  };
}
