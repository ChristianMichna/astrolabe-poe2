import type { ArchetypeCandidate } from "@astrolabe/contracts/build";
import type { JsonValue } from "@astrolabe/contracts/common";
import type { StageConfig } from "../config.js";
import type { PipelineContext, PlanStep } from "../pipeline.js";
import { type DetailItem, type DetailPlans, detailItems } from "./s9-detail.js";
import { S9_SECTIONS, sectionKey } from "./s9-guide.js";
import {
  OUTLINE_AREAS,
  outlineAnswer,
  outlineKey,
  outlineTask,
  type OutlineArea,
  type OutlineHome,
} from "./s9-outline.js";
import { isResearched, researchAnswer, researchSections, researchTask } from "./s9-research.js";

/** The parts of an area of the content plan that can own statements; crafting plans own none. */
export function outlineHomes(area: OutlineArea, plans: DetailPlans): OutlineHome[] {
  if (area === "guide") {
    return S9_SECTIONS.map((s) => ({ key: sectionKey(s), kind: "section", label: `${s} section` }));
  }
  const kinds: DetailItem["kind"][] = area === "gear" ? ["tier", "slot"] : ["stage"];
  return detailItems(plans).flatMap((i): OutlineHome[] => {
    if (!kinds.includes(i.kind)) return [];
    switch (i.kind) {
      case "stage":
        return [{ key: i.key, kind: "stage", label: `progression stage ${i.stage.label}` }];
      case "tier":
        return [{ key: i.key, kind: "tier", label: `gear tier ${i.tier}` }];
      case "slot":
        return [{ key: i.key, kind: "slot", label: `${i.slot} in gear tier ${i.tier}` }];
      case "craft":
        return [];
    }
  });
}

/** The content plan tasks a run gets: one per area that has parts; none when the plan is off. */
export function outlineAreas(config: StageConfig, plans: DetailPlans): OutlineArea[] {
  if (config.s9?.outline === undefined) return [];
  return OUTLINE_AREAS.filter((a) => outlineHomes(a, plans).length > 0);
}

/**
 * The next step of the content plan, or undefined when it is done or off: first every research
 * task (the plan builds on all findings), then the areas in order, skipping an area without parts.
 * A run that wrote a part of the guide before the plan existed (an update in the middle of S9)
 * goes on without one: a plan made then would forbid what the written parts already say.
 */
export function contentPlanStep(
  ctx: PipelineContext,
  config: StageConfig,
  inputs: {
    chosen: ArchetypeCandidate;
    plans: Record<string, JsonValue>;
    detailPlans: DetailPlans;
  },
): PlanStep | undefined {
  const outline = config.s9?.outline;
  if (outline === undefined) return undefined;
  const planned = OUTLINE_AREAS.some((a) => ctx.result(outlineKey(a)) !== undefined);
  const written = [
    ...S9_SECTIONS.map(sectionKey),
    ...detailItems(inputs.detailPlans).map((i) => i.key),
  ].some((k) => ctx.result(k) !== undefined);
  if (written && !planned) return undefined;
  const research = config.s9?.research;
  const unresearched = researchSections(config).find((s) => researchAnswer(ctx, s) === undefined);
  if (research !== undefined && unresearched !== undefined && isResearched(config, unresearched)) {
    return {
      kind: "task",
      spec: researchTask(ctx, config, research, unresearched, {
        chosen: inputs.chosen,
        plans: inputs.plans,
      }),
    };
  }
  for (const area of OUTLINE_AREAS) {
    const homes = outlineHomes(area, inputs.detailPlans);
    if (outlineAnswer(ctx, area) !== undefined || homes.length === 0) continue;
    return {
      kind: "task",
      spec: outlineTask(ctx, config, outline, area, {
        chosen: inputs.chosen,
        plans: inputs.plans,
        homes,
      }),
    };
  }
  return undefined;
}
