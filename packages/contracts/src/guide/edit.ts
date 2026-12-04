import { z } from "zod";
import { GemId, UniqueItemId } from "../common/ids.js";
import { CalcProfileId, PobVersion } from "../common/version.js";
import { BudgetTierId } from "../build/request.js";

/**
 * Editing a guide by hand (contracts 0.65.0; server: POST /api/guides/:guideId/edits). The player
 * swaps a gem of a progression stage or the item of a gear slot; Path of Building calculates the
 * changed build again, and the guide with the new numbers is saved as a new revision. No Claude run
 * is involved, so the texts are not rewritten: the answer says which parts of the guide the change
 * leaves as they were. The revision it replaces stays in the version list.
 */

/** Most changes in one request: every change is calculated again, so the answer stays quick. */
export const GUIDE_EDIT_MAX = 12;

export const GuideEdit = z.discriminatedUnion("kind", [
  /** Another gem in a skill setup of a stage: the skill gem itself, or one of its supports. */
  z.object({
    kind: z.literal("gem"),
    stageKey: z.string().min(1),
    /** `SkillSetup.key` of the setup. */
    skillKey: z.string().min(1),
    /** Index into the setup's supports; absent = the skill gem itself. */
    supportIndex: z.int().nonnegative().optional(),
    gemId: GemId,
  }),
  /** Another unique item in a slot of a gear tier. */
  z.object({
    kind: z.literal("item"),
    budgetTier: BudgetTierId,
    slot: z.string().min(1),
    uniqueId: UniqueItemId,
    variantId: z.string().min(1).optional(),
  }),
]);
export type GuideEdit = z.infer<typeof GuideEdit>;

export const GuideEditRequest = z.object({
  /** The revision the player was looking at; another one is refused so no change is lost. */
  expectedRevision: z.int().nonnegative(),
  edits: z.array(GuideEdit).min(1).max(GUIDE_EDIT_MAX),
});
export type GuideEditRequest = z.infer<typeof GuideEditRequest>;

/** One build that Path of Building calculated again: the stats before and after, as PoB gave them. */
export const GuideEditMeasure = z.object({
  /** What was measured, e.g. the stage's label or "Gear: <tier>". */
  subject: z.string().min(1),
  calcProfile: CalcProfileId,
  pobVersion: PobVersion,
  /** Absent when the earlier calculation is no longer stored. */
  before: z.record(z.string().min(1), z.number()).optional(),
  after: z.record(z.string().min(1), z.number()),
});
export type GuideEditMeasure = z.infer<typeof GuideEditMeasure>;

/** Server: the answer of POST /api/guides/:guideId/edits. */
export const GuideEditView = z.object({
  guideId: z.string().min(1),
  /** The new revision (`GuideMetadata.revision`). */
  revision: z.int().positive(),
  /** What was changed, one line per edit. */
  applied: z.array(z.string().min(1)).min(1),
  measured: z.array(GuideEditMeasure),
  /** What the change leaves as it was (texts, upgrade ranking, validation), never left out silently. */
  notes: z.array(z.string().min(1)),
});
export type GuideEditView = z.infer<typeof GuideEditView>;
