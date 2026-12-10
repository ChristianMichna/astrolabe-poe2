import { z } from "zod";
import type { RichText } from "@astrolabe/contracts/build";
import {
  type ArchetypeCandidate,
  type Finding,
  Rationale,
  SkillSetup,
  type TargetBuild,
} from "@astrolabe/contracts/build";
import { BaseItem, Gem } from "@astrolabe/contracts/catalog";
import { type EntityRef, GemId, type JsonValue } from "@astrolabe/contracts/common";
import type { StageConfig } from "../config.js";
import { gemLevelFits } from "../gem-levels.js";
import { defineTask, type AnyTaskSpec, type PipelineContext } from "../pipeline.js";
import type { CatalogPort } from "../ports.js";
import { S6_GEMS } from "../prompts.js";
import { statSetFindings, statSetsContext } from "../stat-sets.js";
import { requestContext } from "./context.js";
import { rejectedFindings } from "./s2-candidates.js";
import {
  answerFindings,
  metIds,
  type PlanResearch,
  planResearchContext,
  RequirementAnswer,
  requirementsOf,
} from "./s5-research.js";
import type { S6Config } from "./s6-progression.js";

export const S6_GEMS_KEY = "S6.gems";

/** Requirement kinds S6.gems answers. */
const STAGE_REQUIREMENT_KINDS = ["levelingSkill"] as const;

/** A gem of a stage setup: the stage scales its level to what the character level allows. */
const StageGem = z.object({ gemId: GemId });

/** One setup on a campaign stage's bar. */
export const StageSkill = z.object({
  key: SkillSetup.shape.key,
  role: SkillSetup.shape.role,
  gem: StageGem,
  supports: z.array(StageGem),
  weaponSet: SkillSetup.shape.weaponSet,
  /** Stat set PoB calculates; absent: the target setup's of the same key and gem, else the first. */
  statSet: SkillSetup.shape.statSet,
});
export type StageSkill = z.infer<typeof StageSkill>;

/** What Claude submits: the bar of every campaign stage, with reasons. */
export const StageGemsSubmission = z.object({
  stages: z
    .array(
      z.object({
        key: z.string().min(1),
        skills: z.array(StageSkill).min(1),
        /** Why this stage plays these gems, especially what changed against the stage before. */
        rationale: z.array(Rationale).min(1),
      }),
    )
    .min(1),
  /** Answers to the plan research requirements this stage owns (empty without research). */
  requirements: z.array(RequirementAnswer).default([]),
});
export type StageGemsSubmission = z.infer<typeof StageGemsSubmission>;

/** S6.gems settings (config `s6.gems`); absent: every stage plays the target's bar. */
export type StageGemsConfig = NonNullable<S6Config["gems"]>;

const finding = (
  gate: Finding["gate"],
  code: string,
  message: string,
  path: string,
  entity?: EntityRef,
): Finding => ({
  gate,
  severity: "error",
  code,
  message,
  path,
  ...(entity === undefined ? {} : { entity }),
  returnTo: "S6.gems",
});

function gemOf(ctx: Pick<PipelineContext, "catalog">, gemId: string): Gem | undefined {
  const entry = ctx.catalog.get({ kind: "gem", id: gemId });
  return entry === undefined ? undefined : Gem.parse(entry.entity);
}

/** The campaign stages S6.gems plans, in table order; endgame stages play the target's bar. */
export function campaignStages(s6: S6Config): S6Config["stages"] {
  return s6.stages.filter((s) => s.kind === "campaign");
}

/**
 * A message when `s6.gems.maxSupports` names a stage that is not a campaign stage of the table (a
 * typo or a release with fewer acts), never a silently ignored value.
 */
export function supportCapProblem(s6: S6Config, gems: StageGemsConfig): string | undefined {
  const keys = campaignStages(s6).map((s) => s.key);
  const unknown = Object.keys(gems.maxSupports).filter((k) => !keys.includes(k));
  return unknown.length === 0
    ? undefined
    : `s6.gems.maxSupports names ${unknown.join(", ")}, which ${unknown.length === 1 ? "is" : "are"} not a campaign stage of the progression (${keys.join(", ")}).`;
}

/**
 * The level each support tier needs, tier 1 first: the drop level of the uncut support gem of that
 * tier (config `s6.gems.tiers` names its item class; the catalog holds the levels). The stage table
 * takes the character level as the area level, so a stage plays a tier from that level on.
 * Undefined when the config leaves tiers unchecked or no support of the catalog has a tier; a
 * message when the catalog cannot answer (no base, no drop level, two tiers on one level, fewer
 * bases than the highest support tier), never a silently shifted or skipped check.
 */
export function supportTierLevels(
  catalog: Pick<CatalogPort, "list">,
  gems: StageGemsConfig,
  supportGemKinds: readonly string[],
): number[] | string | undefined {
  const tiers = gems.tiers;
  if (tiers === undefined) return undefined;
  const highest = Math.max(
    0,
    ...catalog
      .list("gem")
      .map((e) => Gem.parse(e.entity))
      .filter((g) => supportGemKinds.includes(g.kind))
      .map((g) => g.gemTier ?? 0),
  );
  if (highest === 0) return undefined;
  const cls = tiers.supportBaseItemClass;
  const bases = catalog
    .list("baseItem")
    .map((e) => BaseItem.parse(e.entity))
    .filter((b) => b.itemClass === cls);
  if (bases.length === 0) {
    return `s6.gems.tiers names item class ${cls}, which no base item of the catalog has.`;
  }
  const levels: number[] = [];
  for (const b of bases) {
    if (b.dropLevel === undefined) {
      return `Base item ${b.id} of ${cls} has no drop level, so the support tiers cannot be checked.`;
    }
    levels.push(b.dropLevel);
  }
  levels.sort((a, b) => a - b);
  if (levels.some((l, i) => i > 0 && l === levels[i - 1])) {
    return `Two base items of ${cls} share a drop level, so their order does not name the support tiers.`;
  }
  if (levels.length < highest) {
    return `${cls} has ${String(levels.length)} base items, but a support of the catalog is tier ${String(highest)}, so the support tiers cannot be checked.`;
  }
  return levels;
}

/** The support cap of a stage: its configured value, else the most supports a target setup has. */
function supportCap(gems: StageGemsConfig, stageKey: string, target: TargetBuild): number {
  return (
    gems.maxSupports[stageKey] ?? Math.max(0, ...target.state.skills.map((s) => s.supports.length))
  );
}

/** The checks of an S6.gems answer; every finding goes back to the same task. */
export function stageGemsCheck(
  ctx: Pick<PipelineContext, "catalog" | "run" | "latest">,
  config: Pick<StageConfig, "supportGemKinds">,
  s6: S6Config,
  gems: StageGemsConfig,
  target: TargetBuild,
  research: PlanResearch | undefined,
  tierLevels?: readonly number[],
) {
  const requirements = requirementsOf(research, STAGE_REQUIREMENT_KINDS);
  const stages = campaignStages(s6);
  const targetByKey = new Map(target.state.skills.map((s) => [s.key, s]));
  const targetMain = target.state.skills.find((s) => s.role === "main");
  const isSupport = (gemId: string) => {
    const gem = gemOf(ctx, gemId);
    return gem === undefined ? undefined : config.supportGemKinds.includes(gem.kind);
  };
  const anyLevelFits = (gemId: string, level: number) =>
    gemOf(ctx, gemId)?.levels.some((l) => gemLevelFits(l, level)) ?? true;
  /**
   * With `skillGemsFromTierLevel`, a non-support gem of tier N is never below gem level N: the
   * requirement of that level, or undefined when the gem has no tier (a missing level entry counts
   * as never fitting, so it is named, not skipped).
   */
  const tierLevelOf = (gemId: string) => {
    if (gems.tiers?.skillGemsFromTierLevel !== true) return undefined;
    const gem = gemOf(ctx, gemId);
    if (gem?.gemTier === undefined || config.supportGemKinds.includes(gem.kind)) return undefined;
    return { tier: gem.gemTier, level: gem.levels.find((l) => l.level === gem.gemTier) };
  };
  const tierFits = (gemId: string, level: number) => {
    const t = tierLevelOf(gemId);
    return t === undefined || (t.level !== undefined && gemLevelFits(t.level, level));
  };
  const usableAt = (gemId: string, level: number) =>
    anyLevelFits(gemId, level) && tierFits(gemId, level);
  return (answer: StageGemsSubmission): Finding[] => {
    const out: Finding[] = [];
    const keys = answer.stages.map((s) => s.key);
    const wanted = stages.map((s) => s.key);
    if (keys.join(",") !== wanted.join(",")) {
      out.push(
        finding(
          "G7",
          "stage_keys",
          `Plan exactly the campaign stages ${wanted.join(", ")}, each once and in this order (endgame stages play the target bar); this answer has ${keys.join(", ")}.`,
          "/stages",
        ),
      );
      return out;
    }
    answer.stages.forEach((stage, i) => {
      const row = stages[i];
      if (row === undefined) return;
      const level = row.levelRange[1];
      const path = `/stages/${String(i)}`;
      const seen = new Set<string>();
      const mains = stage.skills.filter((s) => s.role === "main");
      if (mains.length !== 1) {
        out.push(
          finding(
            "G3",
            "main_skill_count",
            "Exactly one setup must have role main.",
            `${path}/skills`,
          ),
        );
      }
      const main = mains[0];
      if (
        targetMain !== undefined &&
        main !== undefined &&
        main.gem.gemId !== targetMain.gem.gemId &&
        usableAt(targetMain.gem.gemId, level)
      ) {
        out.push(
          finding(
            "G3",
            "main_skill_not_target",
            `The target's main skill is usable by the end of ${row.key}, so it is the main setup of this stage.`,
            `${path}/skills/${String(stage.skills.indexOf(main))}/gem/gemId`,
            { kind: "gem", id: targetMain.gem.gemId },
          ),
        );
      }
      const cap = supportCap(gems, row.key, target);
      stage.skills.forEach((skill, j) => {
        const at = `${path}/skills/${String(j)}`;
        if (seen.has(skill.key)) {
          out.push(finding("G3", "duplicate_key", `Key ${skill.key} is used twice.`, `${at}/key`));
        }
        seen.add(skill.key);
        const fromTarget = targetByKey.get(skill.key);
        if (fromTarget !== undefined && fromTarget.gem.gemId !== skill.gem.gemId) {
          out.push(
            finding(
              "G6",
              "target_key_gem",
              `Key ${skill.key} is the target's setup with another gem; a campaign skill that the endgame bar does not keep needs its own key.`,
              `${at}/key`,
              { kind: "gem", id: skill.gem.gemId },
            ),
          );
        }
        if (isSupport(skill.gem.gemId) === true) {
          out.push(
            finding(
              "G3",
              "support_as_skill",
              "A setup's gem is a skill gem, not a support.",
              `${at}/gem/gemId`,
              {
                kind: "gem",
                id: skill.gem.gemId,
              },
            ),
          );
        }
        if (skill.supports.length > cap) {
          out.push(
            finding(
              "G3",
              "too_many_supports",
              `By the end of ${row.key} a skill holds at most ${String(cap)} supports (config s6.gems.maxSupports); ${skill.key} has ${String(skill.supports.length)}.`,
              `${at}/supports`,
            ),
          );
        }
        [skill.gem, ...skill.supports].forEach((g, k) => {
          const gemPath = k === 0 ? `${at}/gem/gemId` : `${at}/supports/${String(k - 1)}/gemId`;
          if (k > 0 && isSupport(g.gemId) === false) {
            out.push(
              finding("G3", "skill_as_support", "This gem is not a support gem.", gemPath, {
                kind: "gem",
                id: g.gemId,
              }),
            );
          }
          const tier =
            k > 0 && tierLevels !== undefined && isSupport(g.gemId) === true
              ? gemOf(ctx, g.gemId)?.gemTier
              : undefined;
          if (tier !== undefined && tierLevels !== undefined) {
            const needs = tierLevels[tier - 1];
            if (needs === undefined) {
              out.push(
                finding(
                  "G3",
                  "support_tier_unknown",
                  `The catalog knows no uncut support gem of this support's tier, so no stage can play it. Pick another support.`,
                  gemPath,
                  { kind: "gem", id: g.gemId },
                ),
              );
            } else if (needs > level) {
              out.push(
                finding(
                  "G3",
                  "support_tier_unavailable",
                  `This support is tier ${String(tier)}, whose uncut support gem drops from area level ${String(needs)} on, and the stage table puts ${row.key} at level ${String(level)} by its end. Play a lower tier of it or another support here, and move this one to a later stage.`,
                  gemPath,
                  { kind: "gem", id: g.gemId },
                ),
              );
            }
          }
          const skillTier = tierLevelOf(g.gemId);
          if (skillTier !== undefined && !tierFits(g.gemId, level)) {
            out.push(
              finding(
                "G3",
                "skill_tier_unavailable",
                skillTier.level === undefined
                  ? `This gem is tier ${String(skillTier.tier)}, but the catalog has no gem level ${String(skillTier.tier)} for it, so no stage can play it. Pick another gem.`
                  : `This gem is tier ${String(skillTier.tier)}, so it comes at gem level ${String(skillTier.tier)} at the lowest, which needs character level ${String(skillTier.level.requirements.level ?? 0)}; ${row.key} ends at ${String(level)}. Move it to a later stage.`,
                gemPath,
                { kind: "gem", id: g.gemId },
              ),
            );
          } else if (!anyLevelFits(g.gemId, level)) {
            out.push(
              finding(
                "G3",
                "gem_not_usable_yet",
                `No level of this gem fits the character level at the end of ${row.key}; it belongs in a later stage.`,
                gemPath,
                { kind: "gem", id: g.gemId },
              ),
            );
          }
        });
      });
    });
    answer.stages.forEach((stage, i) => {
      out.push(
        ...statSetFindings(
          ctx.catalog,
          stage.skills,
          (j) => `/stages/${String(i)}/skills/${String(j)}/statSet`,
          { returnTo: "S6.gems" },
        ),
      );
    });
    out.push(...continuityFindings(answer, target));
    out.push(
      ...rejectedFindings(
        ctx as PipelineContext,
        answer.stages.flatMap((stage, i) =>
          stage.skills.flatMap((skill, j) =>
            [skill.gem, ...skill.supports].map((g, k) => ({
              path:
                k === 0
                  ? `/stages/${String(i)}/skills/${String(j)}/gem/gemId`
                  : `/stages/${String(i)}/skills/${String(j)}/supports/${String(k - 1)}/gemId`,
              ref: { kind: "gem" as const, id: g.gemId },
            })),
          ),
        ),
      ),
    );
    out.push(...answerFindings(requirements, answer.requirements));
    const met = metIds(answer.requirements);
    for (const r of requirements) {
      if (!met.has(r.id)) continue;
      const played = answer.stages.some((s) => s.skills.some((k) => k.gem.gemId === r.subject.id));
      if (!played) {
        out.push(
          finding(
            "G3",
            "requirement_not_met",
            `${r.id} is answered as met, but no campaign stage plays this gem.`,
            `/requirements/${String(answer.requirements.findIndex((a) => a.id === r.id))}`,
            r.subject,
          ),
        );
      }
    }
    return out;
  };
}

/**
 * A setup of the endgame bar, once on a stage's bar, stays on every later bar with its gem and at
 * least its supports (the endgame stage plays the target). Campaign-only setups may retire.
 */
function continuityFindings(answer: StageGemsSubmission, target: TargetBuild): Finding[] {
  const out: Finding[] = [];
  const targetKeys = new Set(target.state.skills.map((s) => s.key));
  const bars = [
    ...answer.stages.map((s) => ({ key: s.key, skills: s.skills })),
    { key: "endgame", skills: target.state.skills },
  ];
  bars.forEach((bar, i) => {
    const before = bars[i - 1];
    if (before === undefined) return;
    for (const old of before.skills) {
      if (!targetKeys.has(old.key)) continue;
      const now = bar.skills.find((s) => s.key === old.key);
      const path = `/stages/${String(i - 1)}/skills/${String(before.skills.indexOf(old))}`;
      if (now === undefined) {
        out.push(
          finding(
            "G6",
            "skill_lost",
            `${old.key} is on the endgame bar and on ${before.key}, so it stays on ${bar.key}.`,
            path,
          ),
        );
      } else if (now.supports.length < old.supports.length) {
        out.push(
          finding(
            "G6",
            "supports_lost",
            `${old.key} has fewer supports on ${bar.key} than on ${before.key}; supports only ever get added.`,
            `${path}/supports`,
          ),
        );
      }
    }
  });
  return out;
}

/**
 * The stage's setups as the progression plays them: a gem that the target also uses keeps the
 * target's level as its cap (a gem kept low stays low), any other gem is capped at `maxGemLevel`;
 * the progression scales every cap to what the stage's character level allows.
 */
export function stageSkillSetups(
  stage: StageGemsSubmission["stages"][number],
  target: TargetBuild,
  maxGemLevel: number,
): SkillSetup[] {
  const targetLevels = new Map<string, number>();
  for (const s of target.state.skills) {
    for (const g of [s.gem, ...s.supports]) {
      targetLevels.set(g.gemId, Math.max(targetLevels.get(g.gemId) ?? 0, g.level));
    }
  }
  const capOf = (gemId: string) => targetLevels.get(gemId) ?? maxGemLevel;
  // A target setup on a campaign bar is measured on the same part of the skill as in the endgame.
  const targetStatSet = (s: StageSkill) => {
    const t = target.state.skills.find((x) => x.key === s.key && x.gem.gemId === s.gem.gemId);
    return t?.statSet;
  };
  return stage.skills.map((s) => {
    const statSet = s.statSet ?? targetStatSet(s);
    return SkillSetup.parse({
      key: s.key,
      role: s.role,
      gem: { gemId: s.gem.gemId, level: capOf(s.gem.gemId) },
      supports: s.supports.map((g) => ({ gemId: g.gemId, level: capOf(g.gemId) })),
      ...(s.weaponSet === undefined ? {} : { weaponSet: s.weaponSet }),
      ...(statSet === undefined ? {} : { statSet }),
    });
  });
}

/** S6.gems (Claude): the bar of every campaign stage, before the tree is ordered into stages. */
export function stageGemsTask(
  ctx: PipelineContext,
  config: StageConfig,
  s6: S6Config,
  gems: StageGemsConfig,
  chosen: ArchetypeCandidate,
  target: TargetBuild,
  research: PlanResearch | undefined,
): AnyTaskSpec {
  const tiers = supportTierLevels(ctx.catalog, gems, config.supportGemKinds);
  const tierLevels = Array.isArray(tiers) ? tiers : undefined;
  const check = stageGemsCheck(ctx, config, s6, gems, target, research, tierLevels);
  return defineTask<StageGemsSubmission>({
    key: S6_GEMS_KEY,
    type: S6_GEMS_KEY,
    promptVersion: config.promptVersion,
    instructions: S6_GEMS,
    context: {
      request: requestContext(ctx),
      chosen: JSON.parse(JSON.stringify(chosen)) as JsonValue,
      targetBar: JSON.parse(JSON.stringify(target.state.skills)) as JsonValue,
      stages: campaignStages(s6).map((s) => ({
        key: s.key,
        label: s.label,
        characterLevelAtEnd: s.levelRange[1],
        maxSupportsPerSkill: supportCap(gems, s.key, target),
      })),
      ...(tierLevels === undefined
        ? {}
        : {
            supportTierLevels: tierLevels.map((level, i) => ({ gemTier: i + 1, level })),
          }),
      research: planResearchContext(research, STAGE_REQUIREMENT_KINDS),
      statSets: statSetsContext(ctx.catalog, [
        ...target.state.skills.map((s) => s.gem.gemId),
        ...chosen.keyEntities.filter((e) => e.kind === "gem").map((e) => e.id),
        ...requirementsOf(research, STAGE_REQUIREMENT_KINDS)
          .filter((r) => r.subject.kind === "gem")
          .map((r) => r.subject.id),
      ]),
    },
    schema: StageGemsSubmission,
    allowedTools: ["catalog_search", "catalog_get", "calc_evaluate"],
    entities: (a) => [
      ...a.stages.flatMap((stage, i) =>
        stage.skills.flatMap((skill, j) =>
          [skill.gem, ...skill.supports].map((g, k) => ({
            path:
              k === 0
                ? `/stages/${String(i)}/skills/${String(j)}/gem/gemId`
                : `/stages/${String(i)}/skills/${String(j)}/supports/${String(k - 1)}/gemId`,
            ref: { kind: "gem" as const, id: g.gemId },
          })),
        ),
      ),
      ...a.stages.flatMap((stage, i) =>
        stage.rationale.flatMap((r, j) =>
          r.subject === undefined
            ? []
            : [{ path: `/stages/${String(i)}/rationale/${String(j)}/subject`, ref: r.subject }],
        ),
      ),
    ],
    richText: (a): { path: string; text: RichText }[] => [
      ...a.stages.flatMap((stage, i) =>
        stage.rationale.map((r, j) => ({
          path: `/stages/${String(i)}/rationale/${String(j)}/reason`,
          text: r.reason,
        })),
      ),
      ...a.requirements.map((r, i) => ({
        path: `/requirements/${String(i)}/reason`,
        text: r.reason,
      })),
    ],
    check: async (a) => check(a),
  });
}
