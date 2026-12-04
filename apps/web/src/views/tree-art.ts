import type { PassiveTreeData } from "@astrolabe/contracts/guide";
import type { TreeIconSheet } from "@astrolabe/ui";
import {
  loadPassiveTree,
  loadTreeBackdrop,
  loadTreeIconSheet,
  type LoadedTreeBackdrop,
} from "../api/guides";

/* The passive tree of the server's data release with its pictures (guide tree, tree editor). */

export interface LoadedTreeData {
  readonly data: PassiveTreeData;
  /** Absent when the pictures could not be loaded; `iconsProblem` says why. */
  readonly iconSheet?: TreeIconSheet;
  /** Connections and background; absent when they could not be loaded (`backdropProblem` says why). */
  readonly backdrop?: LoadedTreeBackdrop;
  readonly iconsProblem?: string;
  readonly backdropProblem?: string;
}

const problemOf = (error: unknown, fallback: string) =>
  error instanceof Error ? error.message : fallback;

/**
 * The tree comes first; its pictures are an extra whose failure is shown, not hidden. The node
 * pictures and the backdrop load side by side. When both fail (as outside the desktop app), one
 * notice says so: the icons' problem, whose "plain shapes" covers the plain lines too.
 */
export async function loadTreeWithArt(
  signal: AbortSignal,
  ascendancyId: string,
): Promise<LoadedTreeData> {
  const data = await loadPassiveTree(signal);
  const [icons, backdrop] = await Promise.allSettled([
    loadTreeIconSheet(signal),
    loadTreeBackdrop(ascendancyId, signal),
  ]);
  if (signal.aborted) {
    const image = icons.status === "fulfilled" ? icons.value.image : undefined;
    if (typeof ImageBitmap !== "undefined" && image instanceof ImageBitmap) image.close();
    if (backdrop.status === "fulfilled") for (const b of backdrop.value.bitmaps) b.close();
    throw new DOMException("Aborted", "AbortError");
  }
  return {
    data,
    ...(icons.status === "fulfilled"
      ? { iconSheet: icons.value }
      : { iconsProblem: problemOf(icons.reason, "The icons could not be loaded.") }),
    ...(backdrop.status === "fulfilled"
      ? { backdrop: backdrop.value }
      : { backdropProblem: problemOf(backdrop.reason, "The backdrop could not be loaded.") }),
  };
}
