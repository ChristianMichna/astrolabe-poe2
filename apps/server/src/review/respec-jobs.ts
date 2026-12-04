import { randomUUID } from "node:crypto";
import {
  RESPEC_PLAN_CANCELLED,
  RespecPlanView,
  type RespecPlanJob,
  type RespecPlanRequest,
} from "@astrolabe/contracts/calc";
import { ForgeError, MAX_ERROR_MESSAGE_CHARS } from "../engine/errors.js";
import type { Logger } from "../logger.js";
import type { RespecRun } from "./respec-plan.js";

/*
 * Respec plans as jobs (F-18): PoB measures every possible step, which takes minutes. `start`
 * begins one and answers at once, `get` tells its state. Only the newest plan matters (the page
 * shows one character): starting one cancels the running one. A few finished jobs stay readable.
 */

const KEPT_JOBS = 4;

export type RespecRunner = (request: RespecPlanRequest, run: RespecRun) => Promise<RespecPlanView>;

function failureOf(cause: unknown): { code: string; message: string } {
  const text = cause instanceof Error ? cause.message.trim() : "";
  const message = (text === "" ? "no reason given" : text).slice(0, MAX_ERROR_MESSAGE_CHARS);
  if (cause instanceof ForgeError) return { code: cause.code, message };
  return {
    code: "calc_unavailable",
    message: `Path of Building could not plan this respec: ${message}`,
  };
}

export class RespecPlanJobs {
  private readonly jobs = new Map<string, RespecPlanJob>();
  private running: { id: string; controller: AbortController } | undefined;

  constructor(
    private readonly runner: RespecRunner,
    private readonly logger: Logger,
    private readonly newId: () => string = () => `respec-${randomUUID()}`,
  ) {}

  /** Starts a plan, cancelling a running one; answers with the new job's state. */
  start(request: RespecPlanRequest): RespecPlanJob {
    this.running?.controller.abort(new Error("A newer plan replaced this one."));
    const id = this.newId();
    const controller = new AbortController();
    this.running = { id, controller };
    const job: RespecPlanJob = { jobId: id, status: "running", phase: "load", done: 0, total: 2 };
    this.set(job);
    this.runner(request, {
      signal: controller.signal,
      onProgress: (phase, done, total) => {
        this.set({ jobId: id, status: "running", phase, done, total });
      },
    }).then(
      (view) => {
        const checked = RespecPlanView.safeParse(view);
        if (!checked.success) {
          // The server's own answer does not fit the contract: its fault, not the player's code.
          this.logger.error("respec plan answer invalid", { jobId: id, error: checked.error });
          this.finish({
            jobId: id,
            status: "failed",
            error: {
              code: "stored_data_invalid",
              message: "The respec plan returned an unexpected answer.",
            },
          });
          return;
        }
        this.finish({ jobId: id, status: "done", view: checked.data });
      },
      (cause: unknown) => {
        if (controller.signal.aborted) {
          this.finish({
            jobId: id,
            status: "failed",
            error: { code: RESPEC_PLAN_CANCELLED, message: "A newer plan replaced this one." },
          });
          return;
        }
        this.logger.error("respec plan failed", { jobId: id, error: cause });
        this.finish({ jobId: id, status: "failed", error: failureOf(cause) });
      },
    );
    return job;
  }

  /** The state of a job, or undefined for an unknown (or forgotten) one. */
  get(jobId: string): RespecPlanJob | undefined {
    return this.jobs.get(jobId);
  }

  private finish(job: RespecPlanJob): void {
    if (this.running?.id === job.jobId) this.running = undefined;
    this.set(job);
  }

  private set(job: RespecPlanJob): void {
    // Re-inserting moves the job to the end, so the oldest are dropped first.
    this.jobs.delete(job.jobId);
    this.jobs.set(job.jobId, job);
    for (const id of this.jobs.keys()) {
      if (this.jobs.size <= KEPT_JOBS) break;
      if (id !== this.running?.id) this.jobs.delete(id);
    }
  }
}
