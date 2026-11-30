import { z } from "zod";
import { CalcProfileId, DataReleaseId, PobVersion } from "../common/version.js";
import { CalcResult } from "./result.js";

/** Longest Path of Building code the import reads (the code is compressed text). */
export const POB_IMPORT_MAX_CODE_CHARS = 1_000_000;

/** Body of POST /api/pob/import: a build as Path of Building code, pasted by the player. */
export const PobImportRequest = z.object({
  code: z.string().trim().min(1).max(POB_IMPORT_MAX_CODE_CHARS),
});
export type PobImportRequest = z.infer<typeof PobImportRequest>;

/** The calculation of the imported build for one calc profile, or why there is none. */
export const PobImportProfile = z.object({
  profile: CalcProfileId,
  outcome: z.discriminatedUnion("status", [
    z.object({ status: z.literal("ok"), result: CalcResult }),
    z.object({
      status: z.literal("failed"),
      error: z.object({ code: z.string().min(1), message: z.string().min(1) }),
    }),
  ]),
});
export type PobImportProfile = z.infer<typeof PobImportProfile>;

/**
 * The answer of POST /api/pob/import (contracts 0.50.0, F-06): the build as Path of Building
 * loaded it, calculated for each of the app's calc profiles. Every number is Path of Building's
 * (`CalcResult` names its version and profile); a profile PoB could not calculate stays in the
 * list as a failure, never as zeros. A code PoB cannot load at all is an error, not a view.
 */
export const PobImportView = z.object({
  pobVersion: PobVersion,
  /** The game data the engine runs with; the build is calculated against it, whatever it was made with. */
  dataReleaseId: DataReleaseId,
  /** Notices PoB gave while loading the build (unknown items, removed passives …). */
  loadWarnings: z.array(z.string()),
  profiles: z.array(PobImportProfile).min(1),
});
export type PobImportView = z.infer<typeof PobImportView>;
