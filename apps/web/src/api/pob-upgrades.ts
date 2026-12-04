import { PobUpgradeJob } from "@astrolabe/contracts/calc";
import { jobAnswer, send } from "./job-poll";

/*
 * Upgrade reviews of a pasted build (F-18). The local server measures for minutes, so
 * POST /api/pob/upgrades starts a review and GET /api/pob/upgrades/:jobId tells its state
 * (`PobUpgradeJob`). Every answer is checked against the contract.
 */

export { UNREACHABLE } from "./client";

/** Starts a review of the code; a running review of another code is cancelled by the server. */
export async function startUpgradeReview(
  code: string,
  signal?: AbortSignal,
): Promise<PobUpgradeJob> {
  return jobAnswer(
    await send("/api/pob/upgrades", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
      ...(signal ? { signal } : {}),
    }),
    PobUpgradeJob,
  );
}

/** The state of a review. */
export async function upgradeReviewState(
  jobId: string,
  signal?: AbortSignal,
): Promise<PobUpgradeJob> {
  return jobAnswer(
    await send(`/api/pob/upgrades/${encodeURIComponent(jobId)}`, signal ? { signal } : {}),
    PobUpgradeJob,
  );
}
