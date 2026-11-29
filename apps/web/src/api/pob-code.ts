import { z } from "zod";
import { ApiError } from "./client";

/*
 * One guide stage as a Path of Building build code
 * (server: GET /api/guides/:guideId/stages/:stageKey/pob-code?profile=). The server's PoB
 * exports the stage's build state with the profile, overrides and main skill of the result
 * the guide shows written into it, so PoB opens it with the same numbers.
 */

const ErrorBody = z.object({ error: z.object({ message: z.string() }) });
const PobCodeAnswer = z.object({
  stageKey: z.string().min(1),
  label: z.string().min(1),
  pobVersion: z.string().min(1),
  /** The calc profile written into the build's configuration; absent = the build as saved. */
  calcProfile: z.string().min(1).optional(),
  code: z.string().min(1),
});
export type StagePobCode = z.infer<typeof PobCodeAnswer>;

export async function loadStagePobCode(
  guideId: string,
  stageKey: string,
  profile: string | undefined,
  signal?: AbortSignal,
): Promise<StagePobCode> {
  const query = profile === undefined ? "" : `?profile=${encodeURIComponent(profile)}`;
  const response = await fetch(
    `/api/guides/${encodeURIComponent(guideId)}/stages/${encodeURIComponent(stageKey)}/pob-code${query}`,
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
