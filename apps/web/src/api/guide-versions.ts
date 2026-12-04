import { z } from "zod";
import { GuideVersionsView } from "@astrolabe/contracts/guide";
import { ApiError } from "./client";
import { get } from "./guides";

/*
 * Versions of a guide (server: GET /api/guides/:id/versions, POST .../versions/restore). Answers are
 * checked against `GuideVersionsView`; a failure is shown, never read as "no versions".
 */

const ErrorBody = z.object({ error: z.object({ message: z.string() }) });

const base = (guideId: string): string => `/api/guides/${encodeURIComponent(guideId)}/versions`;

export const loadGuideVersions = (
  guideId: string,
  signal?: AbortSignal,
): Promise<GuideVersionsView> => get(base(guideId), GuideVersionsView, signal);

/** Puts an earlier version back; resolves with the version list after it. */
export async function restoreGuideVersion(
  guideId: string,
  revision: number,
): Promise<GuideVersionsView> {
  const response = await fetch(`${base(guideId)}/restore`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ revision }),
  });
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const parsed = ErrorBody.safeParse(body);
    throw new ApiError(
      parsed.success ? parsed.data.error.message : `The server answered HTTP ${response.status}.`,
      response.status,
    );
  }
  const answer = GuideVersionsView.safeParse(body);
  if (!answer.success) {
    throw new ApiError("The server sent an answer this app version does not understand.", 502, {
      cause: answer.error,
    });
  }
  return answer.data;
}
