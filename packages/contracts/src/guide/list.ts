import { z } from "zod";
import { DataReleaseId, IsoDateTime } from "../common/version.js";

/**
 * One stored guide in the app's list (server: GET /api/guides). The names come from the
 * catalog the server runs with; they are absent when that catalog does not know the id
 * (typically a guide of an older release, `current: false`), never replaced by the id.
 */
export const GuideListItem = z.object({
  guideId: z.string().min(1),
  dataReleaseId: DataReleaseId,
  generatedAt: IsoDateTime,
  ascendancyId: z.string().min(1),
  ascendancyName: z.string().min(1).optional(),
  mainSkillId: z.string().min(1),
  mainSkillName: z.string().min(1).optional(),
  /** Built with the data release the server runs with. */
  current: z.boolean(),
  /**
   * Where the guide comes from: `run` was made by a run on this installation, `imported` came
   * from a guide file (also the examples shipped with the app); its numbers are another
   * installation's measurements.
   */
  origin: z.enum(["run", "imported"]),
  /**
   * Game mode of the guide's request. Together with ascendancy and main skill it is the build's
   * identity: the server lists one guide per identity (see `GuideListView`).
   */
  mode: z.object({ hardcore: z.boolean(), ssf: z.boolean() }),
});
export type GuideListItem = z.infer<typeof GuideListItem>;

/** A stored guide that could not be read; the list says so instead of leaving it out. */
export const GuideListError = z.object({
  guideId: z.string().min(1),
  error: z.string().min(1),
});
export type GuideListError = z.infer<typeof GuideListError>;

/**
 * Why the list does not show a stored guide in its main part. Nothing is deleted: the guide stays
 * stored, can be opened and exported, and is listed under `archived`.
 *
 * - `superseded`: a newer guide of the same build (ascendancy, main skill and mode) exists that is
 *   at least as current; `supersededBy` names it.
 * - `older-data`: built with an older game data release than the app runs with, and no guide of the
 *   same build on the current release exists.
 */
export const GuideArchiveReason = z.enum(["superseded", "older-data"]);
export type GuideArchiveReason = z.infer<typeof GuideArchiveReason>;

/** A stored guide the list keeps out of its main part (contracts 0.38.0). */
export const ArchivedGuide = GuideListItem.extend({
  reason: GuideArchiveReason,
  /** The guide of the same build that replaces this one; always set for `superseded`. */
  supersededBy: z.string().min(1).optional(),
}).refine((g) => g.reason !== "superseded" || g.supersededBy !== undefined, {
  message: "a superseded guide names the guide that replaces it",
  path: ["supersededBy"],
});
export type ArchivedGuide = z.infer<typeof ArchivedGuide>;

/**
 * GET /api/guides. `guides` holds one guide per build: the newest one built with the game data the
 * server runs with, newest first, followed by the stored guides the server could not read (an
 * unreadable guide is never hidden). Every other stored guide is in `archived` (newest first),
 * so the list shows no duplicates and no outdated guide in the main part, and still loses none.
 */
export const GuideListView = z.object({
  guides: z.array(z.union([GuideListItem, GuideListError])),
  /** Absent in answers of servers before 0.38.0; reads as an empty list. */
  archived: z.array(ArchivedGuide).default([]),
});
export type GuideListView = z.infer<typeof GuideListView>;
