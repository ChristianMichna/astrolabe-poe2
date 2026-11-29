import type { BuildRequest } from "@astrolabe/contracts/build";
import type { JsonValue } from "@astrolabe/contracts/common";
import type { PipelineContext } from "../pipeline.js";

/** The request as task context: what the player wants, without ids of the run. */
export function requestView(r: BuildRequest): JsonValue {
  return {
    dataReleaseId: r.dataReleaseId,
    skillIdea: r.skillIdea,
    mainSkillId: r.mainSkillId ?? null,
    mode: r.mode,
    budget: r.budget,
    // Absent in some partial requests (tests); JSON leaves it out then, as before.
    ...(r.preferences === undefined ? {} : { preferences: preferencesView(r.preferences) }),
    exclusions: r.exclusions,
    notes: r.notes ?? null,
  };
}

/** The request of the run as task context. */
export function requestContext(ctx: PipelineContext): JsonValue {
  return requestView(ctx.run.request);
}

/** The preferences as JSON: `pace` is optional since the target build sliders replaced it. */
function preferencesView(p: BuildRequest["preferences"]): JsonValue {
  const { pace, ...rest } = p;
  return pace === undefined ? rest : { ...rest, pace };
}
