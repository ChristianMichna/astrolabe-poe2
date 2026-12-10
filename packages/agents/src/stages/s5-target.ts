import { z } from "zod";
import type { SkillProfile } from "@astrolabe/contracts/build";
import {
  type ArchetypeCandidate,
  ArchetypeEvaluation,
  type BuildState,
  type Finding,
  Rationale,
  SkillSetup,
  TargetBuild,
} from "@astrolabe/contracts/build";
import { type DataRelease, Gem, type PassiveNode } from "@astrolabe/contracts/catalog";
import { PassiveNodeId, type JsonValue } from "@astrolabe/contracts/common";
import type { StageConfig } from "../config.js";
import { highestUsableGemLevel } from "../gem-levels.js";
import { defineTask, type AnyTaskSpec, type PipelineContext, type PlanStep } from "../pipeline.js";
import { S5_GEMS, S5_STEER } from "../prompts.js";
import { statSetFindings, statSetsContext } from "../stat-sets.js";
import { requestContext } from "./context.js";
import { rejectedFindings } from "./s2-candidates.js";
import { chooseAttributes, type AttributeChoiceConfig } from "../attribute-choice.js";
import { S3_KEY } from "./s3-evaluate.js";
import {
  betterTierFindings,
  noEffectFindings,
  sameSupportOf,
  supportContributions,
} from "./support-contribution.js";
import {
  answerFindings,
  GEM_REQUIREMENT_KINDS,
  gemRequirementFindings,
  keptLowGems,
  type PlanResearch,
  planResearchContext,
  RequirementAnswer,
  requirementsOf,
  roleFindings,
  RoleGap,
} from "./s5-research.js";

export const S5_GEMS_KEY = "S5.gems";
export const S5_STEER_KEY = "S5.steer";
export const S5_TREE_KEY = "S5.tree";
export const S5_TARGET_KEY = "S5.target";

/** Size of the endgame build, read from the data release. */
export interface TargetSize {
  level: number;
  passivePoints: number;
  /** Ascendancy points of the release (PoB's total limit); absent when the release lacks them. */
  ascendancyPoints?: number;
}

/** S5 settings (profiles, objective) with the size from the release. */
export type S5Config = NonNullable<StageConfig["s5"]> & TargetSize;

/**
 * Level and node budget of the endgame build from the release facts: the
 * main tree gets `perLevel` points per level from `fromLevel` to the maximum
 * level, quest weapon set points come on top (PoB counts both into the limit).
 * Missing facts are an error message, never a default.
 */
export function targetSize(release: DataRelease | undefined): TargetSize | string {
  const max = release?.maxCharacterLevel;
  const points = release?.passivePoints;
  if (release === undefined || max === undefined || points === undefined) {
    const missing = [
      ...(release === undefined ? ["the release record"] : []),
      ...(max === undefined ? ["maxCharacterLevel"] : []),
      ...(points === undefined ? ["passivePoints"] : []),
    ].join(" and ");
    return `Data release ${release?.id ?? "(unknown)"} lacks ${missing}; S5 cannot size the endgame build. A newer data release is needed.`;
  }
  if (points.mainTree.fromLevel > max.value) {
    return `Data release ${release.id} grants main tree points from level ${points.mainTree.fromLevel}, above its maximum level ${max.value}; the release facts are inconsistent.`;
  }
  const levels = max.value - points.mainTree.fromLevel + 1;
  const weaponSet = points.weaponSetByAct.acts.reduce((sum, a) => sum + a.points, 0);
  return {
    level: max.value,
    passivePoints: levels * points.mainTree.perLevel + weaponSet,
    ...(points.ascendancy === undefined ? {} : { ascendancyPoints: points.ascendancy.points }),
  };
}

export const GemSetupSubmission = z.object({
  skills: z.array(SkillSetup).min(1),
  rationale: z.array(Rationale).min(1),
  /** Answers to the plan research requirements this stage owns (empty without research). */
  requirements: z.array(RequirementAnswer).default([]),
  /** Required roles the bar leaves out, each with a measured reason. */
  roleGaps: z.array(RoleGap).default([]),
});
export type GemSetupSubmission = z.infer<typeof GemSetupSubmission>;

/** The S3 skeleton of the chosen candidate: class, ascendancy and the measured starting point. */
export function chosenEvaluation(
  ctx: PipelineContext,
  candidateKey: string,
): ArchetypeEvaluation | undefined {
  const all = ctx.result(S3_KEY);
  if (!Array.isArray(all)) return undefined;
  for (const entry of all) {
    const parsed = ArchetypeEvaluation.safeParse(entry);
    if (parsed.success && parsed.data.candidateKey === candidateKey) return parsed.data;
  }
  return undefined;
}

/** The skeleton as the target starts: the candidate's class, the final skills, an empty tree. */
export function targetStart(
  skeleton: BuildState,
  setup: GemSetupSubmission,
  s5: S5Config,
): BuildState {
  return {
    ...skeleton,
    level: s5.level,
    tree: { allocated: [], ascendancy: [] },
    skills: setup.skills,
  };
}

/**
 * Gem levels of an S5 setup that are not the highest level the catalog allows at the target's
 * character level (at most `maxGemLevel`). The level follows from catalog data, so it is not
 * Claude's choice: a wrong one goes back with the level it must be. Attribute requirements are
 * not checked here (the setup is measured on an empty tree without gear); the tree and the gear
 * meet them later and gate G3 checks every stage.
 */
export function gemLevelFindings(
  ctx: Pick<PipelineContext, "catalog">,
  skills: GemSetupSubmission["skills"],
  characterLevel: number,
  maxGemLevel: number,
  /** Gems a met research requirement keeps low on purpose: any catalog level up to the highest. */
  keptLow: ReadonlySet<string> = new Set(),
): Finding[] {
  const findings: Finding[] = [];
  skills.forEach((setup, i) => {
    const refs = [
      { path: `/skills/${String(i)}/gem/level`, ref: setup.gem },
      ...setup.supports.map((ref, j) => ({
        path: `/skills/${String(i)}/supports/${String(j)}/level`,
        ref,
      })),
    ];
    for (const { path, ref } of refs) {
      const entry = ctx.catalog.get({ kind: "gem", id: ref.gemId });
      if (entry === undefined) continue; // unknown gems are the catalog gate's finding
      const gem = Gem.parse(entry.entity);
      const expected = highestUsableGemLevel(gem, characterLevel, maxGemLevel);
      if (ref.level === expected) continue;
      const known = gem.levels.some((l) => l.level === ref.level);
      if (known && keptLow.has(ref.gemId) && ref.level < expected) continue;
      findings.push({
        gate: "G3",
        severity: "error",
        code: known ? "gem_level_not_usable_highest" : "gem_level_unknown",
        message: known
          ? `${gem.name} must be at level ${String(expected)}: the highest level its catalog requirement allows at character level ${String(characterLevel)} (at most ${String(maxGemLevel)}).`
          : `${gem.name} has no level ${String(ref.level)} in the catalog; use level ${String(expected)}.`,
        path,
        entity: { kind: "gem", id: ref.gemId },
      });
    }
  });
  return findings;
}

/**
 * The skill gems S5.gems is likely to put on the bar: the player's main skill, the candidate's key
 * gems, the S3 skeleton's skills and the skills the plan research requires. Their stat sets go into
 * the task context so Claude can choose the one Path of Building calculates.
 */
export function candidateSkillIds(
  ctx: Pick<PipelineContext, "run">,
  chosen: ArchetypeCandidate,
  evaluation: ArchetypeEvaluation,
  research?: PlanResearch,
): string[] {
  const main = ctx.run.request.mainSkillId;
  return [
    ...(main === undefined ? [] : [main]),
    ...chosen.keyEntities.filter((e) => e.kind === "gem").map((e) => e.id),
    ...evaluation.skeleton.skills.map((s) => s.gem.gemId),
    ...requirementsOf(research, ["useSkill"])
      .filter((r) => r.subject.kind === "gem")
      .map((r) => r.subject.id),
  ];
}

/** S5 part 1: the skill gem setup, checked against the exclusions and measured with PoB. */
export function gemTask(
  ctx: PipelineContext,
  config: StageConfig,
  s5: S5Config,
  chosen: ArchetypeCandidate,
  evaluation: ArchetypeEvaluation,
  research?: PlanResearch,
): AnyTaskSpec {
  const requirements = requirementsOf(research, GEM_REQUIREMENT_KINDS);
  const sameSupport = sameSupportOf(ctx.catalog, s5.supportCheck?.tiers);
  const requiredRoles = s5.roles?.required ?? [];
  return defineTask<GemSetupSubmission>({
    key: S5_GEMS_KEY,
    type: "S5.gems",
    promptVersion: config.promptVersion,
    instructions: S5_GEMS(ctx.run.request.mainSkillId !== undefined),
    context: {
      request: requestContext(ctx),
      chosen,
      skeletonEvaluation: JSON.parse(JSON.stringify(evaluation)) as JsonValue,
      targetCharacterLevel: s5.level,
      maxGemLevel: config.maxGemLevel,
      roles: { required: [...requiredRoles] },
      research: planResearchContext(research, GEM_REQUIREMENT_KINDS),
      statSets: statSetsContext(ctx.catalog, candidateSkillIds(ctx, chosen, evaluation, research)),
    },
    schema: GemSetupSubmission,
    allowedTools: ["catalog_search", "catalog_get", "calc_evaluate"],
    entities: (s) => [
      ...s.skills.flatMap((setup, i) => [
        { path: `/skills/${i}/gem/gemId`, ref: { kind: "gem" as const, id: setup.gem.gemId } },
        ...setup.supports.map((g, j) => ({
          path: `/skills/${i}/supports/${j}/gemId`,
          ref: { kind: "gem" as const, id: g.gemId },
        })),
      ]),
      ...s.rationale.flatMap((r, i) =>
        r.subject === undefined ? [] : [{ path: `/rationale/${i}/subject`, ref: r.subject }],
      ),
    ],
    richText: (s) => [
      ...s.rationale.map((r, i) => ({ path: `/rationale/${i}/reason`, text: r.reason })),
      ...s.requirements.map((r, i) => ({ path: `/requirements/${i}/reason`, text: r.reason })),
      ...s.roleGaps.map((r, i) => ({ path: `/roleGaps/${i}/reason`, text: r.reason })),
    ],
    check: async (s, checkCtx) => {
      const findings: Finding[] = [];
      const mains = s.skills.filter((x) => x.role === "main");
      if (mains.length !== 1) {
        findings.push({
          gate: "G3",
          severity: "error",
          code: "main_skill_count",
          message: "Exactly one setup must have role main.",
          path: "/skills",
        });
      }
      const wanted = checkCtx.run.request.mainSkillId;
      const main = mains[0];
      if (wanted !== undefined && main !== undefined && main.gem.gemId !== wanted) {
        findings.push({
          gate: "G3",
          severity: "error",
          code: "main_skill_mismatch",
          message: "The main setup must use the player's main skill.",
          path: `/skills/${s.skills.indexOf(main)}/gem/gemId`,
          entity: { kind: "gem", id: wanted },
        });
      }
      findings.push(
        ...rejectedFindings(
          checkCtx,
          s.skills.flatMap((x, i) => [
            { path: `/skills/${i}/gem/gemId`, ref: { kind: "gem" as const, id: x.gem.gemId } },
            ...x.supports.map((g, j) => ({
              path: `/skills/${i}/supports/${j}/gemId`,
              ref: { kind: "gem" as const, id: g.gemId },
            })),
          ]),
        ),
      );
      const keptLow = keptLowGems(requirements, s.requirements);
      findings.push(
        ...gemLevelFindings(checkCtx, s.skills, s5.level, config.maxGemLevel, keptLow),
        ...statSetFindings(checkCtx.catalog, s.skills, (i) => `/skills/${String(i)}/statSet`),
        ...answerFindings(requirements, s.requirements),
        ...gemRequirementFindings(requirements, s.requirements, s.skills, sameSupport, (gemId) => {
          const entry = checkCtx.catalog.get({ kind: "gem", id: gemId });
          return entry === undefined
            ? undefined
            : highestUsableGemLevel(Gem.parse(entry.entity), s5.level, config.maxGemLevel);
        }),
        ...roleFindings(requiredRoles, s.skills, s.roleGaps),
      );
      if (findings.some((f) => f.severity === "error")) return findings;
      const state = targetStart(evaluation.skeleton, s, s5);
      const outcomes = await checkCtx.calc.calculate({ state, profiles: s5.calcProfiles });
      for (const [profile, outcome] of Object.entries(outcomes)) {
        if (outcome.status === "failed") {
          findings.push({
            gate: "G2",
            severity: "error",
            code: "calc_failed",
            message: `The engine could not calculate this setup (profile ${profile}): ${outcome.error.message}`,
            path: "/skills",
          });
        }
      }
      if (findings.some((f) => f.severity === "error")) return findings;
      findings.push(...(await secondaryDamageFindings(checkCtx, state, s5)));
      if (findings.some((f) => f.severity === "error") || s5.supportCheck === undefined) {
        return findings;
      }
      // Every support must do something the engine measures; a dead slot goes back by name.
      // Measured like the setup itself: on the empty tree without gear (see README).
      const contributions = await supportContributions(
        checkCtx.calc,
        state,
        s5.calcProfiles,
        s5.supportCheck,
        outcomes,
      );
      const noEffect = noEffectFindings(contributions, state, s5.supportCheck.roles);
      if (noEffect.some((f) => f.severity === "error")) return [...findings, ...noEffect];
      // Supports come in tiers (separate catalog gems); the engine, not the name, says which is better.
      const tiers = await betterTierFindings(
        checkCtx.calc,
        checkCtx.catalog,
        state,
        s5.calcProfiles,
        s5.supportCheck,
        s5.level,
        config.maxGemLevel,
        outcomes,
      );
      return [...findings, ...noEffect, ...tiers];
    },
  });
}

/**
 * A secondary setup is a second damage skill (the one for bosses, say): measured as PoB's main
 * skill, it must deal damage in some profile, or it holds a bar slot for nothing. Failed
 * calculations go back as such, never as "no damage".
 */
async function secondaryDamageFindings(
  ctx: Pick<PipelineContext, "calc">,
  state: BuildState,
  s5: S5Config,
): Promise<Finding[]> {
  const metrics = s5.roles?.damageMetrics;
  if (metrics === undefined) return [];
  const findings: Finding[] = [];
  for (const [i, setup] of state.skills.entries()) {
    if (setup.role !== "secondary") continue;
    const outcomes = await ctx.calc.calculate({
      state,
      profiles: s5.calcProfiles,
      mainSkill: setup.key,
    });
    let deals = false;
    const failed: string[] = [];
    for (const [profile, outcome] of Object.entries(outcomes)) {
      if (outcome.status === "failed") {
        failed.push(`${profile}: ${outcome.error.message}`);
        continue;
      }
      const result = await ctx.calc.getResult(outcome.calcId);
      if (result === undefined) {
        failed.push(`${profile}: result ${outcome.calcId} is not stored`);
        continue;
      }
      if (metrics.some((m) => (result.stats[m] ?? 0) > 0)) deals = true;
    }
    if (failed.length > 0) {
      findings.push({
        gate: "G2",
        severity: "error",
        code: "calc_failed",
        message: `The engine could not measure ${setup.key} as the main skill: ${failed.join("; ")}`,
        path: `/skills/${String(i)}`,
      });
    } else if (!deals) {
      findings.push({
        gate: "G3",
        severity: "error",
        code: "secondary_no_damage",
        message: `Path of Building measures no damage for ${setup.key} as the main skill. A secondary setup is a damage skill; give it another role or replace it.`,
        path: `/skills/${String(i)}/role`,
        entity: { kind: "gem", id: setup.gem.gemId },
      });
    }
  }
  return findings;
}

/** What a player's comment on the tree turns into: constraints for the tree search. */
export const TreeSteer = z.object({
  requiredNodeIds: z.array(PassiveNodeId).max(30).default([]),
  forbiddenNodeIds: z.array(PassiveNodeId).max(60).default([]),
  priorityNodeIds: z.array(PassiveNodeId).max(60).default([]),
  rationale: z.array(Rationale).min(1),
});
export type TreeSteer = z.infer<typeof TreeSteer>;

/** S5 part 2a: only after a comment on the tree, Claude turns it into node constraints. */
export function steerTask(
  ctx: PipelineContext,
  config: StageConfig,
  chosen: ArchetypeCandidate,
  setup: GemSetupSubmission,
  playerComments: readonly string[],
): AnyTaskSpec {
  return defineTask<TreeSteer>({
    key: S5_STEER_KEY,
    type: "S5.steer",
    promptVersion: config.promptVersion,
    instructions: S5_STEER,
    context: {
      request: requestContext(ctx),
      chosen,
      skills: JSON.parse(JSON.stringify(setup.skills)) as JsonValue,
      // Every comment so far: the constraints stay when the gems are chosen again.
      playerComments: [...playerComments],
    },
    schema: TreeSteer,
    allowedTools: ["catalog_search", "catalog_get"],
    entities: (s) => [
      ...s.requiredNodeIds.map((id, i) => ({
        path: `/requiredNodeIds/${i}`,
        ref: { kind: "passiveNode" as const, id },
      })),
      ...s.forbiddenNodeIds.map((id, i) => ({
        path: `/forbiddenNodeIds/${i}`,
        ref: { kind: "passiveNode" as const, id },
      })),
      ...s.priorityNodeIds.map((id, i) => ({
        path: `/priorityNodeIds/${i}`,
        ref: { kind: "passiveNode" as const, id },
      })),
      ...s.rationale.flatMap((r, i) =>
        r.subject === undefined ? [] : [{ path: `/rationale/${i}/subject`, ref: r.subject }],
      ),
    ],
    richText: (s) =>
      s.rationale.map((r, i) => ({ path: `/rationale/${i}/reason`, text: r.reason })),
    check: (s, checkCtx) => {
      const findings: Finding[] = [];
      const forbidden = new Set<string>(s.forbiddenNodeIds);
      for (const [i, id] of s.requiredNodeIds.entries()) {
        if (forbidden.has(id)) {
          findings.push({
            gate: "G3",
            severity: "error",
            code: "steer_conflict",
            message: `Node ${id} is both required and forbidden.`,
            path: `/requiredNodeIds/${i}`,
            entity: { kind: "passiveNode", id },
          });
        }
      }
      const lists = [
        ["requiredNodeIds", s.requiredNodeIds],
        ["forbiddenNodeIds", s.forbiddenNodeIds],
        ["priorityNodeIds", s.priorityNodeIds],
      ] as const;
      for (const [name, ids] of lists) {
        for (const [i, id] of ids.entries()) {
          const entry = checkCtx.catalog.get({ kind: "passiveNode", id });
          const node = entry?.entity as PassiveNode | undefined;
          // Unknown ids are the catalog gate's finding; here only nodes outside the main tree.
          if (
            node !== undefined &&
            (node.ascendancyId !== undefined || node.classStartFor.length > 0)
          ) {
            findings.push({
              gate: "G3",
              severity: "error",
              code: "steer_not_main_tree",
              message: `Node ${id} is not a node of the main passive tree.`,
              path: `/${name}/${i}`,
              entity: { kind: "passiveNode", id },
            });
          }
        }
      }
      const excluded = new Set(
        checkCtx.run.request.exclusions.filter((e) => e.kind === "passiveNode").map((e) => e.id),
      );
      for (const [i, id] of s.requiredNodeIds.entries()) {
        if (excluded.has(id)) {
          findings.push({
            gate: "G3",
            severity: "error",
            code: "steer_excluded",
            message: `The player excluded node ${id}; it cannot be required.`,
            path: `/requiredNodeIds/${i}`,
            entity: { kind: "passiveNode", id },
          });
        }
      }
      const forbiddenSet = new Set<string>(s.forbiddenNodeIds);
      for (const [i, id] of s.priorityNodeIds.entries()) {
        if (forbiddenSet.has(id)) {
          findings.push({
            gate: "G3",
            severity: "error",
            code: "steer_conflict",
            message: `Node ${id} is both prioritised and forbidden.`,
            path: `/priorityNodeIds/${i}`,
            entity: { kind: "passiveNode", id },
          });
        }
      }
      findings.push(
        ...rejectedFindings(
          checkCtx,
          s.requiredNodeIds.map((id, i) => ({
            path: `/requiredNodeIds/${i}`,
            ref: { kind: "passiveNode" as const, id },
          })),
        ),
      );
      return Promise.resolve(findings);
    },
  });
}

/** S5 part 2: the endgame tree for the chosen skills, optimised by PoB as a background job. */
export function treeJob(
  ctx: PipelineContext,
  s5: S5Config,
  profile: SkillProfile,
  chosen: ArchetypeCandidate,
  evaluation: ArchetypeEvaluation,
  setup: GemSetupSubmission,
  steer?: TreeSteer,
  attributeChoice?: AttributeChoiceConfig,
): PlanStep {
  const target = ctx.target;
  if (target === undefined) {
    return {
      kind: "blocked",
      error: {
        code: "target_unavailable",
        message:
          "S5 optimises the endgame tree with Path of Building. This server runs without the PoB calculation service, so the target build cannot be built.",
      },
    };
  }
  return {
    kind: "job",
    key: S5_TREE_KEY,
    type: "S5.tree",
    label: "optimising the endgame passive tree with Path of Building",
    run: async (runCtx) => {
      const result = await target.optimizeTree({
        request: runCtx.run.request,
        profile,
        candidate: chosen,
        state: targetStart(evaluation.skeleton, setup, s5),
        passivePoints: s5.passivePoints,
        ...(s5.ascendancyPoints === undefined ? {} : { ascendancyPoints: s5.ascendancyPoints }),
        ...(runCtx.progress === undefined ? {} : { onProgress: () => runCtx.progress?.() }),
        ...(steer === undefined
          ? {}
          : {
              steer: {
                required: steer.requiredNodeIds,
                forbidden: steer.forbiddenNodeIds,
                priority: steer.priorityNodeIds,
              },
            }),
      });
      // The tree search counts every attribute passive as Strength; the choice follows from
      // what the measured tree is short of (F-08).
      const chosenAttributes =
        attributeChoice === undefined
          ? result
          : await chooseAttributes(ctx, attributeChoice, result);
      return JSON.parse(JSON.stringify(chosenAttributes)) as JsonValue;
    },
  };
}

/** S5 part 3: the validated target, assembled from the measured tree and the gem rationale. */
export function targetStep(
  chosen: ArchetypeCandidate,
  tree: { state: unknown; calcs: unknown },
  setup: GemSetupSubmission,
  steer?: TreeSteer,
): PlanStep {
  return {
    kind: "server",
    key: S5_TARGET_KEY,
    type: "S5.target",
    run: async () => {
      const parsed = TargetBuild.safeParse({
        candidateKey: chosen.key,
        state: tree.state,
        calcs: tree.calcs,
        rationale: [...setup.rationale, ...(steer?.rationale ?? [])],
      });
      if (!parsed.success) {
        throw new Error("The stored S5 tree is not a valid target build", { cause: parsed.error });
      }
      return Promise.resolve(JSON.parse(JSON.stringify(parsed.data)) as JsonValue);
    },
  };
}
