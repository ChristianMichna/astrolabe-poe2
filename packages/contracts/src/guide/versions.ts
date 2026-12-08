import { z } from "zod";
import { IsoDateTime } from "../common/version.js";

/**
 * Versions of a guide that one of this installation's runs made (server: GET
 * /api/guides/:guideId/versions, POST /api/guides/:guideId/versions/restore). A comment that
 * Claude works off makes a new revision; the revision it replaces is kept so the player can read it
 * (`GET /api/guides/:guideId/view?revision=n`) and, when the run's results of that time were kept,
 * put it back. Putting a revision back is itself a new revision: nothing is ever lost.
 */
export const GuideVersion = z.object({
  /** Same number as `GuideDocument.metadata.revision` of that version; 0 is the first guide. */
  revision: z.int().nonnegative(),
  /** The version the guide shows now. */
  current: z.boolean(),
  /** When Path of Building measured and Claude wrote that version (`metadata.generatedAt`). */
  createdAt: IsoDateTime.optional(),
  /** What replaced it: the comment (section and text) or the restore that made the next version. */
  replacedBy: z.string().min(1).optional(),
  /** Whether the results of that version were kept, so it can be put back. */
  restorable: z.boolean(),
});
export type GuideVersion = z.infer<typeof GuideVersion>;

/** Server: GET /api/guides/:guideId/versions. Newest first; a guide from a file has none. */
export const GuideVersionsView = z.object({
  guideId: z.string().min(1),
  versions: z.array(GuideVersion),
  /**
   * Set while a comment is still open (Claude has not finished it): a version can be put back
   * anyway, which drops the comment; changes by hand wait until it is done. Absent otherwise.
   */
  restoreBlocked: z.string().min(1).optional(),
  /**
   * The guide as the file or example of this app has it, for a guide that came from a file and has
   * a run of its own: it can be put back at any time (POST .../versions/original), whatever the
   * versions are. Absent for a guide Claude made here or one nobody changed yet.
   */
  original: z
    .object({
      /** When that copy was built (`metadata.generatedAt`). */
      generatedAt: IsoDateTime.optional(),
      /** False when the guide shown now already is that copy (nothing to put back). */
      differs: z.boolean(),
    })
    .optional(),
});
export type GuideVersionsView = z.infer<typeof GuideVersionsView>;

/** Request body of POST /api/guides/:guideId/versions/restore. */
export const GuideRestoreRequest = z.object({ revision: z.int().nonnegative() });
export type GuideRestoreRequest = z.infer<typeof GuideRestoreRequest>;
