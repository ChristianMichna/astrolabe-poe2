import { buildIconAtlas, findTreeDataDir, type BuiltIconAtlas } from "./atlas.js";
import { buildBackdrop, buildPortrait, readConnector, type BuiltBackdrop } from "./backdrop.js";

/** Gives the node icon atlas; builds it on first use and keeps the answer (or the failure) for the run. */
export type TreeIconSource = () => Promise<BuiltIconAtlas>;

export function treeIconSource(pobRoot: string): TreeIconSource {
  let built: Promise<BuiltIconAtlas> | undefined;
  return () => {
    if (built !== undefined) return built;
    const attempt: Promise<BuiltIconAtlas> = findTreeDataDir(pobRoot)
      .then(buildIconAtlas)
      .catch((error: unknown) => {
        if (built === attempt) built = undefined; // a later request may succeed, e.g. after the files arrive
        throw new Error("Could not build the passive tree icons.", { cause: error });
      });
    built = attempt;
    return attempt;
  };
}

/** The backdrop of the passive tree: its index and picture, connector pictures and portraits. */
export interface TreeBackdropSource {
  /** Builds the backdrop on first use and keeps the answer (or retries after a failure). */
  backdrop(): Promise<BuiltBackdrop>;
  /** A connector picture, by a file name the backdrop lists. */
  connector(file: string): Promise<Buffer>;
  /** The portrait of one ascendancy, by its picture name; kept once built. */
  portrait(image: string): Promise<Buffer>;
}

/** Keeps a promise for later calls, and forgets it when it fails so a later call may succeed. */
function once<T>(make: () => Promise<T>, label: string): () => Promise<T> {
  let kept: Promise<T> | undefined;
  return () => {
    if (kept !== undefined) return kept;
    const attempt: Promise<T> = make().catch((error: unknown) => {
      if (kept === attempt) kept = undefined;
      throw new Error(label, { cause: error });
    });
    kept = attempt;
    return attempt;
  };
}

export function treeBackdropSource(pobRoot: string): TreeBackdropSource {
  const treeDir = once(() => findTreeDataDir(pobRoot), "Could not find the passive tree data.");
  const backdrop = once(
    async () => buildBackdrop(await treeDir()),
    "Could not build the passive tree backdrop.",
  );
  const portraits = new Map<string, () => Promise<Buffer>>();
  return {
    backdrop,
    connector: async (file) => readConnector(await treeDir(), file),
    portrait: (image) => {
      let build = portraits.get(image);
      if (build === undefined) {
        build = once(
          async () => buildPortrait(await treeDir(), image),
          `Could not build the portrait ${image}.`,
        );
        portraits.set(image, build);
      }
      return build();
    },
  };
}
