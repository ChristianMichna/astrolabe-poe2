import { z } from "zod";
import { PobUpgradeJob } from "@astrolabe/contracts/calc";
import { ApiError } from "./client";

/*
 * Upgrade reviews of a pasted build (F-18). The local server measures for minutes, so
 * POST /api/pob/upgrades starts a review and GET /api/pob/upgrades/:jobId tells its state
 * (`PobUpgradeJob`). Every answer is checked against the contract.
 */

const ErrorBody = z.object({
  error: z.object({ message: z.string(), code: z.string().optional() }),
});

async function jobOf(response: Response): Promise<PobUpgradeJob> {
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const parsed = ErrorBody.safeParse(body);
    throw new ApiError(
      parsed.success ? parsed.data.error.message : `The server answered HTTP ${response.status}.`,
      response.status,
      parsed.success && parsed.data.error.code !== undefined
        ? { code: parsed.data.error.code }
        : {},
    );
  }
  const job = PobUpgradeJob.safeParse(body);
  if (!job.success) {
    throw new ApiError("The server sent an answer this app version does not understand.", 502, {
      cause: job.error,
    });
  }
  return job.data;
}

/** Status of an answer that never came: the local server could not be reached. */
export const UNREACHABLE = 0;

async function send(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (error) {
    if (init.signal?.aborted === true) throw error;
    throw new ApiError("Could not reach the local Astrolabe server.", UNREACHABLE, {
      cause: error,
    });
  }
}

/** Starts a review of the code; a running review of another code is cancelled by the server. */
export async function startUpgradeReview(
  code: string,
  signal?: AbortSignal,
): Promise<PobUpgradeJob> {
  return jobOf(
    await send("/api/pob/upgrades", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ code }),
      ...(signal ? { signal } : {}),
    }),
  );
}

/** The state of a review. */
export async function upgradeReviewState(
  jobId: string,
  signal?: AbortSignal,
): Promise<PobUpgradeJob> {
  return jobOf(
    await send(`/api/pob/upgrades/${encodeURIComponent(jobId)}`, signal ? { signal } : {}),
  );
}
