import { z } from "zod";
import { GuideEditView, type GuideEditRequest } from "@astrolabe/contracts/guide";
import { ApiError } from "./client";

/*
 * Editing a guide by hand (server: POST /api/guides/:id/edits). The answer is checked against
 * `GuideEditView`; a failure is shown, never read as "nothing changed".
 */

const ErrorBody = z.object({ error: z.object({ message: z.string() }) });

export async function saveGuideEdits(
  guideId: string,
  request: GuideEditRequest,
): Promise<GuideEditView> {
  const response = await fetch(`/api/guides/${encodeURIComponent(guideId)}/edits`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(request),
  });
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const parsed = ErrorBody.safeParse(body);
    throw new ApiError(
      parsed.success ? parsed.data.error.message : `The server answered HTTP ${response.status}.`,
      response.status,
    );
  }
  const answer = GuideEditView.safeParse(body);
  if (!answer.success) {
    throw new ApiError("The server sent an answer this app version does not understand.", 502, {
      cause: answer.error,
    });
  }
  return answer.data;
}
