import { randomUUID } from "node:crypto";
import { PobUpgradeView, REVIEW_CANCELLED, type PobUpgradeJob } from "@astrolabe/contracts/calc";
import { ForgeError, MAX_ERROR_MESSAGE_CHARS } from "../engine/errors.js";
import type { Logger } from "../logger.js";
import type { ReviewRun } from "./upgrades.js";

/*
 * Upgrade reviews as jobs (F-18): a review measures hundreds of items with PoB and takes minutes,
 * longer than a request should stay open. `start` begins one and answers at once; `get` tells its
 * state. Only the newest review matters (the page shows one build): starting one cancels the
 * running one, which stops before its next PoB request. A few finished jobs stay readable.
 */

/** Finished jobs kept for `get`; older ones are forgotten (the page only asks for its newest). */
const KEPT_JOBS = 4;

export type ReviewRunner = (code: string, run: ReviewRun) => Promise<PobUpgradeView>;

/** Why a review failed, as the page shows it; PoB's own reason for a code it cannot load. */
function failureOf(cause: unknown): { code: string; message: string } {
  const text = cause instanceof Error ? cause.message.trim() : "";
  const message = (text === "" ? "no reason given" : text).slice(0, MAX_ERROR_MESSAGE_CHARS);
  if (cause instanceof ForgeError) return { code: cause.code, message };
  if ((cause as { kind?: unknown } | null)?.kind === "build_load_failed") {
    return {
      code: "invalid_request",
      message: `Path of Building could not load this build: ${message}`,
    };
  }
  return {
    code: "calc_unavailable",
    message: `Path of Building could not review this build: ${message}`,
  };
}

export class UpgradeReviewJobs {
  private readonly jobs = new Map<string, PobUpgradeJob>();
  private running: { id: string; controller: AbortController } | undefined;

  constructor(
    private readonly runner: ReviewRunner,
    private readonly logger: Logger,
    private readonly newId: () => string = () => `review-${randomUUID()}`,
  ) {}

  /** Starts a review of `code`, cancelling a running one; answers with the new job's state. */
  start(code: string): PobUpgradeJob {
    this.running?.controller.abort(new ReviewCancelled());
    const id = this.newId();
    const controller = new AbortController();
    this.running = { id, controller };
    const job: PobUpgradeJob = { jobId: id, status: "running", phase: "prices", done: 0, total: 0 };
    this.set(job);
    this.runner(code, {
      signal: controller.signal,
      onProgress: (phase, done, total) => {
        this.set({ jobId: id, status: "running", phase, done, total });
      },
    }).then(
      (view) => {
        const checked = PobUpgradeView.safeParse(view);
        if (!checked.success) {
          // The server's own answer does not fit the contract: its fault, not the player's code.
          this.logger.error("upgrade review answer invalid", { jobId: id, error: checked.error });
          this.finish({
            jobId: id,
            status: "failed",
            error: {
              code: "stored_data_invalid",
              message: "The upgrade review returned an unexpected answer.",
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
            error: { code: REVIEW_CANCELLED, message: "A newer review replaced this one." },
          });
          return;
        }
        this.logger.error("upgrade review failed", { jobId: id, error: cause });
        this.finish({ jobId: id, status: "failed", error: failureOf(cause) });
      },
    );
    return job;
  }

  /** The state of a job, or undefined for an unknown (or forgotten) one. */
  get(jobId: string): PobUpgradeJob | undefined {
    return this.jobs.get(jobId);
  }

  private finish(job: PobUpgradeJob): void {
    if (this.running?.id === job.jobId) this.running = undefined;
    this.set(job);
  }

  private set(job: PobUpgradeJob): void {
    // Re-inserting moves the job to the end, so the oldest are dropped first.
    this.jobs.delete(job.jobId);
    this.jobs.set(job.jobId, job);
    for (const id of this.jobs.keys()) {
      if (this.jobs.size <= KEPT_JOBS) break;
      if (id !== this.running?.id) this.jobs.delete(id);
    }
  }
}

/** The reason a cancelled review's signal carries. */
export class ReviewCancelled extends Error {
  override readonly name = "ReviewCancelled";
  constructor() {
    super("A newer review replaced this one.");
  }
}
