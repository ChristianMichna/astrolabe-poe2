import { z } from "zod";
import {
  DataReleaseId,
  GameVersion,
  IsoDateTime,
  PobVersion,
  parseDataReleaseId,
} from "../common/version.js";

/** Version of the notice file below; bump with a migration in every reader. */
export const GAME_PATCH_NOTICE_SCHEMA_VERSION = 1;

/**
 * How far the published data releases are behind the game patch the update server announces:
 * - `covered`: a data release for the announced patch is published.
 * - `awaiting-pob`: no data release for the patch, and Path of Building has no release newer than
 *   the pinned one. Numbers stay on the old patch until PoB catches up (catalog-only otherwise).
 * - `awaiting-data-release`: no data release for the patch yet, but a newer PoB release is out;
 *   the PoB bump and the data release are being prepared.
 */
export const GamePatchNoticeState = z.enum(["covered", "awaiting-pob", "awaiting-data-release"]);
export type GamePatchNoticeState = z.infer<typeof GamePatchNoticeState>;

/**
 * What the hourly patch watcher (CI) publishes about the newest game patch, so that the app can
 * tell the player that a patch is out before a data release for it exists. The app never asks
 * the game's servers itself (no interaction with the game on the player's machine).
 *
 * Contains versions and ids only, no game numbers. Published as a release asset of this
 * repository (tag and file name in config/data-pipeline/watch.json and config/desktop).
 */
export const GamePatchNotice = z
  .object({
    schemaVersion: z.literal(GAME_PATCH_NOTICE_SCHEMA_VERSION),
    /** When the watcher last compared; a reader decides how old a notice may be. */
    checkedAt: IsoDateTime,
    /** Game version the update server announced at `checkedAt`. */
    gamePatch: GameVersion,
    state: GamePatchNoticeState,
    /** Newest published data release for `gamePatch`; present exactly when `state` is `covered`. */
    dataReleaseForPatch: DataReleaseId.optional(),
    /** Newest published data release of any game version; absent when none is published. */
    latestDataRelease: DataReleaseId.optional(),
    /** Latest Path of Building PoE2 release the watcher saw upstream. */
    latestPobRelease: PobVersion,
  })
  .strict()
  .superRefine((notice, ctx) => {
    const covered = notice.state === "covered";
    if (covered !== (notice.dataReleaseForPatch !== undefined)) {
      ctx.addIssue({
        code: "custom",
        path: ["dataReleaseForPatch"],
        message: covered
          ? "a covered patch names its data release"
          : "only a covered patch has a data release",
      });
    }
    if (
      notice.dataReleaseForPatch !== undefined &&
      parseDataReleaseId(notice.dataReleaseForPatch).gameVersion !== notice.gamePatch
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["dataReleaseForPatch"],
        message: "the data release is for another game version than gamePatch",
      });
    }
    if (notice.dataReleaseForPatch !== undefined && notice.latestDataRelease === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["latestDataRelease"],
        message: "latestDataRelease is missing although a data release for the patch is published",
      });
    }
  });
export type GamePatchNotice = z.infer<typeof GamePatchNotice>;
