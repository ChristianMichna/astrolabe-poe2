import type { BuildRequest } from "@astrolabe/contracts/build";
import type { JsonValue } from "@astrolabe/contracts/common";
import type { PipelineContext } from "../pipeline.js";

/** The request as task context: what the player wants, without ids of the run. */
export function requestView(r: BuildRequest): JsonValue {
  // `pace` is optional since the target build sliders (`priorities`) replaced it in the form.
  const { pace, ...preferences } = r.preferences;
  return {
    dataReleaseId: r.dataReleaseId,
    skillIdea: r.skillIdea,
    mainSkillId: r.mainSkillId ?? null,
    mode: r.mode,
    budget: r.budget,
    preferences: pace === undefined ? preferences : { ...preferences, pace },
    exclusions: r.exclusions,
    notes: r.notes ?? null,
  };
}

/** The request of the run as task context. */
export function requestContext(ctx: PipelineContext): JsonValue {
  return requestView(ctx.run.request);
}
