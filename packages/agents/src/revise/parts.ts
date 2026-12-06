import type { z } from "zod";
import {
  CraftingGuide,
  SlotGuide,
  StageGuide,
  type CraftingPlan,
  type GearPlan,
  type ProgressionPlan,
} from "@astrolabe/contracts/build";
import type { JsonValue } from "@astrolabe/contracts/common";
import type { PublishedGuide } from "@astrolabe/contracts/guide";
import {
  TierDescription,
  craftDetailKey,
  slotDetailKey,
  stageDetailKey,
  tierDetailKey,
} from "../stages/s9-detail.js";
import { S9_SECTIONS, type S9Section, sectionKey, sectionSchemas } from "../stages/s9-guide.js";

/*
 * The prose parts of a finished guide that Claude can write again on a player's comment, whatever
 * run made the guide (or none: an example or an imported file). A part is named by the same key the
 * pipeline gave it when it wrote it (`S9.summary`, `S9.stage-act-1` …), so comments, statuses and
 * versions work the same for every guide. Plans, measurements and choices are never part of a part:
 * only the words around them.
 */

export type PartKind = "section" | "stage" | "tier" | "slot" | "craft";

export interface RevisablePart {
  readonly key: string;
  readonly kind: PartKind;
  /** Short name for lists and the revision note (English: the app's language). */
  readonly label: string;
  /** Answer schema of the task that writes the part. */
  readonly schema: z.ZodType<unknown>;
  /** The part as the guide shows it now, in the shape of `schema`. */
  readonly current: JsonValue;
  /** The guide with this part replaced by a new answer (already parsed with `schema`). */
  apply(guide: PublishedGuide, value: unknown): PublishedGuide;
}

const json = (v: unknown): JsonValue => JSON.parse(JSON.stringify(v)) as JsonValue;

const SECTION_LABELS: Record<S9Section, string> = {
  summary: "Summary",
  mechanics: "How it works",
  playstyle: "Playstyle",
  atlas: "Endgame",
  variants: "Variants",
  faq: "Troubleshooting",
};

function sectionPart(guide: PublishedGuide, section: S9Section): RevisablePart {
  const schema = sectionSchemas[section];
  const current = (() => {
    switch (section) {
      case "summary":
        return schema.parse(guide.summary);
      case "variants":
        return { variants: guide.variants };
      case "faq":
        return { faq: guide.faq };
      default:
        return schema.parse(guide[section]);
    }
  })();
  return {
    key: sectionKey(section),
    kind: "section",
    label: SECTION_LABELS[section],
    schema,
    current: json(current),
    apply: (g, value) => {
      switch (section) {
        case "summary": {
          // Class, ascendancy, skill and budget range come from the plans, never from the writer.
          const { classId, ascendancyId, mainSkillId, budgetRange } = g.summary;
          return {
            ...g,
            summary: {
              ...(value as Omit<typeof g.summary, "classId">),
              classId,
              ascendancyId,
              mainSkillId,
              budgetRange,
            },
          };
        }
        case "variants":
          return { ...g, variants: (value as { variants: typeof g.variants }).variants };
        case "faq":
          return { ...g, faq: (value as { faq: typeof g.faq }).faq };
        default:
          return { ...g, [section]: value } as PublishedGuide;
      }
    },
  };
}

function stageParts(progression: ProgressionPlan): RevisablePart[] {
  return progression.stages.flatMap((stage) => {
    if (stage.guide === undefined) return [];
    const key = stageDetailKey(stage.key);
    const part: RevisablePart = {
      key,
      kind: "stage",
      label: `Stage: ${stage.label}`,
      schema: StageGuide,
      // The stage's own lists travel with its prose, as the writing task has them.
      current: json({
        ...stage.guide,
        tasks: stage.tasks,
        dangers: stage.dangers,
        rationale: stage.rationale,
      }),
      apply: (g, value) => {
        const { tasks, dangers, rationale, ...guide } = value as z.infer<typeof StageGuide>;
        return {
          ...g,
          progression: {
            ...g.progression,
            stages: g.progression.stages.map((s) =>
              s.key === stage.key
                ? {
                    ...s,
                    tasks: tasks ?? s.tasks,
                    dangers: dangers ?? s.dangers,
                    rationale: rationale ?? s.rationale,
                    guide,
                  }
                : s,
            ),
          },
        };
      },
    };
    return [part];
  });
}

function gearParts(gear: GearPlan): RevisablePart[] {
  return gear.tiers.flatMap((tier) => {
    const tierKey = tierDetailKey(tier.budgetTier);
    const out: RevisablePart[] = [];
    if (tier.description !== undefined) {
      out.push({
        key: tierKey,
        kind: "tier",
        label: `Gear tier: ${tier.budgetTier}`,
        schema: TierDescription,
        current: json({ description: tier.description }),
        apply: (g, value) => ({
          ...g,
          gear: {
            ...g.gear,
            tiers: g.gear.tiers.map((t) =>
              t.budgetTier === tier.budgetTier
                ? { ...t, description: (value as z.infer<typeof TierDescription>).description }
                : t,
            ),
          },
        }),
      });
    }
    for (const slot of tier.slots) {
      if (slot.guide === undefined) continue;
      out.push({
        key: slotDetailKey(tier.budgetTier, slot.slot),
        kind: "slot",
        label: `Gear slot: ${slot.slot} (${tier.budgetTier})`,
        schema: SlotGuide,
        current: json(slot.guide),
        apply: (g, value) => ({
          ...g,
          gear: {
            ...g.gear,
            tiers: g.gear.tiers.map((t) =>
              t.budgetTier === tier.budgetTier
                ? {
                    ...t,
                    slots: t.slots.map((s) =>
                      s.slot === slot.slot
                        ? { ...s, guide: value as z.infer<typeof SlotGuide> }
                        : s,
                    ),
                  }
                : t,
            ),
          },
        }),
      });
    }
    return out;
  });
}

function craftParts(crafting: readonly CraftingPlan[]): RevisablePart[] {
  return crafting.flatMap((plan) => {
    if (plan.guide === undefined) return [];
    return [
      {
        key: craftDetailKey(plan.key),
        kind: "craft" as const,
        label: `Crafting plan: ${plan.slot}`,
        schema: CraftingGuide,
        current: json(plan.guide),
        apply: (g: PublishedGuide, value: unknown): PublishedGuide => ({
          ...g,
          crafting: g.crafting.map((c) =>
            c.key === plan.key ? { ...c, guide: value as z.infer<typeof CraftingGuide> } : c,
          ),
        }),
      },
    ];
  });
}

/**
 * Every part of the guide Claude can write again, in the order of the guide. Parts the guide has no
 * prose for (a guide written before the detail pass) are not listed: there is nothing to revise.
 */
export function revisableParts(guide: PublishedGuide): RevisablePart[] {
  return [
    ...S9_SECTIONS.map((s) => sectionPart(guide, s)),
    ...stageParts(guide.progression),
    ...gearParts(guide.gear),
    ...craftParts(guide.crafting),
  ];
}

export function revisablePart(guide: PublishedGuide, key: string): RevisablePart | undefined {
  return revisableParts(guide).find((p) => p.key === key);
}
