import { z } from "zod";
import { ApiError, UNREACHABLE } from "./client";

/*
 * Server jobs (upgrade review, skill ranking): sending, checking an answer, and following a job
 * until it is no longer running. A few passing failures in a row (no answer, or a fault of the
 * server) are waited out.
 */

const ErrorBody = z.object({
  error: z.object({ message: z.string(), code: z.string().optional() }),
});

/** A request to the local server; no answer at all is an `ApiError` with status `UNREACHABLE`. */
export async function send(url: string, init: RequestInit): Promise<Response> {
  try {
    return await fetch(url, init);
  } catch (error) {
    if (init.signal?.aborted === true) throw error;
    throw new ApiError("Could not reach the local Astrolabe server.", UNREACHABLE, {
      cause: error,
    });
  }
}

/** The answer of a job route (start or state), checked against its contract. */
export async function jobAnswer<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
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
  const job = schema.safeParse(body);
  if (!job.success) {
    throw new ApiError("The server sent an answer this app version does not understand.", 502, {
      cause: job.error,
    });
  }
  return job.data;
}

/** Failed state requests in a row the page waits out. */
const MAX_POLL_FAILURES = 3;

export const wait = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        reject(signal.reason);
      },
      { once: true },
    );
  });

/** A request that may well work when asked again: no answer at all, or a fault of the server. */
function passing(error: unknown): boolean {
  return error instanceof ApiError && (error.status === UNREACHABLE || error.status >= 500);
}

/** Follows `first` until it is done or failed; `onRunning` sees every running state. */
export async function followJob<J extends { readonly jobId: string; readonly status: string }>(
  first: J,
  state: (jobId: string, signal: AbortSignal) => Promise<J>,
  options: { signal: AbortSignal; pollMs: number; onRunning: (job: J) => void },
): Promise<Exclude<J, { readonly status: "running" }>> {
  const { signal, pollMs, onRunning } = options;
  let job = first;
  while (job.status === "running") {
    if (!signal.aborted) onRunning(job);
    await wait(pollMs, signal);
    job = await stateOf(job.jobId, state, signal, pollMs);
  }
  // The loop ends only on a state that is not running.
  return job as Exclude<J, { readonly status: "running" }>;
}

async function stateOf<J>(
  jobId: string,
  state: (jobId: string, signal: AbortSignal) => Promise<J>,
  signal: AbortSignal,
  pollMs: number,
): Promise<J> {
  for (let failures = 0; ; failures += 1) {
    try {
      return await state(jobId, signal);
    } catch (error) {
      if (signal.aborted || !passing(error) || failures + 1 >= MAX_POLL_FAILURES) throw error;
      await wait(pollMs, signal);
    }
  }
}
