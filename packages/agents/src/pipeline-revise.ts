import { z } from "zod";
import type { Finding } from "@astrolabe/contracts/build";
import type { JsonValue } from "@astrolabe/contracts/common";
import { PublishedGuide } from "@astrolabe/contracts/guide";
import type { StageConfig } from "./config.js";
import {
  defineTask,
  type AnyTaskSpec,
  type Pipeline,
  type PipelineContext,
  type PlanStep,
} from "./pipeline.js";
import { S9_SECTION, S9_SECTION_FOCUS } from "./prompts.js";
import { partFindings } from "./quality/rubric.js";
import { styleFindings } from "./quality/style.js";
import { withGuideRules } from "./pipeline-forge.js";
import { revisablePart, type RevisablePart } from "./revise/parts.js";
import { requestContext } from "./stages/context.js";
import { detailItems, detailTask } from "./stages/s9-detail.js";
import {
  S9_SECTIONS,
  citationCheck,
  depthCheck,
  layerCheck,
  sectionDraftOf,
  summaryCheck,
  walkSection,
} from "./stages/s9-guide.js";

/** Pipeline of a guide that no run of this installation made (an example or an imported file). */
export const REVISE_PIPELINE_ID = "guide-revise";

/**
 * Result key of the round of changes in progress: the guide as it was when the first comment of the
 * round came in, and the parts commented on since. Stage 5 so the engine keeps it when it drops the
 * results of a part (validation and publishing are the stages the engine drops).
 */
export const REVISE_ROUND_KEY = "S5.revise-round";

export const ReviseRound = z.object({
  base: PublishedGuide,
  /** Keys of the parts the player commented on in this round, in the order of the first comment. */
  sections: z.array(z.string().min(1)),
});
export type ReviseRound = z.infer<typeof ReviseRound>;

const S11_GUIDE_KEY = "S11.guide";

const REVISE_RULES =
  "This part is not new: the player read it and commented. Context field current is the part as it stands now; context.comments (and the feedback of this task) are what the player wants changed, and a comment may name an element of the part. Return the whole part again in the same shape: change what the comments ask for and keep everything else as it is, word for word where it is right. Do not touch what the comments do not mention, and do not add facts the plans and the catalog do not show. The plans, measurements and choices of the guide are fixed; only the words around them change.";

const json = (v: unknown): JsonValue => JSON.parse(JSON.stringify(v)) as JsonValue;

/** The part of an existing guide as a task for Claude: the original task of the pipeline plus what is already written. */
function reviseTask(
  ctx: PipelineContext,
  config: StageConfig,
  base: PublishedGuide,
  part: RevisablePart,
): AnyTaskSpec {
  const comments = ctx.commentsOn?.(part.key) ?? [];
  if (part.kind !== "section") {
    const plans = { progression: base.progression, gear: base.gear, crafting: base.crafting };
    const item = detailItems(plans).find((i) => i.key === part.key);
    if (item === undefined) throw new Error(`The guide has no part ${part.key}`);
    // The measurements a detail part may cite are the stage and gear calcs the plan carries.
    const spec = detailTask(ctx, config, item, { plans, target: { calcs: {} } });
    return {
      ...spec,
      instructions: `${spec.instructions} ${REVISE_RULES}`,
      context: {
        ...(spec.context as Record<string, JsonValue>),
        current: part.current,
        comments: [...comments],
      },
    };
  }
  return sectionReviseTask(ctx, config, base, part, comments);
}

function sectionReviseTask(
  ctx: PipelineContext,
  config: StageConfig,
  base: PublishedGuide,
  part: RevisablePart,
  comments: readonly string[],
): AnyTaskSpec {
  const section = S9_SECTIONS.find((s) => `S9.${s}` === part.key);
  if (section === undefined) throw new Error(`${part.key} is no guide section`);
  const others = S9_SECTIONS.filter((s) => s !== section).flatMap((s) => {
    const other = revisablePart(base, `S9.${s}`);
    return other === undefined ? [] : [{ section: s, content: other.current }];
  });
  const research = config.s9?.research;
  return defineTask<unknown>({
    key: part.key,
    type: part.key,
    promptVersion: config.promptVersion,
    instructions: `${S9_SECTION} Section: ${section}. ${S9_SECTION_FOCUS[section]} ${REVISE_RULES}`,
    context: json({
      request: requestContext(ctx),
      current: part.current,
      comments,
      written: others,
      stages: base.progression.stages.map((s) => ({
        key: s.key,
        label: s.label,
        kind: s.kind,
        levelRange: s.levelRange,
      })),
      gear: base.gear.tiers.map((t) => ({
        tier: t.budgetTier,
        slots: t.slots.map((s) => ({ slot: s.slot, priority: s.priority, target: s.target })),
      })),
    }),
    schema: part.schema,
    check: async (payload: unknown, pctx: PipelineContext): Promise<Finding[]> => [
      ...(section === "summary" ? await summaryCheck(payload, pctx) : []),
      ...(section === "mechanics" ? layerCheck(payload, pctx) : []),
      // A guide written to an older depth may be thinner than today's minimum: that is a hint here,
      // not a reason to refuse a rewrite the player asked for.
      ...(config.s9 === undefined
        ? []
        : depthCheck(
            section,
            config.s9.depth,
          )(payload).map((f): Finding => ({ ...f, severity: "warning" }))),
      ...citationCheck(payload, undefined, {
        citeInText: research?.citeInText ?? false,
        hosts: research?.hostAllowlist ?? [],
      }),
      ...partFindings(
        config.s9?.rubric,
        { [section]: sectionDraftOf(section, payload) },
        `/${section}`,
      ),
      ...styleFindings(
        config.s9?.style,
        part.key,
        walkSection(payload).texts,
        others.map((o) => ({
          label: `the ${o.section} section`,
          texts: walkSection(o.content).texts,
        })),
      ),
    ],
    allowedTools: ["catalog_search", "catalog_get", "calc_evaluate"],
    entities: (p) => walkSection(p).entities,
    richText: (p) => walkSection(p).texts,
  });
}

/** The guide with every part commented on in the round replaced by Claude's new answer. */
export function applyRound(
  round: ReviseRound,
  read: (key: string) => JsonValue | undefined,
): PublishedGuide {
  let guide = round.base;
  const labels: string[] = [];
  for (const key of round.sections) {
    const part = revisablePart(guide, key);
    if (part === undefined) throw new Error(`The guide has no part ${key} to change`);
    const answer = read(key);
    const parsed = part.schema.safeParse(answer);
    if (!parsed.success) {
      throw new Error(`The stored answer for ${key} is unreadable; comment on it again`, {
        cause: parsed.error,
      });
    }
    guide = part.apply(guide, parsed.data);
    labels.push(part.label);
  }
  const edited: PublishedGuide = {
    ...guide,
    metadata: {
      ...guide.metadata,
      handEdits: [
        ...(guide.metadata.handEdits ?? []),
        `Claude rewrote on your comment: ${labels.join("; ")}`,
      ],
    },
  };
  const valid = PublishedGuide.safeParse(edited);
  if (!valid.success) {
    throw new Error("The guide with the new text is not valid; comment on the part again", {
      cause: valid.error,
    });
  }
  return valid.data;
}

/**
 * Pipeline of a guide without a run of its own. Comments reopen the guide (the engine keeps the
 * state of the round under `REVISE_ROUND_KEY`), Claude writes each commented part again with the
 * checks of the pipeline that writes it, and the changed guide becomes the next revision. Nothing
 * upstream (candidates, tree, gear, prices) is recomputed: the plans and their measurements are
 * those of the file.
 */
export function createRevisePipeline(config: StageConfig): Pipeline {
  return {
    id: REVISE_PIPELINE_ID,
    plan: (ctx): PlanStep => {
      const stored = ctx.result(REVISE_ROUND_KEY);
      if (stored === undefined) {
        // Never reopened: the guide of the file is the published one.
        return ctx.result(S11_GUIDE_KEY) === undefined
          ? {
              kind: "blocked",
              error: { code: "no_guide", message: "The run holds no guide to revise." },
            }
          : { kind: "done" };
      }
      const round = ReviseRound.safeParse(stored);
      if (!round.success) {
        return {
          kind: "blocked",
          error: {
            code: "invalid_round",
            message: `The stored state of the revision is unreadable: ${round.error.message.slice(0, 300)}`,
          },
        };
      }
      const open = round.data.sections.find((key) => ctx.result(key) === undefined);
      if (open !== undefined) {
        const part = revisablePart(round.data.base, open);
        if (part === undefined) {
          return {
            kind: "blocked",
            error: { code: "unknown_part", message: `The guide has no part ${open} to revise.` },
          };
        }
        const spec = reviseTask(ctx, config, round.data.base, part);
        return {
          kind: "task",
          spec: { ...spec, ...withGuideRules(spec, config.s9) },
        };
      }
      if (ctx.result(S11_GUIDE_KEY) !== undefined) return { kind: "done" };
      return {
        kind: "server",
        key: S11_GUIDE_KEY,
        type: "S11",
        run: (runCtx) => Promise.resolve(json(applyRound(round.data, runCtx.result))),
      };
    },
  };
}
