import { z } from "zod";
import { ApiError } from "./client";

/*
 * One guide stage as a Path of Building build code
 * (server: GET /api/guides/:guideId/stages/:stageKey/pob-code). The server's PoB
 * exports exactly the build state the stage's numbers were calculated on.
 */

const ErrorBody = z.object({ error: z.object({ message: z.string() }) });
const PobCodeAnswer = z.object({
  stageKey: z.string().min(1),
  label: z.string().min(1),
  pobVersion: z.string().min(1),
  code: z.string().min(1),
});
export type StagePobCode = z.infer<typeof PobCodeAnswer>;

export async function loadStagePobCode(
  guideId: string,
  stageKey: string,
  signal?: AbortSignal,
): Promise<StagePobCode> {
  const response = await fetch(
    `/api/guides/${encodeURIComponent(guideId)}/stages/${encodeURIComponent(stageKey)}/pob-code`,
    { ...(signal ? { signal } : {}) },
  );
  const body: unknown = await response.json().catch(() => undefined);
  if (!response.ok) {
    const parsed = ErrorBody.safeParse(body);
    throw new ApiError(
      parsed.success ? parsed.data.error.message : `The server answered HTTP ${response.status}.`,
      response.status,
    );
  }
  const answer = PobCodeAnswer.safeParse(body);
  if (!answer.success) {
    throw new ApiError("The server sent an answer this app version does not understand.", 502, {
      cause: answer.error,
    });
  }
  return answer.data;
}
