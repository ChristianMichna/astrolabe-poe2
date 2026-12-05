import { z } from "zod";
import { IsoDateTime } from "../common/version.js";

/**
 * Section comments: the player marks a part of a finished guide and says what should change;
 * Claude then redoes exactly that part through the forge loop (`UserIntervention` kind
 * "comment"), every submission is checked again (G1, numbers only from the engine, rubric) and
 * the guide becomes a new revision.
 */

/**
 * Key of one task result the guide is made of: a written section ("S9.mechanics", "S9.stage-act-1")
 * a crafting strategy ("S8.craft-<tier>-<slot>"), which the simulator measures again, or a build
 * choice (the gem setup "S5.gems", the stage notes "S6.notes", the gear of a tier "S7.gear-<tier>", the passive tree "S5.steer"),
 * which Claude plans again and everything built on it is calculated again. Keys are
 * the pipeline's own; the list of keys a guide can be commented on comes from the server
 * (`GuideCommentsView.sections`); the app finds a part by the key helpers below, which a server
 * test holds equal to the pipeline's keys.
 */
export const GuideSectionKey = z
  .string()
  .min(3)
  .max(120)
  .regex(
    /^(?:S9\.|S8\.craft-|S7\.gear-)[a-z0-9][a-z0-9.-]*$|^S6\.notes$|^S5\.(?:gems|steer)$/,
    "expected a guide section key like S9.mechanics, S8.craft-tier-slot, S7.gear-tier, S6.notes, S5.gems or S5.steer",
  );
export type GuideSectionKey = z.infer<typeof GuideSectionKey>;

/** Longest comment text; the text goes to Claude as an instruction for one section. */
export const GUIDE_COMMENT_MAX_LENGTH = 2000;

/**
 * The exact element of the guide a comment is pinned to (contracts 0.68.0): a line of text, a gear
 * slot, a gem, a modifier, a passive. `id` is how the app finds the element again (stable for the
 * same text in the same section), `label` names it for people and for Claude ("Gem: Spark"), and
 * `excerpt` is the text the element showed when the player commented, so Claude knows what was meant
 * even after the guide changed. A comment without an anchor is about the whole section.
 */
export const GuideCommentAnchor = z.object({
  id: z.string().min(1).max(240),
  label: z.string().min(1).max(160),
  excerpt: z.string().max(400).optional(),
});
export type GuideCommentAnchor = z.infer<typeof GuideCommentAnchor>;

/** Request body of POST /api/guides/:guideId/comments. */
export const GuideCommentRequest = z.object({
  section: GuideSectionKey,
  text: z.string().trim().min(1).max(GUIDE_COMMENT_MAX_LENGTH),
  anchor: GuideCommentAnchor.optional(),
});
export type GuideCommentRequest = z.infer<typeof GuideCommentRequest>;

/**
 * Where a comment stands, derived from the run (not stored twice):
 * `queued` waits for Claude to pick it up, `working` is the open task of the section,
 * `applied` means the section was rewritten and checked after the comment, `failed` means the run
 * stopped (see the run) before the section was done. `note` is a comment on a guide that came from
 * a file (an example or an import): it stays on this computer for the player and no run works it off.
 * `reverted` means the player put an earlier version of the guide back after the comment was made.
 */
export const GuideCommentStatus = z.enum([
  "queued",
  "working",
  "applied",
  "failed",
  "note",
  "reverted",
]);
export type GuideCommentStatus = z.infer<typeof GuideCommentStatus>;

export const GuideComment = z.object({
  commentId: z.string().min(1).max(64),
  section: GuideSectionKey,
  text: z.string().min(1).max(GUIDE_COMMENT_MAX_LENGTH),
  /** The element the comment is pinned to; absent for a comment on the whole section. */
  anchor: GuideCommentAnchor.optional(),
  createdAt: IsoDateTime,
  status: GuideCommentStatus,
});
export type GuideComment = z.infer<typeof GuideComment>;

/** A part of the guide that can be commented on. */
export const GuideSectionInfo = z.object({
  key: GuideSectionKey,
  /** Name for the comment button and list, in the app's language. */
  label: z.string().min(1),
  /**
   * What a comment on the part sets off: `rewrite` Claude writes the text again; `remeasure` Claude
   * plans the part again and the engine measures it again (crafting: simulator and prices);
   * `rebuild` Claude chooses again and everything built on the choice (later stages, gear,
   * crafting, texts, costs) is calculated and written again with Path of Building.
   */
  effect: z.enum(["rewrite", "remeasure", "rebuild"]).default("rewrite"),
});
export type GuideSectionInfo = z.infer<typeof GuideSectionInfo>;

/** Server: GET /api/guides/:guideId/comments and the answer of the POST. */
export const GuideCommentsView = z.object({
  guideId: z.string().min(1),
  /**
   * The run that made the guide; comments are worked off in it. Absent for a guide from a file
   * (example or import): its comments are local notes (`status` "note"), no run rewrites the
   * guide, and `reason` says so.
   */
  runId: z.uuid().optional(),
  reason: z.string().min(1).optional(),
  sections: z.array(GuideSectionInfo),
  comments: z.array(GuideComment),
  /**
   * Earlier published versions of the guide, oldest first: the guide view of revision `n` is
   * GET /api/guides/:guideId/view?revision=n, so the app can show what a comment changed.
   */
  revisions: z.int().nonnegative().default(0),
});
export type GuideCommentsView = z.infer<typeof GuideCommentsView>;

/**
 * Lower case, digits and dashes: how the pipeline turns an id (stage, tier, slot, plan) into a
 * part of a result key. A test in apps/server holds this equal to the pipeline's own keys.
 */
export function sectionSlug(id: string): string {
  return id
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

/** Key of the text written for a progression stage. */
export const stageSectionKey = (stageKey: string): string => `S9.stage-${sectionSlug(stageKey)}`;

/** Key of the text written for a gear slot of a budget tier. */
export const slotSectionKey = (tier: string, slot: string): string =>
  `S9.slot-${sectionSlug(tier)}-${sectionSlug(slot)}`;

/** Key of the text written for a crafting plan (`CraftingPlan.key`). */
export const craftTextSectionKey = (planKey: string): string => `S9.craft-${sectionSlug(planKey)}`;

/** Key of the gear choice of a budget tier (`BudgetTierId`). */
export const gearTierSectionKey = (tier: string): string => `S7.gear-${tier}`;
