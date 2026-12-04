import { RespecPlanJob, type RespecPlanRequest } from "@astrolabe/contracts/calc";
import { jobAnswer, send } from "./job-poll";

/*
 * The respec plan (F-18): a pasted character moved to the tree of a guide stage. The local server
 * measures for minutes, so POST /api/respec-plan starts a plan and GET /api/respec-plan/:jobId
 * tells its state (`RespecPlanJob`). Every answer is checked against the contract.
 */

/** Starts a plan; a running plan is cancelled by the server. */
export async function startRespecPlan(
  request: RespecPlanRequest,
  signal?: AbortSignal,
): Promise<RespecPlanJob> {
  return jobAnswer(
    await send("/api/respec-plan", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
      ...(signal ? { signal } : {}),
    }),
    RespecPlanJob,
  );
}

/** The state of a plan. */
export async function respecPlanState(jobId: string, signal?: AbortSignal): Promise<RespecPlanJob> {
  return jobAnswer(
    await send(`/api/respec-plan/${encodeURIComponent(jobId)}`, signal ? { signal } : {}),
    RespecPlanJob,
  );
}
