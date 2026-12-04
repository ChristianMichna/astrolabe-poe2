import { z } from "zod";
import type { BuildRequest } from "@astrolabe/contracts/build";

/*
 * Calls to the local server. In the desktop app `/api` is answered by the app
 * protocol, which adds the access token; the page never holds it.
 */

const CreatedRun = z.object({
  runId: z.string().min(1),
  sessionCode: z.string().min(1),
  expiresAt: z.iso.datetime(),
});
export type CreatedRun = z.infer<typeof CreatedRun>;

const ErrorBody = z.object({ error: z.object({ message: z.string() }) });

export interface ApiErrorOptions extends ErrorOptions {
  /** The server's error code (`error.code` of its answer), when it sent one. */
  readonly code?: string;
}

export class ApiError extends Error {
  /** The server's error code, e.g. `invalid_request`; undefined when the answer had none. */
  readonly code: string | undefined;
  constructor(
    message: string,
    readonly status: number,
    options?: ApiErrorOptions,
  ) {
    super(message, options);
    this.name = "ApiError";
    this.code = options?.code;
  }
}

/** Status of an answer that never came: the local server could not be reached. */
export const UNREACHABLE = 0;

export async function createRun(request: BuildRequest, signal?: AbortSignal): Promise<CreatedRun> {
  const response = await fetch("/api/runs", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ request }),
    ...(signal ? { signal } : {}),
  });
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const parsed = ErrorBody.safeParse(body);
    throw new ApiError(
      parsed.success ? parsed.data.error.message : `The server answered HTTP ${response.status}.`,
      response.status,
    );
  }
  return CreatedRun.parse(body);
}

/** The desktop shell answers `/api` with this while the local server is still starting. */
const SERVER_NOT_READY = "server_not_ready";
const START_RETRY_MIN_MS = 300;
const START_RETRY_MAX_MS = 2000;
/** Longest the page waits for the local server before it reports that it did not start. */
export const SERVER_START_WAIT_MS = 90_000;

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException("Aborted", "AbortError"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(signal?.reason ?? new DOMException("Aborted", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Runs a read again while the local server is still starting (the app opens its window before the
 * server is up). Other errors pass through at once; after `SERVER_START_WAIT_MS` the failure is
 * reported as a server that did not start, never as an empty result.
 */
export async function whileServerStarts<T>(
  run: () => Promise<T>,
  signal?: AbortSignal,
): Promise<T> {
  const started = Date.now();
  let delay = START_RETRY_MIN_MS;
  for (;;) {
    try {
      return await run();
    } catch (error) {
      if (!(error instanceof ApiError) || error.code !== SERVER_NOT_READY) throw error;
      if (Date.now() - started >= SERVER_START_WAIT_MS) {
        throw new ApiError(
          "The local server did not start. Close Astrolabe and open it again.",
          error.status,
          { cause: error, code: SERVER_NOT_READY },
        );
      }
      await sleep(delay, signal);
      delay = Math.min(delay * 2, START_RETRY_MAX_MS);
    }
  }
}
