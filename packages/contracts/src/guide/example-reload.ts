import { z } from "zod";
import { IsoDateTime } from "../common/version.js";

/**
 * Reloading the example guides (server: POST /api/guides/examples/reload): puts the guide files
 * that ship with Astrolabe back as they are, e.g. after the player removed or confused something.
 * `installed` reads the folder of the installation (no network); `github` fetches the newest files
 * of the project's repository, only when the player asks for it.
 */
export const ExampleGuidesSource = z.enum(["installed", "github"]);
export type ExampleGuidesSource = z.infer<typeof ExampleGuidesSource>;

export const ExampleGuidesReloadRequest = z.object({
  source: ExampleGuidesSource,
  /** Also delete the player's local notes on the reloaded guides; default: keep them. */
  clearNotes: z.boolean().default(false),
});
export type ExampleGuidesReloadRequest = z.infer<typeof ExampleGuidesReloadRequest>;

export const ExampleGuidesReloadView = z.object({
  source: ExampleGuidesSource,
  /** Guides stored again because the file differed from the stored copy (or the copy was missing). */
  replaced: z.int().nonnegative(),
  /** Guides whose stored copy already equals the file. */
  unchanged: z.int().nonnegative(),
  /** Local notes deleted with `clearNotes`. */
  notesCleared: z.int().nonnegative(),
  /** Files that could not be loaded, each with the reason; never counted as replaced. */
  failed: z.array(z.object({ file: z.string().min(1), message: z.string().min(1) })),
  reloadedAt: IsoDateTime,
});
export type ExampleGuidesReloadView = z.infer<typeof ExampleGuidesReloadView>;
