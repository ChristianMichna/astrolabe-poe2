import { z } from "zod";
import { RunTelemetry, RunTelemetryListItem } from "@astrolabe/contracts/events";
import { ApiError } from "./client";

/*
 * Local telemetry of a run (server: GET /api/runs/:runId/telemetry and GET /api/telemetry/runs).
 * The numbers are measured on this computer; nothing leaves it.
 */

const ErrorBody = z.object({ error: z.object({ message: z.string() }) });
const RunList = z.object({ runs: z.array(RunTelemetryListItem) });

async function getJson<T extends z.ZodType>(
  url: string,
  schema: T,
  signal?: AbortSignal,
): Promise<z.infer<T>> {
  const response = await fetch(url, signal ? { signal } : {});
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const parsed = ErrorBody.safeParse(body);
    throw new ApiError(
      parsed.success ? parsed.data.error.message : `The server answered HTTP ${response.status}.`,
      response.status,
    );
  }
  const answer = schema.safeParse(body);
  if (!answer.success) {
    throw new ApiError("The server sent an answer this app version does not understand.", 502, {
      cause: answer.error,
    });
  }
  return answer.data;
}

export function loadRunTelemetry(runId: string, signal?: AbortSignal): Promise<RunTelemetry> {
  return getJson(`/api/runs/${encodeURIComponent(runId)}/telemetry`, RunTelemetry, signal);
}

export async function loadRecentRuns(signal?: AbortSignal): Promise<RunTelemetryListItem[]> {
  return (await getJson("/api/telemetry/runs", RunList, signal)).runs;
}
