import { z } from "zod";
import {
  type ArchetypeCandidate,
  type Finding,
  ResearchFindingId,
  RichText,
  SkillSetup,
} from "@astrolabe/contracts/build";
import { Gem, type PassiveNode } from "@astrolabe/contracts/catalog";
import { EntityRef, type JsonValue } from "@astrolabe/contracts/common";
import { ResearchFinding } from "@astrolabe/contracts/guide";
import type { StageConfig } from "../config.js";
import { defineTask, type AnyTaskSpec, type PipelineContext } from "../pipeline.js";
import { S5_RESEARCH } from "../prompts.js";
import { hostAllowed, type ResearchConfig } from "../research-config.js";
import { requestContext } from "./context.js";
import { rejectedFindings } from "./s2-candidates.js";

/*
 * S5 research (plan research): before the gems, the tree and the gear are planned, Claude reads
 * how players set this archetype up and turns what matters into requirements for the plan. The
 * findings of the S9 research came after the planning and only reached the text, so the plan
 * missed what every community guide of the build does (Boneshatter, 5.12.2026: the primer's
 * support, the boss skills, a primer kept at low level). A requirement is binding: the stage it
 * concerns either meets it, which the engine checks, or declines it with a measured reason.
 */

export const S5_RESEARCH_KEY = "S5.research";

/** What a requirement asks of the plan. Each kind is answered by one planning stage. */
export const PlanRequirementKind = z.enum([
  /** A skill gem on the endgame bar (S5.gems), optionally in a role. */
  "useSkill",
  /** A support linked to a skill gem (S5.gems): `subject` the support, `on` the skill. */
  "linkSupport",
  /** A gem the setup must not use (S5.gems). */
  "avoidGem",
  /** A gem kept below its highest usable level on purpose (S5.gems). */
  "keepGemLow",
  /** A main tree passive the tree must allocate (S5 tree search). */
  "requireNode",
  /** A main tree passive the tree must not allocate (S5 tree search). */
  "avoidNode",
  /** A skill gem played in the campaign before the endgame bar is complete (S6.gems). */
  "levelingSkill",
  /** A modifier the gear should carry (S7 gear). */
  "gearMod",
]);
export type PlanRequirementKind = z.infer<typeof PlanRequirementKind>;

/** Requirement kinds S5.gems answers. */
export const GEM_REQUIREMENT_KINDS: readonly PlanRequirementKind[] = [
  "useSkill",
  "linkSupport",
  "avoidGem",
  "keepGemLow",
  "requireNode",
  "avoidNode",
];

export const PlanRequirement = z.object({
  id: z
    .string()
    .regex(/^[a-z][a-z0-9-]*$/)
    .max(64),
  kind: PlanRequirementKind,
  subject: EntityRef,
  /** linkSupport only: the skill gem the support goes on. */
  on: EntityRef.optional(),
  /** useSkill only: the role the skill plays on the bar. */
  role: SkillSetup.shape.role.optional(),
  /** Findings of the same answer the requirement rests on. */
  findingIds: z.array(ResearchFindingId).min(1),
  /** Why the plan needs it, in words (numbers only as calc references). */
  reason: RichText,
});
export type PlanRequirement = z.infer<typeof PlanRequirement>;

export const PlanResearch = z.object({
  /** False when the client has no web tools; then there are no findings and no requirements. */
  webAccess: z.boolean(),
  findings: z.array(ResearchFinding),
  requirements: z.array(PlanRequirement),
});
export type PlanResearch = z.infer<typeof PlanResearch>;

/** S5 research settings (stages.json s5.research); absent: no plan research. */
export type PlanResearchConfig = NonNullable<NonNullable<StageConfig["s5"]>["research"]>;

/** The accepted plan research, if done and readable. */
export function planResearch(ctx: Pick<PipelineContext, "result">): PlanResearch | undefined {
  const parsed = PlanResearch.safeParse(ctx.result(S5_RESEARCH_KEY));
  return parsed.success ? parsed.data : undefined;
}

/** Whether the run gets a plan research task: research is on and S5 has its settings. */
export function planResearchEnabled(config: StageConfig): boolean {
  return config.s9?.research?.enabled === true && config.s5?.research !== undefined;
}

/** Requirements of the given kinds, in answer order. */
export function requirementsOf(
  research: PlanResearch | undefined,
  kinds: readonly PlanRequirementKind[],
): PlanRequirement[] {
  return (research?.requirements ?? []).filter((r) => kinds.includes(r.kind));
}

/** What a planning task sees of the research: the findings in short and its requirements. */
export function planResearchContext(
  research: PlanResearch | undefined,
  kinds: readonly PlanRequirementKind[],
): JsonValue {
  if (research === undefined) return { available: false, findings: [], requirements: [] };
  return JSON.parse(
    JSON.stringify({
      available: research.webAccess,
      findings: research.findings.map((f) => ({ id: f.id, topic: f.topic, claim: f.claim })),
      requirements: requirementsOf(research, kinds),
    }),
  ) as JsonValue;
}

const finding = (code: string, message: string, path?: string, entity?: EntityRef): Finding => ({
  gate: "G7",
  severity: "error",
  code,
  message,
  ...(path === undefined ? {} : { path }),
  ...(entity === undefined ? {} : { entity }),
});

function gemOf(ctx: Pick<PipelineContext, "catalog">, ref: EntityRef): Gem | undefined {
  if (ref.kind !== "gem") return undefined;
  const entry = ctx.catalog.get(ref);
  return entry === undefined ? undefined : Gem.parse(entry.entity);
}

/** Whether a catalog gem is a support gem by the release's kinds (unknown gem: undefined). */
function isSupport(
  ctx: Pick<PipelineContext, "catalog">,
  ref: EntityRef,
  supportKinds: readonly string[],
): boolean | undefined {
  const gem = gemOf(ctx, ref);
  return gem === undefined ? undefined : supportKinds.includes(gem.kind);
}

/** Problems of one requirement's shape against its kind (unknown ids are the catalog gate's). */
function requirementShape(
  ctx: Pick<PipelineContext, "catalog">,
  r: PlanRequirement,
  path: string,
  supportKinds: readonly string[],
): Finding[] {
  const out: Finding[] = [];
  const want = (kind: EntityRef["kind"], field: "subject" | "on", ref: EntityRef | undefined) => {
    if (ref === undefined) {
      out.push(finding("requirement_shape", `A ${r.kind} requirement needs \`${field}\`.`, path));
    } else if (ref.kind !== kind) {
      out.push(
        finding(
          "requirement_shape",
          `The ${field} of a ${r.kind} requirement is a ${kind}, not a ${ref.kind}.`,
          `${path}/${field}`,
          ref,
        ),
      );
    }
  };
  switch (r.kind) {
    case "useSkill":
    case "levelingSkill":
    case "avoidGem":
    case "keepGemLow":
      want("gem", "subject", r.subject);
      break;
    case "linkSupport":
      want("gem", "subject", r.subject);
      want("gem", "on", r.on);
      break;
    case "requireNode":
    case "avoidNode":
      want("passiveNode", "subject", r.subject);
      break;
    case "gearMod":
      want("mod", "subject", r.subject);
      break;
  }
  if ((r.kind === "useSkill" || r.kind === "levelingSkill") && r.subject.kind === "gem") {
    if (isSupport(ctx, r.subject, supportKinds) === true) {
      out.push(
        finding(
          "requirement_shape",
          `A ${r.kind} requirement names a skill gem; this is a support (use linkSupport).`,
          `${path}/subject`,
          r.subject,
        ),
      );
    }
  }
  if (r.kind === "linkSupport") {
    if (r.subject.kind === "gem" && isSupport(ctx, r.subject, supportKinds) === false) {
      out.push(
        finding(
          "requirement_shape",
          "The subject of a linkSupport requirement is a support gem.",
          `${path}/subject`,
          r.subject,
        ),
      );
    }
    if (r.on?.kind === "gem" && isSupport(ctx, r.on, supportKinds) === true) {
      out.push(
        finding(
          "requirement_shape",
          "A support goes on a skill gem, not on another support.",
          `${path}/on`,
          r.on,
        ),
      );
    }
  }
  if ((r.kind === "requireNode" || r.kind === "avoidNode") && r.subject.kind === "passiveNode") {
    const node = ctx.catalog.get(r.subject)?.entity as PassiveNode | undefined;
    if (node !== undefined && (node.ascendancyId !== undefined || node.classStartFor.length > 0)) {
      out.push(
        finding(
          "requirement_not_main_tree",
          "Node requirements steer the main tree search; an ascendancy or class start node belongs in a finding, not a requirement.",
          `${path}/subject`,
          r.subject,
        ),
      );
    }
  }
  if (r.role !== undefined && r.kind !== "useSkill") {
    out.push(
      finding("requirement_shape", "Only a useSkill requirement has a role.", `${path}/role`),
    );
  }
  if (r.on !== undefined && r.kind !== "linkSupport") {
    out.push(
      finding("requirement_shape", "Only a linkSupport requirement has `on`.", `${path}/on`),
    );
  }
  return out;
}

/** The checks of a plan research answer; a shortfall goes back to the same task. */
export function planResearchCheck(
  ctx: Pick<PipelineContext, "catalog" | "run" | "latest">,
  research: ResearchConfig,
  settings: PlanResearchConfig,
  supportKinds: readonly string[],
) {
  return (answer: PlanResearch): Finding[] => {
    if (!answer.webAccess) {
      return answer.findings.length === 0 && answer.requirements.length === 0
        ? []
        : [
            finding(
              "research_without_web",
              "With webAccess false there are no findings and no requirements; either you researched (webAccess true) or you did not.",
              "/findings",
            ),
          ];
    }
    const out: Finding[] = [];
    const { min, max } = settings.findings;
    if (answer.findings.length < min || answer.findings.length > max) {
      out.push(
        finding(
          "research_count",
          `Report between ${String(min)} and ${String(max)} findings; this answer has ${String(answer.findings.length)}.`,
          "/findings",
        ),
      );
    }
    const ids = new Set<string>();
    answer.findings.forEach((f, i) => {
      if (/\d/.test(f.topic)) {
        out.push(
          finding(
            "research_topic_number",
            `The topic of ${f.id} contains a digit; name the subject in words (numbers only by reference).`,
            `/findings/${String(i)}/topic`,
          ),
        );
      }
      if (ids.has(f.id)) {
        out.push(
          finding(
            "research_duplicate_id",
            `The id ${f.id} is already used.`,
            `/findings/${String(i)}/id`,
          ),
        );
      }
      ids.add(f.id);
      if (!hostAllowed(f.source.url, research.hostAllowlist)) {
        out.push(
          finding(
            "research_host",
            `The host of ${f.source.url} is not allowed. Use one of: ${research.hostAllowlist.join(", ")}.`,
            `/findings/${String(i)}/source/url`,
          ),
        );
      }
    });
    if (answer.requirements.length < settings.minRequirements) {
      out.push(
        finding(
          "requirement_count",
          `Turn what the plan must follow into at least ${String(settings.minRequirements)} requirements; this answer has ${String(answer.requirements.length)}.`,
          "/requirements",
        ),
      );
    }
    const requirementIds = new Set<string>();
    answer.requirements.forEach((r, i) => {
      const path = `/requirements/${String(i)}`;
      if (requirementIds.has(r.id)) {
        out.push(finding("requirement_duplicate_id", `The id ${r.id} is already used.`, path));
      }
      requirementIds.add(r.id);
      r.findingIds.forEach((id, j) => {
        if (!ids.has(id)) {
          out.push(
            finding(
              "requirement_unknown_finding",
              `Finding ${id} is not in this answer; a requirement rests on findings you report.`,
              `${path}/findingIds/${String(j)}`,
            ),
          );
        }
      });
      out.push(...requirementShape(ctx, r, path, supportKinds));
    });
    // A requirement on something the player excluded cannot be met; it is not a requirement then.
    out.push(
      ...rejectedFindings(
        ctx as PipelineContext,
        answer.requirements.flatMap((r, i) => [
          { path: `/requirements/${String(i)}/subject`, ref: r.subject },
          ...(r.on === undefined ? [] : [{ path: `/requirements/${String(i)}/on`, ref: r.on }]),
        ]),
      ).map((f) => ({
        ...f,
        message: `${f.message} The player excluded it, so the plan cannot require it; leave it in the findings only.`,
      })),
    );
    return out;
  };
}

/** The plan research task (Claude, with its own web tools), after the player chose the variant. */
export function planResearchTask(
  ctx: PipelineContext,
  config: StageConfig,
  research: ResearchConfig,
  settings: PlanResearchConfig,
  chosen: ArchetypeCandidate,
  profile: JsonValue,
): AnyTaskSpec {
  const check = planResearchCheck(ctx, research, settings, config.supportGemKinds);
  return defineTask<PlanResearch>({
    key: S5_RESEARCH_KEY,
    type: S5_RESEARCH_KEY,
    promptVersion: config.promptVersion,
    instructions: S5_RESEARCH,
    context: {
      request: requestContext(ctx),
      chosen: JSON.parse(JSON.stringify(chosen)) as JsonValue,
      skillProfile: profile,
      allowedHosts: research.hostAllowlist,
      findings: { min: settings.findings.min, max: settings.findings.max },
      minRequirements: settings.minRequirements,
      requirementKinds: PlanRequirementKind.options,
    },
    schema: PlanResearch,
    check: async (answer) => check(answer),
    allowedTools: ["catalog_search", "catalog_get", "calc_evaluate"],
    entities: (a): { path: string; ref: EntityRef }[] => [
      ...a.findings.flatMap((f, i) =>
        f.entities.map((ref, j) => ({ path: `/findings/${String(i)}/entities/${String(j)}`, ref })),
      ),
      ...a.requirements.flatMap((r, i) => [
        { path: `/requirements/${String(i)}/subject`, ref: r.subject },
        ...(r.on === undefined ? [] : [{ path: `/requirements/${String(i)}/on`, ref: r.on }]),
      ]),
    ],
    richText: (a): { path: string; text: RichText }[] => [
      ...a.findings.map((f, i) => ({ path: `/findings/${String(i)}/claim`, text: f.claim })),
      ...a.requirements.map((r, i) => ({
        path: `/requirements/${String(i)}/reason`,
        text: r.reason,
      })),
    ],
  });
}

/** A planning stage's answer to one requirement. */
export const RequirementAnswer = z.object({
  id: z
    .string()
    .regex(/^[a-z][a-z0-9-]*$/)
    .max(64),
  status: z.enum(["met", "declined"]),
  /** What the plan does about it; a decline cites a measurement (calc segment). */
  reason: RichText,
});
export type RequirementAnswer = z.infer<typeof RequirementAnswer>;

const gateFinding = (code: string, message: string, path: string, entity?: EntityRef): Finding => ({
  gate: "G3",
  severity: "error",
  code,
  message,
  path,
  ...(entity === undefined ? {} : { entity }),
});

/**
 * Every requirement is answered exactly once, no answer names an unknown one, and a decline cites
 * a measurement: the stage shows with Path of Building why the plan is better without it.
 */
export function answerFindings(
  requirements: readonly PlanRequirement[],
  answers: readonly RequirementAnswer[],
  path = "/requirements",
): Finding[] {
  const out: Finding[] = [];
  const known = new Map(requirements.map((r) => [r.id, r]));
  const seen = new Set<string>();
  answers.forEach((a, i) => {
    const at = `${path}/${String(i)}`;
    if (!known.has(a.id)) {
      out.push(gateFinding("requirement_unknown", `There is no requirement ${a.id}.`, `${at}/id`));
    }
    if (seen.has(a.id)) {
      out.push(gateFinding("requirement_answered_twice", `${a.id} is answered twice.`, `${at}/id`));
    }
    seen.add(a.id);
    if (a.status === "declined" && !a.reason.some((s) => s.type === "calc")) {
      out.push(
        gateFinding(
          "requirement_decline_unmeasured",
          `Declining ${a.id} needs a measurement: cite a calc_evaluate result (calc segment) that shows the plan is better without it, or meet it.`,
          `${at}/reason`,
        ),
      );
    }
  });
  for (const r of requirements) {
    if (!seen.has(r.id)) {
      out.push(
        gateFinding(
          "requirement_unanswered",
          `Requirement ${r.id} (${r.kind}) is not answered: meet it or decline it with a measurement.`,
          path,
          r.subject,
        ),
      );
    }
  }
  return out;
}

/** Ids of the requirements the answers meet. */
export function metIds(answers: readonly RequirementAnswer[]): Set<string> {
  return new Set(answers.filter((a) => a.status === "met").map((a) => a.id));
}

/** Gems a met keepGemLow requirement keeps below their highest usable level. */
export function keptLowGems(
  requirements: readonly PlanRequirement[],
  answers: readonly RequirementAnswer[],
): Set<string> {
  const met = metIds(answers);
  return new Set(
    requirements.filter((r) => r.kind === "keepGemLow" && met.has(r.id)).map((r) => r.subject.id),
  );
}

/** Main tree constraints from met node requirements, for the S5 tree search. */
export function requirementNodes(
  requirements: readonly PlanRequirement[],
  answers: readonly RequirementAnswer[],
): { required: string[]; forbidden: string[] } {
  const met = metIds(answers);
  const of = (kind: PlanRequirementKind) =>
    requirements.filter((r) => r.kind === kind && met.has(r.id)).map((r) => r.subject.id);
  return { required: of("requireNode"), forbidden: of("avoidNode") };
}

type SetupLike = Pick<SkillSetup, "key" | "role"> & {
  gem: { gemId: string; level: number };
  supports: readonly { gemId: string }[];
};

/**
 * A met gem requirement must be true of the setup. `sameSupport` says whether two support gems
 * are the same support (tiers of one support count as the same).
 */
export function gemRequirementFindings(
  requirements: readonly PlanRequirement[],
  answers: readonly RequirementAnswer[],
  skills: readonly SetupLike[],
  sameSupport: (a: string, b: string) => boolean,
  highestUsable: (gemId: string) => number | undefined,
  path = "/requirements",
): Finding[] {
  const out: Finding[] = [];
  const met = metIds(answers);
  const at = (id: string) => `${path}/${String(answers.findIndex((a) => a.id === id))}`;
  for (const r of requirements) {
    if (!met.has(r.id)) continue;
    const fail = (message: string) =>
      out.push(gateFinding("requirement_not_met", message, at(r.id), r.subject));
    switch (r.kind) {
      case "useSkill": {
        const setup = skills.find((s) => s.gem.gemId === r.subject.id);
        if (setup === undefined) fail(`${r.id} is marked met, but no setup uses this skill gem.`);
        else if (r.role !== undefined && setup.role !== r.role && setup.role !== "main") {
          out.push({
            ...gateFinding(
              "requirement_role",
              `${r.id} names the role ${r.role}; the setup has ${setup.role}. Say why in the answer or use that role.`,
              at(r.id),
              r.subject,
            ),
            severity: "warning",
          });
        }
        break;
      }
      case "linkSupport": {
        const setup = skills.find((s) => s.gem.gemId === r.on?.id);
        if (setup === undefined)
          fail(`${r.id} is marked met, but no setup uses the skill it names.`);
        else if (!setup.supports.some((g) => sameSupport(g.gemId, r.subject.id))) {
          fail(`${r.id} is marked met, but the support is not linked to ${setup.key}.`);
        }
        break;
      }
      case "avoidGem": {
        const used = skills.some(
          (s) =>
            s.gem.gemId === r.subject.id ||
            s.supports.some((g) => sameSupport(g.gemId, r.subject.id)),
        );
        if (used) fail(`${r.id} is marked met, but the setup uses the gem.`);
        break;
      }
      case "keepGemLow": {
        const setup = skills.find((s) => s.gem.gemId === r.subject.id);
        const top = highestUsable(r.subject.id);
        if (setup === undefined) fail(`${r.id} is marked met, but no setup uses the gem.`);
        else if (top !== undefined && setup.gem.level >= top) {
          fail(`${r.id} is marked met, but the gem sits at its highest usable level.`);
        }
        break;
      }
      default:
        break;
    }
  }
  return out;
}

/** A role gap: a required role the bar leaves out, with a measured reason. */
export const RoleGap = z.object({
  role: SkillSetup.shape.role,
  reason: RichText,
});
export type RoleGap = z.infer<typeof RoleGap>;

/** Every required role has a setup or a measured gap; a gap for a covered role is wrong. */
export function roleFindings(
  required: readonly SkillSetup["role"][],
  skills: readonly Pick<SkillSetup, "role">[],
  gaps: readonly RoleGap[],
): Finding[] {
  const out: Finding[] = [];
  const present = new Set(skills.map((s) => s.role));
  for (const role of required) {
    if (present.has(role)) continue;
    const gap = gaps.find((g) => g.role === role);
    if (gap === undefined) {
      out.push(
        gateFinding(
          "role_missing",
          `The bar has no ${role} setup. Add one, or list the role in roleGaps with a measured reason why the build does without it.`,
          "/skills",
        ),
      );
    } else if (!gap.reason.some((s) => s.type === "calc")) {
      out.push(
        gateFinding(
          "role_gap_unmeasured",
          `The gap for ${role} needs a measurement (calc segment), e.g. the main skill against a boss.`,
          `/roleGaps/${String(gaps.indexOf(gap))}/reason`,
        ),
      );
    }
  }
  gaps.forEach((g, i) => {
    if (present.has(g.role)) {
      out.push(
        gateFinding(
          "role_gap_covered",
          `The bar has a ${g.role} setup; remove the gap.`,
          `/roleGaps/${String(i)}/role`,
        ),
      );
    }
  });
  return out;
}
