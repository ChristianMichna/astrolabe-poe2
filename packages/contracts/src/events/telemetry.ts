import { z } from "zod";
import { GateId, TaskType } from "../build/findings.js";
import { IsoDateTime } from "../common/version.js";
import { RunId, RunPhase } from "../forge/tools.js";

/*
 * Local telemetry of a run (server: GET /api/runs/:runId/telemetry). It answers "where did the
 * time of this guide go": per stage, per gate, per background job, per Path of Building batch.
 * Everything is measured on this computer and stays on it; nothing here is a game number.
 *
 * A field that is absent was not measured. It is never `0` as a stand-in (a sum over attempts that
 * lack a part is marked `unmeasured` and is a lower bound).
 */

const Ms = z.number().nonnegative();
const Count = z.int().nonnegative();

/** One `calc.evalBatch` of the Path of Building worker pool (the pool's `batch-timed` event). */
export const PoolBatchSample = z.object({
  candidates: Count,
  fast: Count,
  slow: Count,
  baseMs: Ms,
  candidatesMs: Ms,
  chunkMs: Ms,
  fallbackMs: Ms,
  waitMs: Ms,
  /** Worker CPU time per phase of the fast path. */
  workerCpu: z.object({ loadMs: Ms, patchMs: Ms, calcMs: Ms, restoreMs: Ms }),
  pathsAtOnce: Count,
  /** False when the batch failed as a whole (the numbers are then partial). */
  ok: z.boolean(),
});
export type PoolBatchSample = z.infer<typeof PoolBatchSample>;

/** Time of one pipeline stage (S0–S11), summed over its tasks and attempts. */
export const StageTelemetry = z.object({
  stage: z.string().regex(/^S(?:[0-9]|1[01])$/),
  /** Attempts handed to Claude (a task that was sent back counts once per attempt). */
  attempts: Count,
  accepted: Count,
  rejected: Count,
  /** Time Claude took to answer, without waiting for the player. */
  clientMs: Ms,
  /** Time the server needed to check the answers (schema, catalog, numbers, engine). */
  checkMs: Ms,
  /** Time the stage's background jobs ran (tree search, pricing), from the run's job events. */
  jobMs: Ms,
  /** Attempts that never got an answer (handed back, redone, failed). */
  abandonedMs: Ms,
  /** Attempts with a missing part; the sums above are lower bounds then. */
  unmeasured: Count,
});
export type StageTelemetry = z.infer<typeof StageTelemetry>;

/** The tasks that took longest (answer plus check), to find the slow spot inside a stage. */
export const TaskTelemetry = z.object({
  task: TaskType,
  attempts: Count,
  rejected: Count,
  clientMs: Ms,
  checkMs: Ms,
});
export type TaskTelemetry = z.infer<typeof TaskTelemetry>;

/** How often a gate sent a task back. */
export const GateTelemetry = z.object({
  task: TaskType,
  gate: GateId,
  code: z.string().min(1),
  count: z.int().positive(),
});
export type GateTelemetry = z.infer<typeof GateTelemetry>;

/** A background job (tree search, gear pricing) as the run's events show it. */
export const JobTelemetry = z.object({
  jobKey: z.string().min(1),
  label: z.string().min(1),
  /** Starts of the job, restarts after an interruption included. */
  starts: Count,
  /**
   * Time from each start to its end, summed. A job that is running now counts up to now; a start
   * that never ended (the app was closed) counts up to the last event before the restart, so the
   * time the app was off is not in it.
   */
  totalMs: Ms,
  state: z.enum(["running", "resuming", "finished", "failed", "cancelled"]),
});
export type JobTelemetry = z.infer<typeof JobTelemetry>;

/**
 * Calls through the engine port for answers and checks (`CalcPort.calculate`). Searches of the
 * optimizer, item-power screens and synergy measurements go to Path of Building directly; they
 * show as job time and pool batches, not here, so this is a lower bound of the engine's work.
 */
export const CalcTelemetry = z.object({
  calls: Count,
  ms: Ms,
  /** Profile results that failed (never counted as a value). */
  failedProfiles: Count,
  byTask: z.array(
    z.object({ task: z.string().min(1), calls: Count, ms: Ms, failedProfiles: Count }),
  ),
});
export type CalcTelemetry = z.infer<typeof CalcTelemetry>;

/**
 * Pool batches that finished while this run's jobs were running. The pool is shared, so with
 * several runs at once the batches of the others are counted too (`overlappingRuns`).
 */
export const PoolTelemetry = z.object({
  batches: Count,
  failedBatches: Count,
  candidates: Count,
  slowCandidates: Count,
  wallMs: Ms,
  workerCpu: z.object({ loadMs: Ms, patchMs: Ms, calcMs: Ms, restoreMs: Ms }),
  overlappingRuns: z.boolean(),
});
export type PoolTelemetry = z.infer<typeof PoolTelemetry>;

/**
 * What went between the server and the Claude client, in characters. Tokens cannot be measured
 * here: the model runs in the player's Claude app, which does not report them. Characters show
 * which tasks are heavy.
 */
export const TrafficTelemetry = z.object({
  toClaudeChars: Count,
  fromClaudeChars: Count,
  byStage: z.array(
    z.object({ stage: StageTelemetry.shape.stage, toClaudeChars: Count, fromClaudeChars: Count }),
  ),
});
export type TrafficTelemetry = z.infer<typeof TrafficTelemetry>;

export const RunTelemetry = z.object({
  runId: RunId,
  /** First to last event; absent for a run with fewer than two events. */
  wallMs: Ms.optional(),
  /** Time the run waited for the player (questions, pause, a finished guide). */
  userMs: Ms,
  stages: z.array(StageTelemetry),
  slowestTasks: z.array(TaskTelemetry),
  gates: z.array(GateTelemetry),
  /** Gate findings beyond the list above. */
  gatesOmitted: Count,
  /** Server work between tasks, jobs included (the stages' `jobMs` are the part with a job). */
  serverGapMs: Ms,
  jobs: z.array(JobTelemetry),
  /** Absent when no call was recorded (older runs, nothing calculated yet). */
  calc: CalcTelemetry.optional(),
  /** Absent when no job ran (or the engine is not Path of Building). */
  pool: PoolTelemetry.optional(),
  /** Absent when nothing was recorded (older runs). */
  traffic: TrafficTelemetry.optional(),
  /** Samples this installation could not store since the server started; the figures miss them. */
  samplesLost: Count,
});
export type RunTelemetry = z.infer<typeof RunTelemetry>;

/** One run in the list of recent runs (newest first). */
export const RunTelemetryListItem = z.object({
  runId: RunId,
  phase: RunPhase,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type RunTelemetryListItem = z.infer<typeof RunTelemetryListItem>;
