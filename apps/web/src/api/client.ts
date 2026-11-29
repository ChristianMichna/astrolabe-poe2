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
