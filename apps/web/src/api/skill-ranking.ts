import {
  SkillRankingClasses,
  SkillRankingJob,
  type SkillRankingRequest,
} from "@astrolabe/contracts/calc";
import { get } from "./guides";
import { jobAnswer, send } from "./job-poll";

/*
 * Skill ranking of a class: Path of Building measures every main skill of the data release on a
 * bare skeleton, which takes minutes. POST /api/skill-ranking starts a ranking (or answers a
 * finished one), GET /api/skill-ranking/:jobId tells its state. Every answer is checked.
 */

export const loadRankingClasses = (signal?: AbortSignal): Promise<SkillRankingClasses> =>
  get("/api/skill-ranking/classes", SkillRankingClasses, signal);

export async function startRanking(
  request: SkillRankingRequest,
  signal?: AbortSignal,
): Promise<SkillRankingJob> {
  return jobAnswer(
    await send("/api/skill-ranking", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(request),
      ...(signal ? { signal } : {}),
    }),
    SkillRankingJob,
  );
}

export async function rankingState(jobId: string, signal?: AbortSignal): Promise<SkillRankingJob> {
  return jobAnswer(
    await send(`/api/skill-ranking/${encodeURIComponent(jobId)}`, signal ? { signal } : {}),
    SkillRankingJob,
  );
}
