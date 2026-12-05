import { z } from "zod";
import { ALTERNATIVES_LOOKUP_MAX_RESULTS, AlternativeRef } from "../alternatives/alternatives.js";
import { ClassificationId } from "../common/ids.js";
import { DataReleaseId } from "../common/version.js";
import { GuideEntityCard } from "./view.js";

/*
 * The alternatives page of the app (F-27, product owner 5.12.2026): a player picks a unique, a gem
 * or a base and sees the catalog entities that can take its place, each with its card and what it
 * shares with the picked one. Same data as the planner's alternatives_lookup, made readable: the
 * evidence is the candidate's own text lines, tags and properties, never stat ids or internal
 * mechanics keys. A match is a candidate, not a verdict; nothing here carries a game number.
 */

/** Matches one page of GET /api/alternatives/:kind/:id returns when the query names no limit. */
export const ALTERNATIVES_BROWSE_DEFAULT_LIMIT = 12;
/** Most text lines, tags or properties one match lists as shared. */
export const ALTERNATIVES_BROWSE_MAX_SHARED = 8;

/** Path of GET /api/alternatives/:kind/:id. */
export const AlternativesBrowseParams = AlternativeRef;
export type AlternativesBrowseParams = z.infer<typeof AlternativesBrowseParams>;

/** Query of GET /api/alternatives/:kind/:id (query strings, so numbers are coerced). */
export const AlternativesBrowseQuery = z.object({
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(ALTERNATIVES_LOOKUP_MAX_RESULTS)
    .default(ALTERNATIVES_BROWSE_DEFAULT_LIMIT),
  offset: z.coerce.number().int().min(0).default(0),
});
export type AlternativesBrowseQuery = z.infer<typeof AlternativesBrowseQuery>;

const shared = <T extends z.ZodType>(item: T) =>
  z.array(item).max(ALTERNATIVES_BROWSE_MAX_SHARED).default([]);

/** One alternative: its card and the evidence, in words the player can read. */
export const AlternativesBrowseMatch = z.object({
  ref: AlternativeRef,
  name: z.string().min(1),
  /** 0..1, higher is closer; the list is already ordered by it. Not a game number. */
  score: z.number().min(0).max(1),
  card: GuideEntityCard,
  /** A unique on the same base item as the picked one. */
  sameBase: z.boolean(),
  /**
   * The candidate's own text lines (modifiers of a unique, stat lines of a gem) that carry a stat
   * the picked entity has too. Empty when the match rests on something else.
   */
  sharedLines: shared(z.string().min(1)),
  /** Tags both carry, as the release names them (rarest first). */
  sharedTags: shared(ClassificationId),
  /** Base properties both have (defences, weapon values), as the release names them. */
  sharedProperties: shared(z.string().min(1)),
  /** How many mechanics of the release's index both have (the keys are internal, so no names). */
  sharedMechanics: z.int().nonnegative().default(0),
  /** Required level of the candidate minus that of the picked one, when both are known. */
  levelGap: z.int().optional(),
});
export type AlternativesBrowseMatch = z.infer<typeof AlternativesBrowseMatch>;

/** The answer of GET /api/alternatives/:kind/:id (contracts 0.67.0). */
export const AlternativesBrowseEntry = z.object({
  dataReleaseId: DataReleaseId,
  subject: z.object({ ref: AlternativeRef, name: z.string().min(1), card: GuideEntityCard }),
  /** Whether the release's mechanics index fed the matches (see AlternativesLookupOutput). */
  mechanics: z.enum(["used", "unavailable"]),
  matches: z.array(AlternativesBrowseMatch),
  /** Cards the subject and match cards point at, keyed `<kind>:<id>` like `GuideView.entities`. */
  linked: z.record(z.string().min(1), GuideEntityCard).default({}),
  /** Offset of the next page; absent when this page has the last match. */
  nextOffset: z.int().positive().optional(),
});
export type AlternativesBrowseEntry = z.infer<typeof AlternativesBrowseEntry>;
