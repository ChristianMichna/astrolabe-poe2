import { z } from "zod";
import { RichText, type ArchetypeCandidate, type Finding } from "@astrolabe/contracts/build";
import type { EntityRef, JsonValue } from "@astrolabe/contracts/common";
import type { StageConfig } from "../config.js";
import { defineTask, type AnyTaskSpec, type PipelineContext } from "../pipeline.js";
import { S9_OUTLINE, S9_OUTLINE_FOCUS } from "../prompts.js";
import {
  SENTENCE_END,
  plainText,
  repeatedStatements,
  wordCount,
  type EarlierTexts,
  type GuideStyle,
} from "../quality/style.js";
import { requestContext } from "./context.js";
import { S9_PRESSURE_KEY, pressureContext } from "./s9-pressure.js";
import { allFindings } from "./s9-research.js";
import { S9_SUPPORTS_KEY, supportsContext } from "./support-contribution.js";

/*
 * S9 content plan (product owner's blind test, 3.12.2026): before any part of the guide is
 * written, Claude lists the statements the guide makes, each once, and gives each the one part it
 * belongs to. The writers then get their own statements and the list of statements other parts
 * own, and the app holds their answers to both: every planned entity is named, nothing planned
 * elsewhere is repeated. Repetition between parts was the clearest sign of machine-written text.
 *
 * Three areas, in this order: gear (tiers and slots), progression (stages), the sections. The
 * specific parts come first so a statement lands where the player acts on it; the sections then
 * give the overview and what the detail parts cannot say. Crafting plans get no statements: the
 * crafting guide is one line until after the release.
 */

export const OUTLINE_AREAS = ["gear", "progression", "guide"] as const;
export type OutlineArea = (typeof OUTLINE_AREAS)[number];

export const OUTLINE_KEY_PREFIX = "S9.outline-";
export const outlineKey = (area: OutlineArea): string => `${OUTLINE_KEY_PREFIX}${area}`;

export const OutlineFact = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{1,40}$/, { message: "lower case, digits and dashes" }),
  /** The key of the writing task that owns the statement. */
  home: z.string().min(1),
  claim: RichText,
});
export type OutlineFact = z.infer<typeof OutlineFact>;

export const OutlineAnswer = z.object({ facts: z.array(OutlineFact).min(1) });
export type OutlineAnswer = z.infer<typeof OutlineAnswer>;

export type Outline = NonNullable<NonNullable<StageConfig["s9"]>["outline"]>;
type HomeKind = keyof Outline["maxFacts"];

/** A part of the guide that can own statements: a section or a detail task. */
export interface OutlineHome {
  readonly key: string;
  readonly kind: HomeKind;
  /** What the part is, for the planner. */
  readonly label: string;
}

/** The accepted plan of an area, if it is done and readable. */
export function outlineAnswer(ctx: PipelineContext, area: OutlineArea): OutlineAnswer | undefined {
  const parsed = OutlineAnswer.safeParse(ctx.result(outlineKey(area)));
  return parsed.success ? parsed.data : undefined;
}

/** All statements planned so far, in area order. */
export function plannedFacts(ctx: PipelineContext): OutlineFact[] {
  return OUTLINE_AREAS.flatMap((a) => outlineAnswer(ctx, a)?.facts ?? []);
}

const factTexts = (facts: readonly OutlineFact[], prefix = "/facts") =>
  facts.map((f, i) => ({ path: `${prefix}/${String(i)}/claim`, text: f.claim }));

const finding = (
  code: string,
  message: string,
  path?: string,
  gate: "G7" | "schema" = "G7",
): Finding => ({
  gate,
  severity: "error",
  code,
  message: message.slice(0, 2000),
  ...(path === undefined ? {} : { path }),
});

/** The checks of an area's plan: valid homes, unique ids, caps, one short sentence, no repeats. */
export function outlineCheck(
  outline: Outline,
  homes: readonly OutlineHome[],
  earlier: readonly OutlineFact[],
  style: GuideStyle | undefined,
) {
  const byKey = new Map(homes.map((h) => [h.key, h]));
  return (answer: OutlineAnswer): Finding[] => {
    const out: Finding[] = [];
    const ids = new Set(earlier.map((f) => f.id));
    answer.facts.forEach((f, i) => {
      const path = `/facts/${String(i)}`;
      if (!byKey.has(f.home)) {
        out.push(
          finding(
            "outline_home",
            `${f.home} is not a part of this area. Use one of: ${homes.map((h) => h.key).join(", ")}.`,
            `${path}/home`,
            "schema",
          ),
        );
      }
      if (ids.has(f.id)) {
        out.push(
          finding(
            "outline_duplicate_id",
            `The id ${f.id} is already used.`,
            `${path}/id`,
            "schema",
          ),
        );
      }
      ids.add(f.id);
      const text = plainText(f.claim, true);
      if (SENTENCE_END.test(text) || wordCount(text) > outline.maxClaimWords) {
        out.push(
          finding(
            "outline_claim_long",
            `A statement is one sentence of at most ${String(outline.maxClaimWords)} words; split or shorten "${text}".`,
            `${path}/claim`,
          ),
        );
      }
    });
    for (const h of homes) {
      const count = answer.facts.filter((f) => f.home === h.key).length;
      const max = outline.maxFacts[h.kind];
      if (count > max) {
        out.push(
          finding(
            "outline_too_many",
            `${h.key} gets ${String(count)} statements; keep the ${String(max)} that change most what the player does.`,
            "/facts",
          ),
        );
      }
      if (h.kind === "section" && count < outline.minFactsPerSection) {
        out.push(
          finding(
            "outline_too_few",
            `${h.key} needs at least ${String(outline.minFactsPerSection)} statements.`,
            "/facts",
          ),
        );
      }
    }
    const planned: EarlierTexts[] = [
      { label: "a statement planned in another area", texts: factTexts(earlier, "/planned") },
    ];
    return [...out, ...repeatedStatements(style, factTexts(answer.facts), planned)];
  };
}

export interface OutlineInputs {
  chosen: ArchetypeCandidate;
  /** The plans the guide describes, as JSON for the context. */
  plans: Record<string, JsonValue>;
  /** The parts of this area (see `outlineHomes` in s9-outline-step.ts). */
  homes: readonly OutlineHome[];
}

const json = (v: unknown): JsonValue => JSON.parse(JSON.stringify(v)) as JsonValue;

/** The content plan of one area (Claude). */
export function outlineTask(
  ctx: PipelineContext,
  config: StageConfig,
  outline: Outline,
  area: OutlineArea,
  inputs: OutlineInputs,
): AnyTaskSpec {
  const homes = inputs.homes;
  const earlier = OUTLINE_AREAS.slice(0, OUTLINE_AREAS.indexOf(area)).flatMap(
    (a) => outlineAnswer(ctx, a)?.facts ?? [],
  );
  const check = outlineCheck(outline, homes, earlier, config.s9?.style);
  const research = allFindings(ctx);
  return defineTask<OutlineAnswer>({
    key: outlineKey(area),
    type: outlineKey(area),
    promptVersion: config.promptVersion,
    instructions: `${S9_OUTLINE} Area: ${S9_OUTLINE_FOCUS[area]}`,
    context: {
      request: requestContext(ctx),
      chosen: json(inputs.chosen),
      ...inputs.plans,
      ...(research.length === 0
        ? {}
        : {
            research: research.map((f) => ({ id: f.id, topic: f.topic, claim: json(f.claim) })),
          }),
      ...(config.s9?.pressure === undefined
        ? {}
        : { pressure: pressureContext(ctx.result(S9_PRESSURE_KEY)) }),
      ...(config.s5?.supportCheck === undefined
        ? {}
        : { supports: supportsContext(ctx.result(S9_SUPPORTS_KEY)) }),
      homes: homes.map((h) => ({
        key: h.key,
        part: h.label,
        maxStatements: outline.maxFacts[h.kind],
      })),
      planned: earlier.map((f) => ({ home: f.home, claim: json(f.claim) })),
      maxClaimWords: outline.maxClaimWords,
    },
    schema: OutlineAnswer,
    check: (answer) => Promise.resolve(check(answer)),
    allowedTools: ["catalog_search", "catalog_get", "calc_evaluate"],
    entities: (a): { path: string; ref: EntityRef }[] =>
      a.facts.flatMap((f, i) =>
        f.claim.flatMap((seg, j) =>
          seg.type === "entity"
            ? [{ path: `/facts/${String(i)}/claim/${String(j)}/ref`, ref: seg.ref }]
            : [],
        ),
      ),
    richText: (a) => factTexts(a.facts),
  });
}

/** What a writing task sees of the content plan: its own statements and those other parts own. */
export function outlineContext(ctx: PipelineContext, key: string): JsonValue | undefined {
  const facts = plannedFacts(ctx);
  if (facts.length === 0) return undefined;
  return {
    yours: facts.filter((f) => f.home === key).map((f) => json(f.claim)),
    elsewhere: facts
      .filter((f) => f.home !== key)
      .map((f) => ({ home: f.home, claim: json(f.claim) })),
  };
}

/** The instruction a writing task gets when a content plan exists. */
export const OUTLINE_WRITING =
  "The context field outline is the content plan of the guide. Make each statement under outline.yours, in your own words and in the order that reads best. Where this part needs more entries than the plan gives, add only what is new and specific to this part. Never restate a statement under outline.elsewhere: another part of the guide owns it.";

/** The statements other parts own, for the redundancy check of a writing task. */
export function outlineElsewhere(ctx: PipelineContext, key: string): EarlierTexts[] {
  const others = plannedFacts(ctx).filter((f) => f.home !== key);
  return others.length === 0
    ? []
    : [{ label: "a statement another part of the guide owns", texts: factTexts(others) }];
}

/**
 * A writing task names every entity of the statements the content plan gives it, in its text or in
 * its structured fields (`entities` as `walkSection` lists them: stat priorities, tree note
 * subjects, gem changes).
 */
export function outlineFindings(
  ctx: PipelineContext,
  key: string,
  entities: readonly { ref: EntityRef }[],
): Finding[] {
  const named = new Set(entities.map((e) => `${e.ref.kind}:${e.ref.id}`));
  const missing = plannedFacts(ctx)
    .filter((f) => f.home === key)
    .filter((f) =>
      f.claim.some((s) => s.type === "entity" && !named.has(`${s.ref.kind}:${s.ref.id}`)),
    );
  return missing.length === 0
    ? []
    : [
        finding(
          "outline_uncovered",
          `Make every statement of your content plan (outline.yours). Missing: ${missing
            .map((f) => `"${plainText(f.claim)}"`)
            .join(" | ")}`,
        ),
      ];
}
