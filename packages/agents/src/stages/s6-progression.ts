import { z } from "zod";
import type { TargetBuild } from "@astrolabe/contracts/build";
import {
  type ArchetypeCandidate,
  BuildState,
  CalcOutcome,
  type Finding,
  ProgressionPlan,
  Rationale,
  RespecDeclined,
  RespecSkipReason,
  RichText,
  type NodeAttribute,
  type SkillProfile,
  type SkillSetup,
} from "@astrolabe/contracts/build";
import { CalcProfileId, PassiveNodeId, type JsonValue } from "@astrolabe/contracts/common";
import { chooseAttributes, choicesOf, type AttributeChoiceConfig } from "../attribute-choice.js";
import type { StageConfig } from "../config.js";
import type { FinishableStage, ProgressionStageTree } from "../ports.js";
import { defineTask, type AnyTaskSpec, type PipelineContext, type PlanStep } from "../pipeline.js";
import { S6_NOTES } from "../prompts.js";
import { requestContext } from "./context.js";
import type { S6Row } from "./s6-table.js";

export const S6_STAGES_KEY = "S6.stages";
export const S6_NOTES_KEY = "S6.notes";
export const S6_PLAN_KEY = "S6.plan";

/** S6 settings; absent when the stage table has not been set yet. */
export type S6Config = Omit<NonNullable<StageConfig["s6"]>, "stages"> & { stages: S6Row[] };

/** Stored result of the S6.stages job; checked again when read back. */
export const StoredStages = z.array(
  z.object({
    key: z.string().min(1),
    state: BuildState,
    allocationOrder: z.array(PassiveNodeId),
    respecs: z.array(PassiveNodeId),
    unspent: z.int().nonnegative(),
    respecSkipped: RespecSkipReason.optional(),
    respecDeclined: RespecDeclined.optional(),
    calcs: z.record(CalcProfileId, CalcOutcome),
  }),
);

/** What Claude writes per stage; everything measured comes from the optimizer. */
export const ProgressionNotes = z.object({
  stages: z.array(
    z.object({
      key: z.string().min(1),
      tasks: z.array(RichText).min(1),
      dangers: z.array(RichText).default([]),
      rationale: z.array(Rationale).default([]),
    }),
  ),
});
export type ProgressionNotes = z.infer<typeof ProgressionNotes>;

/** The gain a stage of this kind needs to respec, from the config; none means it never does. */
function respecGain(s6: S6Config, kind: "campaign" | "endgame"): { respecMinGainRatio?: number } {
  const gain = s6.respec?.minGainRatio[kind];
  return gain === undefined ? {} : { respecMinGainRatio: gain };
}

/**
 * The ascendancy points each stage has by its end, from `s6.ascendancyUnlocks`: the points of the
 * last unlock at or before the stage (0 before the first unlock); with no unlocks the map is empty. A message names an unlock for a stage that is not in
 * the table, never a silent skip.
 */
export function ascendancyPointsByStage(s6: S6Config): Map<string, number> | string {
  const keys = s6.stages.map((s) => s.key);
  for (const u of s6.ascendancyUnlocks) {
    if (!keys.includes(u.stage)) {
      return `s6.ascendancyUnlocks names stage ${u.stage}, which is not a stage of the progression (${keys.join(", ")}).`;
    }
  }
  const out = new Map<string, number>();
  if (s6.ascendancyUnlocks.length === 0) return out;
  let points = 0;
  for (const key of keys) {
    const unlock = s6.ascendancyUnlocks.find((u) => u.stage === key);
    if (unlock !== undefined) points = unlock.points;
    out.set(key, points);
  }
  const rising = [...out.values()].every((p, i, all) => i === 0 || p >= (all[i - 1] as number));
  if (!rising) {
    return "s6.ascendancyUnlocks must follow the stage order: points rise from stage to stage.";
  }
  return out;
}

const skillsOf = (skills: readonly SkillSetup[] | undefined) =>
  skills === undefined ? {} : { skills };

/** S6 part 1: orders the target tree into nested stages (PoB optimiser, background job). */
export function stagesJob(
  ctx: PipelineContext,
  s6: S6Config,
  profile: SkillProfile,
  chosen: ArchetypeCandidate,
  target: TargetBuild,
  attributeChoice?: AttributeChoiceConfig,
  /** The bar of each campaign stage (S6.gems) by stage key; a stage without one plays the target's. */
  stageSkills: ReadonlyMap<string, readonly SkillSetup[]> = new Map(),
): PlanStep {
  const progression = ctx.progression;
  if (progression === undefined) {
    return {
      kind: "blocked",
      error: {
        code: "progression_unavailable",
        message:
          "S6 orders the target tree with Path of Building. This server runs without the PoB calculation service, so the progression cannot be built.",
      },
    };
  }
  const unlocked = ascendancyPointsByStage(s6);
  if (typeof unlocked === "string") {
    return { kind: "blocked", error: { code: "ascendancy_unlocks_invalid", message: unlocked } };
  }
  return {
    kind: "job",
    key: S6_STAGES_KEY,
    type: "S6.stages",
    label: "ordering the passive tree into progression stages with Path of Building",
    run: async (runCtx) => {
      // Stage after stage: a node keeps the attribute an earlier stage gave it (F-08). The choice
      // runs inside the progression, before a declined re-pick is measured from the stage, so the
      // gain of a declined respec is derived from the calculation the stage keeps.
      let carried = new Map<PassiveNodeId, NodeAttribute>();
      const finishStage =
        attributeChoice === undefined
          ? undefined
          : async (measured: FinishableStage): Promise<FinishableStage> => {
              const chosen = await chooseAttributes(ctx, attributeChoice, measured, carried);
              carried = choicesOf(chosen.state);
              return chosen;
            };
      const result = await progression.optimizeProgression({
        request: runCtx.run.request,
        profile,
        candidate: chosen,
        target,
        stages: s6.stages.map((s) => ({
          key: s.key,
          budget: s.passivePoints,
          level: s.levelRange[1],
          ...respecGain(s6, s.kind),
          ...(unlocked.has(s.key) ? { ascendancyPoints: unlocked.get(s.key) as number } : {}),
          ...skillsOf(stageSkills.get(s.key)),
        })),
        ...(runCtx.progress === undefined ? {} : { onProgress: () => runCtx.progress?.() }),
        ...(finishStage === undefined ? {} : { finishStage }),
      });
      return JSON.parse(JSON.stringify(result)) as JsonValue;
    },
  };
}

/** S6 part 2: the texts per stage (Claude); every stage key exactly once. */
export function notesTask(
  ctx: PipelineContext,
  config: StageConfig,
  s6: S6Config,
  trees: readonly ProgressionStageTree[],
): AnyTaskSpec {
  const keys = s6.stages.map((s) => s.key);
  return defineTask<ProgressionNotes>({
    key: S6_NOTES_KEY,
    type: "S6.notes",
    promptVersion: config.promptVersion,
    instructions: S6_NOTES,
    context: {
      request: requestContext(ctx),
      stages: JSON.parse(
        JSON.stringify(
          s6.stages.map((s, index) => {
            const tree = trees.find((t) => t.key === s.key);
            // Ascendancy nodes the stage adds to the stage before it, in allocation order: the
            // trial of the stage, so the tasks can name which node to take.
            const earlier = new Set<string>(
              trees.find((t) => t.key === s6.stages[index - 1]?.key)?.state.tree.ascendancy ?? [],
            );
            const newAscendancyNodes = (tree?.state.tree.ascendancy ?? []).filter(
              (id) => !earlier.has(id),
            );
            // The respec outcome goes along, so the notes can say why a stage stays nested or tell
            // the player to respec (refunded nodes) and why it pays off.
            return {
              key: s.key,
              label: s.label,
              kind: s.kind,
              act: s.act,
              levelRange: s.levelRange,
              newNodes: tree?.allocationOrder,
              newAscendancyNodes,
              respecs: tree?.respecs,
              // measured per profile, so the notes cite this stage's numbers by reference
              calcs: tree?.calcs,
              respecSkipped: tree?.respecSkipped,
              respecDeclined: tree?.respecDeclined,
            };
          }),
        ),
      ) as JsonValue,
    },
    schema: ProgressionNotes,
    allowedTools: ["catalog_search", "catalog_get", "calc_evaluate"],
    entities: (n) =>
      n.stages.flatMap((st, i) =>
        st.rationale.flatMap((r, j) =>
          r.subject === undefined
            ? []
            : [{ path: `/stages/${i}/rationale/${j}/subject`, ref: r.subject }],
        ),
      ),
    richText: (n) =>
      n.stages.flatMap((st, i) => [
        ...st.tasks.map((t, j) => ({ path: `/stages/${i}/tasks/${j}`, text: t })),
        ...st.dangers.map((t, j) => ({ path: `/stages/${i}/dangers/${j}`, text: t })),
        ...st.rationale.map((r, j) => ({
          path: `/stages/${i}/rationale/${j}/reason`,
          text: r.reason,
        })),
      ]),
    check: (n) => {
      const findings: Finding[] = [];
      const seen = new Set<string>();
      n.stages.forEach((st, i) => {
        if (!keys.includes(st.key) || seen.has(st.key)) {
          findings.push({
            gate: "schema",
            severity: "error",
            code: "unknown_or_duplicate_stage",
            message: `Stage key ${st.key} is unknown or given twice. Use each of: ${keys.join(", ")}.`,
            path: `/stages/${i}/key`,
          });
        }
        seen.add(st.key);
      });
      for (const key of keys) {
        if (!seen.has(key)) {
          findings.push({
            gate: "schema",
            severity: "error",
            code: "missing_stage",
            message: `Stage ${key} has no entry.`,
            path: "/stages",
          });
        }
      }
      return Promise.resolve(findings);
    },
  });
}

/** S6 part 3: assembles the validated plan from the optimiser's stages and the notes. */
export function planStep(
  s6: S6Config,
  trees: readonly ProgressionStageTree[],
  notes: ProgressionNotes,
): PlanStep {
  return {
    kind: "server",
    key: S6_PLAN_KEY,
    type: "S6.plan",
    run: () => {
      const stages = s6.stages.map((cfg, order) => {
        const tree = trees.find((t) => t.key === cfg.key);
        const note = notes.stages.find((n) => n.key === cfg.key);
        if (tree === undefined || note === undefined) {
          throw new Error(`Stage ${cfg.key} is missing from the stored S6 results`);
        }
        return {
          key: cfg.key,
          order,
          label: cfg.label,
          kind: cfg.kind,
          ...(cfg.act === undefined ? {} : { act: cfg.act }),
          levelRange: cfg.levelRange,
          state: tree.state,
          allocationOrder: tree.allocationOrder,
          respecs: tree.respecs,
          ...(tree.respecSkipped === undefined ? {} : { respecSkipped: tree.respecSkipped }),
          ...(tree.respecDeclined === undefined ? {} : { respecDeclined: tree.respecDeclined }),
          tasks: note.tasks,
          dangers: note.dangers,
          rationale: note.rationale,
          calcs: tree.calcs,
        };
      });
      const parsed = ProgressionPlan.safeParse({ stages });
      if (!parsed.success) {
        throw new Error("The stored S6 stages are not a valid progression plan", {
          cause: parsed.error,
        });
      }
      return Promise.resolve(JSON.parse(JSON.stringify(parsed.data)) as JsonValue);
    },
  };
}
